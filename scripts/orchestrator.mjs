import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { checkReviewRecorded, inspectCommit, reviewedSha } from "./check-review-recorded.mjs";
import { notify } from "./notify-telegram.mjs";
import {
  appendNote,
  bodyProblems,
  bootTime,
  branchFor,
  changedRemotes,
  checksState,
  claudeArgs,
  CLAUDE_STEPS,
  dependencyChanges,
  dropMessage,
  fill,
  foreignAuthors,
  holdMessage,
  IN_PROGRESS,
  issueFile,
  labelNames,
  launchedPid,
  launcher,
  markRequirements,
  MAX_ATTEMPTS,
  MAX_REVIEWS,
  migrationVerdict,
  oneLine,
  planQueue,
  requiredChecks,
  sameBoot,
  schedulerXml,
  schtasksCreate,
  schtasksDelete,
  SCHEDULER_TASK,
  seedChanges,
  sensitiveChanges,
  SESSION_LIMIT_MS,
  SESSION_MARKER,
  sessionOutcome,
  sessionScript,
  sessionVariables,
  slug,
  statusLines,
  withReviewedCommit,
  withSessionVariables,
} from "./lib/orchestrator.mjs";

export class DryRun extends Error {}
export class Paused extends Error {}
export class Hold extends Error {
  constructor(reason, { detail = null, approve = null, head = null, alert = false } = {}) {
    super(reason);
    Object.assign(this, { detail, approve, head, alert });
  }
}

export const MUTATING_OPS = [
  "addLabel",
  "removeLabel",
  "comment",
  "editIssueBody",
  "addWorktree",
  "linkNodeModules",
  "npmCheck",
  "push",
  "createPr",
  "editPrBody",
  "ready",
  "merge",
  "rerunFailed",
  "mergeMain",
  "abortMerge",
  "retarget",
  "deleteRemoteBranch",
  "detach",
  "deleteBranch",
  "tidy",
  "launch",
  "kill",
];

const emptyState = () => ({ version: 1, task: null, history: [] });

const pauseFile = (stateDir) => path.join(stateDir, "paused");
export const isPaused = (stateDir) => fs.existsSync(pauseFile(stateDir));

export function pause(stateDir, now = Date.now()) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(pauseFile(stateDir), `${new Date(now).toISOString()}\n`);
}

export function unpause(stateDir) {
  if (!isPaused(stateDir)) throw new Error("Not paused.");
  fs.rmSync(pauseFile(stateDir), { force: true });
}

export function stateStore(dir) {
  const file = path.join(dir, "state.json");
  const ensure = () => {
    fs.mkdirSync(dir, { recursive: true });
    // Ignored even in a checkout whose .gitignore predates this folder.
    const ignore = path.join(dir, ".gitignore");
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
  };
  return {
    dir,
    read() {
      let text;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return emptyState();
        throw error;
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${file} is not valid JSON: fix or remove it by hand; starting over could repeat a push or a merge`);
      }
    },
    write(state) {
      ensure();
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
      for (let i = 0; ; i++) {
        try {
          fs.renameSync(tmp, file);
          return;
        } catch (error) {
          // An indexer or a virus scanner can hold state.json open for a moment on Windows.
          if (i >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
          spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 200)"]);
        }
      }
    },
    journal(entry) {
      ensure();
      fs.appendFileSync(path.join(dir, "progress.ndjson"), `${JSON.stringify(entry)}\n`);
    },
  };
}

const readOr = (file, fallback = null) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
};

export function takeLock(dir, { pid, boot, now, alive }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "lock");
  for (let i = 0; i < 3; i++) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeSync(fd, JSON.stringify({ pid, boot, at: new Date(now).toISOString() }));
      fs.closeSync(fd);
      return { release: () => fs.rmSync(file, { force: true }) };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const text = readOr(file);
    if (text === null) continue;
    let held = null;
    try {
      held = JSON.parse(text);
    } catch {
      // its holder has opened it but not written it yet, or it is damaged
    }
    const written = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (held ? alive(held.pid, held.boot) : now - written < 60_000) return null;
    if (readOr(file) === text) fs.rmSync(file, { force: true });
  }
  return null;
}

const rel = (ctx, file) => path.relative(ctx.primary, file).replace(/\\/g, "/");
const short = (sha) => String(sha ?? "").slice(0, 7);
const taskDir = (task) => path.dirname(task.files.body);

function writeFile(ctx, file, text) {
  if (ctx.dryRun) {
    ctx.say(`Would write ${rel(ctx, file)}.`);
    throw new DryRun();
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function guarded(ops, paused) {
  return Object.fromEntries(
    Object.entries(ops).map(([name, fn]) => [
      name,
      MUTATING_OPS.includes(name)
        ? (...args) => {
            if (paused()) throw new Paused(name);
            return fn(...args);
          }
        : fn,
    ]),
  );
}

function newTask(item, ctx) {
  const dir = path.join(ctx.stateDir, "tasks", String(item.number));
  return {
    number: item.number,
    title: item.title,
    branch: branchFor(item.number, item.title),
    worktree: path.join(ctx.primary, ".claude", "worktrees", `${item.number}-${slug(item.title)}`),
    files: {
      body: path.join(dir, "pr-body.md"),
      title: path.join(dir, "pr-title.txt"),
      issue: path.join(dir, "issue.md"),
      requirements: path.join(dir, "requirements.txt"),
      issueBody: path.join(dir, "issue-body.md"),
      reviewIssue: path.join(dir, "review-input", "issue.md"),
      reviewPr: path.join(dir, "review-input", "pull-request.md"),
    },
    step: "start",
    status: "ready",
    attempts: 0,
    reviews: 0,
    reviewed: null,
    migrations: null,
    updating: null,
    approved: {},
    pr: null,
    session: null,
    lastSession: null,
    hold: null,
    lastVerdict: null,
    lastError: null,
    waiting: null,
    startedAt: new Date(ctx.now()).toISOString(),
  };
}

function guardIssue(task, ctx, after = "") {
  const issue = ctx.ops.issueThread(task.number);
  if (issue.state !== "OPEN") throw new Hold(`#${task.number} was closed${after}`);
  const labels = labelNames(issue.labels);
  const missing = ["task", "auto"].filter((label) => !labels.includes(label));
  if (missing.length) throw new Hold(`#${task.number} is no longer labelled ${missing.join(" and ")}${after}`);
  return issue;
}

function guardThread(task, ctx, after = "") {
  const issue = guardIssue(task, ctx, after);
  const owner = ctx.owner();
  const onIssue = foreignAuthors(issue, owner);
  const onPr = task.pr ? foreignAuthors(ctx.ops.prThread(task.pr), owner) : [];
  if (onIssue.length || onPr.length) {
    const where = [onIssue.length ? `#${task.number} (${onIssue.join(", ")})` : "", onPr.length ? `pull request #${task.pr} (${onPr.join(", ")})` : ""].filter(Boolean);
    throw new Hold(`someone other than the repository owner wrote on ${where.join(" and ")}${after}; a session reads only the owner's text, since anyone can write on a public repository. Delete or move that text, then resume`);
  }
  return issue;
}

function checkRemotes(ctx, before, what) {
  const changed = changedRemotes(before, ctx.ops.remoteHeads());
  if (!changed.length) return;
  throw new Hold(`the remote ${changed.join(", ")} changed while ${what} ran; only a deploy may change it. Find out what happened before anything else`, {
    alert: true,
    detail: `before: ${JSON.stringify(before)}`,
  });
}

function launchSession(task, ctx, { role, prompt, resume, appendSystemPrompt = null }) {
  const previous = task.session;
  const sessionId = resume ? previous.sessionId : ctx.uuid();
  const resumes = resume ? previous.resumes + 1 : 0;
  const base = path.join(ctx.stateDir, "logs", `${task.number}-${task.step}-${sessionId}${resume ? `-resume${resumes}` : ""}`);
  const files = { prompt: `${base}.prompt.md`, out: `${base}.json`, err: `${base}.log`, exit: `${base}.exit`, script: `${base}.${ctx.platform === "win32" ? "cmd" : "sh"}` };
  const input = role === "review" ? path.dirname(task.files.reviewIssue) : taskDir(task);
  const args = claudeArgs({ role, sessionId, resume, addDir: input, appendSystemPrompt, name: `orchestrator #${task.number} ${task.step}` });
  const head = resume ? previous.head : ctx.ops.head(task.worktree);
  const thread = guardThread(task, ctx);
  if (ctx.dryRun) {
    ctx.say(`Would start a ${role} session in ${task.worktree}: claude ${args.join(" ")}`);
    throw new DryRun();
  }
  fs.mkdirSync(input, { recursive: true });
  const issueText = issueFile(thread, ctx.owner());
  if (role === "review") {
    fs.writeFileSync(task.files.reviewIssue, issueText);
    fs.writeFileSync(task.files.reviewPr, readOr(task.files.body, ""));
  } else fs.writeFileSync(task.files.issue, issueText);
  task.session = { role, sessionId, resumes, startedAt: ctx.now(), boot: ctx.boot, pid: null, head, files, remotes: ctx.ops.remoteHeads() };
  ctx.save();
  try {
    task.session.pid = ctx.ops.launch({ cwd: task.worktree, args, prompt, files });
  } catch (error) {
    task.session = resume ? previous : null;
    throw error;
  }
  ctx.journal({ task: task.number, step: task.step, event: resume ? "session-resumed" : "session-started", sessionId, pid: task.session.pid, log: rel(ctx, files.out) });
  return { wait: `the ${role} session ${sessionId} was ${resume ? "resumed" : "started"}` };
}

async function claudeStep(task, ctx, { role, prompt, appendSystemPrompt = null, onLaunch = () => {}, onDone }) {
  const session = task.session;
  if (!session) {
    if (role !== "review") task.lastSession = task.step;
    const launched = launchSession(task, ctx, { role, prompt: prompt(), resume: false, appendSystemPrompt });
    onLaunch();
    return launched;
  }
  const limit = `${SESSION_LIMIT_MS / 3_600_000} hours`;
  const exit = readOr(session.files.exit);
  if (exit === null && ctx.alive(session.pid, session.boot, "session")) {
    if (ctx.now() - session.startedAt <= SESSION_LIMIT_MS) return { wait: `the ${role} session ${session.sessionId} is running` };
    if (ctx.dryRun) {
      ctx.say(`Would stop the ${role} session ${session.sessionId}: it has run for more than ${limit}.`);
      throw new DryRun();
    }
    ctx.ops.kill(session.pid);
    task.session = null;
    checkRemotes(ctx, session.remotes, `the ${role} session ${session.sessionId}`);
    throw new Error(`the ${role} session ran for more than ${limit} and was stopped`);
  }
  checkRemotes(ctx, session.remotes, `the ${role} session ${session.sessionId}`);
  if (exit === null) {
    if (session.resumes < 1) {
      ctx.journal({ task: task.number, step: task.step, event: "session-gone", sessionId: session.sessionId, detail: "no result and no process: continuing it with --resume" });
      return launchSession(task, ctx, { role, prompt: ctx.template("continue"), resume: true, appendSystemPrompt });
    }
    task.session = null;
    throw new Error(`the ${role} session stopped without a result again after it was resumed: the step starts over`);
  }
  guardThread(task, ctx, ` while the ${role} session ${session.sessionId} ran, so its result is discarded`);
  const outcome = sessionOutcome(readOr(session.files.out, ""), exit, role);
  if (outcome.denied) {
    task.lastVerdict = `${role}: a tool call was denied`;
    throw new Hold(`a tool call was denied in the ${role} session ${session.sessionId}: ${outcome.deniedTools.join(", ")}`, { detail: outcome.denied.join("; ") });
  }
  if (!outcome.ok) {
    task.lastVerdict = `${role}: ${outcome.problem}`;
    task.session = null;
    throw new Error(session.resumes ? `the resumed ${role} session could not continue (${outcome.problem}): the step starts over` : outcome.problem);
  }
  const { kind } = outcome.verdict;
  task.lastVerdict = `${role}: ${kind === "stop" ? `ORCH-STOP: ${outcome.verdict.reason}` : kind === "ok" ? "ORCH-OK" : `ORCH-REVIEW: ${kind === "clean" ? "no findings" : "findings"}`}`;
  if (kind === "stop") throw new Hold(`the ${role} session stopped: ${outcome.verdict.reason}`);
  return onDone(outcome);
}

const templateValues = (task) => ({
  NUMBER: task.number,
  TITLE: task.title,
  WORKTREE: task.worktree,
  BRANCH: task.branch,
  ISSUE_FILE: task.files.issue,
  REQUIREMENTS_FILE: task.files.requirements,
  BODY_FILE: task.files.body,
  TITLE_FILE: task.files.title,
  PR: task.pr ?? "(none yet)",
  REVIEWED: short(task.reviewed),
  REPORT_FILE: task.report ?? "(none)",
});

function applyRequirementMarks(task, ctx, issue) {
  const marks = readOr(task.files.requirements);
  if (!marks) return;
  const { body, unknown } = markRequirements(issue.body, marks);
  if (unknown.length) ctx.journal({ task: task.number, step: task.step, event: "requirements-unknown", ids: unknown });
  if (body === issue.body) return;
  writeFile(ctx, task.files.issueBody, body);
  ctx.ops.editIssueBody(task.number, task.files.issueBody);
}

export const STEPS = {
  async start(task, ctx) {
    const { ops } = ctx;
    ops.fetch(ctx.primary);
    guardIssue(task, ctx);
    ops.addLabel(task.number, IN_PROGRESS);
    const branch = ops.branchState(task.branch);
    if (branch.worktree) task.worktree = branch.worktree;
    else if (branch.local) ops.addWorktree(task.worktree, task.branch, null);
    else if (branch.remote) throw new Hold(`origin/${task.branch} exists, but no branch or worktree here has it: whose work is it?`);
    else ops.addWorktree(task.worktree, task.branch, "origin/main");
    ops.linkNodeModules(task.worktree);
    return { next: "build" };
  },

  build(task, ctx) {
    return claudeStep(task, ctx, {
      role: "build",
      prompt: () => fill(ctx.template("build"), templateValues(task)),
      onDone: () => ({ next: "check" }),
    });
  },

  check(task, ctx) {
    const { ops } = ctx;
    if (!ops.isClean(task.worktree)) throw new Hold("the worktree has uncommitted changes after the session said it was done");
    if (ops.commitsAhead(task.worktree) < 1) throw new Hold("the branch has no commit of its own after the session said it was done");
    const problems = bodyProblems(readOr(task.files.body, ""), task.number);
    if (!readOr(task.files.title, "").trim()) problems.push("no title");
    if (problems.length) throw new Hold(`the pull request description in ${rel(ctx, task.files.body)} has ${problems.join(", ")}`);
    const log = path.join(ctx.stateDir, "logs", `${task.number}-check.log`);
    const remotes = ops.remoteHeads();
    const passed = ops.npmCheck(task.worktree, log);
    checkRemotes(ctx, remotes, "npm run check");
    if (!passed) throw new Error(`npm run check failed (${rel(ctx, log)})`);
    return { next: "publish" };
  },

  publish(task, ctx) {
    const { ops } = ctx;
    ops.fetch(task.worktree);
    let pr = ops.prForBranch(task.branch);
    if (pr?.state === "MERGED") return { next: "cleanup" };
    if (pr?.state === "CLOSED") throw new Hold(`pull request #${pr.number} was closed without a merge`);
    const issue = guardIssue(task, ctx);
    const head = ops.head(task.worktree);
    const remote = ops.remoteState(task.worktree, task.branch);
    if (remote === "diverged") throw new Hold(`origin/${task.branch} has commits that the local branch does not have: someone else pushed to it`);
    const changed = ops.changedFiles(task.worktree);
    const sensitive = sensitiveChanges(changed, ops.packageScriptsChanged(task.worktree));
    if (sensitive.length && task.approved?.sensitive !== head) {
      throw new Hold(`the branch changes ${sensitive.join(", ")}, which run with the rights of the orchestrator, CI or git. Read the diff of ${short(head)}; resume ${task.number} approves it`, { approve: "sensitive", head });
    }
    const dependencies = dependencyChanges(changed);
    if (dependencies.length && task.approved?.dependencies !== head) {
      throw new Hold(`needs owner: dependency change in ${dependencies.join(", ")}. A session does not install packages, since node_modules is shared with the primary checkout; install them there, check the diff of ${short(head)}, then resume ${task.number} approves it`, { approve: "dependencies", head });
    }
    applyRequirementMarks(task, ctx, issue);
    const body = withReviewedCommit(readOr(task.files.body, ""), task.reviewed);
    if (body !== readOr(task.files.body)) writeFile(ctx, task.files.body, body);
    if (pr && pr.body.replace(/\r\n/g, "\n").trim() !== body.replace(/\r\n/g, "\n").trim()) ops.editPrBody(pr.number, task.files.body);
    if (remote !== "same") ops.push(task.worktree, task.branch);
    if (!pr) {
      ops.createPr({ branch: task.branch, title: readOr(task.files.title, "").trim(), bodyFile: task.files.body });
      pr = ops.prForBranch(task.branch);
      if (!pr) throw new Error("the pull request was created but cannot be found");
    }
    task.pr = pr.number;
    return { next: ops.reviewCovers(task.worktree, head, body) ? "ci" : "review" };
  },

  review(task, ctx) {
    if (!task.session && task.reviews >= MAX_REVIEWS) {
      throw new Hold(`the review-round limit is reached: ${MAX_REVIEWS} reviews, and the fixes after the last one changed more than Markdown`);
    }
    return claudeStep(task, ctx, {
      role: "review",
      prompt: () => `#${task.number}, base branch origin/main`,
      appendSystemPrompt: fill(ctx.template("review"), { ISSUE_FILE: task.files.reviewIssue, PR_FILE: task.files.reviewPr }),
      onLaunch: () => {
        task.reviews += 1;
      },
      onDone: (outcome) => {
        const { ops } = ctx;
        const reviewed = task.session.head;
        if (ops.head(task.worktree) !== reviewed || !ops.isClean(task.worktree)) throw new Hold("the worktree changed while the review ran");
        const report = path.join(taskDir(task), `review-${task.reviews}.md`);
        writeFile(ctx, report, outcome.text);
        task.report = report;
        task.reviewed = reviewed;
        task.migrations = migrationVerdict(outcome.text);
        let body = withReviewedCommit(readOr(task.files.body, ""), reviewed);
        if (outcome.verdict.kind === "clean") body = appendNote(body, `Review ${task.reviews} (of ${short(reviewed)}): no findings.`);
        writeFile(ctx, task.files.body, body);
        return { next: outcome.verdict.kind === "findings" ? "fix" : "publish" };
      },
    });
  },

  fix(task, ctx) {
    return claudeStep(task, ctx, {
      role: "fix",
      prompt: () => fill(ctx.template("fix"), templateValues(task)),
      onDone: () => ({ next: "check" }),
    });
  },

  ci(task, ctx) {
    const { ops } = ctx;
    const pr = ops.prView(task.pr);
    if (pr.state === "MERGED") return { next: "cleanup" };
    if (pr.state === "CLOSED") throw new Hold(`pull request #${task.pr} was closed without a merge`);
    const head = ops.head(task.worktree);
    if (pr.headRefOid !== head) return { next: "publish" };
    const checks = checksState(ops.checks(task.pr), ctx.requiredChecks);
    if (checks.state === "pending") return { wait: `CI is still running: ${checks.names.join(", ")}` };
    if (checks.state === "pass") return { next: "update" };
    if (checks.names.includes("Review recorded") && !ops.reviewCovers(task.worktree, head, pr.body)) return { next: "publish" };
    if (task.attempts + 1 >= MAX_ATTEMPTS) throw new Hold(`CI failed ${MAX_ATTEMPTS} times on ${short(head)}: ${checks.names.join(", ")}`);
    guardIssue(task, ctx);
    ops.rerunFailed(task.branch, head);
    task.attempts += 1;
    return { wait: `CI failed (${checks.names.join(", ")}): the failed jobs were re-run (${task.attempts} of ${MAX_ATTEMPTS - 1})` };
  },

  update(task, ctx) {
    const { ops } = ctx;
    const pr = ops.prView(task.pr);
    if (pr.state === "MERGED") return { next: "cleanup" };
    if (pr.state === "CLOSED") throw new Hold(`pull request #${task.pr} was closed without a merge`);
    if (ops.mergeInProgress(task.worktree)) ops.abortMerge(task.worktree);
    ops.fetch(task.worktree);
    if (task.updating && ops.contains(task.worktree, task.updating)) return { next: "check" };
    if (!ops.behindMain(task.worktree)) return { next: "merge" };
    guardIssue(task, ctx);
    task.updating = ops.mainHead(task.worktree);
    ctx.save();
    const merged = ops.mergeMain(task.worktree);
    if (!merged.ok) {
      task.updating = null;
      ops.abortMerge(task.worktree);
      throw new Hold(`merging origin/main into ${task.branch} conflicts in ${merged.conflicts.join(", ") || "some files"}: a conflict resolved by hand needs a person and another review`);
    }
    return { next: "check" };
  },

  merge(task, ctx) {
    const { ops } = ctx;
    const pr = ops.prView(task.pr);
    if (pr.state === "MERGED") return { next: "cleanup" };
    if (pr.state === "CLOSED") throw new Hold(`pull request #${task.pr} was closed without a merge`);
    ops.fetch(task.worktree);
    if (ops.behindMain(task.worktree)) return { next: "update" };
    const head = ops.head(task.worktree);
    if (pr.headRefOid !== head) return { next: "publish" };
    if (checksState(ops.checks(task.pr), ctx.requiredChecks).state !== "pass") return { next: "ci" };
    if (!ops.reviewCovers(task.worktree, head, pr.body)) return { next: "publish" };
    const changed = ops.changedFiles(task.worktree);
    const seeds = seedChanges(changed);
    if (seeds.length && task.approved?.seeds !== head) {
      throw new Hold(`the change edits ${seeds.join(", ")}; a deploy does not apply seeds, the owner does by hand (deploy/README.md, "After the seeds change"). resume ${task.number} approves the merge of ${short(head)}`, { approve: "seeds", head });
    }
    const migrations = changed.filter((file) => file.startsWith("supabase/migrations/"));
    if (migrations.length && task.migrations !== "compatible" && task.approved?.migrations !== head) {
      throw new Hold(`the change adds or edits ${migrations.join(", ")}, and the last review did not find it compatible with the code running in production (spec 0026 AC-5): a merge deploys it. resume ${task.number} approves the merge of ${short(head)}`, { approve: "migrations", head });
    }
    guardIssue(task, ctx);
    if (pr.isDraft) ops.ready(task.pr);
    ops.merge(task.pr, head);
    return { next: "cleanup" };
  },

  cleanup(task, ctx) {
    const { ops } = ctx;
    ops.fetch(ctx.primary);
    const pr = ops.prView(task.pr);
    if (pr.state !== "MERGED") throw new Hold(`pull request #${task.pr} is ${pr.state.toLowerCase()}, not merged`);
    const branch = ops.branchState(task.branch);
    for (const [where, sha] of [["origin", branch.remote], ["local", branch.local]]) {
      if (sha && !ops.inMain(sha)) throw new Hold(`the ${where} branch ${task.branch} has commits that are not in origin/main`);
    }
    for (const number of ops.prsBasedOn(task.branch)) ops.retarget(number);
    if (branch.remote) ops.deleteRemoteBranch(task.branch);
    if (ops.exists(task.worktree)) {
      ops.detach(task.worktree);
      if (branch.local) ops.deleteBranch(task.worktree, task.branch);
    }
    ops.removeLabel(task.number, IN_PROGRESS);
    const tidy = ops.tidy();
    if (!tidy.ok) ctx.journal({ task: task.number, step: task.step, event: "tidy-failed", detail: oneLine(tidy.output) });
    return { done: true };
  },
};

async function hold(task, error, ctx) {
  if (ctx.dryRun) {
    ctx.say(`Would put #${task.number} on hold at "${task.step}": ${error.message}`);
    return;
  }
  const reason = error.message;
  task.hold = { reason, detail: error.detail, step: task.step, at: new Date(ctx.now()).toISOString(), approve: error.approve, head: error.head };
  task.status = "hold";
  task.waiting = null;
  ctx.save();
  ctx.journal({ task: task.number, step: task.step, event: "hold", reason, detail: error.detail, alert: error.alert });
  const logs = rel(ctx, path.join(ctx.stateDir, "logs"));
  // The issue is public: local paths stay on the machine.
  const told = [ctx.primary, ctx.primary.replace(/\\/g, "/")].reduce((text, local) => text.split(local).join("<repository>"), reason);
  const loud = error.alert ? "ALERT: " : "";
  try {
    ctx.ops.comment(task.number, holdMessage({ number: task.number, step: task.step, reason: `${loud}${told}`, logs }));
  } catch (failure) {
    ctx.journal({ task: task.number, event: "comment-failed", detail: oneLine(failure.message) });
  }
  const sent = await ctx.notify(`${loud}Kektura orchestrator: #${task.number} is on hold at "${task.step}": ${oneLine(told, 600)}`);
  ctx.journal({ task: task.number, event: "telegram", result: sent });
  ctx.say(`${loud}#${task.number} is on hold: ${reason}`);
}

export async function tick(base) {
  const state = base.store.read();
  let owner = null;
  const ctx = {
    ...base,
    ops: guarded(base.ops, () => isPaused(base.stateDir)),
    owner: () => (owner ??= base.ops.repoOwner()),
    save: () => {
      if (!base.dryRun) base.store.write(state);
    },
    journal: (entry) => {
      if (!base.dryRun) base.store.journal({ at: new Date(base.now()).toISOString(), ...entry });
    },
  };
  if (isPaused(ctx.stateDir)) return ctx.say("Paused: nothing is done until `resume`.");
  let task = state.task;
  if (task?.hold) return ctx.say(`#${task.number} is on hold at "${task.step}": ${task.hold.reason}. Once it is settled: resume ${task.number}, or drop ${task.number}.`);
  if (!task) {
    const queue = planQueue(ctx.ops.issues(), ctx.owner());
    const next = queue.find((item) => !item.why);
    if (!next) return ctx.say(queue.length ? `Nothing to start: ${queue.map((item) => `#${item.number} ${item.why}`).join("; ")}` : "The queue is empty.");
    task = newTask(next, ctx);
    if (ctx.dryRun) ctx.say(`Would take #${task.number} ${task.title}.`);
    state.task = task;
    ctx.save();
    ctx.journal({ task: task.number, event: "picked", title: task.title, branch: task.branch });
  }
  if (task.status === "running" && !CLAUDE_STEPS.includes(task.step)) {
    ctx.journal({ task: task.number, step: task.step, event: "interrupted", detail: "the tick that ran this step stopped before it finished: the step reconciles with git and GitHub and does only what is missing" });
  }
  task.status = "running";
  ctx.save();
  let result;
  try {
    result = await STEPS[task.step](task, ctx);
  } catch (error) {
    if (error instanceof DryRun) return;
    if (error instanceof Paused) {
      task.status = "ready";
      ctx.save();
      return ctx.say(`Paused during "${task.step}", before ${error.message}: the step goes on after resume.`);
    }
    if (error instanceof Hold) return hold(task, error, ctx);
    task.attempts += 1;
    task.lastError = oneLine(error.message);
    ctx.journal({ task: task.number, step: task.step, event: "failed", attempt: task.attempts, detail: task.lastError });
    if (task.attempts >= MAX_ATTEMPTS) return hold(task, new Hold(`the step "${task.step}" failed ${MAX_ATTEMPTS} times; the last time: ${task.lastError}`), ctx);
    task.status = "ready";
    ctx.save();
    return ctx.say(`#${task.number} "${task.step}" failed (attempt ${task.attempts} of ${MAX_ATTEMPTS}): ${task.lastError}`);
  }
  if (ctx.dryRun) return ctx.say(`Would ${result.wait ? `wait: ${result.wait}` : result.next ? `go on to "${result.next}"` : "finish the task"}.`);
  if (result.wait) {
    task.status = "waiting";
    task.waiting = result.wait;
    ctx.save();
    return ctx.say(`#${task.number} "${task.step}": ${result.wait}`);
  }
  if (result.next) {
    ctx.journal({ task: task.number, step: task.step, event: "done", next: result.next });
    task.step = result.next;
    Object.assign(task, { attempts: 0, status: "ready", waiting: null, session: null, lastError: null, updating: null });
    ctx.save();
    return ctx.say(`#${task.number}: next step "${result.next}"`);
  }
  ctx.journal({ task: task.number, step: task.step, event: "finished", pr: task.pr });
  state.history = [...(state.history ?? []), { number: task.number, pr: task.pr, at: new Date(ctx.now()).toISOString() }];
  state.task = null;
  ctx.save();
  ctx.say(`#${task.number} is merged and cleaned up.`);
}

export function resume(store, number) {
  const state = store.read();
  const task = state.task;
  if (task?.number !== number || !task.hold) throw new Error(`#${number} is not on hold${task ? ` (the current task is #${task.number})` : ""}.`);
  const { approve, head } = task.hold;
  if (approve) task.approved = { ...task.approved, [approve]: head };
  Object.assign(task, { hold: null, status: "ready", attempts: 0, session: null, lastError: null });
  if (task.step === "check" && task.lastSession) task.step = task.lastSession;
  if (task.step === "review" && task.reviews >= MAX_REVIEWS) task.reviews = MAX_REVIEWS - 1;
  store.write(state);
  return `#${number} continues at "${task.step}" with the next tick${approve ? `; ${short(head)} is approved` : ""}.`;
}

export function drop(ctx, number) {
  const state = ctx.store.read();
  const task = state.task;
  if (task?.number !== number) throw new Error(`#${number} is not the current task${task ? ` (the current task is #${task.number})` : ""}.`);
  const at = new Date(ctx.now()).toISOString();
  const session = task.session;
  if (session?.pid && readOr(session.files.exit) === null && ctx.alive(session.pid, session.boot, "session")) ctx.ops.kill(session.pid);
  for (const label of ["auto", IN_PROGRESS]) ctx.ops.removeLabel(number, label);
  try {
    ctx.ops.comment(number, dropMessage({ number, step: task.step, branch: task.branch, pr: task.pr }));
  } catch (failure) {
    ctx.store.journal({ at, task: number, event: "comment-failed", detail: oneLine(failure.message) });
  }
  state.history = [...(state.history ?? []), { number, pr: task.pr, step: task.step, at, dropped: true }];
  state.task = null;
  ctx.store.write(state);
  ctx.store.journal({ at, task: number, step: task.step, event: "dropped", branch: task.branch, pr: task.pr });
  return `#${number} is dropped; its branch ${task.branch}${task.pr ? ` and pull request #${task.pr}` : ""} are left as they are.`;
}

function exec(cmd, args, { cwd, input, allowFail = false, timeout = 120_000, shell = false, env = {}, inherited = process.env } = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    input,
    shell,
    encoding: "utf8",
    windowsHide: true,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...inherited, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", NO_COLOR: "1", ...env },
  });
  const out = { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  if (!allowFail && out.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(" ")} failed: ${oneLine(out.stderr || out.stdout || result.error?.message, 300)}`);
  return out;
}

function processAlive(pid, image) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== "EPERM") return false;
  }
  if (process.platform !== "win32" || !image) return true;
  const list = exec("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { allowFail: true }).stdout;
  return list.toLowerCase().includes(`"${image.toLowerCase()}"`);
}

export function realOps({ primary, scriptRoot, dryRun, say, platform = process.platform, claude = "claude" }) {
  const act = (what, fn) => {
    if (dryRun) {
      say(`Would ${what}.`);
      throw new DryRun();
    }
    return fn();
  };
  const git = (cwd, ...args) => exec("git", ["-c", "core.quotepath=false", ...args], { cwd }).stdout.trim();
  const gitOk = (cwd, ...args) => exec("git", args, { cwd, allowFail: true }).status === 0;
  const sha = (cwd, ref) => exec("git", ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { cwd, allowFail: true }).stdout.trim() || null;
  const gh = (...args) => exec("gh", args, { cwd: primary }).stdout;
  const prFields = "number,state,isDraft,headRefOid,body,url";
  const latestRun = (branch, head) => {
    const runs = JSON.parse(gh("run", "list", "--branch", branch, "--workflow", "ci.yml", "--limit", "20", "--json", "databaseId,headSha,event"));
    const run = runs.find((r) => r.headSha === head && r.event === "pull_request");
    if (!run) throw new Error(`no CI run of ${short(head)} on ${branch}`);
    return run.databaseId;
  };
  const packageScripts = (cwd, ref) => {
    const shown = exec("git", ["show", `${ref}:package.json`], { cwd, allowFail: true });
    return shown.status === 0 ? JSON.stringify(JSON.parse(shown.stdout).scripts ?? {}) : null;
  };
  return {
    repoOwner: () => JSON.parse(gh("repo", "view", "--json", "owner")).owner.login,
    issues: () => JSON.parse(gh("issue", "list", "--state", "open", "--label", "task", "--label", "auto", "--limit", "200", "--json", "number,title,body,createdAt,labels,author,comments") || "[]"),
    issueThread: (number) => JSON.parse(gh("issue", "view", String(number), "--json", "number,title,body,state,labels,author,comments")),
    prThread: (number) => JSON.parse(gh("pr", "view", String(number), "--json", "comments,reviews")),
    remoteHeads() {
      const names = git(primary, "remote").split(/\r?\n/).filter((name) => name && name !== "origin");
      return Object.fromEntries(
        names.map((name) => {
          const listed = exec("git", ["ls-remote", name], { cwd: primary, allowFail: true, timeout: 30_000, env: { GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=10" } });
          return [name, listed.status === 0 ? listed.stdout.split(/\r?\n/).filter(Boolean).sort().join("\n") : null];
        }),
      );
    },
    fetch: (cwd) => exec("git", ["fetch", "origin", "--prune"], { cwd }),
    head: (cwd) => git(cwd, "rev-parse", "HEAD"),
    isClean: (cwd) => git(cwd, "status", "--porcelain") === "",
    commitsAhead: (cwd) => Number(git(cwd, "rev-list", "--count", "origin/main..HEAD")),
    behindMain: (cwd) => !gitOk(cwd, "merge-base", "--is-ancestor", "origin/main", "HEAD"),
    inMain: (ref) => gitOk(primary, "merge-base", "--is-ancestor", ref, "origin/main"),
    contains: (cwd, ref) => gitOk(cwd, "merge-base", "--is-ancestor", ref, "HEAD"),
    mainHead: (cwd) => git(cwd, "rev-parse", "origin/main"),
    mergeInProgress: (cwd) => sha(cwd, "MERGE_HEAD") !== null,
    changedFiles: (cwd) => git(cwd, "diff", "--name-only", "origin/main...HEAD").split(/\r?\n/).filter(Boolean),
    packageScriptsChanged: (cwd) => packageScripts(cwd, git(cwd, "merge-base", "origin/main", "HEAD")) !== packageScripts(cwd, "HEAD"),
    exists: (dir) => fs.existsSync(dir),
    branchState(branch) {
      const listed = git(primary, "worktree", "list", "--porcelain").split(/\r?\n\r?\n/);
      const block = listed.find((b) => b.split(/\r?\n/).includes(`branch refs/heads/${branch}`));
      const worktree = block ? path.resolve(block.split(/\r?\n/)[0].slice("worktree ".length)) : null;
      return { local: sha(primary, `refs/heads/${branch}`), remote: sha(primary, `refs/remotes/origin/${branch}`), worktree };
    },
    remoteState(cwd, branch) {
      const remote = sha(cwd, `refs/remotes/origin/${branch}`);
      if (!remote) return "none";
      if (remote === sha(cwd, "HEAD")) return "same";
      return gitOk(cwd, "merge-base", "--is-ancestor", remote, "HEAD") ? "behind" : "diverged";
    },
    reviewCovers(cwd, head, body) {
      const named = reviewedSha(body);
      const run = (...args) => {
        const result = exec("git", args, { cwd, allowFail: true });
        if (result.status !== 0) throw new Error(result.stderr);
        return result.stdout;
      };
      return checkReviewRecorded({ description: body, head, reviewed: named ? inspectCommit(run, named, head, "origin/main") : null }).ok;
    },
    prForBranch(branch) {
      const found = JSON.parse(gh("pr", "list", "--head", branch, "--state", "all", "--json", prFields) || "[]");
      return found.find((pr) => pr.state === "OPEN") ?? found.find((pr) => pr.state === "MERGED") ?? found[0] ?? null;
    },
    prView: (number) => JSON.parse(gh("pr", "view", String(number), "--json", prFields)),
    prsBasedOn: (branch) => JSON.parse(gh("pr", "list", "--base", branch, "--state", "open", "--json", "number") || "[]").map((pr) => pr.number),
    checks(number) {
      const result = exec("gh", ["pr", "checks", String(number), "--json", "name,bucket,state,workflow"], { cwd: primary, allowFail: true });
      if (result.stdout.trim().startsWith("[")) return JSON.parse(result.stdout);
      if (/no checks reported/i.test(result.stderr)) return [];
      throw new Error(`gh pr checks failed: ${oneLine(result.stderr, 300)}`);
    },
    addLabel: (number, label) => act(`label #${number} "${label}"`, () => gh("issue", "edit", String(number), "--add-label", label)),
    removeLabel: (number, label) => act(`take "${label}" off #${number}`, () => exec("gh", ["issue", "edit", String(number), "--remove-label", label], { cwd: primary, allowFail: true })),
    comment: (number, text) => act(`comment on #${number}`, () => exec("gh", ["issue", "comment", String(number), "--body-file", "-"], { cwd: primary, input: text })),
    editIssueBody: (number, bodyFile) => act(`update the requirements in #${number}`, () => gh("issue", "edit", String(number), "--body-file", bodyFile)),
    addWorktree: (dir, branch, base) =>
      act(`add the worktree ${dir} on ${branch}${base ? ` from ${base}` : ""}`, () =>
        exec("git", base ? ["worktree", "add", "--no-track", "-b", branch, dir, base] : ["worktree", "add", dir, branch], { cwd: primary }),
      ),
    linkNodeModules(dir) {
      const link = path.join(dir, "node_modules");
      if (fs.existsSync(link)) return;
      act(`link ${link} to the primary checkout's node_modules`, () => fs.symlinkSync(path.join(primary, "node_modules"), link, "junction"));
    },
    npmCheck: (cwd, log) =>
      act(`run npm run check in ${cwd}`, () => {
        const result = exec("npm run check", [], { cwd, shell: true, allowFail: true, timeout: 15 * 60_000, inherited: withSessionVariables(process.env) });
        fs.mkdirSync(path.dirname(log), { recursive: true });
        fs.writeFileSync(log, `${result.stdout}\n${result.stderr}`);
        return result.status === 0;
      }),
    push: (cwd, branch) => act(`push ${branch}`, () => exec("git", ["push", "-u", "origin", `${branch}:refs/heads/${branch}`], { cwd })),
    createPr: ({ branch, title, bodyFile }) =>
      act(`open a draft pull request for ${branch}`, () => gh("pr", "create", "--draft", "--base", "main", "--head", branch, "--title", title, "--body-file", bodyFile)),
    editPrBody: (number, bodyFile) => act(`update the description of #${number}`, () => gh("pr", "edit", String(number), "--body-file", bodyFile)),
    ready: (number) => act(`mark #${number} ready for review`, () => gh("pr", "ready", String(number))),
    merge: (number, head) => act(`merge #${number} at ${head}`, () => gh("pr", "merge", String(number), "--merge", "--match-head-commit", head)),
    rerunFailed: (branch, head) =>
      act(`re-run the failed jobs of the CI run of ${short(head)}`, () => {
        const run = latestRun(branch, head);
        return gh("run", "rerun", String(run), "--failed");
      }),
    mergeMain: (cwd) =>
      act(`merge origin/main into ${cwd}`, () => {
        const merged = exec("git", ["merge", "--no-edit", "origin/main"], { cwd, allowFail: true });
        if (merged.status === 0) return { ok: true, conflicts: [] };
        if (sha(cwd, "MERGE_HEAD") === null) throw new Error(`git merge origin/main failed: ${oneLine(merged.stderr || merged.stdout, 300)}`);
        return { ok: false, conflicts: git(cwd, "diff", "--name-only", "--diff-filter=U").split(/\r?\n/).filter(Boolean) };
      }),
    abortMerge: (cwd) => act(`abort the merge in ${cwd}`, () => exec("git", ["merge", "--abort"], { cwd })),
    retarget: (number) => act(`retarget #${number} to main`, () => gh("pr", "edit", String(number), "--base", "main")),
    deleteRemoteBranch: (branch) => act(`delete origin/${branch}`, () => exec("git", ["push", "origin", "--delete", branch], { cwd: primary })),
    detach: (cwd) => act(`detach ${cwd} at origin/main`, () => exec("git", ["switch", "--detach", "origin/main"], { cwd })),
    deleteBranch: (cwd, branch) => act(`delete the local branch ${branch}`, () => exec("git", ["branch", "-d", branch], { cwd })),
    tidy: () =>
      act("run npm run tidy -- --apply", () => {
        const result = exec(process.execPath, [path.join(scriptRoot, "scripts", "tidy.mjs"), "--apply"], { cwd: primary, allowFail: true, timeout: 10 * 60_000 });
        return { ok: result.status === 0, output: `${result.stdout}\n${result.stderr}` };
      }),
    launch: ({ cwd, args, prompt, files }) =>
      act(`start claude in ${cwd}`, () => {
        fs.mkdirSync(path.dirname(files.script), { recursive: true });
        fs.writeFileSync(files.prompt, prompt);
        const variables = sessionVariables(process.env);
        fs.writeFileSync(files.script, sessionScript(platform, { cwd, claude, args, prompt: files.prompt, out: files.out, err: files.err, exit: files.exit, variables }));
        const start = launcher(platform, { ps1: path.join(scriptRoot, "scripts", "orchestrator", "start-hidden.ps1"), script: files.script, cwd });
        if (!start.detached) {
          const pid = launchedPid(exec(start.command, start.args, { cwd, timeout: 60_000 }).stdout);
          if (!pid) throw new Error("the session's process id did not come back from Win32_Process.Create");
          return pid;
        }
        const child = spawn(start.command, start.args, { cwd, detached: true, stdio: "ignore", windowsHide: true });
        // A launcher that cannot start reports it as an event after spawn returns; unhandled, it would crash the tick.
        child.on("error", () => {});
        child.unref();
        if (!child.pid) throw new Error(`${start.command} could not be started`);
        return child.pid;
      }),
    kill: (pid) => act(`stop the process ${pid}`, () => (platform === "win32" ? exec("taskkill", ["/PID", String(pid), "/T", "/F"], { allowFail: true }) : process.kill(-pid))),
  };
}

function telegramSettings(primary) {
  const fromEnv = { token: process.env.TELEGRAM_BOT_TOKEN?.trim(), chatId: process.env.TELEGRAM_CHAT_ID?.trim() };
  if (fromEnv.token && fromEnv.chatId) return fromEnv;
  const text = readOr(path.join(primary, ".env.local"), "");
  const parsed = text ? parseEnv(text) : {};
  return { token: fromEnv.token || parsed.TELEGRAM_BOT_TOKEN?.trim(), chatId: fromEnv.chatId || parsed.TELEGRAM_CHAT_ID?.trim() };
}

export function primaryOf(dir) {
  const common = exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: dir }).stdout.trim();
  return path.dirname(path.resolve(common));
}

export function context({ dryRun = false, say = console.log } = {}) {
  const scriptRoot = path.resolve(import.meta.dirname, "..");
  const primary = primaryOf(scriptRoot);
  const stateDir = path.join(primary, ".claude", "orchestrator");
  const boot = bootTime(Date.now(), os.uptime());
  const ruleset = JSON.parse(fs.readFileSync(path.join(scriptRoot, ".github", "rulesets", "protect-main.json"), "utf8"));
  return {
    primary,
    scriptRoot,
    stateDir,
    dryRun,
    say,
    platform: process.platform,
    pid: process.pid,
    boot,
    now: () => Date.now(),
    uuid: () => randomUUID(),
    store: stateStore(stateDir),
    requiredChecks: requiredChecks(ruleset),
    template: (name) => fs.readFileSync(path.join(scriptRoot, "scripts", "orchestrator", `${name}.md`), "utf8"),
    alive: (pid, recordedBoot, kind) => sameBoot(recordedBoot, boot) && processAlive(pid, kind === "session" ? launcher(process.platform, {}).image : "node.exe"),
    notify: (text) => notify({ ...telegramSettings(primary), text }),
    ops: realOps({ primary, scriptRoot, dryRun, say }),
  };
}

export function installPaths(primary, { systemRoot = "C:\\Windows", node = process.execPath } = {}) {
  return {
    wscript: path.join(systemRoot, "System32", "wscript.exe"),
    vbs: path.join(primary, "scripts", "orchestrator", "hidden.vbs"),
    node,
    script: path.join(primary, "scripts", "orchestrator.mjs"),
    workingDirectory: primary,
  };
}

const USAGE = "Usage: node scripts/orchestrator.mjs tick [--dry-run] | status | pause | resume [<issue number>] | drop <issue number> | install | uninstall";

function schedulerInstalled() {
  if (process.platform !== "win32") return null;
  return exec("schtasks", ["/Query", "/TN", SCHEDULER_TASK], { allowFail: true }).status === 0;
}

async function main() {
  const [command = "status", ...rest] = process.argv.slice(2);
  if (process.env[SESSION_MARKER] && command !== "status") throw new Error("A session started by the orchestrator cannot drive it.");
  const dryRun = rest.includes("--dry-run");
  const unknown = rest.filter((arg) => arg !== "--dry-run" && !/^\d+$/.test(arg));
  if (unknown.length || (dryRun && command !== "tick")) throw new Error(USAGE);
  const ctx = context({ dryRun });
  switch (command) {
    case "tick": {
      if (dryRun) return tick(ctx);
      const lock = takeLock(ctx.stateDir, { pid: ctx.pid, boot: ctx.boot, now: ctx.now(), alive: (pid, boot) => ctx.alive(pid, boot, "tick") });
      if (!lock) return ctx.say("Another tick is running.");
      try {
        await tick(ctx);
      } finally {
        lock.release();
      }
      return;
    }
    case "status": {
      const state = ctx.store.read();
      let queue = null;
      try {
        queue = planQueue(ctx.ops.issues(), ctx.ops.repoOwner());
      } catch (error) {
        ctx.say(`The queue could not be read: ${oneLine(error.message)}`);
      }
      for (const line of statusLines({ state, paused: isPaused(ctx.stateDir), queue, stateDir: ctx.stateDir, scheduler: schedulerInstalled() })) ctx.say(line);
      return;
    }
    case "pause": {
      pause(ctx.stateDir);
      ctx.store.journal({ at: new Date().toISOString(), event: "paused" });
      return ctx.say("Paused: ticks do nothing until `resume`; a running session is not stopped.");
    }
    case "resume": {
      const number = rest.find((arg) => /^\d+$/.test(arg));
      if (number === undefined) {
        unpause(ctx.stateDir);
        ctx.store.journal({ at: new Date().toISOString(), event: "unpaused" });
        return ctx.say("Resumed: the next tick goes on.");
      }
      const message = resume(ctx.store, Number(number));
      ctx.store.journal({ at: new Date().toISOString(), event: "hold-lifted", task: Number(number) });
      return ctx.say(message);
    }
    case "drop": {
      const number = rest.find((arg) => /^\d+$/.test(arg));
      if (number === undefined) throw new Error(USAGE);
      const lock = takeLock(ctx.stateDir, { pid: ctx.pid, boot: ctx.boot, now: ctx.now(), alive: (pid, boot) => ctx.alive(pid, boot, "tick") });
      if (!lock) return ctx.say("A tick is running: try again when it has finished.");
      try {
        return ctx.say(drop(ctx, Number(number)));
      } finally {
        lock.release();
      }
    }
    case "install": {
      if (process.platform !== "win32") throw new Error("install registers a Windows Task Scheduler task: Windows only.");
      const paths = installPaths(ctx.primary, { systemRoot: process.env.SystemRoot });
      for (const file of [paths.vbs, paths.script]) {
        if (!fs.existsSync(file)) throw new Error(`${file} is missing: bring the primary checkout up to date first (git merge --ff-only origin/main).`);
      }
      const xml = schedulerXml({
        ...paths,
        userId: `${process.env.USERDOMAIN ?? os.hostname()}\\${process.env.USERNAME ?? os.userInfo().username}`,
        start: new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19),
      });
      const xmlFile = path.join(ctx.stateDir, "scheduler-task.xml");
      fs.mkdirSync(ctx.stateDir, { recursive: true });
      fs.writeFileSync(xmlFile, Buffer.from(`\ufeff${xml}`, "utf16le"));
      exec("schtasks", schtasksCreate(xmlFile));
      return ctx.say(`Registered the scheduled task "${SCHEDULER_TASK}" for ${paths.script}: a tick at logon and every 10 minutes, without a window.`);
    }
    case "uninstall": {
      if (process.platform !== "win32") throw new Error("uninstall removes a Windows Task Scheduler task: Windows only.");
      exec("schtasks", schtasksDelete());
      return ctx.say(`Removed the scheduled task "${SCHEDULER_TASK}".`);
    }
    default:
      throw new Error(USAGE);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
