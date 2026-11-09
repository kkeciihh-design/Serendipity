import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { destinationGallery, mergeGallery, type GalleryPhoto } from "../lib/destination-gallery";
import curated from "../lib/gallery-candidates.json";
import { isForbiddenGalleryPhoto, isForbiddenGalleryText } from "../lib/gallery-filter";
vi.mock("../lib/settings", () => ({ storedAIConfiguration: vi.fn(async () => null) }));
vi.mock("../lib/ai-adapter", () => ({ completeText: vi.fn() }));
import { findCommonsPhotos, isCleanScenicBitmap, listGalleryOverrides, readGalleryPhoto, updateDestination } from "../lib/gallery-service";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});
async function isolate() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "serendipity-gallery-quality-"));
  directories.push(directory); vi.stubEnv("SERENDIPITY_DATA_DIR", directory);
  return directory;
}
const bitmap = (background: string) => sharp({ create: { width: 1280, height: 720, channels: 3, background } }).webp().toBuffer();
const unseenCurated = (name: string) => destinationGallery.find(place => place.name === name)!.photoCandidates!.flatMap(photo => [photo.src, photo.source, photo.thumb ?? ""]);
const openverseResult = (overrides = {}) => ({ id: "scenic-image", url: "https://live.staticflickr.com/65535/west-lake.jpg", foreign_landing_url: "https://www.flickr.com/photos/landscape/1234", title: "West Lake Hangzhou landscape", creator: "Lake photographer", license: "by", license_version: "2.0", license_url: "https://creativecommons.org/licenses/by/2.0/", width: 2400, height: 1400, category: "photograph", ...overrides });

describe("gallery photographic gates", () => {
  it("rejects every requested historical, solar, people and date-stamp metadata variant", () => {
    for (const text of ["Hermann Luyken", "Bucklin", "Harold Stephen", "Sidney Gamble", "zhyin1986", "monochrome", "black and white", "b&w", "sepia", "historical", "archive", "old photo", "postcard", "1900s", "1910s", "1920s", "1930s", "1940s", "solar", "sun disk", "sunspot", "eclipse", "close-up", "closeup", "macro", "silhouette", "tour boat", "pleasure boat", "cruise", "date stamp", "timestamp", "黑白", "老照片", "历史", "明信片", "游船", "特写", "剪影"]) {
      expect(isForbiddenGalleryText(`West Lake Hangzhou ${text}`), text).toBe(true);
    }
    expect(isForbiddenGalleryPhoto({ source: "https://commons.wikimedia.org/wiki/File:West_Lake_black_and_white.jpg" })).toBe(true);
    expect(isForbiddenGalleryText("Jiuzhaigou Five Flower Lake turquoise reflection")).toBe(false);
  });

  it("rejects dark solar discs, monochrome/sepia images and camera dates while keeping coloured landscape pixels", async () => {
    expect(await isCleanScenicBitmap(await bitmap("#090909"))).toBe(false);
    expect(await isCleanScenicBitmap(await bitmap("#9d9d9d"))).toBe(false);
    expect(await isCleanScenicBitmap(await bitmap("#ba9c7d"))).toBe(false);
    const lake = await bitmap("#5695b4");
    expect(await isCleanScenicBitmap(lake)).toBe(true);
    for (const colour of ["#ff5c20", "#ff0000"]) {
      const date = Buffer.from(`<svg width="1280" height="720"><text x="780" y="690" font-family="monospace" font-size="36" fill="${colour}">2007 11 10</text></svg>`);
      const dated = await sharp(lake).composite([{ input: date }]).webp().toBuffer();
      expect(await isCleanScenicBitmap(dated), colour).toBe(false);
    }
    const redRoof = await sharp(lake).composite([{ input: Buffer.from('<svg width="1280" height="720"><path d="M850 650 L1040 560 L1240 650Z" fill="#ed5b24"/></svg>') }]).webp().toBuffer();
    expect(await isCleanScenicBitmap(redRoof)).toBe(true);
    expect(await isCleanScenicBitmap(Buffer.from("not an image"))).toBe(false);
  });

  it("ships only locally verified clean, licensed curated candidates", async () => {
    for (const [id, photos] of Object.entries(curated)) for (const photo of photos) {
      expect(isForbiddenGalleryPhoto(photo), `${id}: ${photo.source}`).toBe(false);
      expect(await isCleanScenicBitmap(await readFile(path.join(process.cwd(), "public", photo.thumb))), `${id}: ${photo.thumb}`).toBe(true);
    }
  }, 60_000);

  it("rejects lightly tinted monochrome photographs from the legacy local pool", async () => {
    for (const filename of ["shaxi-review-0.webp", "west-lake-extra-2.webp", "west-lake-extra-3.webp"]) {
      expect(await isCleanScenicBitmap(await readFile(path.join(process.cwd(), "public/images/gallery/candidates", filename))), filename).toBe(false);
    }
  });

  it("prefers verified local candidates without contacting remote search", async () => {
    await isolate(); const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const photos = await findCommonsPhotos("西湖", { limit: 2 });
    expect(photos).toHaveLength(2);
    expect(photos.every(photo => photo.thumb?.startsWith("/images/gallery/"))).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses Openverse after the local pool and downloads its trusted image into a WebP cache", async () => {
    await isolate(); const lake = await bitmap("#5695b4");
    const fetcher = vi.fn(async (raw: string | URL) => {
      const url = new URL(String(raw));
      if (url.hostname === "api.openverse.org") return Response.json({ results: [openverseResult(), openverseResult({ id: "bad", creator: "Sidney Gamble" })] });
      if (url.hostname === "live.staticflickr.com") return new Response(new Uint8Array(lake));
      throw new Error("Commons should not be reached");
    });
    vi.stubGlobal("fetch", fetcher);
    const photos = await findCommonsPhotos("西湖", { limit: 1, seenCandidateUrls: unseenCurated("西湖") });
    expect(photos).toHaveLength(1); expect(photos[0].author).toBe("Lake photographer");
    expect(photos[0].thumb).toMatch(/^\/api\/gallery\/candidate-photo\/[a-f0-9]{64}$/);
    const query = new URL(String(fetcher.mock.calls[0][0])).searchParams;
    expect(query.get("q")).toBe("West Lake Hangzhou landscape");
    expect(query.get("license_type")).toBe("commercial,modification");
    expect(query.get("category")).toBe("photograph");
    const saved = await updateDestination("west-lake", { photoCandidate: { ...photos[0], thumb: undefined } });
    expect(saved.photoKind).toBe("openverse");
    expect((await sharp((await readGalleryPhoto("west-lake"))!).metadata()).format).toBe("webp");
  });

  it("falls back to Commons and rejects dirty bitmaps even with clean metadata", async () => {
    await isolate(); const lake = await bitmap("#5695b4"), dark = await bitmap("#0b0d0a");
    const fetcher = vi.fn(async (raw: string | URL) => {
      const url = new URL(String(raw));
      if (url.hostname === "api.openverse.org") return Response.json({ results: [openverseResult({ url: "https://live.staticflickr.com/dark.jpg" })] });
      if (url.hostname === "live.staticflickr.com") return new Response(new Uint8Array(dark));
      if (url.hostname === "commons.wikimedia.org") return Response.json({ query: { pages: { 1: { index: 1, title: "File:West Lake Hangzhou landscape.jpg", imageinfo: [{ url: "https://upload.wikimedia.org/clean.jpg", width: 2400, height: 1400, descriptionurl: "https://commons.wikimedia.org/wiki/File:West_Lake_Hangzhou_landscape.jpg", extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" }, Artist: { value: "Landscape photographer" } } }] } } } });
      return new Response(new Uint8Array(lake));
    });
    vi.stubGlobal("fetch", fetcher);
    const photos = await findCommonsPhotos("西湖", { limit: 1, seenCandidateUrls: unseenCurated("西湖") });
    expect(photos).toHaveLength(1); expect(photos[0].source).toContain("commons.wikimedia.org");
    expect(fetcher.mock.calls.map(call => new URL(String(call[0])).hostname).slice(0, 3)).toEqual(["api.openverse.org", "live.staticflickr.com", "commons.wikimedia.org"]);
  });

  it("purges dirty saved overrides from disk, return values and synchronous merges", async () => {
    const directory = await isolate(), base = destinationGallery.find(place => place.id === "west-lake")!;
    const dirty: GalleryPhoto = { ...base.photo, src: "/api/gallery/west-lake/photo?rev=old", author: "Hermann Luyken", source: "https://commons.wikimedia.org/wiki/File:West_Lake_solar.jpg" };
    await mkdir(path.join(directory, "gallery"), { recursive: true });
    const file = path.join(directory, "gallery", "overrides.json");
    await writeFile(file, JSON.stringify({ [base.id]: { photo: dirty, photoCandidates: [dirty, { ...dirty, author: "Sidney Gamble" }], note: "保留绘画与风物志。" } }));
    await writeFile(path.join(directory, "gallery", `${base.id}.override.webp`), await bitmap("#080808"));
    expect(mergeGallery([], { [base.id]: { photo: dirty, photoCandidates: [dirty] } }).find(place => place.id === base.id)?.photo).toEqual(base.photo);
    const cleaned = await listGalleryOverrides();
    expect(cleaned[base.id].photo).toBeUndefined(); expect(cleaned[base.id].photoCandidates).toEqual([]);
    expect(cleaned[base.id].note).toContain("保留");
    expect(await readFile(file, "utf8")).not.toMatch(/Luyken|Gamble|solar/);
    expect(await readGalleryPhoto(base.id)).toBeNull();
  });

  it("rejects forged local-network or unsupported-license candidates before any download", async () => {
    await isolate(); const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const photo = destinationGallery[0].photo;
    await expect(updateDestination("west-lake", { photoCandidate: { ...photo, src: "https://127.0.0.1/private" } })).rejects.toThrow("不受信任");
    await expect(updateDestination("west-lake", { photoCandidate: { ...photo, src: "https://live.staticflickr.com/image.jpg", license: "CC BY-NC 4.0" } })).rejects.toThrow("许可");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
