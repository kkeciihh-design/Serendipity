/**
 * The shared cover-header data layer.
 *
 * Four surfaces (/trips, /trips/[id], /runtime, /settings) each open with the
 * same 220-260px photographic cover. This module decides *which* photograph
 * that cover shows, from the traveller's own words, and it is deliberately a
 * pure module: no IO, no "use client", no React, no randomness, no clocks.
 * The same call therefore produces the same bytes on the server and on the
 * client, which is what keeps hydration quiet.
 *
 * It shares destination display resolution, accepts already saved source-bound
 * photos, and uses a neutral drawing when the destination has no matching photo.
 */
import {
  destinationGallery,
  samplePhotography,
  type GalleryDestination,
  type GalleryPhoto,
} from "./destination-gallery";
import { resolveDestination } from "./destination-inference";
import { photoIdentityMatches } from "./destination-photo";

export type { GalleryPhoto };

/** Text accepted by every helper here: anything callers happen to hold. */
export type CoverText = string | null | undefined;

// Longest-first is not needed for these tables because the rules below are
// ordered and the first hit wins; the order *is* the priority.
type CoverRule = { id: string; pattern: RegExp };

/** Existing licensed photographs cover only their actual city or scenic entity.
 * Exact matches avoid turning a namesake or a multi-city label into one city. */
const COVER_RULES: readonly CoverRule[] = [
  { id: "west-lake", pattern: /^(?:浙江)?杭州(?:市|西湖)?$/ },
  { id: "li-river", pattern: /^(?:广西)?(?:桂林|漓江|桂林漓江)$/ },
  { id: "xiapu", pattern: /^(?:福建)?霞浦(?:县)?$/ },
  { id: "qingdao", pattern: /^(?:山东)?青岛(?:市)?$/ },
  { id: "sayram-lake", pattern: /^(?:新疆)?赛里木湖?$/ },
  { id: "dunhuang", pattern: /^(?:甘肃)?敦煌(?:市|月牙泉)?$|^(?:鸣沙山|月牙泉)$/ },
  { id: "shaxi", pattern: /^(?:云南)?沙溪(?:古镇)?$/ },
  { id: "changbai-lake", pattern: /^长白山(?:天池)?$/ },
  { id: "humble-garden", pattern: /^(?:江苏)?(?:苏州|拙政园)(?:市)?$/ },
  { id: "hongcun", pattern: /^(?:安徽)?宏村$/ },
  { id: "huangshan", pattern: /^(?:安徽)?黄山$/ },
  { id: "sanqingshan", pattern: /^(?:江西)?三清山$/ },
  { id: "taishan", pattern: /^(?:山东)?泰山$/ },
  { id: "jiuzhaigou", pattern: /^(?:四川)?九寨沟$/ },
  { id: "chengdu", pattern: /^(?:四川)?成都(?:市)?$/ },
];

/** A neutral drawing is never described as a photograph of an unknown place. */
export const NEUTRAL_COVER: GalleryDestination = {
  id: "neutral", name: "旅行意象", latin: "JOURNEY", region: "目的地待核实", coordinates: "", season: "",
  note: "中性旅行意象，非目的地实景。", prompt: "", photoKind: "atmosphere",
  photo: { src: "/images/gallery/neutral-cover.svg", alt: "中性旅行意象（非目的地实景）", author: "Serendipity", source: "#gallery", license: "原创旅行意象", licenseUrl: "#gallery", modification: "程序绘制的抽象色块，不表示真实地貌或方位。" },
};

/** Compact scenic descriptor appended to a cover title. */
const SCENIC_SUFFIX: Record<string, string> = {
  "west-lake": "西湖湖山",
  "li-river": "漓江山水",
  xiapu: "霞浦滩涂",
  chengdu: "成都烟火",
  qingdao: "青岛海风",
  "sayram-lake": "赛里木湖光",
  dunhuang: "敦煌流金",
  shaxi: "沙溪晨雾",
  "changbai-lake": "长白天池",
  "humble-garden": "拙政园色",
  hongcun: "徽州月沼",
  huangshan: "黄山云海",
  sanqingshan: "三清云廊",
  taishan: "泰山云海",
  jiuzhaigou: "九寨秋色",
};

/** The default heading when no destination can be named. */
export const DEFAULT_COVER_TITLE = "山河风物志";

/**
 * The gallery index, keyed by id. `destinationGallery` is frozen as a readonly
 * array at module load but a few entries are pushed onto it once on import
 * (`lib/gallery-additions.json`), so the index is built after that happens.
 */
const GALLERY_BY_ID = new Map<string, GalleryDestination>(
  destinationGallery.map((destination) => [destination.id, destination]),
);

/**
 * A couple of city covers are maintained by the sample-trip catalogue rather
 * than the landscape gallery. Keep them available to the same resolver so a
 * city keyword still receives its own photograph instead of the fallback.
 */
const COVER_DESTINATION_OVERRIDES = new Map<string, GalleryDestination>([
  ["chengdu", {
    id: "chengdu",
    name: "成都",
    latin: "CHENGDU",
    region: "四川 · 成都",
    coordinates: "30.57° N · 104.07° E",
    season: "四季 · 川西烟火",
    note: "茶馆里的慢时光，和一城热气腾腾的日常。",
    prompt: "想去成都旅行。",
    photo: samplePhotography.成都,
    photoKind: "commons",
  }],
  ["qingdao", {
    id: "qingdao",
    name: "青岛",
    latin: "QINGDAO",
    region: "山东 · 青岛",
    coordinates: "36.07° N · 120.38° E",
    season: "春夏 · 山海清风",
    note: "海风穿过老城街巷，红瓦与蓝湾在天光里相遇。",
    prompt: "想去青岛旅行。",
    photo: samplePhotography.青岛,
    photoKind: "commons",
  }],
]);

/** Resolve a gallery id without borrowing another destination on failure. */
function destinationById(id: string | null | undefined): GalleryDestination {
  return COVER_DESTINATION_OVERRIDES.get(id ?? "")
    ?? GALLERY_BY_ID.get(id ?? "")
    ?? NEUTRAL_COVER;
}

/**
 * The "current" landscape for a page that has no trip context.
 *
 * Deliberate trade-off: the home gallery lets the visitor pin a landscape in
 * localStorage, and a server component cannot read that key. These pages are
 * rendered on the server, so they show the home page's *default* first entry
 * (`destinationGallery[0]`, Jiuzhaigou) instead of guessing at browser state.
 * That keeps server and first client render identical -- no hydration mismatch,
 * no flash of a different photograph -- at the cost of ignoring a client-side
 * preference until a later page load. Pure and argument-free on purpose.
 */
export function activeCoverPhoto(): GalleryPhoto {
  return destinationGallery[0].photo;
}

/** Stable cover photographs for inner pages that do not have trip context. */
export function pageCoverPhoto(page: "trips" | "settings" | "runtime"): GalleryPhoto {
  const destinationId = {
    trips: "dunhuang",
    settings: "sayram-lake",
    runtime: "shaxi",
  }[page];
  return destinationById(destinationId).photo;
}

/** Same trade-off as `activeCoverPhoto`, as the destination itself. */
export function activeCoverDestination(): GalleryDestination {
  return destinationGallery[0];
}

function normalize(destination: CoverText, originalRequest: CoverText): string {
  const parts: string[] = [];
  if (typeof destination === "string" && destination) parts.push(destination);
  if (typeof originalRequest === "string" && originalRequest) parts.push(originalRequest);
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 4000);
}

/** A named destination takes precedence over departure cities in the request. */
function matchingCoverRule(destination: CoverText, originalRequest: CoverText): CoverRule | undefined {
  const target = resolveDestination(destination, originalRequest, "");
  return COVER_RULES.find((item) => item.pattern.test(normalize(target, undefined)));
}

/** The gallery landscape a destination's words point at. Never null, never throws. */
export function coverDestination(destination: CoverText, originalRequest: CoverText, saved: readonly GalleryDestination[] = []): GalleryDestination {
  const name = resolveDestination(destination, originalRequest, "");
  const matched = saved.find(place => place.photoKind === "commons" && photoIdentityMatches(place.photo.identity, { name }));
  if (matched) return matched;
  const rule = matchingCoverRule(destination, originalRequest);
  if (rule) return destinationById(rule.id);
  return NEUTRAL_COVER;
}

/**
 * The photograph for the cover of `destination`'s page. Any input is safe:
 * null, undefined, an empty string, a number, a very long string and a frozen
 * object all resolve to an existing licensed photo or the neutral drawing.
 */
export function coverPhotoForDestination(destination: CoverText, originalRequest: CoverText, saved: readonly GalleryDestination[] = []): GalleryPhoto {
  return coverDestination(destination, originalRequest, saved).photo;
}

/**
 * The wording under/above the cover title: "西湖湖山" for West Lake,
 * "山河风物志" when nothing can be named. Never empty, never throws.
 */
export function coverDestinationName(destination: CoverText, originalRequest: CoverText): string {
  const rule = matchingCoverRule(destination, originalRequest);
  if (!rule) return DEFAULT_COVER_TITLE;
  return SCENIC_SUFFIX[rule.id] ?? DEFAULT_COVER_TITLE;
}
