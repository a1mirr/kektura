// The dashboard's reference data (checkpoints and extra stamps) sits in Next's disk fetch cache for 24 h and would
// otherwise survive a deploy after regenerated seeds were applied.
import fs from "node:fs";
import path from "node:path";

const distDir = process.env.NEXT_DIST_DIR || ".next";
fs.rmSync(path.join(distDir, "cache", "fetch-cache"), { recursive: true, force: true });
