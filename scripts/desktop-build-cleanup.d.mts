import type { DesktopBuildConfig } from "./desktop-build.mjs";

export interface BuildCleanupOptions {
  acquireBuildLock?: (config: DesktopBuildConfig) => Promise<() => Promise<void>>;
  listActiveConfigFiles?: () => Promise<string[]>;
  protectedDirectories?: string[];
  /** Additional names to inspect; build ownership checks still apply. */
  extraDirectories?: string[];
  dryRun?: boolean;
  now?: number;
  minimumAgeMs?: number;
  onProgress?: (message: string) => void;
}

export interface BuildCleanupReport {
  removed: { directory: string; bytes: number }[];
  retained: string[];
  failed: { directory: string; reason: string }[];
  reclaimedBytes: number;
  skipped: boolean;
  reason?: string;
  cleanedAt?: string;
}

export function pruneDesktopBuilds(config: DesktopBuildConfig, options?: BuildCleanupOptions): Promise<BuildCleanupReport>;
