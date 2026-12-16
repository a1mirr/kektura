import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allowedTools,
  bodyProblems,
  bootTime,
  branchFor,
  checksState,
  claudeArgs,
  DENIED_TOOLS,
  fill,
  holdMessage,
  launcher,
  migrationVerdict,
  openQuestions,
  planQueue,
  requiredChecks,
  sameBoot,
  schedulerXml,
  schtasksCreate,
  schtasksDelete,
  sessionEnv,
  sessionOutcome,
  sessionScript,
  statusLines,
  verdict,
  withReviewedCommit,
} from "../scripts/lib/orchestrator.mjs";
import { DryRun, realOps, stateStore, takeLock } from "../scripts/orchestrator.mjs";

vi.setConfig({ testTimeout: 30_000 });

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

const issue = (number: number, createdAt: string, labels: string[], body = "## Goal\n\nx\n") => ({ number, title: `Task ${number}`, createdAt, labels: labels.map((name) => ({ name })), body });

describe("spec 0040: the queue", () => {
  it("AC-1: takes open issues labelled task and auto, oldest first", () => {
    const queue = planQueue([issue(9, "2026-12-03T00:00:00Z", ["task", "auto"]), issue(12, "2026-12-01T00:00:00Z", ["auto", "task"]), issue(3, "2026-12-02T00:00:00Z", ["task"])]);
    expect(queue.map((item) => item.number)).toEqual([12, 3, 9]);
    expect(queue.filter((item) => !item.why).map((item) => item.number)).toEqual([12, 9]);
    expect(queue.find((item) => item.number === 3)?.why).toMatch(/not labelled both task and auto/);
  });

  it("AC-1: does not start an issue labelled in progress, and says why", () => {
    const [item] = planQueue([issue(5, "2026-12-01T00:00:00Z", ["task", "auto", "in progress"])]);
    expect(item.why).toMatch(/in progress.*someone is already on it/);
  });

  it("AC-1: does not start an issue whose Open questions section has content, and quotes it", () => {
    const body = "## Goal\n\nx\n\n## Open questions\n\n- Which colour?\n\n## Notes\n\ny\n";
    const [item] = planQueue([issue(5, "2026-12-01T00:00:00Z", ["task", "auto"], body)]);
    expect(item.why).toMatch(/Open questions are not settled: - Which colour\?/);
  });

  it("AC-1: an Open questions section with only the template's comment, or none at all, is settled", () => {
    expect(openQuestions("## Open questions\n\n<!-- Decisions still needed -->\n\n## Notes\n\nn")).toBe("");
    expect(openQuestions("## Goal\n\nx")).toBe("");
    expect(openQuestions("## Open questions\n\n### Colour\n\nRed or blue?\n")).toMatch(/Red or blue/);
    expect(openQuestions("## Open questions\r\n\r\nNone yet?\r\n# Next")).toBe("None yet?");
  });
});

describe("spec 0040: branches, boots and verdicts", () => {
  it("AC-2: a task's branch is tasks/<N>-<slug of its title>", () => {
    expect(branchFor(154, "Task orchestrator: carry auto tasks through the workflow")).toBe("tasks/154-task-orchestrator-carry-auto-tasks");
    expect(branchFor(7, "Árvíztűrő tükörfúrógép!")).toBe("tasks/7-arvizturo-tukorfurogep");
    expect(branchFor(8, "???")).toBe("tasks/8-task");
    expect(branchFor(9, "x".repeat(60))).toBe(`tasks/9-${"x".repeat(40)}`);
  });

  it("AC-13: the boot is the boot time rounded to the minute, the same within two minutes", () => {
    const now = Date.parse("2026-12-16T12:00:00Z");
    const boot = bootTime(now, 3600.4);
    expect(boot).toBe(Date.parse("2026-12-16T11:00:00Z"));
    expect(sameBoot(boot, bootTime(now + 5 * 60_000, 3600.4 + 5 * 60 + 0.7))).toBe(true);
    expect(sameBoot(boot, bootTime(now + 60 * 60_000, 120))).toBe(false);
    expect(sameBoot(boot, undefined)).toBe(false);
  });

  it("AC-5: reads the verdict from the last verdict line", () => {
    expect(verdict("Done.\n\nORCH-OK")).toEqual({ kind: "ok" });
    expect(verdict("text\n`ORCH-STOP: Which table owns this?`\n")).toEqual({ kind: "stop", reason: "Which table owns this?" });
    expect(verdict("report\nORCH-REVIEW: findings")).toEqual({ kind: "findings" });
    expect(verdict("report\n**ORCH-REVIEW: no findings**")).toEqual({ kind: "clean" });
    expect(verdict("I will end with ORCH-OK later")).toBeNull();
    expect(migrationVerdict("x\nORCH-MIGRATIONS: compatible\nORCH-REVIEW: findings")).toBe("compatible");
    expect(migrationVerdict("ORCH-MIGRATIONS: not compatible: drops a column in use")).toBe("not compatible");
    expect(migrationVerdict("no line")).toBeNull();
  });

  it("AC-5, AC-16: judges a session by its JSON result: verdict, error, missing verdict, denied tool calls", () => {
    const result = (fields: object) => JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "s", ...fields });
    expect(sessionOutcome(result({ result: "ok\nORCH-OK" }), "0\n", "build")).toMatchObject({ ok: true, verdict: { kind: "ok" } });
    expect(sessionOutcome(`noise\n${result({ result: "r\nORCH-REVIEW: no findings" })}`, "0", "review")).toMatchObject({ ok: true, verdict: { kind: "clean" } });
    expect(sessionOutcome(result({ result: "ORCH-OK" }), "0", "review")).toMatchObject({ ok: false, problem: expect.stringMatching(/without its verdict line/) });
    expect(sessionOutcome(result({ result: "all done" }), "0", "build")).toMatchObject({ ok: false, problem: expect.stringMatching(/without its verdict line/) });
    expect(sessionOutcome(result({ is_error: true, result: "Failed to authenticate" }), "1", "build")).toMatchObject({ ok: false, problem: expect.stringMatching(/session failed: Failed to authenticate/) });
    expect(sessionOutcome("", "1\r\n", "build")).toMatchObject({ ok: false, problem: expect.stringMatching(/exit code 1\) without a result/) });
    const denied = sessionOutcome(result({ result: "ORCH-OK", permission_denials: [{ tool_name: "Bash", tool_input: { command: "gh pr merge 5" } }] }), "0", "build");
    expect(denied).toMatchObject({ ok: false, denied: ["Bash gh pr merge 5"] });
  });
});

describe("spec 0040: the Claude sessions", () => {
  const builder = claudeArgs({ role: "build", number: 160, sessionId: "11111111-2222-4333-8444-555555555555", addDir: "/state/tasks/160", name: "orchestrator #160 build" });
  const reviewer = claudeArgs({ role: "review", number: 160, sessionId: "id", appendSystemPrompt: "End with\nORCH-REVIEW." });
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it("AC-3: print mode with JSON output and a session id chosen beforehand; a resume continues that id", () => {
    expect(builder.slice(0, 3)).toEqual(["-p", "--output-format", "json"]);
    expect(after(builder, "--session-id")).toBe("11111111-2222-4333-8444-555555555555");
    expect(builder).not.toContain("--resume");
    const resumed = claudeArgs({ role: "build", number: 160, sessionId: "abc", resume: true, name: "x" });
    expect(after(resumed, "--resume")).toBe("abc");
    expect(resumed).not.toContain("--session-id");
    expect(resumed).not.toContain("--name");
  });

  it("AC-4: no MCP servers, only the project's settings, acceptEdits, nothing that would prompt", () => {
    for (const args of [builder, reviewer]) {
      expect(args).toContain("--strict-mcp-config");
      expect(args).not.toContain("--mcp-config");
      expect(after(args, "--setting-sources")).toBe("project");
      expect(after(args, "--permission-mode")).toBe("acceptEdits");
      expect(after(args, "--permission-prompts")).toBe("none");
      expect(args.join(" ")).not.toMatch(/dangerously|bypassPermissions/);
    }
    const env = sessionEnv({ PATH: "/bin", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "c", SUPABASE_SERVICE_ROLE_KEY: "k", NEXT_PUBLIC_SUPABASE_URL: "u" });
    expect(env).toEqual({ PATH: "/bin", ENABLE_CLAUDEAI_MCP_SERVERS: "false", KEKTURA_ORCHESTRATOR_SESSION: "1" });
  });

  it("AC-4: the builder's allowlist has npm scripts, git and gh reads, and never a merge, --admin, a push or gh api", () => {
    const allowed = allowedTools("build", 160);
    expect(allowed).toEqual(expect.arrayContaining(["Edit", "Write", "Bash(npm run *)", "Bash(git *)", "Bash(gh issue view *)", "Bash(gh pr checks *)", "Bash(gh issue edit 160 *)"]));
    expect(allowed.filter((tool) => /gh (pr merge|api)|--admin|^Bash\(gh \*\)$|git push|gh pr (create|edit|ready)/.test(tool))).toEqual([]);
    expect(DENIED_TOOLS).toEqual(expect.arrayContaining(["Bash(gh pr merge*)", "Bash(*--admin*)", "Bash(git push*)", "Bash(gh api*)"]));
    expect(after(builder, "--allowedTools")).toBe(allowed[0]);
    expect(builder.slice(builder.indexOf("--disallowedTools") + 1, builder.indexOf("--disallowedTools") + 1 + DENIED_TOOLS.length)).toEqual(DENIED_TOOLS);
    expect(after(builder, "--add-dir")).toBe("/state/tasks/160");
  });

  it("AC-4: the reviewer is the fresh-reviewer agent with read-only commands, and the verdict format in its system prompt", () => {
    expect(after(reviewer, "--agent")).toBe("fresh-reviewer");
    const allowed = allowedTools("review", 160);
    expect(allowed).toEqual(expect.arrayContaining(["Read", "Bash(git diff*)", "Bash(gh issue view *)", "Bash(npm run check)"]));
    expect(allowed.filter((tool) => /^(Edit|Write|NotebookEdit)$|git \*|npm run \*|gh issue edit/.test(tool))).toEqual([]);
    expect(after(reviewer, "--append-system-prompt")).toBe("End with ORCH-REVIEW.");
    expect(reviewer).not.toContain("--add-dir");
  });

  it("AC-5: the prompts are files in the repository; the builder's and the fixer's ask for the verdict line, the reviewer's for its own", () => {
    for (const name of ["build", "fix"]) {
      const text = read(`scripts/orchestrator/${name}.md`);
      expect(text, name).toMatch(/^ORCH-OK$/m);
      expect(text, name).toMatch(/^ORCH-STOP: </m);
      expect(text, name).toMatch(/Do not push/);
    }
    expect(read("scripts/orchestrator/build.md")).toContain("gh issue view {{NUMBER}} --comments");
    expect(read("scripts/orchestrator/fix.md")).toContain("{{REPORT_FILE}}");
    expect(read("scripts/orchestrator/continue.md")).toMatch(/carry on from where you stopped/);
    const review = read("scripts/orchestrator/review.md");
    expect(review).toMatch(/ORCH-REVIEW: no findings/);
    expect(review).toMatch(/ORCH-MIGRATIONS: compatible/);
    expect(review, "it goes through a batch file argument").not.toMatch(/["%]/);
    expect(() => fill("#{{NUMBER}} {{MISSING}}", { NUMBER: 1 })).toThrow(/MISSING/);
    expect(fill("#{{NUMBER}} on {{BRANCH}}", { NUMBER: 3, BRANCH: "tasks/3-x" })).toBe("#3 on tasks/3-x");
  });

  it("AC-3: on Windows a batch file runs claude with its prompt on stdin and records the exit code; wscript starts it hidden", () => {
    const script = sessionScript("win32", { cwd: "C:\\r\\wt", claude: "claude", args: ["-p", "--allowedTools", "Bash(git *)", "Read"], prompt: "C:\\s\\p.md", out: "C:\\s\\o.json", err: "C:\\s\\e.log", exit: "C:\\s\\x.exit" });
    expect(script.split("\r\n")).toEqual([
      "@echo off",
      "cd /d C:\\r\\wt",
      'call claude -p --allowedTools "Bash(git *)" Read < C:\\s\\p.md > C:\\s\\o.json 2> C:\\s\\e.log',
      ">C:\\s\\x.exit echo %ERRORLEVEL%",
      "",
    ]);
    expect(() => sessionScript("win32", { cwd: "c", claude: "claude", args: ['say "hi"'], prompt: "p", out: "o", err: "e", exit: "x" })).toThrow(/batch file/);
    expect(() => sessionScript("win32", { cwd: "c", claude: "claude", args: ["%PATH%"], prompt: "p", out: "o", err: "e", exit: "x" })).toThrow(/batch file/);
    expect(launcher("win32", { vbs: "C:\\r\\scripts\\orchestrator\\hidden.vbs", script: "C:\\s\\run.cmd" })).toEqual({
      command: "wscript.exe",
      args: ["//B", "//Nologo", "C:\\r\\scripts\\orchestrator\\hidden.vbs", "cmd.exe", "/d", "/c", "C:\\s\\run.cmd"],
      image: "wscript.exe",
    });
    const vbs = read("scripts/orchestrator/hidden.vbs");
    expect(vbs).toMatch(/shell\.Run\(Trim\(line\), 0, True\)/);
    expect(vbs).toMatch(/WScript\.Quit/);
  });

  it("AC-3: the launcher really starts the session detached, and its output, error log and exit code land in the files", async () => {
    const dir = temp();
    const isWindows = process.platform === "win32";
    const fake = path.join(dir, isWindows ? "fake-claude.cmd" : "fake-claude.sh");
    const node = `"${process.execPath}"`;
    const program = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({type:'result',is_error:false,result:'prompt '+s.trim()+' args '+process.argv.slice(1).join('|')+'\\nORCH-OK'}));console.error('to stderr')})`;
    fs.writeFileSync(fake, isWindows ? `@echo off\r\n${node} -e "${program}" -- %*\r\n` : `#!/bin/sh\n${node} -e "${program}" -- "$@"\n`);
    if (!isWindows) fs.chmodSync(fake, 0o755);
    const files = { prompt: path.join(dir, "p.md"), out: path.join(dir, "o.json"), err: path.join(dir, "e.log"), exit: path.join(dir, "x.exit"), script: path.join(dir, isWindows ? "s.cmd" : "s.sh") };
    fs.writeFileSync(files.prompt, "hello & <world>\n");
    const args = ["-p", "--allowedTools", "Bash(npm run *)", "Read", "--name", "orchestrator #1 build"];
    fs.writeFileSync(files.script, sessionScript(process.platform, { cwd: dir, claude: fake, args, ...files }));
    const start = launcher(process.platform, { vbs: path.join(root, "scripts", "orchestrator", "hidden.vbs"), script: files.script });
    const child = spawn(start.command, start.args, { cwd: dir, detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    expect(child.pid).toBeGreaterThan(0);
    const exitCode = () => (fs.existsSync(files.exit) ? fs.readFileSync(files.exit, "utf8").trim() : "");
    for (let i = 0; i < 100 && !exitCode(); i++) await new Promise((resolve) => setTimeout(resolve, 200));
    expect(exitCode()).toBe("0");
    const outcome = sessionOutcome(fs.readFileSync(files.out, "utf8"), "0", "build");
    expect(outcome).toMatchObject({ ok: true, verdict: { kind: "ok" } });
    expect(outcome.text).toContain("prompt hello & <world> args -p|--allowedTools|Bash(npm run *)|Read|--name|orchestrator #1 build");
    expect(fs.readFileSync(files.err, "utf8")).toMatch(/to stderr/);
    const running = () => {
      try {
        process.kill(child.pid!, 0);
        return true;
      } catch {
        return false;
      }
    };
    // Windows refuses to delete a folder that a running process has as its working directory.
    for (let i = 0; i < 50 && running(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  });
});

describe("spec 0040: CI and the pull request description", () => {
  const required: string[] = requiredChecks(JSON.parse(read(".github/rulesets/protect-main.json")));
  const pass = (name: string) => ({ name, bucket: "pass" });

  it("AC-9: the required checks are the ruleset's", () => {
    expect(required).toEqual(expect.arrayContaining(["Typecheck, lint, unit tests", "End-to-end tests", "Review recorded"]));
  });

  it("AC-7: waits while a required check is missing or running, passes a skipped one, names the failed ones", () => {
    expect(checksState([], required).state).toBe("pending");
    expect(checksState(required.slice(1).map(pass), required)).toEqual({ state: "pending", names: [required[0]] });
    expect(checksState([...required.map(pass), { name: "End-to-end tests", bucket: "pending" }], required).state).toBe("pending");
    expect(checksState(required.map((name) => (name === "End-to-end tests" ? { name, bucket: "skipping" } : pass(name))), required)).toEqual({ state: "pass", names: [] });
    const failed = checksState(required.map((name) => (name === "Review recorded" ? { name, bucket: "fail" } : pass(name))), required);
    expect(failed).toEqual({ state: "fail", names: ["Review recorded"] });
  });

  it("AC-6: puts the reviewed commit on the Reviewed commit line, and says the review is ahead before one", () => {
    const template = read(".github/pull_request_template.md");
    const before = withReviewedCommit(template, null);
    expect(before).toMatch(/^Reviewed commit: `<short sha>` \(the fresh-context review is still ahead\)$/m);
    const after = withReviewedCommit(before, "abcdef0123456789abcdef0123456789abcdef01");
    expect(after).toMatch(/^Reviewed commit: `abcdef0`$/m);
    expect(after.match(/^Reviewed commit:/gm)).toHaveLength(1);
    expect(withReviewedCommit("Closes #3\n", "1234567")).toMatch(/## Review findings\n\nReviewed commit: `1234567`\n$/);
  });

  it("AC-2: a description needs Closes #N and a filled Spec changes section", () => {
    const template = read(".github/pull_request_template.md");
    expect(bodyProblems(template, 160)).toEqual(['no "Closes #160" line', 'an empty "Spec changes" section']);
    const filled = template.replace(/^Closes #$/m, "Closes #160").replace("## Spec changes\n", "## Spec changes\n\nSpec 0040: new.\n");
    expect(bodyProblems(filled, 160)).toEqual([]);
    expect(bodyProblems(filled, 16)).toEqual(['no "Closes #16" line']);
  });

  it("AC-16: the hold comment names the step, the reason and resume, without a local path", () => {
    const text = holdMessage({ number: 160, step: "review", reason: "the review-round limit is reached", logs: ".claude/orchestrator/logs" });
    expect(text).toMatch(/#160 on hold at the step "review"/);
    expect(text).toContain("> the review-round limit is reached");
    expect(text).toContain("node scripts/orchestrator.mjs resume 160");
    expect(text).not.toMatch(/[A-Z]:\\|\/Users\/|\/home\//);
  });
});

describe("spec 0040: the scheduled task", () => {
  const options = {
    userId: "PC\\owner",
    wscript: "C:\\Windows\\System32\\wscript.exe",
    vbs: "C:\\Personal\\kektura\\scripts\\orchestrator\\hidden.vbs",
    node: "C:\\Program Files\\nodejs\\node.exe",
    script: "C:\\Personal\\kektura\\scripts\\orchestrator.mjs",
    workingDirectory: "C:\\Personal\\kektura",
    start: "2026-12-16T12:00:00",
  };
  const xml = schedulerXml(options);

  it("AC-20: runs a tick at logon and every 10 minutes, one at a time, also after a missed start", () => {
    expect(xml).toMatch(/<LogonTrigger><Enabled>true<\/Enabled><UserId>PC\\owner<\/UserId><Repetition><Interval>PT10M<\/Interval>/);
    expect(xml).toMatch(/<TimeTrigger><Enabled>true<\/Enabled><StartBoundary>2026-12-16T12:00:00<\/StartBoundary><Repetition><Interval>PT10M<\/Interval>/);
    expect(xml).not.toMatch(/<Duration>/);
    expect(xml).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
    expect(xml).toContain("<StartWhenAvailable>true</StartWhenAvailable>");
    expect(xml).toContain("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>");
    expect(xml).toContain("<LogonType>InteractiveToken</LogonType>");
  });

  it("AC-20: starts node through wscript and the hidden launcher, so no console window shows and nothing takes the focus", () => {
    expect(xml).toContain("<Command>C:\\Windows\\System32\\wscript.exe</Command>");
    expect(xml).toContain('<Arguments>//B //Nologo C:\\Personal\\kektura\\scripts\\orchestrator\\hidden.vbs &quot;C:\\Program Files\\nodejs\\node.exe&quot; C:\\Personal\\kektura\\scripts\\orchestrator.mjs tick</Arguments>');
    expect(xml).toContain("<WorkingDirectory>C:\\Personal\\kektura</WorkingDirectory>");
    expect(xml).not.toMatch(/powershell|cmd\.exe/i);
    expect(schtasksCreate("C:\\s\\task.xml")).toEqual(["/Create", "/TN", "Kektura orchestrator", "/XML", "C:\\s\\task.xml", "/F"]);
    expect(schtasksDelete()).toEqual(["/Delete", "/TN", "Kektura orchestrator", "/F"]);
  });
});

describe("spec 0040: state on disk", () => {
  it("AC-11: state.json is replaced through a temporary file, the journal only grows, and the folder ignores itself", () => {
    const dir = path.join(temp(), ".claude", "orchestrator");
    const store = stateStore(dir);
    expect(store.read()).toEqual({ version: 1, paused: false, task: null, history: [] });
    store.write({ version: 1, paused: true, task: null, history: [] });
    store.write({ version: 1, paused: false, task: null, history: [{ number: 1 }] });
    expect(store.read().history).toEqual([{ number: 1 }]);
    expect(fs.readdirSync(dir).sort()).toEqual([".gitignore", "state.json"]);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("*\n");
    store.journal({ event: "a" });
    store.journal({ event: "b" });
    expect(fs.readFileSync(path.join(dir, "progress.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line).event)).toEqual(["a", "b"]);
  });

  it("AC-11: a state.json that is not JSON stops the tick instead of starting over", () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "state.json"), '{"task": {"step": "mer');
    expect(() => stateStore(dir).read()).toThrow(/not valid JSON: fix or remove it by hand/);
  });

  it("AC-11: .claude/orchestrator/ is ignored by git", () => {
    expect(read(".gitignore")).toMatch(/^\/\.claude\/orchestrator\/$/m);
  });

  it("AC-12: a second tick gets no lock while the holder lives; a dead holder or one from another boot is taken over", () => {
    const dir = temp();
    const living = new Set([111]);
    const alive = (pid: number, boot: number) => boot === 1 && living.has(pid);
    const first = takeLock(dir, { pid: 111, boot: 1, now: Date.now(), alive });
    expect(first).not.toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "lock"), "utf8"))).toMatchObject({ pid: 111, boot: 1 });
    expect(takeLock(dir, { pid: 222, boot: 1, now: Date.now(), alive })).toBeNull();
    living.delete(111);
    const second = takeLock(dir, { pid: 222, boot: 1, now: Date.now(), alive });
    expect(second).not.toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "lock"), "utf8")).pid).toBe(222);
    living.add(222);
    expect(takeLock(dir, { pid: 333, boot: 2, now: Date.now(), alive: (pid: number, boot: number) => boot === 2 && living.has(pid) })).not.toBeNull();
    second?.release();
    first?.release();
  });

  it("AC-12: an unreadable lock is left alone for a minute (its tick may be writing it), then taken over", () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "lock"), "");
    const alive = () => true;
    expect(takeLock(dir, { pid: 1, boot: 1, now: Date.now(), alive })).toBeNull();
    expect(takeLock(dir, { pid: 1, boot: 1, now: Date.now() + 120_000, alive })).not.toBeNull();
  });
});

describe("spec 0040: status", () => {
  it("AC-18: shows the queue with its reasons, the step, attempts, last verdict, the session and where the logs are", () => {
    const lines = statusLines({
      state: {
        paused: false,
        history: [{ number: 150, pr: 151, at: "2026-12-15T10:00:00.000Z" }],
        task: {
          number: 160,
          title: "Task 160",
          step: "review",
          status: "waiting",
          waiting: "the review session s1 is running",
          attempts: 1,
          lastError: "npm run check failed",
          reviews: 2,
          lastVerdict: "review: ORCH-REVIEW: findings",
          pr: 170,
          session: { sessionId: "s1", role: "review", pid: 99, startedAt: Date.parse("2026-12-16T10:00:00Z"), resumes: 1, files: { out: "/st/logs/160-review-3.json", err: "/st/logs/160-review-3.log" } },
          hold: null,
        },
      },
      queue: [
        { number: 160, title: "Task 160", why: 'labelled "in progress": someone is already on it' },
        { number: 162, title: "Task 162", why: "" },
        { number: 161, title: "Task 161", why: "its Open questions are not settled: which?" },
      ],
      stateDir: "/st",
      scheduler: true,
    }).join("\n");
    expect(lines).toMatch(/Orchestrator: active; scheduled task: installed/);
    expect(lines).toMatch(/State and logs: \/st \(state\.json, progress\.ndjson, logs\/\)/);
    expect(lines).toMatch(/Step: review \(review 2 of 3\), waiting: the review session s1 is running/);
    expect(lines).toMatch(/Attempts: 1 of 3; last failure: npm run check failed/);
    expect(lines).toMatch(/Last verdict: review: ORCH-REVIEW: findings/);
    expect(lines).toMatch(/Pull request: #170/);
    expect(lines).toMatch(/Session: s1 \(review, pid 99, started 2026-12-16 10:00 UTC, resumed 1x\)/);
    expect(lines).toMatch(/Session log: \/st\/logs\/160-review-3\.json/);
    expect(lines).toMatch(/#160 Task 160: current/);
    expect(lines).toMatch(/#162 Task 162: ready/);
    expect(lines).toMatch(/#161 Task 161: not started, its Open questions are not settled: which\?/);
    expect(lines).toMatch(/Finished: #150 through pull request #151/);
  });

  it("AC-18: says when it is paused and when a task is on hold", () => {
    const lines = statusLines({
      state: { paused: true, history: [], task: { number: 7, title: "T", step: "ci", status: "hold", attempts: 3, reviews: 1, hold: { at: "2026-12-16T10:00:00Z", reason: "CI failed 3 times" } } },
      queue: [],
      stateDir: "/st",
    }).join("\n");
    expect(lines).toMatch(/Orchestrator: paused/);
    expect(lines).toMatch(/ON HOLD since 2026-12-16T10:00:00Z: CI failed 3 times \(resume 7 continues it\)/);
    expect(lines).toMatch(/Queue .*:\n {2}empty/);
  });
});

describe("spec 0040: dry runs and the command line", () => {
  it("AC-19: in a dry run every change through git or gh is only printed", () => {
    const said: string[] = [];
    const ops = realOps({ primary: temp(), scriptRoot: root, dryRun: true, say: (line: string) => said.push(line) });
    const changes: [string, () => unknown][] = [
      ["label", () => ops.addLabel(1, "in progress")],
      ["take", () => ops.removeLabel(1, "in progress")],
      ["comment", () => ops.comment(1, "x")],
      ["add the worktree", () => ops.addWorktree("/w", "tasks/1-x", "origin/main")],
      ["run npm run check", () => ops.npmCheck("/w", "/l")],
      ["push", () => ops.push("/w", "tasks/1-x")],
      ["open a draft pull request", () => ops.createPr({ branch: "tasks/1-x", title: "t", bodyFile: "/b" })],
      ["update the description", () => ops.editPrBody(2, "/b")],
      ["mark #2 ready", () => ops.ready(2)],
      ["merge #2 at", () => ops.merge(2, "a".repeat(40))],
      ["merge origin/main", () => ops.mergeMain("/w")],
      ["abort the merge", () => ops.abortMerge("/w")],
      ["retarget", () => ops.retarget(3)],
      ["delete origin/", () => ops.deleteRemoteBranch("tasks/1-x")],
      ["detach", () => ops.detach("/w")],
      ["delete the local branch", () => ops.deleteBranch("/w", "tasks/1-x")],
      ["run npm run tidy", () => ops.tidy()],
      ["start claude", () => ops.launch({ cwd: "/w", args: [], prompt: "", files: {} })],
      ["stop the process", () => ops.kill(1)],
    ];
    for (const [what, change] of changes) {
      expect(change, what).toThrow(DryRun);
      expect(said.at(-1), what).toMatch(new RegExp(`^Would ${what}`));
    }
  });

  it("AC-21: a session the orchestrator started cannot run it; an unknown command prints the usage", () => {
    const run = (args: string[], env: Record<string, string> = {}) =>
      spawnSync(process.execPath, [path.join(root, "scripts", "orchestrator.mjs"), ...args], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
    const inSession = run(["tick"], { KEKTURA_ORCHESTRATOR_SESSION: "1" });
    expect(inSession.status).toBe(1);
    expect(inSession.stderr).toMatch(/A session started by the orchestrator cannot drive it/);
    const unknown = run(["tick", "--force"]);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/^Usage: node scripts\/orchestrator\.mjs tick \[--dry-run\] \| status \| pause \| resume/);
  });
});
