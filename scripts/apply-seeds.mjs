import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { dropDetails, redact, SEED_FILES } from "./lib/deploy.mjs";

export class Problem extends Error {}

export function createPsql(url, spawn = spawnSync) {
  return (args) => {
    const result = spawn("psql", ["--no-psqlrc", "--quiet", "--tuples-only", "--no-align", "-v", "ON_ERROR_STOP=1", ...args, url], {
      encoding: "utf8",
    });
    return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: `${result.stderr ?? ""}${result.error ? String(result.error.message) : ""}` };
  };
}

/**
 * @typedef {{ status: number, stdout: string, stderr: string }} PsqlResult
 * @param {{ psql: (args: string[]) => PsqlResult, files: string[], dryRun?: boolean, url?: string, log?: (line: string) => void }} options
 */
export function applySeeds({ psql, files, dryRun = false, url = "", log = () => {} }) {
  const allowed = new Set(SEED_FILES);
  const selected = [];
  for (const file of files) {
    if (!allowed.has(file)) throw new Problem(`Unknown seed file ${JSON.stringify(file)}.`);
    if (!selected.includes(file)) selected.push(file);
  }
  if (selected.length === 0) {
    log("No seed file changed.");
    return { applied: [], selected };
  }
  if (dryRun) {
    for (const file of selected) log(`Would apply ${file}.`);
    return { applied: [], selected };
  }
  const applied = [];
  for (const file of selected) {
    const result = psql(["-f", file]);
    if (result.status !== 0) {
      throw new Problem(`Seed ${file} failed and was rolled back.\n${redact(dropDetails(result.stderr.trim() || result.stdout.trim()), url)}`);
    }
    applied.push(file);
    log(`Applied ${file}.`);
  }
  return { applied, selected };
}

function parseArgs(argv) {
  const options = { dryRun: false, files: [] };
  for (const arg of argv) {
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg.startsWith("-")) throw new Problem(`Unknown argument ${JSON.stringify(arg)}.`);
    else options.files.push(...arg.split(",").map((s) => s.trim()).filter(Boolean));
  }
  return options;
}

export function cli({ argv, env, psql, print = console.log }) {
  const url = env.SUPABASE_DB_URL?.trim();
  if (!url) throw new Problem("SUPABASE_DB_URL is not set.");
  const options = parseArgs(argv);
  const summary = env.GITHUB_STEP_SUMMARY;
  const lines = [];
  const log = (line) => {
    print(line);
    lines.push(line);
  };
  const result = applySeeds({ psql: psql ?? createPsql(url), files: options.files, dryRun: options.dryRun, url, log });
  if (summary) {
    const heading = options.dryRun ? "Seeds (dry run)" : "Seeds";
    fs.appendFileSync(summary, `### ${heading}\n${lines.map((line) => `- ${line}`).join("\n")}\n`);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    cli({ argv: process.argv.slice(2), env: process.env });
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
