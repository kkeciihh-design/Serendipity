import { readFile } from "node:fs/promises";
import { photoIdentityMatches, sourceTextNamesPhotoTarget } from "../destination-photo";
import { isForbiddenGalleryText as isForbidden, sanitizeGalleryPhotos } from "../gallery-filter";
import { destinationGallery, type GalleryPhoto } from "../destination-gallery";
import { candidateFile, candidateKey, candidateMetadataFile, commonsHeaders, decode, downloadGalleryCandidate, isCleanScenicBitmap, isCreativeCommonsUrl, isPublicHttpsUrl, isTrustedImageUrl, licenseMatchesUrl, limitedBytes, localGalleryFile, normalizeImage, readGalleryCandidatePhoto, savedPhotoModification, secureLicenseUrl, supportedLicense, writeAtomic } from "./media-processing";

const clean = (text: string) => text.replace(/<[^>]*>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").slice(0, 400);


const scenicNames: Record<string, { english: string; aliases: string[] }> = {
  长白山天池: { english: "Heaven Lake Changbai", aliases: ["Changbai Mountain Tianchi", "长白山天池"] },
  长白山: { english: "Changbai Mountains", aliases: ["长白山"] },
  华山: { english: "Mount Hua cliff", aliases: ["Huashan peak", "西岳华山", "Mount Hua", "Huashan"] },
  黄山: { english: "Huangshan sea of clouds", aliases: ["Mount Huangshan peaks", "Huangshan pine", "黄山云海", "Huangshan"] },
  三清山: { english: "Mount Sanqing", aliases: ["Sanqing Shan", "三清山"] },
  泰山: { english: "Mount Tai", aliases: ["Taishan", "泰山"] },
  恒山: { english: "Mount Heng Shanxi", aliases: ["Hengshan", "北岳恒山"] },
  梵净山: { english: "Fanjingshan", aliases: ["Mount Fanjing", "梵净山"] },
  峨眉山: { english: "Mount Emei", aliases: ["Emeishan", "峨眉山"] },
  庐山: { english: "Mount Lu", aliases: ["Lushan", "庐山"] },
  嵩山: { english: "Mount Song", aliases: ["Songshan", "嵩山"] },
  衡山: { english: "Mount Heng Hunan", aliases: ["Hengshan Hunan", "南岳衡山"] },
  张家界: { english: "Zhangjiajie", aliases: ["Wulingyuan", "张家界"] },
  天山天池: { english: "Tianchi Lake Tianshan", aliases: ["Heavenly Lake of Tianshan", "天山天池"] },
  赛里木湖: { english: "Sayram Lake", aliases: ["Sailimu Lake", "赛里木湖"] },
  喀纳斯: { english: "Kanas Lake", aliases: ["喀纳斯湖"] },
  青海湖: { english: "Qinghai Lake", aliases: ["青海湖"] },
  纳木错: { english: "Namtso", aliases: ["Namu Lake", "纳木错"] },
  稻城亚丁: { english: "Yading", aliases: ["Daocheng Yading", "亚丁"] },
  九寨沟: { english: "Five Flower Lake", aliases: ["Jiuzhaigou lake", "Nuorilang Waterfall", "Wu Hua Hai", "Mirror Lake Jiuzhaigou", "五花海", "诺日朗瀑布", "九寨沟五花海", "长海", "Jiuzhaigou", "Jiuzhai Valley"] },
  黄龙: { english: "Huanglong", aliases: ["黄龙风景区"] },
  桂林: { english: "Guilin", aliases: ["桂林山水"] },
  漓江: { english: "Li River karst", aliases: ["Xingping Li River", "Lijiang River Guilin", "漓江山水", "Li River", "Xingping"] },
  阳朔: { english: "Yangshuo", aliases: ["遇龙河", "阳朔"] },
  西湖: { english: "West Lake Hangzhou landscape", aliases: ["West Lake landscape", "Leifeng Pagoda West Lake", "杭州西湖风景", "West Lake", "西湖"] },
  拙政园: { english: "Humble Administrator's Garden", aliases: ["Zhuozhengyuan", "拙政园"] },
  苏州园林: { english: "Classical Gardens of Suzhou", aliases: ["Suzhou gardens", "苏州园林"] },
  瘦西湖: { english: "Slender West Lake", aliases: ["瘦西湖"] },
  太湖: { english: "Lake Tai", aliases: ["Taihu Lake", "太湖"] },
  千岛湖: { english: "Qiandao Lake", aliases: ["Thousand Island Lake", "千岛湖"] },
  乌镇: { english: "Wuzhen", aliases: ["乌镇"] },
  周庄: { english: "Zhouzhuang", aliases: ["周庄"] },
  西塘: { english: "Xitang", aliases: ["西塘"] },
  宏村: { english: "Hongcun", aliases: ["宏村"] },
  西递: { english: "Xidi", aliases: ["西递"] },
  婺源: { english: "Wuyuan", aliases: ["婺源"] },
  沙溪古镇: { english: "Shaxi Yunnan", aliases: ["Shaxi Ancient Town", "沙溪古镇"] },
  丽江古城: { english: "Lijiang Old Town", aliases: ["Lijiang", "丽江古城"] },
  大理古城: { english: "Dali Old Town", aliases: ["Dali", "大理古城"] },
  凤凰古城: { english: "Fenghuang Ancient Town", aliases: ["Fenghuang", "凤凰古城"] },
  平遥古城: { english: "Pingyao Ancient City", aliases: ["Pingyao", "平遥古城"] },
  敦煌月牙泉: { english: "Crescent Lake Dunhuang", aliases: ["Yueyaquan", "月牙泉"] },
  敦煌沙山: { english: "Mingsha Sand Dunes", aliases: ["鸣沙山"] },
  鸣沙山: { english: "Mingsha Mountain", aliases: ["鸣沙山"] },
  额济纳: { english: "Ejina", aliases: ["胡杨林", "额济纳"] },
  霞浦: { english: "Xiapu", aliases: ["Xiapu mudflat", "霞浦滩涂"] },
  青岛: { english: "Qingdao", aliases: ["青岛"] },
  鼓浪屿: { english: "Gulangyu", aliases: ["鼓浪屿"] },
  厦门: { english: "Xiamen", aliases: ["厦门"] },
  三亚: { english: "Sanya", aliases: ["三亚"] },
  涠洲岛: { english: "Weizhou Island", aliases: ["涠洲岛"] },
  黄果树瀑布: { english: "Huangguoshu Waterfall", aliases: ["黄果树瀑布"] },
  壶口瀑布: { english: "Hukou Waterfall", aliases: ["壶口瀑布"] },
  德天瀑布: { english: "Detian Waterfall", aliases: ["德天瀑布"] },
  虎跳峡: { english: "Tiger Leaping Gorge", aliases: ["虎跳峡"] },
  普达措: { english: "Potatso National Park", aliases: ["普达措"] },
  泸沽湖: { english: "Lugu Lake", aliases: ["泸沽湖"] },
  洱海: { english: "Erhai Lake", aliases: ["洱海"] },
  武夷山: { english: "Wuyishan", aliases: ["Mount Wuyi", "武夷山"] },
  雁荡山: { english: "Yandang Mountain", aliases: ["雁荡山"] },
  丹霞山: { english: "Danxia Mountain", aliases: ["丹霞山"] },
  龙脊梯田: { english: "Longji Rice Terraces", aliases: ["龙脊梯田"] },
  元阳梯田: { english: "Yuanyang Rice Terraces", aliases: ["元阳梯田"] },
  可可托海: { english: "Koktokay", aliases: ["可可托海"] },
  呼伦贝尔: { english: "Hulunbuir", aliases: ["呼伦贝尔草原"] },
  阿尔山: { english: "Arxan", aliases: ["阿尔山"] },
};


function scenicTerms(name: string, englishName?: string) {
  // A qualified entity must not inherit an unqualified namesake's aliases.
  const key = Object.keys(scenicNames).find((entry) => name === entry);
  const known = key ? scenicNames[key] : undefined;
  return [...new Set(known ? [known.english, ...known.aliases] : [englishName, name].filter((term): term is string => Boolean(term)))];
}


function matchesDestination(name: string, text: string, englishName?: string) {
  const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]/g, "");
  if (/九寨/.test(name)) return /jiuzhai|five[ _-]*flower[ _-]*lake|nuorilang|wu[ _-]*hua[ _-]*hai|九寨|五花海|诺日朗|長海|长海/.test(text);
  if (/长白/.test(name)) return /changbai|chang[ _-]*bai|长白|長白/.test(text) && !/tian[ _-]*shan|天山/.test(text);
  if (/华山/.test(name) && /zuojiang|rock[ _-]*art|左江|广西/.test(text)) return false;
  if (/泰山/.test(name) && /jiangmen|guangdong|江门|广东/.test(text)) return false;
  if (name === "西湖" || name === "杭州西湖") return /hangzhou|杭州/.test(text) && /west[ _-]*lake|西湖/.test(text);
  if (/西湖/.test(name)) return compact(text).includes(compact(name));
  if (/漓江/.test(name)) return /li[ _-]*river|lijiang[ _-]*river|guilin|yangshuo|漓江|桂林|阳朔/.test(text) && !/兴平|陕西/.test(text);
  return scenicTerms(name, englishName).some(term => compact(text).includes(compact(term)));
}


function scenicQuery(name: string, englishName?: string, variant = 0) {
  // Commons' search grammar does not reliably group quoted OR phrases.
  // Query the geographic names in order, then combine filtered candidates.
  const terms = scenicTerms(name, englishName);
  const term = terms[variant % terms.length];
  // Apply negatives to descriptive metadata below. Global full-text negatives
  // such as -map would also exclude genuine photos with a standard location map.
  return `${term.replace(/["\\]/g, "")} filetype:bitmap`;
}


function candidateText(source: string, title: string, meta: Record<string, { value: string }>) {
  // Categories and multilingual descriptions can be long; truncating at 400
  // characters would hide disqualifying subjects later in the metadata.
  const metadata = ["ObjectName", "ImageDescription", "Categories", "Artist"].map((key) => (meta[key]?.value ?? "").replace(/<[^>]*>/g, " "));
  return decode(`${source} ${title} ${metadata.join(" ")}`).replace(/&(?:nbsp|amp);/g, " ").toLowerCase();
}


export function galleryPhotoIdentity(url: string) {
  try {
    const parsed = new URL(url, "https://commons.wikimedia.org");
    let pathname = decode(parsed.pathname);
    if (parsed.hostname === "upload.wikimedia.org" || parsed.hostname === "thumb.wikimedia.org") {
      pathname = pathname.replace("/thumb/", "/").replace(/\/\d+px-[^/]+$/, "");
    }
    return pathname.replace(/_/g, " ").toLowerCase();
  } catch { return url; }
}


export function unseenGalleryPhotos(photos: GalleryPhoto[], seen: readonly string[] = []) {
  const identities = new Set(seen.map(galleryPhotoIdentity));
  return sanitizeGalleryPhotos(photos).filter(photo => {
    const urls = [photo.src, photo.source, photo.thumb].filter((url): url is string => !!url);
    if (urls.some(url => identities.has(galleryPhotoIdentity(url)))) return false;
    urls.forEach(url => identities.add(galleryPhotoIdentity(url)));
    return true;
  });
}


type CommonsOptions = { signal?: AbortSignal; englishName?: string; limit?: number; offset?: number; queryVariant?: number; seenCandidateUrls?: string[]; remainingQueries?: number };


/** Revalidates persisted metadata and actual cached pixels before display. */
export async function cleanGalleryCandidates(photos: readonly GalleryPhoto[], signal?: AbortSignal, limit = 4): Promise<GalleryPhoto[]> {
  const clean: GalleryPhoto[] = [];
  const unique = unseenGalleryPhotos([...photos]);
  for (let offset = 0; offset < Math.min(unique.length, 20) && clean.length < limit; offset += 3) {
    const batch = await Promise.all(unique.slice(offset, offset + 3).map(async photo => {
      try {
        signal?.throwIfAborted();
        const local = photo.thumb && localGalleryFile(photo.thumb);
        const cached = local ? await readFile(local) : await readGalleryCandidatePhoto(candidateKey(photo));
        const bytes = cached ?? await downloadGalleryCandidate(photo, signal);
        if (!await isCleanScenicBitmap(bytes)) return null;
        if (local) return photo;
        await writeAtomic(candidateFile(candidateKey(photo)), await normalizeImage(bytes));
        if (photo.identity) await writeAtomic(candidateMetadataFile(candidateKey(photo)), JSON.stringify(photo));
        return { ...photo, thumb: `/api/gallery/candidate-photo/${candidateKey(photo)}` };
      } catch { return null; }
    }));
    clean.push(...batch.filter((photo): photo is GalleryPhoto => photo !== null));
  }
  return clean.slice(0, limit);
}


/** Three-tier search. Retains the old public name for existing callers. */
export async function findCommonsPhotos(name: string, options: CommonsOptions = {}): Promise<GalleryPhoto[]> {
  const limit = Math.min(4, Math.max(1, options.limit ?? 4));
  const deadline = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(30_000)]);
  const curated = destinationGallery.find(place => place.name === name)?.photoCandidates ?? [];
  const photos = await cleanGalleryCandidates(unseenGalleryPhotos(curated, options.seenCandidateUrls), deadline, limit);
  if (photos.length < limit && !deadline.aborted) photos.push(...await findOpenversePhotos(name, { ...options, signal: deadline, limit: limit - photos.length, seenCandidateUrls: [...(options.seenCandidateUrls ?? []), ...photos.flatMap(photo => [photo.src, photo.source])] }));
  if (photos.length < limit && !deadline.aborted) photos.push(...await findStrictCommonsPhotos(name, { ...options, signal: deadline, limit: limit - photos.length, seenCandidateUrls: [...(options.seenCandidateUrls ?? []), ...photos.flatMap(photo => [photo.src, photo.source])] }));
  options.signal?.throwIfAborted();
  return unseenGalleryPhotos(photos).slice(0, limit);
}


/** User-triggered destination/POI photography. Never queries Openverse. AI
 * translations may help the legacy gallery, but cannot prove entity identity. */
export async function findDestinationCommonsPhotos(name: string, options: CommonsOptions = {}) {
  options.signal?.throwIfAborted();
  const photos = await findStrictCommonsPhotos(name, { ...options, englishName: undefined });
  options.signal?.throwIfAborted();
  return photos.filter(photo => photoIdentityMatches(photo.identity, { name }) && sourceTextNamesPhotoTarget(photo.identity!.matchedText, name)
    && photo.author !== "Wikimedia Commons" && photo.author.trim() && licenseMatchesUrl(photo));
}


type OpenverseImage = { id: string; title?: string; url: string; foreign_landing_url: string; creator?: string; license: string; license_version?: string; license_url: string; width: number; height: number; category?: string; tags?: { name: string }[] };


export async function findOpenversePhotos(name: string, options: CommonsOptions = {}): Promise<GalleryPhoto[]> {
  try {
    const url = new URL("https://api.openverse.org/v1/images/");
    const terms = scenicTerms(name, options.englishName);
    url.search = new URLSearchParams({ q: terms[(options.queryVariant ?? 0) % terms.length], license_type: "commercial,modification", category: "photograph", aspect_ratio: "wide", size: "large,medium", page_size: "20", page: String(Math.floor((options.offset ?? 0) / 20) + 1) }).toString();
    const deadline = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(8000)]);
    const payload = JSON.parse((await limitedBytes(await fetch(url, { signal: deadline, redirect: "error", headers: commonsHeaders }), 2_000_000)).toString()) as { results?: OpenverseImage[] };
    const photos: GalleryPhoto[] = [];
    for (const result of payload.results ?? []) {
      const text = `${result.title ?? ""} ${result.creator ?? ""} ${result.foreign_landing_url} ${(result.tags ?? []).map(tag => tag.name).join(" ")}`.toLowerCase();
      if (isForbidden(text) || !matchesDestination(name, text, options.englishName)) continue;
      if (result.width < 1280 || result.height <= 0 || result.width / result.height < 1.35 || (result.category && result.category !== "photograph")) continue;
      if (!["by", "by-sa", "cc0", "pdm"].includes(result.license) || !isTrustedImageUrl(result.url) || !isPublicHttpsUrl(result.foreign_landing_url)) continue;
      const license = result.license === "cc0" ? "CC0" : result.license === "pdm" ? "Public domain" : `CC ${result.license.toUpperCase()} ${result.license_version}`;
      if (!supportedLicense(license) || !isCreativeCommonsUrl(result.license_url)) continue;
      photos.push({ src: result.url, alt: `${name} · ${clean(result.title ?? "开源风景摄影")}`.slice(0, 180), author: clean(result.creator ?? "Openverse 摄影师"), source: result.foreign_landing_url, license, licenseUrl: secureLicenseUrl(result.license_url), modification: savedPhotoModification });
    }
    return await cleanGalleryCandidates(unseenGalleryPhotos(photos, options.seenCandidateUrls), options.signal, options.limit ?? 4);
  } catch { return []; }
}


export async function findStrictCommonsPhotos(name: string, options: CommonsOptions = {}): Promise<GalleryPhoto[]> {
  try {
    const deadline = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
    const url = new URL("https://commons.wikimedia.org/w/api.php");
    url.search = new URLSearchParams({
      action: "query", format: "json", maxlag: "5", generator: "search", gsrsearch: scenicQuery(name, options.englishName, options.queryVariant),
      gsrnamespace: "6", gsrlimit: "50", gsroffset: String(options.offset ?? 0), prop: "imageinfo", iiprop: "url|extmetadata|size", iiurlwidth: "1920",
      iiextmetadatafilter: "ObjectName|Artist|ImageDescription|Categories|LicenseShortName|LicenseUrl|Restrictions",
    }).toString();
    const payload = JSON.parse((await limitedBytes(await fetch(url, { signal: deadline, redirect: "error", headers: commonsHeaders }), 2_000_000)).toString()) as {
      query?: { pages?: Record<string, { index: number; pageid?: number; title?: string; imageinfo?: { url: string; thumburl?: string; descriptionurl: string; width: number; height: number; extmetadata: Record<string, { value: string }> }[] }> };
    };
    const pages = Object.values(payload.query?.pages ?? {}).sort((left, right) => left.index - right.index);
    const candidates: { score: number; index: number; photo: GalleryPhoto }[] = [];
    for (const page of pages) {
      const info = page.imageinfo?.[0];
      if (!info || !Number.isFinite(info.width) || !Number.isFinite(info.height) || info.height <= 0) continue;
      if (info.width < 1280 || info.width / info.height < 1.35) continue;
      const meta = info.extmetadata ?? {};
      const license = clean(meta.LicenseShortName?.value ?? "");
      if (!/^(CC BY(?:-SA)? [1-4]\.0|CC0|CC-Zero|Public domain)$/i.test(license) || meta.Restrictions?.value) continue;
      const imageUrl = new URL(info.thumburl ?? info.url);
      if (imageUrl.protocol !== "https:" || !["upload.wikimedia.org", "thumb.wikimedia.org"].includes(imageUrl.hostname)) continue;
      const source = new URL(info.descriptionurl);
      if (source.protocol !== "https:" || source.hostname !== "commons.wikimedia.org") continue;
      const licenseUrl = secureLicenseUrl(meta.LicenseUrl?.value || "https://creativecommons.org/publicdomain/mark/1.0/");
      if (!/^https:\/\/creativecommons\.org\//.test(licenseUrl)) continue;
      const searchable = candidateText(source.href, page.title ?? "", meta);
      if (isForbidden(searchable)) continue;
      const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]/g, "");
      // A beautiful but unrelated mountain is still the wrong destination.
      const related = matchesDestination(name, searchable, options.englishName);
      if (!related) continue;
      const waterscape = /九寨|湖|江|海|池|溪|瀑|滩|湾|水/.test(name);
      const waterText = candidateText("", page.title ?? "", { ObjectName: meta.ObjectName, ImageDescription: meta.ImageDescription });
      const hasWater = /\b(?:lake|water|waterfall|pond|river|reflection|turquoise|sea)\b|五花海|海子|湖|水|瀑|倒影|碧水/i.test(waterText);
      if (waterscape && !hasWater) continue;
      const mountain = /山|峰|岭|岳/.test(name) && !/沙山|鸣沙|月牙/.test(name);
      if (mountain && !/mountain|mount[ _-]|summit|peak|ridge|cliff|valley|pine|forest|landscape|nature|scenic|panoramio|峰|云海|松|绝壁|山脉|山景|风景|自然/.test(searchable)) continue;
      if (mountain && /\b(?:hotel|mansion|villa|apartment)\b|客栈|酒店|宾馆|洋房|住宅/.test(searchable)) continue;
      let score = 0;
      if (waterscape && hasWater) score += 15;
      if (scenicTerms(name, options.englishName).some((term) => compact(page.title ?? "").includes(compact(term)))) score += 6;
      if (info.width >= 1920) score += 2;
      if (info.width / info.height >= 1.55) score += 2;
      if (info.width / info.height >= 1.75) score += 1;
      if (/landscape|nature|scenic|mountain|mount[ _-]|lake|river|valley|scenery|summit|peak|waterfall|village|coast|desert|sunrise|sunset|风景|山水|云海|峰林/i.test(searchable)) score += 4;
      if (/featured|quality|valued|panoramio|panorama/i.test(searchable)) score += 3;
      const photo: GalleryPhoto = {
        identity: { version: 1, targetName: name, provider: "wikimedia_commons", sourceId: String(page.pageid ?? source.href), sourceTitle: page.title ?? source.pathname, matchedText: searchable.slice(0, 1600), retrievedAt: new Date().toISOString(), basis: "source_metadata" },
        src: imageUrl.href,
        thumb: imageUrl.href,
        alt: `${name} · ${clean(page.title?.replace(/^File:/, "") ?? "Wikimedia Commons 匹配风景").slice(0, 130)}`.slice(0,180),
        author: clean(meta.Artist?.value ?? "Wikimedia Commons"),
        source: source.href,
        license,
        licenseUrl,
        modification: "候选图尚未下载；选中后将缩放转换为 WebP，页面裁切；沿用原许可。",
      };
      candidates.push({ score, index: page.index, photo });
    }
    const unique = new Map(candidates.sort((left, right) => right.score - left.score || left.index - right.index).map((entry) => [entry.photo.source, entry.photo]));
    const limit = Math.min(4, options.limit ?? 4), variant = options.queryVariant ?? 0;
    const photos = await cleanGalleryCandidates(unseenGalleryPhotos([...unique.values()], options.seenCandidateUrls), deadline, limit);
    const remaining = options.remainingQueries ?? Math.min(3, scenicTerms(name, options.englishName).length - 1);
    if (photos.length < limit && remaining > 0 && !deadline.aborted) {
      const more = await findStrictCommonsPhotos(name, { ...options, signal: deadline, queryVariant: variant + 1, remainingQueries: remaining - 1, seenCandidateUrls: [...(options.seenCandidateUrls ?? []), ...photos.flatMap(p => [p.src, p.source])] });
      for (const photo of more) if (!photos.some((item) => item.source === photo.source)) photos.push(photo);
    }
    return photos.slice(0, limit);
  } catch {
    options.signal?.throwIfAborted();
    return [];
  }
}


export async function findCommonsPhoto(name: string, signal?: AbortSignal): Promise<{ bytes: Buffer; photo: GalleryPhoto } | null> {
  for (const candidate of await findCommonsPhotos(name, { signal })) {
    try {
      const bytes = await downloadGalleryCandidate(candidate, signal);
      return { bytes, photo: { ...candidate, src: "" } };
    } catch { signal?.throwIfAborted(); }
  }
  return null;
}
