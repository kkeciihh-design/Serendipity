"use client";
import { useId } from "react";
import { inferLandscape, landscapeComposition, type LandscapeParameters } from "@/lib/landscape-template";
import { landscapeDrawing } from "@/lib/landscape-drawing";
const names: Record<string, string> = { jiuzhaigou: "九寨沟", "west-lake": "西湖", "li-river": "漓江", hongcun: "宏村", xiapu: "霞浦", qingdao: "青岛", chengdu: "成都" };
export function LandscapeSketch({ scene, className, parameters, name = "", fit = "slice", crop = "full" }: {
  scene: string; className?: string; parameters?: LandscapeParameters; name?: string; fit?: "slice" | "meet"; crop?: "full" | "card";
}) {
  const id = `landscape-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const resolvedName = name || names[scene] || scene;
  const p = parameters ?? inferLandscape(resolvedName);
  const composition = landscapeComposition(p, resolvedName);
  return <svg className={className} viewBox={crop === "card" ? "0 450 1600 450" : "0 0 1600 900"} width="100%" height="100%"
    preserveAspectRatio={`xMidY${fit === "slice" ? "Max" : "Mid"} ${fit}`} aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg"
    data-landscape-scene={scene} data-landscape-archetype={composition.scene} data-landscape-celestial={p.celestial}
    // Generated solely from validated parameters and our drawing functions.
    dangerouslySetInnerHTML={{ __html: landscapeDrawing(p, composition.palette, composition.scene, composition.seed, id) }} />;
}
