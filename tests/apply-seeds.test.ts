import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applySeeds, cli, Problem } from "../scripts/apply-seeds.mjs";
import { seedFiles } from "../scripts/lib/deploy.mjs";

describe("spec 0026: automatic seed application (AC-15)", () => {
  it("AC-15: seedFiles picks only changed seed files in official-then-extra order", () => {
    expect(seedFiles(["README.md", "supabase/seed_extra.sql", "supabase/seed.sql"])).toEqual([
      "supabase/seed.sql",
      "supabase/seed_extra.sql",
    ]);
    expect(seedFiles(["src/app/page.tsx"])).toEqual([]);
  });

  it("AC-15: applies changed seed files in order and logs each", () => {
    const calls: string[][] = [];
    const logs: string[] = [];
    const res = applySeeds({
      psql: (args: string[]) => {
        calls.push(args);
        return { status: 0, stdout: "", stderr: "" };
      },
      files: ["supabase/seed.sql", "supabase/seed_extra.sql"],
      log: (line: string) => logs.push(line),
    });
    expect(calls).toEqual([
      ["-f", "supabase/seed.sql"],
      ["-f", "supabase/seed_extra.sql"],
    ]);
    expect(res.applied).toEqual(["supabase/seed.sql", "supabase/seed_extra.sql"]);
    expect(logs).toEqual(["Applied supabase/seed.sql.", "Applied supabase/seed_extra.sql."]);
  });

  it("AC-15: dry-run lists seed files without calling psql", () => {
    const calls: string[][] = [];
    const logs: string[] = [];
    const res = applySeeds({
      psql: (args: string[]) => {
        calls.push(args);
        return { status: 0, stdout: "", stderr: "" };
      },
      files: ["supabase/seed.sql"],
      dryRun: true,
      log: (line: string) => logs.push(line),
    });
    expect(calls).toEqual([]);
    expect(res.applied).toEqual([]);
    expect(logs).toEqual(["Would apply supabase/seed.sql."]);
  });

  it("AC-15: refuses unknown seed paths and redacts secrets and DETAIL lines on error", () => {
    expect(() =>
      applySeeds({
        psql: () => ({ status: 0, stdout: "", stderr: "" }),
        files: ["supabase/migrations/0001_init.sql"],
      }),
    ).toThrow(Problem);

    const url = "postgres://postgres:supersecret@db.example.com:5432/postgres";
    let caught = "";
    try {
      applySeeds({
        psql: () => ({
          status: 1,
          stdout: "",
          stderr: `ERROR: bad row at ${url}\nDETAIL: Key (code)=(OKTPH_01) already exists.\nHINT: check`,
        }),
        files: ["supabase/seed.sql"],
        url,
      });
    } catch (e) {
      caught = (e as Error).message;
    }
    expect(caught).toContain("Seed supabase/seed.sql failed");
    expect(caught).not.toContain("supersecret");
    expect(caught).not.toContain("DETAIL:");
    expect(caught).toContain("HINT: check");
  });

  it("AC-15: cli parses comma-separated seed files, respects --dry-run, and writes GITHUB_STEP_SUMMARY", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "apply-seeds-"));
    const summary = path.join(dir, "summary.md");
    const calls: string[][] = [];
    const printed: string[] = [];
    try {
      cli({
        argv: ["--dry-run", "supabase/seed.sql,supabase/seed_extra.sql"],
        env: { SUPABASE_DB_URL: "postgres://u:p@h/db", GITHUB_STEP_SUMMARY: summary },
        psql: (args: string[]) => {
          calls.push(args);
          return { status: 0, stdout: "", stderr: "" };
        },
        print: (line: string) => printed.push(line),
      });
      expect(calls).toEqual([]);
      expect(printed).toEqual(["Would apply supabase/seed.sql.", "Would apply supabase/seed_extra.sql."]);
      expect(fs.readFileSync(summary, "utf8")).toContain("### Seeds (dry run)\n- Would apply supabase/seed.sql.\n- Would apply supabase/seed_extra.sql.\n");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("AC-15: clear-fetch-cache.mjs removes <NEXT_DIST_DIR>/cache/fetch-cache without touching sibling caches", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-cache-"));
    const fetchCache = path.join(dir, "cache", "fetch-cache");
    const siblingCache = path.join(dir, "cache", "webpack");
    fs.mkdirSync(fetchCache, { recursive: true });
    fs.mkdirSync(siblingCache, { recursive: true });
    fs.writeFileSync(path.join(fetchCache, "entry"), "old");
    fs.writeFileSync(path.join(siblingCache, "keep"), "ok");
    try {
      const res = spawnSync(process.execPath, ["scripts/clear-fetch-cache.mjs"], {
        env: { ...process.env, NEXT_DIST_DIR: dir },
        encoding: "utf8",
      });
      expect(res.status, res.stderr).toBe(0);
      expect(fs.existsSync(fetchCache)).toBe(false);
      expect(fs.existsSync(path.join(siblingCache, "keep"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
