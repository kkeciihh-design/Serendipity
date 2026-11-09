import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import { assertTestDataPath, verifiedGoldenRoot } from "./test-data-safety.mjs";

const root = verifiedGoldenRoot();
if (root) {
  function check(value, unlink = false) {
    if (typeof value === "number") return;
    const target = path.resolve(value instanceof URL ? fileURLToPath(value) : String(value));
    if (target === root) return;
    // Removing a link itself is allowed, but following a linked parent is not.
    if (unlink) {
      const relative = path.relative(root, target);
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("Golden filesystem write escaped its temporary root.");
      if (path.dirname(target) !== root) assertTestDataPath(path.dirname(target));
    } else assertTestDataPath(target);
  }
  const onePath = ["writeFile", "appendFile", "mkdir", "mkdtemp", "truncate", "chmod", "chown", "utimes"];
  const removePath = ["unlink", "rm", "rmdir"];
  for (const [module, suffixes] of [[fs, ["", "Sync"]], [fsp, [""]]]) {
    for (const name of [...onePath, ...removePath]) for (const suffix of suffixes) {
      const key = `${name}${suffix}`;
      const original = module[key];
      if (!original) continue;
      module[key] = function (target, ...args) { check(target, removePath.includes(name)); return original.call(this, target, ...args); };
    }
    for (const name of ["rename", "copyFile", "cp", "link", "symlink"]) for (const suffix of suffixes) {
      const key = `${name}${suffix}`;
      const original = module[key];
      if (!original) continue;
      module[key] = function (source, destination, ...args) {
        check(destination);
        if (name === "rename") check(source, true);
        return original.call(this, source, destination, ...args);
      };
    }
    for (const suffix of suffixes) {
      const key = `open${suffix}`;
      const original = module[key];
      if (!original) continue;
      module[key] = function (target, flags, ...args) {
        if (typeof flags === "string" ? /[wa+]/.test(flags) : (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0) check(target);
        return original.call(this, target, flags, ...args);
      };
    }
  }
  const createWriteStream = fs.createWriteStream;
  fs.createWriteStream = function (target, ...args) { check(target); return createWriteStream.call(this, target, ...args); };
  syncBuiltinESMExports();
}
