import "../../../scripts/golden-network-guard.mjs";
import { verifiedGoldenRoot, assertTestDataPath } from "../../../scripts/test-data-safety.mjs";

if (!verifiedGoldenRoot()) throw new Error("Missing golden allocation receipt.");
assertTestDataPath(process.env.SERENDIPITY_DATA_DIR!);
if (!process.env.DATABASE_URL?.startsWith("file:")) throw new Error("Golden tests require SQLite.");
assertTestDataPath(process.env.DATABASE_URL.slice(5));
