import fs from "node:fs";
import path from "node:path";
import os from "node:os";

function assertUnlinkedPath(resolved) {
  const parsed = path.parse(resolved);
  let current = parsed.root;
  for (const part of resolved.slice(parsed.root.length).split(path.sep)) {
    current = path.join(current, part);
    let entry;
    try { entry = fs.lstatSync(current); } catch (error) {
      if (error.code === "ENOENT") break;
      throw error;
    }
    if (entry.isSymbolicLink() || (entry.isFile() && entry.nlink > 1) || path.relative(current, fs.realpathSync(current)) !== "") {
      throw new Error("Refusing linked test-data paths.");
    }
  }
}

// The runner allocates this directory and gives its children a random receipt.
// An arbitrary inherited DATABASE_URL or similarly named directory is not enough.
export function verifiedGoldenRoot(env = process.env) {
  if (!env.SERENDIPITY_GOLDEN_ROOT) return null;
  const root = path.resolve(env.SERENDIPITY_GOLDEN_ROOT);
  const base = path.resolve(env.SERENDIPITY_GOLDEN_TEMP_BASE ?? os.tmpdir());
  if (path.dirname(root) !== base || !/^serendipity-golden-[a-zA-Z0-9-]+$/.test(path.basename(root))) {
    throw new Error("Golden root must be a runner-allocated temporary directory.");
  }
  assertUnlinkedPath(root);
  const receiptPath = path.join(root, ".golden-root.json");
  assertUnlinkedPath(receiptPath);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  if (!env.SERENDIPITY_GOLDEN_TOKEN || receipt.token !== env.SERENDIPITY_GOLDEN_TOKEN || receipt.root !== root) {
    throw new Error("Golden root allocation receipt does not match.");
  }
  return root;
}

export function isolatedTestRoot(projectRoot = process.cwd()) {
  return verifiedGoldenRoot() ?? path.resolve(projectRoot, "test-data");
}

// Check every existing component, including test-data and its ancestors, before
// creating or removing files. A lexical prefix alone does not exclude junctions.
export function assertTestDataPath(target, projectRoot = process.cwd()) {
  const goldenRoot = verifiedGoldenRoot();
  const allowedRoot = goldenRoot && path.resolve(projectRoot) === path.resolve(process.cwd())
    ? goldenRoot : path.resolve(projectRoot, "test-data");
  const resolved = path.resolve(target);
  const relative = path.relative(allowedRoot, resolved);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Refusing to access data outside the verified test-data subdirectory.");
  }
  assertUnlinkedPath(resolved);
  return resolved;
}

export function assertTestDataTree(target, projectRoot = process.cwd()) {
  const resolved = assertTestDataPath(target, projectRoot);
  if (!fs.existsSync(resolved)) return resolved;
  if (fs.lstatSync(resolved).isDirectory()) {
    for (const entry of fs.readdirSync(resolved)) {
      assertTestDataTree(path.join(resolved, entry), projectRoot);
    }
  }
  return resolved;
}
