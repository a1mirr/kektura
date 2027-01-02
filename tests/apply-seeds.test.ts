import { describe, expect, it } from "vitest";
import { applySeeds, Problem } from "../scripts/apply-seeds.mjs";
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
});
