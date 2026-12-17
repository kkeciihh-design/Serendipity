import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED_PACKAGE_NAME = "serendipity";
const SAMPLE_DIRECTORY = "phase16-samples";
const ROOT_DIRECTORY_TARGETS = new Set(["output", "test-results", "playwright-report"]);
const ROOT_FILE_TARGETS = new Set(["tsconfig.tsbuildinfo"]);

export function assertWorkspaceRoot(rootPath) {
  const root = path.resolve(rootPath);
  const rootInfo = fs.lstatSync(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error(`Refusing to clean a non-directory or linked workspace root: ${root}`);
  }

  const packagePath = path.join(root, "package.json");
  const packageInfo = fs.lstatSync(packagePath);
  if (!packageInfo.isFile() || packageInfo.isSymbolicLink()) {
    throw new Error(`Refusing to clean without a regular package.json: ${packagePath}`);
  }
  const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  if (packageJson.name !== REQUIRED_PACKAGE_NAME) {
    throw new Error(`Refusing to clean unexpected project ${JSON.stringify(packageJson.name)} at ${root}`);
  }

  return root;
}

function ensureSafeTarget(root, targetPath) {
  const relative = path.relative(root, targetPath);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Refusing to clean a path outside the workspace: ${targetPath}`);
  }

  const parts = relative.split(path.sep);
  const topLevel = parts[0];
  const isRootBuild = parts.length === 1 && topLevel.startsWith(".next");
  const isRootDirectory = parts.length === 1 && ROOT_DIRECTORY_TARGETS.has(topLevel);
  const isRootFile = parts.length === 1 && ROOT_FILE_TARGETS.has(topLevel);
  const isTemporaryTestData = parts.length === 2 && topLevel === "test-data" && parts[1] !== SAMPLE_DIRECTORY;
  if (!isRootBuild && !isRootDirectory && !isRootFile && !isTemporaryTestData) {
    throw new Error(`Refusing to clean a path outside the approved cleanup list: ${relative}`);
  }

  return targetPath;
}

export function buildCleanupPlan(rootPath) {
  const root = assertWorkspaceRoot(rootPath);
  const plan = [];
  const add = (relative) => {
    const targetPath = path.join(root, relative);
    try {
      fs.lstatSync(targetPath);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    plan.push(ensureSafeTarget(root, targetPath));
  };

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith(".next")) add(entry.name);
    else if (ROOT_DIRECTORY_TARGETS.has(entry.name) || ROOT_FILE_TARGETS.has(entry.name)) add(entry.name);
  }

  const testDataPath = path.join(root, "test-data");
  try {
    const testDataInfo = fs.lstatSync(testDataPath);
    if (testDataInfo.isSymbolicLink() || !testDataInfo.isDirectory()) {
      throw new Error(`Refusing to clean through an unsafe test-data path: ${testDataPath}`);
    }
    const samplesPath = path.join(testDataPath, SAMPLE_DIRECTORY);
    const samplesInfo = fs.lstatSync(samplesPath);
    if (samplesInfo.isSymbolicLink() || !samplesInfo.isDirectory()) {
      throw new Error(`Required test samples must be a real directory: ${samplesPath}`);
    }

    for (const entry of fs.readdirSync(testDataPath, { withFileTypes: true })) {
      if (entry.name !== SAMPLE_DIRECTORY) add(path.join("test-data", entry.name));
    }
  } catch (error) {
    if (error.code !== "ENOENT" || error.path !== testDataPath) throw error;
  }

  return [...new Set(plan)].sort((left, right) => left.localeCompare(right));
}

export function removeEntrySafely(entryPath) {
  const entryInfo = fs.lstatSync(entryPath);
  if (entryInfo.isSymbolicLink()) {
    fs.rmSync(entryPath, { recursive: false, force: false });
    return;
  }

  if (!entryInfo.isDirectory()) {
    fs.unlinkSync(entryPath);
    return;
  }

  for (const name of fs.readdirSync(entryPath)) {
    removeEntrySafely(path.join(entryPath, name));
  }
  fs.rmdirSync(entryPath);
}

export function cleanWorkspace({ rootPath = process.cwd(), dryRun = false } = {}) {
  const root = assertWorkspaceRoot(rootPath);
  const plan = buildCleanupPlan(root);
  if (!dryRun) {
    for (const targetPath of plan) {
      ensureSafeTarget(root, targetPath);
      removeEntrySafely(targetPath);
    }
  }

  return { root, dryRun, paths: plan };
}

function runCli() {
  const args = process.argv.slice(2);
  const unknownArgs = args.filter((arg) => arg !== "--dry-run");
  if (unknownArgs.length > 0) {
    throw new Error(`Unknown argument${unknownArgs.length === 1 ? "" : "s"}: ${unknownArgs.join(" ")}`);
  }

  const result = cleanWorkspace({ dryRun: args.includes("--dry-run") });
  console.log(`${result.dryRun ? "Dry run" : "Workspace cleanup"}: ${result.paths.length} path(s) ${result.dryRun ? "would be removed" : "removed"}.`);
  for (const targetPath of result.paths) console.log(`  ${path.relative(result.root, targetPath)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
