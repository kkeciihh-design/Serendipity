import type { PlaceCandidate } from "./places";

/** Source metadata is evidence of a depicted entity, never user confirmation. */
export type DestinationPhotoIdentity = {
  version: 1;
  targetName: string;
  branchName?: string;
  entranceName?: string;
  provider: "wikimedia_commons";
  sourceId: string;
  sourceTitle: string;
  matchedText: string;
  retrievedAt: string;
  basis: "source_metadata";
};

const compact = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\s_·（）()\-]/g, "");

/** Raw source text must name the whole target, not merely a substring in a
 * different district, branch or entrance. This is conservative metadata
 * evidence, not visual or administrative verification. */
export function sourceTextNamesPhotoTarget(text: string, name: string) {
  const escaped = name.normalize("NFKC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const normalized = text.normalize("NFKC").replace(/_/g, " ");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:市|县|风景区|景区)?(?=$|[^\\p{L}\\p{N}])`, "iu").test(normalized);
}

/** A branch/entrance must match independently; sharing a brand is insufficient. */
export function photoIdentityMatches(identity: DestinationPhotoIdentity | undefined, target: { name: string; branchName?: string; entranceName?: string }) {
  return !!identity && identity.version === 1 && identity.provider === "wikimedia_commons"
    && identity.basis === "source_metadata" && !!identity.sourceId && !!identity.sourceTitle && !!identity.matchedText
    && Number.isFinite(Date.parse(identity.retrievedAt))
    && compact(identity.targetName) === compact(target.name)
    && compact(identity.branchName ?? "") === compact(target.branchName ?? "")
    && compact(identity.entranceName ?? "") === compact(target.entranceName ?? "");
}

export type SavedPlacePhoto = {
  id: string; url: string; sourceUrl: string; author: string; license: string; licenseUrl: string;
  entityName: string; city: string; width: number; height: number; retrievedAt: string; modification: string;
  displayAllowed: true; exportAllowed: true;
  sourceIdentity: Pick<PlaceCandidate, "provider" | "poiId" | "name" | "city" | "branchName" | "entranceName">;
  photoIdentity: DestinationPhotoIdentity;
};

export function commonsPhotoLicenseMatches(license: string, licenseUrl: string) {
  if (typeof license !== "string" || typeof licenseUrl !== "string") return false;
  const normalized = license.toUpperCase();
  const route = normalized.match(/^CC (BY(?:-SA)?) ([1-4]\.0)$/);
  const expected = route ? `/licenses/${route[1].toLowerCase()}/${route[2]}/` : /^(?:CC0|CC-ZERO)$/.test(normalized)
    ? "/publicdomain/zero/1.0/" : normalized === "PUBLIC DOMAIN" ? "/publicdomain/mark/1.0/" : null;
  try { const url = new URL(licenseUrl); return url.protocol === "https:" && url.hostname === "creativecommons.org" && !!expected && url.pathname === expected; } catch { return false; }
}

/** A local target must spell the city and complete source entity. No model
 * region, brand similarity or geographical proximity supplies missing words. */
export function photoIdentityNamesPlace(identity: DestinationPhotoIdentity | undefined, candidate: PlaceCandidate) {
  if (!identity || typeof identity.targetName !== "string" || typeof identity.matchedText !== "string" ||
    typeof identity.sourceId !== "string" || typeof identity.sourceTitle !== "string" ||
    (identity.branchName !== undefined && typeof identity.branchName !== "string") ||
    (identity.entranceName !== undefined && typeof identity.entranceName !== "string") ||
    !candidate.city.trim() || !candidate.name.trim() || !photoIdentityMatches(identity, {
    name: identity.targetName, branchName: identity.branchName, entranceName: identity.entranceName,
  }) || !sourceTextNamesPhotoTarget(identity.matchedText, identity.targetName)) return false;
  if ((identity.branchName && identity.branchName !== candidate.branchName) || (identity.entranceName && identity.entranceName !== candidate.entranceName)) return false;
  const city = compact(candidate.city);
  const cityForms = [...new Set([city, city.replace(/市$/, "")])].filter(Boolean);
  const parts = [candidate.name, ...[candidate.branchName, candidate.entranceName].filter((part): part is string => Boolean(part && !sourceTextNamesPhotoTarget(candidate.name, part)))];
  const entity = compact(parts.join(" · "));
  return cityForms.some((name) => compact(identity.targetName) === name + entity ||
    (compact(candidate.name).startsWith(name) && compact(identity.targetName) === entity));
}

/** Serializable response validation shared with candidate UI. This never
 * grants provider identity to an image with only a similar display name. */
export function savedPlacePhotoMatches(photo: SavedPlacePhoto | null | undefined, candidate: PlaceCandidate) {
  if (!photo || !photo.sourceIdentity || !photo.photoIdentity || photo.displayAllowed !== true || photo.exportAllowed !== true) return false;
  const identity = photo.sourceIdentity;
  return identity.provider === candidate.provider && identity.poiId === candidate.poiId && identity.name === candidate.name && identity.city === candidate.city
    && (identity.branchName ?? "") === (candidate.branchName ?? "") && (identity.entranceName ?? "") === (candidate.entranceName ?? "")
    && photo.entityName === candidate.name && photo.city === candidate.city && photoIdentityNamesPlace(photo.photoIdentity, candidate)
    && /^\/api\/gallery\/custom-[a-f0-9-]{36}\/photo(?:\?rev=\d+)?$/.test(photo.url)
    && /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(photo.sourceUrl)
    && typeof photo.author === "string" && !!photo.author.trim() && photo.author !== "Wikimedia Commons" && commonsPhotoLicenseMatches(photo.license, photo.licenseUrl)
    && Number.isInteger(photo.width) && photo.width > 0 && photo.width <= 1920 && Number.isInteger(photo.height) && photo.height > 0 && photo.height <= 1200
    && photo.retrievedAt === photo.photoIdentity.retrievedAt && Number.isFinite(Date.parse(photo.retrievedAt));
}
