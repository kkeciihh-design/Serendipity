import { describe, expect, it } from "vitest";
import {
  activeCoverDestination,
  activeCoverPhoto,
  coverDestination,
  coverDestinationName,
  coverPhotoForDestination,
  DEFAULT_COVER_TITLE,
  pageCoverPhoto,
} from "@/lib/cover-destination";
import { destinationGallery, samplePhotography } from "@/lib/destination-gallery";

describe("inner-page covers", () => {
  it("gives the three core pages their intended, distinct landscapes", () => {
    const photos = [pageCoverPhoto("trips"), pageCoverPhoto("settings"), pageCoverPhoto("runtime")];
    expect(photos.map((photo) => photo.src)).toEqual([
      "/images/gallery/dunhuang.webp",
      "/images/gallery/sayram-lake.webp",
      "/images/gallery/shaxi.webp",
    ]);
    expect(new Set(photos.map((photo) => photo.src)).size).toBe(3);
    for (const photo of photos) {
      expect(destinationGallery.some((destination) => destination.photo === photo)).toBe(true);
    }
  });

  it("keeps the argument-free active cover pinned to the original default", () => {
    expect(destinationGallery[0].id).toBe("jiuzhaigou");
    const originalPhoto = destinationGallery[0].photo;
    expect(activeCoverPhoto()).toBe(originalPhoto);
    expect(activeCoverDestination()).toBe(destinationGallery[0]);
    pageCoverPhoto("trips");
    pageCoverPhoto("settings");
    pageCoverPhoto("runtime");
    expect(activeCoverPhoto()).toBe(originalPhoto);
    expect(originalPhoto.src).toBe("/images/gallery/jiuzhaigou.webp");
  });
});

describe("destination cover selection", () => {
  const requestedRules = [
    ["霞浦", "xiapu"],
    ["成都", "chengdu"],
    ["青岛", "qingdao"],
    ["赛里木", "sayram-lake"],
    ["敦煌", "dunhuang"], ["鸣沙山", "dunhuang"], ["月牙泉", "dunhuang"],
    ["沙溪", "shaxi"],
    ["长白山", "changbai-lake"],
    ["苏州", "humble-garden"], ["拙政园", "humble-garden"],
    ["黄山", "huangshan"], ["三清山", "sanqingshan"], ["泰山", "taishan"],
  ] as const;

  it.each(requestedRules)("uses destination photography for %s", (destination, expectedId) => {
    const cover = coverDestination(destination, undefined);
    expect(cover.id).toBe(expectedId);
    expect(coverPhotoForDestination(destination, undefined).src).toBe(`/images/gallery/${expectedId}.webp`);
    expect(coverPhotoForDestination(undefined, `想去${destination}旅行三天`)).toBe(cover.photo);
    expect(coverDestinationName(destination, undefined)).not.toBe(DEFAULT_COVER_TITLE);
  });

  it("uses the licensed city photos without changing the landscape gallery catalogue", () => {
    expect(coverPhotoForDestination("成都", undefined)).toBe(samplePhotography.成都);
    expect(coverPhotoForDestination("青岛", undefined)).toBe(samplePhotography.青岛);
    expect(destinationGallery.some((destination) => destination.id === "chengdu" || destination.id === "qingdao")).toBe(false);
  });

  it.each([
    ["青岛", "从杭州出发去青岛，想看八大关和栈桥", "qingdao"],
    ["敦煌", "从成都坐飞机去敦煌，游览鸣沙山和月牙泉", "dunhuang"],
    ["九寨沟", "从成都东站出发去九寨沟玩三天", "jiuzhaigou"],
    ["黄山", "从苏州去黄山看日出", "huangshan"],
  ])("prioritizes the explicit %s destination over departure cities", (destination, request, expectedId) => {
    expect(coverDestination(destination, request).id).toBe(expectedId);
    expect(coverDestinationName(destination, request)).toBe(coverDestinationName(destination, undefined));
  });

  it("retains existing destinations and the safe fallback", () => {
    expect(coverDestination("杭州", undefined).id).toBe("west-lake");
    expect(coverDestination("桂林", undefined).id).toBe("li-river");
    expect(coverDestination("泉州", undefined).photoKind).toBe("atmosphere");
    expect(coverDestination("宏村", undefined).id).toBe("hongcun");
    expect(coverDestination("目的地待补充", "想去敦煌看月牙泉").id).toBe("dunhuang");
    for (const destination of [undefined, null, "", "想找个安静地方走走"]) {
      expect(coverDestination(destination, undefined).photoKind).toBe("atmosphere");
      expect(coverDestinationName(destination, undefined)).toBe(DEFAULT_COVER_TITLE);
    }
  });

  it.each(["北岐", "都江堰", "栈桥", "八大关", "伊犁", "喀纳斯", "大理", "丽江", "天池", "福州西湖公园", "扬州瘦西湖", "惠州西湖"])("does not borrow another entity's photograph for %s", destination => {
    expect(coverDestination(destination, "从杭州出发").photoKind).toBe("atmosphere");
  });
});
