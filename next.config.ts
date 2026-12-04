import path from "node:path";
import type { NextConfig } from "next";

const requestedBuildDirectory = process.env.SERENDIPITY_BUILD_DIR;
const resolvedBuildDirectory = requestedBuildDirectory ? path.resolve(process.cwd(), requestedBuildDirectory) : "";
const relativeBuildDirectory = resolvedBuildDirectory ? path.relative(process.cwd(), resolvedBuildDirectory) : "";
const buildDirectory = relativeBuildDirectory && relativeBuildDirectory !== ".." && !relativeBuildDirectory.startsWith(".." + path.sep) && !path.isAbsolute(relativeBuildDirectory)
  ? relativeBuildDirectory.split(path.sep).join("/") : ".next";

const nextConfig: NextConfig = {
  // Isolated verification must not replace a running instance's build files.
  distDir: buildDirectory,
  typescript: process.env.SERENDIPITY_DESKTOP_BUILD === "1"
    ? { tsconfigPath: path.join(buildDirectory, "cache/tsconfig.json") } : {},
  reactStrictMode: true,
  // Travel JSON is capped at 64 MiB; its guarded API also enforces a stream limit.
  experimental: { proxyClientMaxBodySize: "65mb" },
  serverExternalPackages: ["@prisma/client", "tesseract.js", "sharp", "@tesseract.js-data/chi_sim", "playwright", "playwright-core"],
  // Keep the established hash algorithm consistent across Windows builds.
  // Stale file snapshots are recovered by a cold retry in desktop-build.mjs;
  // changing the hash algorithm does not repair missing snapshot input.
  webpack: (config) => {
    if (process.env.SERENDIPITY_JS_HASH === "1" || process.platform === "win32") {
      config.output = { ...config.output, hashFunction: "md4" };
    }
    return config;
  },
};

export default nextConfig;
