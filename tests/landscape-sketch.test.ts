import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { LandscapeSketch } from "../app/components/landscape-sketch";
import { SampleTripCard } from "../app/components/sample-trip-card";
import { SampleTripDialog } from "../app/components/sample-trip-dialog";
import { sampleTrips } from "../lib/home-samples";
import { inferLandscape, inferSceneArchetype, landscapeMotifs, landscapeScenes, type LandscapeParameters } from "../lib/landscape-template";

const render = (name: string, overrides = {}) => renderToStaticMarkup(createElement(LandscapeSketch, {
  scene: "preview", name, parameters: { ...inferLandscape(name), ...overrides },
}));

describe("live landscape rendering", () => {
  it.each([
    ["杭州", "hangzhou", "jiangnan", "bridge", "jade"],
    ["成都", "chengdu", "karst", "pavilion", "ochre"],
    ["青岛", "qingdao", "coast", "lighthouse", "ice"],
  ])("renders the %s sample link and mounted dialog with the destination's composition", (name, alias, scene, motif, palette) => {
    expect(inferLandscape(name)).toMatchObject({ scene, palette, motif, texture: "water" });
    expect(inferSceneArchetype(alias.toUpperCase())).toBe(scene);
    const trip = sampleTrips.find((trip) => trip.destination === name)!;
    const card = renderToStaticMarkup(createElement(SampleTripCard, { trip, mode: "sketch", onStartPlanning() {} }));
    const dialog = renderToStaticMarkup(createElement(SampleTripDialog, { trip, mode: "sketch", onClose() {}, onStartPlanning() {} }));
    expect(card).toContain('data-review="open-sample"');
    expect(card).toContain('aria-haspopup="dialog"');
    expect(card).toContain(trip.title);
    expect(card).not.toContain('data-testid="sample-trip-dialog"');
    expect(dialog).toContain('data-testid="sample-trip-dialog"');
    for (const markup of [dialog, render(name)]) {
      expect(markup).toContain(`data-landscape-archetype="${scene}"`);
      expect(markup).toContain(`data-landscape-motif="${motif}"`);
    }
    expect(render(name)).toContain(scene === "jiangnan" ? 'data-landscape-feature="west-lake-bridge"' : scene === "karst" ? 'data-landscape-feature="bamboo-grove"' : 'data-landscape-feature="red-white-lighthouse"');
  });
  it.each([["west-lake", "jiangnan"], ["dujiangyan", "karst"], ["都江堰", "karst"], ["xiapu", "coast"]])("infers the %s destination alias", (name, scene) => {
    expect(inferSceneArchetype(name)).toBe(scene);
  });
  it("renders all nine front-end compositions and terraced pools with three waterfalls", () => {
    const drawings = landscapeScenes.map((scene) => render("灵感预览", { scene }));
    expect(new Set(drawings).size).toBe(9);
    expect(drawings[8]).toContain('data-landscape-feature="terraced-waterfall"');
    expect(drawings[8]).toContain('data-landscape-feature="calcite-pools"');
    expect(drawings[1]).toContain("M-70 0H70"); // summit pavilion
  });
  it("keeps named mountains distinct and responds to saved parameter changes", () => {
    const mountains = ["三清山", "黄山", "华山", "长白山天池"].map((name) => render(name));
    expect(new Set(mountains).size).toBe(4);
    expect(mountains[3]).toContain('data-landscape-engine="tianchi"');
    expect(mountains[3]).toContain("#b9d2d8");
    const original = render("黄山");
    for (const override of [{ ridge: 0 }, { seed: 1 }, { palette: "rose" }, { motif: "pagoda" }, { sunX: 500 }, { celestial: "cloud" }]) {
      expect(render("黄山", override)).not.toBe(original);
    }
    expect(render("黄山")).toBe(original);
  });
  it.each(landscapeScenes)("%s responds to saved rendering parameters", (scene) => {
    const parameters = { ...inferLandscape("灵感预览"), scene };
    const original = render("灵感预览", parameters);
    for (const override of [{ seed: 0 }, { ridge: 0 }, { palette: "rose" }, { motif: "boat" }, { sunX: 500 }, { celestial: "cloud" }, { texture: parameters.texture === "water" ? "cloud" : "water" }, { texture: "dunes" }]) {
      expect(render("灵感预览", { ...parameters, ...override })).not.toBe(original);
    }
  });
  it.each(landscapeScenes)("%s paints valid SVG and visibly changes with its controls", async (scene) => {
    const parameters: LandscapeParameters = { ...inferLandscape("灵感预览"), scene, seed: 42, ridge: 55, sunX: 1100, celestial: "sun", motif: "pine", texture: "water" };
    const raster = async (overrides: Partial<LandscapeParameters>) => sharp(Buffer.from(render("灵感预览", { ...parameters, ...overrides }))).resize(320, 180).ensureAlpha().raw().toBuffer();
    const original = await raster({});
    for (const override of [{ seed: 300 }, { ridge: 0 }, { sunX: 150 }, { motif: "boat" }, { motif: "snowpeak" }, { texture: "cloud" }, { texture: "dunes" }] satisfies Partial<LandscapeParameters>[]) {
      const changed = await raster(override);
      let changedPixels = 0;
      for (let i = 0; i < original.length; i += 4) {
        if ([0, 1, 2].some(channel => Math.abs(original[i + channel] - changed[i + channel]) > 8)) changedPixels++;
      }
      expect(changedPixels, JSON.stringify(override)).toBeGreaterThan(50);
    }
  });
  it("keeps paint and clipping references independent across gallery albums", () => {
    const markup = renderToStaticMarkup(createElement("div", {}, ["三清山", "黄山", "华山", "长白山天池"].map((name) => createElement(LandscapeSketch, {
      key: name, scene: "gallery", name, parameters: inferLandscape(name),
    }))));
    const ids = [...markup.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, reference] of markup.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(reference);
  });
  it.each(landscapeScenes)("%s reserves the upper 500px for sky at every ridge extreme and landmark", async (scene) => {
    const parameters = { ...inferLandscape("灵感预览"), seed: 42, sunX: 1100, celestial: "sun", texture: "water" };
    const sky = async (overrides: Partial<LandscapeParameters>) => sharp(Buffer.from(render("灵感预览", { ...parameters, ...overrides })))
      .extract({ left: 0, top: 0, width: 1600, height: 500 }).resize(320, 100).raw().toBuffer();
    const expected = await sky({ scene: "coast", ridge: 0, motif: "boat" });
    for (const ridge of [0, 100]) {
      for (const motif of landscapeMotifs) {
        expect((await sky({ scene, ridge, motif })).equals(expected), `${scene}, ridge ${ridge}, ${motif}`).toBe(true);
      }
    }
  });
});
