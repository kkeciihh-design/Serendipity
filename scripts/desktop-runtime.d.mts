export interface DesktopRuntimeConfig {
  version?: number;
  projectRoot: string;
  buildRoot?: string;
  dataDirectory: string;
  runtimeDirectory?: string;
  nodePath: string;
  buildDirectory: string;
  autoBuild?: boolean;
  preferredPort?: number;
  databaseRequired?: boolean;
}

export function readConfig(filename: string): DesktopRuntimeConfig & { buildRoot: string; runtimeDirectory: string };
export function checkFiles(config: DesktopRuntimeConfig & { buildRoot: string; runtimeDirectory: string }): void;
export function buildDistDirectory(config: DesktopRuntimeConfig, buildDirectory?: string): string;
export function serviceEnvironment(config: DesktopRuntimeConfig, extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
