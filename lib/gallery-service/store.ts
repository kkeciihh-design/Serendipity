import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { photoIdentityMatches, photoIdentityNamesPlace, savedPlacePhotoMatches, sourceTextNamesPhotoTarget, type SavedPlacePhoto } from "../destination-photo";
import type { PlaceCandidate } from "../places";
import { isForbiddenGalleryPhoto, sanitizeGalleryPhotos } from "../gallery-filter";
import { atmosphericSvg, inferLandscape, landscapeParametersSchema, landscapeSeed } from "../landscape-template";
import { destinationGallery, mergeGallery, type GalleryDestination, type GalleryOverride, type GalleryPhoto } from "../destination-gallery";
import { cleanGalleryCandidates, findDestinationCommonsPhotos, unseenGalleryPhotos } from "./scenic-search";
import { candidateKey, candidateMetadataFile, composeFieldnote, coordinateLabel, downloadGalleryCandidate, isCleanScenicBitmap, licenseMatchesUrl, localGalleryFile, matchingPhoto, normalizeImage, normalizeUpload, root, savedPhotoModification, supportedLicense, writeAtomic } from "./media-processing";

export const galleryIdPattern = /^custom-[a-f0-9-]{36}$/;

const safeGalleryId = /^[a-z0-9][a-z0-9-]{0,80}$/;

export const galleryInputSchema = z.object({ name: z.string().trim().min(1).max(60), preference: z.string().trim().max(240).default(""), photo: z.string().max(7_000_000).optional() });


export async function listCustomGallery(): Promise<GalleryDestination[]> {
  await mkdir(root(), { recursive: true });
  const files = (await readdir(root())).filter((file) => file.endsWith(".json") && galleryIdPattern.test(file.slice(0, -5)));
  const results = await Promise.all(files.map(async (file) => { try { return JSON.parse(await readFile(path.join(root(), file), "utf8")) as GalleryDestination; } catch { return null; } }));
  const places: GalleryDestination[] = [];
  for (const item of results) {
    if (!item) continue;
    const candidates = sanitizeGalleryPhotos(item.photoCandidates);
    if (isForbiddenGalleryPhoto(item.photo)) {
      const fallback = destinationGallery.find(place => place.name === item.name);
      if (fallback) {
        item.photo = fallback.photo; item.photoKind = fallback.photoKind;
      } else {
        item.photo = { src: `/api/gallery/${item.id}/photo`, alt: `${item.name} · 地貌光影意象（非实景摄影）`, author: "Serendipity", source: "#gallery", license: "原创光影意象", licenseUrl: "#gallery", modification: "本机生成的地貌光影。" };
        item.photoKind = "atmosphere";
        await writeAtomic(path.join(root(), `${item.id}.webp`), await normalizeImage(Buffer.from(atmosphericSvg(item.visual ?? inferLandscape(item.name))), true));
      }
      item.photoCandidates = candidates;
      await writeAtomic(path.join(root(), `${item.id}.json`), JSON.stringify(item));
    } else if (JSON.stringify(candidates) !== JSON.stringify(item.photoCandidates ?? [])) {
      item.photoCandidates = candidates;
      await writeAtomic(path.join(root(), `${item.id}.json`), JSON.stringify(item));
    }
    places.push(item);
  }
  return places;
}


// Cleanup and edits use the same lane so a read that removes an old image can
// never overwrite a concurrent save of the user's drawing or chosen photo.
let overridesLane: Promise<unknown> = Promise.resolve();

function withOverrides<T>(operation: () => Promise<T>): Promise<T> {
  const result = overridesLane.then(operation, operation);
  overridesLane = result.catch(() => {});
  return result;
}


async function readCleanOverrides(): Promise<Record<string, GalleryOverride>> {
  try {
    const value = JSON.parse(await readFile(path.join(root(), "overrides.json"), "utf8")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const overrides = value as Record<string, GalleryOverride>;
    const before = JSON.stringify(overrides);
    for (const [id, override] of Object.entries(overrides)) {
      if (!safeGalleryId.test(id) || !override || typeof override !== "object" || Array.isArray(override)) { delete overrides[id]; continue; }
      if (override.photoCandidates) override.photoCandidates = await cleanGalleryCandidates(sanitizeGalleryPhotos(override.photoCandidates));
      let dirty = !!override.photo && isForbiddenGalleryPhoto(override.photo);
      if (override.photo && override.photoKind !== "upload" && !dirty) {
        const local = localGalleryFile(override.photo.src);
        const file = local ?? (/^\/api\/gallery\//.test(override.photo.src) ? path.join(root(), `${id}.override.webp`) : null);
        if (file) dirty = !await readFile(file).then(isCleanScenicBitmap).catch(() => false);
      }
      if (dirty || override.photoKind === "atmosphere") {
        delete override.photo; delete override.photoKind;
        await rm(path.join(root(), `${id}.override.webp`), { force: true });
      }
    }
    if (JSON.stringify(overrides) !== before) await writeAtomic(path.join(root(), "overrides.json"), JSON.stringify(overrides));
    return overrides;
  } catch {
    return {};
  }
}


export async function listGalleryOverrides(): Promise<Record<string, GalleryOverride>> {
  return withOverrides(readCleanOverrides);
}


async function saveOverride(id: string, patch: GalleryOverride) {
  return withOverrides(async () => {
    const overrides = await readCleanOverrides();
    overrides[id] = { ...overrides[id], ...patch };
    await writeAtomic(path.join(root(), "overrides.json"), JSON.stringify(overrides));
  });
}


export async function galleryPayload() {
  const [places, overrides] = await Promise.all([listCustomGallery(), listGalleryOverrides()]);
  return { places, overrides };
}


export async function findGalleryDestination(id: string) {
  if (!safeGalleryId.test(id)) return null;
  const custom = (await listCustomGallery()).find((place) => place.id === id);
  if (custom) return custom;
  const base = destinationGallery.find((place) => place.id === id);
  if (!base) return null;
  const overrides = await listGalleryOverrides();
  return mergeGallery([], overrides).find((place) => place.id === id) ?? base;
}


/** Local read only: visiting a trip never starts a photo search or rewrites
 * legacy gallery entries. Only source-bound Commons photos can become covers. */
export async function listSavedDestinationCovers(): Promise<GalleryDestination[]> {
  const files = await readdir(root()).catch(() => [] as string[]);
  const places = await Promise.all(files.filter(file => file.endsWith(".json") && galleryIdPattern.test(file.slice(0, -5))).map(async file => {
    try {
      const place = JSON.parse(await readFile(path.join(root(), file), "utf8")) as GalleryDestination;
      if (place.id !== file.slice(0, -5) || place.photoKind !== "commons" || !photoIdentityMatches(place.photo.identity, { name: place.name })) return null;
      if (!sourceTextNamesPhotoTarget(place.photo.identity!.matchedText, place.name)) return null;
      if (!place.photo.src.startsWith(`/api/gallery/${place.id}/photo`) || new URL(place.photo.source).hostname !== "commons.wikimedia.org") return null;
      if (!supportedLicense(place.photo.license) || !licenseMatchesUrl(place.photo) || !place.photo.author) return null;
      const metadata = await sharp(await readFile(path.join(root(), `${place.id}.webp`)), { limitInputPixels: 48_000_000 }).metadata();
      return metadata.format === "webp" ? place : null;
    } catch { return null; }
  }));
  return places.filter((place): place is GalleryDestination => place !== null);
}


/** Reuses only the validated local Commons index. Candidate reads never start
 * a photo search; a missing/invalid image leaves the candidate usable. */
export async function getSavedPlacePhotos(candidates: readonly PlaceCandidate[]): Promise<(SavedPlacePhoto | null)[]> {
  const saved = await listSavedDestinationCovers();
  return Promise.all(candidates.map(async candidate => {
    const match = saved.find(place => photoIdentityNamesPlace(place.photo.identity, candidate));
    if (!match) return null;
    try {
      const metadata = await sharp(await readFile(path.join(root(), `${match.id}.webp`)), { limitInputPixels: 48_000_000 }).metadata();
      const photo: SavedPlacePhoto = {
        id: `commons-local:${match.id}`, url: match.photo.src, sourceUrl: match.photo.source, author: match.photo.author,
        license: match.photo.license, licenseUrl: match.photo.licenseUrl, entityName: candidate.name, city: candidate.city,
        width: metadata.width ?? 0, height: metadata.height ?? 0, retrievedAt: match.photo.identity!.retrievedAt, modification: match.photo.modification,
        displayAllowed: true, exportAllowed: true,
        sourceIdentity: { provider: candidate.provider, poiId: candidate.poiId, name: candidate.name, city: candidate.city,
          ...(candidate.branchName ? { branchName: candidate.branchName } : {}), ...(candidate.entranceName ? { entranceName: candidate.entranceName } : {}) },
        photoIdentity: structuredClone(match.photo.identity!),
      };
      return metadata.format === "webp" && savedPlacePhotoMatches(photo, candidate) ? photo : null;
    } catch { return null; }
  }));
}


export async function getSavedPlacePhoto(candidate: PlaceCandidate) {
  return (await getSavedPlacePhotos([candidate]))[0];
}


export async function generateDestination(input: z.infer<typeof galleryInputSchema>, signal?: AbortSignal) {
  const uploaded = input.photo ? await normalizeUpload(input.photo) : null;
  const { fieldnote, generation, generationNotice } = await composeFieldnote(input.name, input.preference, signal);
  signal?.throwIfAborted();
  let photoBytes: Buffer;
  let photoKind: "commons" | "openverse" | "upload" | "atmosphere" = "atmosphere";
  let photo: GalleryPhoto;
  let photoCandidates: GalleryPhoto[] = [];
  if (uploaded) {
    photoBytes = uploaded;
    photoKind = "upload";
    photo = { src: "", alt: `${input.name} · 本地照片`, author: "本地上传", source: "#gallery", license: "个人照片", licenseUrl: "#gallery", modification: "照片等比缩放并转换为 WebP。" };
  } else {
    photoCandidates = await findDestinationCommonsPhotos(input.name, { signal });
    const match = await matchingPhoto(photoCandidates, signal);
    if (match) {
      photoBytes = match.bytes;
      photoKind = new URL(match.photo.source).hostname === "commons.wikimedia.org" ? "commons" : "openverse";
      photo = { ...match.photo, src: "", thumb: undefined };
    } else {
      photoBytes = await normalizeImage(Buffer.from(atmosphericSvg(fieldnote.visual)), true);
      photo = { src: "", alt: `${input.name} · 地貌光影意象（非实景摄影）`, author: "Serendipity", source: "#gallery", license: "原创光影意象", licenseUrl: "#gallery", modification: "本机生成的矢量光影意象，非实景照片。" };
    }
  }
  signal?.throwIfAborted();
  const id = `custom-${randomUUID()}`;
  const place: GalleryDestination = {
    id, custom: true, name: input.name, latin: "PERSONAL ATLAS", region: fieldnote.region,
    coordinates: coordinateLabel(fieldnote.latitude, fieldnote.longitude), season: fieldnote.season,
    note: fieldnote.note, prompt: fieldnote.prompt, visual: fieldnote.visual, generation, generationNotice, photoKind,
    photoCandidates, photo: { ...photo, src: `/api/gallery/${id}/photo` },
  };
  await mkdir(root(), { recursive: true });
  try {
    await writeAtomic(path.join(root(), `${id}.webp`), photoBytes);
    signal?.throwIfAborted();
    await writeAtomic(path.join(root(), `${id}.json`), JSON.stringify(place));
  } catch (error) {
    await Promise.all(["webp", "json"].map((extension) => rm(path.join(root(), `${id}.${extension}`), { force: true })));
    throw error;
  }
  return place;
}


export async function regenerateDestination(id: string, signal?: AbortSignal) {
  const place = await findGalleryDestination(id);
  if (!place) throw new Error("画境不存在");
  const { fieldnote, generation, generationNotice } = await composeFieldnote(place.name, "", signal);
  signal?.throwIfAborted();
  let nextPhoto = place.photo;
  let nextPhotoBytes: Buffer | null = null;
  let nextKind = place.photoKind ?? "commons";
  let candidates = place.photoCandidates ?? [];
  if (!place.custom) {
    candidates = await findDestinationCommonsPhotos(place.name, { signal });
    const curated = destinationGallery.find(item => item.id === id)?.photoCandidates ?? [];
    candidates = unseenGalleryPhotos([...curated, ...candidates]);
  } else if (place.photoKind === "upload") {
    nextKind = "upload";
  } else {
    candidates = await findDestinationCommonsPhotos(place.name, { signal });
    const match = await matchingPhoto(candidates, signal);
    if (match) {
      nextPhotoBytes = match.bytes;
      nextPhoto = { ...match.photo, src: "", thumb: undefined };
      nextKind = new URL(match.photo.source).hostname === "commons.wikimedia.org" ? "commons" : "openverse";
    }
    if (!nextPhotoBytes && place.photoKind === "atmosphere") {
      nextPhotoBytes = await normalizeImage(Buffer.from(atmosphericSvg(fieldnote.visual)), true);
      nextPhoto = { src: "", alt: `${place.name} · 地貌光影意象（非实景摄影）`, author: "Serendipity", source: "#gallery", license: "原创光影意象", licenseUrl: "#gallery", modification: "本机生成的矢量光影意象，非实景照片。" };
      nextKind = "atmosphere";
    }
  }
  signal?.throwIfAborted();
  const updated: GalleryDestination = {
    ...place,
    region: fieldnote.region,
    coordinates: coordinateLabel(fieldnote.latitude, fieldnote.longitude),
    season: fieldnote.season,
    note: fieldnote.note,
    prompt: fieldnote.prompt,
    visual: fieldnote.visual,
    generation,
    generationNotice,
    photoKind: nextKind,
    photoCandidates: candidates,
    photo: nextPhotoBytes ? { ...nextPhoto, src: `/api/gallery/${id}/photo?rev=${Date.now()}` } : nextPhoto,
  };
  if (nextPhotoBytes) {
    const photoFile = place.custom ? path.join(root(), `${id}.webp`) : path.join(root(), `${id}.override.webp`);
    await writeAtomic(photoFile, nextPhotoBytes);
  }
  if (place.custom) await writeAtomic(path.join(root(), `${id}.json`), JSON.stringify(updated));
  else {
    const patch: GalleryOverride = {
      region: updated.region,
      coordinates: updated.coordinates,
      season: updated.season,
      note: updated.note,
      prompt: updated.prompt,
      visual: updated.visual,
      generation: updated.generation,
      generationNotice: updated.generationNotice,
      photoCandidates: updated.photoCandidates,
    };
    await saveOverride(id, patch);
  }
  return updated;
}


export const galleryCandidateSchema = z.object({
  identity: z.object({ version: z.literal(1), targetName: z.string().min(1).max(120), branchName: z.string().max(120).optional(), entranceName: z.string().max(120).optional(), provider: z.literal("wikimedia_commons"), sourceId: z.string().max(1200), sourceTitle: z.string().max(500), matchedText: z.string().max(1600), retrievedAt: z.string().datetime(), basis: z.literal("source_metadata") }).optional(),
  src: z.string().url().max(1200), thumb: z.string().url().max(1200).optional(), alt: z.string().max(180).optional(),
  position: z.string().max(80).optional(), author: z.string().max(200), source: z.string().url().max(1200),
  license: z.string().max(80), licenseUrl: z.string().url().max(500), modification: z.string().max(500).optional(),
});

export const galleryUpdateSchema = z.object({
  visual: landscapeParametersSchema.optional(),
  photo: z.string().max(7_000_000).optional(),
  photoCandidate: galleryCandidateSchema.optional(),
}).refine((value) => !(value.photo && value.photoCandidate), { message: "一次只能选择一张图片" });


export async function updateDestination(id: string, input: z.infer<typeof galleryUpdateSchema>, signal?: AbortSignal) {
  const place = await findGalleryDestination(id);
  if (!place) throw new Error("画境不存在");
  const patch: GalleryOverride = {};
  if (input.visual) patch.visual = { ...input.visual, seed: input.visual.seed ?? landscapeSeed(place.name) };
  let photoBytes: Buffer | null = null;
  if (input.photo) {
    photoBytes = await normalizeUpload(input.photo);
    patch.photo = { src: "", alt: `${place.name} · 本地照片`, author: "本地上传", source: "#gallery", license: "个人照片", licenseUrl: "#gallery", modification: "照片等比缩放并转换为 WebP。" };
    patch.photoKind = "upload";
  }
  if (input.photoCandidate) {
    const candidate = galleryCandidateSchema.parse(input.photoCandidate);
    const issued = await readFile(candidateMetadataFile(candidateKey(candidate as GalleryPhoto)), "utf8").then(value => JSON.parse(value) as GalleryPhoto).catch(() => null);
    if (candidate.identity || issued?.identity) {
      if (!issued || !photoIdentityMatches(issued.identity, { name: place.name }) || (candidate.identity && JSON.stringify(issued.identity) !== JSON.stringify(candidate.identity))
        || ["src", "source", "author", "license", "licenseUrl"].some(key => issued[key as keyof GalleryPhoto] !== candidate[key as keyof typeof candidate])) throw new Error("图片实体与来源凭据不匹配，请重新检索");
      candidate.identity = issued.identity;
    }
    const alt = candidate.alt ?? `${place.name} · 开源风光摄影`;
    const modification = savedPhotoModification;
    photoBytes = await normalizeImage(await downloadGalleryCandidate({ ...candidate, alt, modification }, signal));
    patch.photo = { ...candidate, src: "", alt, modification, thumb: undefined };
    patch.photoKind = new URL(candidate.source).hostname === "commons.wikimedia.org" ? "commons" : "openverse";
    patch.photoCandidates = [{ ...candidate, alt, modification }, ...(place.photoCandidates ?? []).filter((item) => item.src !== candidate.src)].slice(0, 4);
  }
  signal?.throwIfAborted();
  if (photoBytes && input.photoCandidate) {
    patch.photo = { ...patch.photo!, src: `/api/gallery/${id}/photo?rev=${Date.now()}` };
  }
  if (place.custom) {
    const updated = { ...place, ...patch, photo: patch.photo ? { ...patch.photo, src: patch.photo.src || `/api/gallery/${id}/photo?rev=${Date.now()}` } : place.photo };
    if (photoBytes) await writeAtomic(path.join(root(), `${id}.webp`), photoBytes);
    await writeAtomic(path.join(root(), `${id}.json`), JSON.stringify(updated));
    return updated;
  }
  if (photoBytes) {
    patch.photo = { ...patch.photo!, src: `/api/gallery/${id}/photo?rev=${Date.now()}` };
    await writeAtomic(path.join(root(), `${id}.override.webp`), photoBytes);
  }
  await saveOverride(id, patch);
  return (await findGalleryDestination(id))!;
}


export async function removeDestination(id: string) {
  if (!galleryIdPattern.test(id)) throw new Error("只能移除自定义画境");
  await Promise.all(["json", "webp"].map((extension) => rm(path.join(root(), `${id}.${extension}`), { force: true })));
}


export async function readGalleryPhoto(id: string) {
  if (!safeGalleryId.test(id)) return null;
  try {
    if (galleryIdPattern.test(id)) return await readFile(path.join(root(), `${id}.webp`));
    const overrides = await listGalleryOverrides();
    if (!overrides[id]?.photo) return null;
    return await readFile(path.join(root(), `${id}.override.webp`));
  } catch {
    return null;
  }
}


export function resolveGalleryPlaces(custom: readonly GalleryDestination[], overrides: Readonly<Record<string, GalleryOverride>> = {}) {
  return mergeGallery(custom, overrides);
}


export function inferredVisual(name: string) {
  return inferLandscape(name);
}
