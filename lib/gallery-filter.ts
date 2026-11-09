/** Shared metadata and URL hygiene for every gallery photo entry.
 *
 * This module intentionally has no dependency on the gallery data model. It is
 * used by both the server search pipeline and the synchronous client-side
 * merge step, so stale entries cannot reappear just because they came from a
 * different storage path.
 */

export type GalleryPhotoLike = {
  src?: string;
  thumb?: string;
  alt?: string;
  author?: string;
  source?: string;
};

export const forbiddenPhrases = [
  "人像", "游客", "合影", "女子", "人物", "打卡", "植物", "花卉", "灌木", "叶片", "经幡",
  "lienfluan", "zhyin1986", "prayer flag", "village house", "luyken", "hermann luyken",
  "bucklin", "harold stephen", "gamble", "sidney gamble", "monochrome", "black and white",
  "b&w", "sepia", "historical", "archive", "old photo", "postcard", "1900s", "1910s", "1920s",
  "1930s", "1940s", "solar", "sun disk", "sunspot", "eclipse", "close-up", "closeup", "macro",
  "silhouette", "tour boat", "pleasure boat", "cruise", "date stamp", "timestamp", "黑白", "老照片",
  "历史", "明信片", "游船", "特写", "剪影", "华山路", "华山医院", "文创", "园区", "街道", "门诊",
  "医院", "公交", "合影", "地铁", "车站", "机场", "商场", "停车场",
] as const;

export const forbiddenWords = [
  "people", "person", "woman", "women", "man", "men", "girl", "boy", "lady", "visitor", "visitors",
  "traveler", "crowd", "posing", "human", "face", "dress", "clothing", "costume", "flora", "botany",
  "plant", "plants", "shrub", "bush", "leaf", "leaves", "flower", "flowers", "specimen", "taxonomy",
  "flag", "flags", "shack", "shop", "road", "street", "avenue", "hospital", "clinic", "1914",
  "creative park", "taipei", "shanghai", "car", "cars", "vehicle", "bus", "truck", "station", "office",
  "portrait", "selfie", "signboard", "map", "diagram", "skyline", "high-rise", "cityscape", "painting",
  "paintings", "artwork", "artworks", "album", "drawing", "calligraphy", "scroll", "woodblock", "engraving",
  "lithograph", "illustration", "sketch", "museum", "manuscript", "satellite", "sentinel", "sentinelhub",
  "satellite imagery", "remote sensing", "ship", "ships", "warship", "frigate", "naval", "navy", "destroyer",
  "submarine", "aircraft", "cns", "ffg", "tourist", "tourists", "selfies", "图册", "图卷", "国画", "水墨",
  "版画", "画卷", "卫星", "遥感",
] as const;

const forbiddenWordPattern = new RegExp(
  `(?:^|[^a-z0-9])(?:${forbiddenWords.map((word) => word.replace(/[-\s]/g, "[-\\s]?")).join("|")})(?:[^a-z0-9]|$)`,
  "i",
);

export function isForbiddenGalleryText(text: string) {
  // “Five Flower Lake” is a landmark; the standalone botanical word remains
  // forbidden everywhere else.
  let decoded = text;
  try { decoded = decodeURIComponent(text); } catch { /* Partially escaped metadata is still checked. */ }
  const subject = decoded
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/five[ _-]*flower(?:[ _-]*lake)?|flower[ _-]*lake/gi, "lake");
  return forbiddenPhrases.some((phrase) => subject.includes(phrase)) || forbiddenWordPattern.test(subject);
}

export function galleryPhotoText(photo: GalleryPhotoLike) {
  return [photo.src, photo.thumb, photo.source, photo.alt, photo.author].filter(Boolean).join(" ");
}

export function isForbiddenGalleryPhoto(photo: GalleryPhotoLike) {
  return isForbiddenGalleryText(galleryPhotoText(photo));
}

export function sanitizeGalleryPhoto<T extends GalleryPhotoLike>(photo: T): T | null {
  return isForbiddenGalleryPhoto(photo) ? null : photo;
}

export function sanitizeGalleryPhotos<T extends GalleryPhotoLike>(photos: readonly T[] | undefined) {
  return (photos ?? []).filter((photo): photo is T => sanitizeGalleryPhoto(photo) !== null);
}
