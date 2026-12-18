export const MAX_ATTEMPTS = 3;
export const MAX_REVIEWS = 3;
export const SESSION_LIMIT_MS = 4 * 60 * 60_000;
export const IN_PROGRESS = "in progress";
export const SCHEDULER_TASK = "Kektura orchestrator";
export const CLAUDE_STEPS = ["build", "review", "fix"];
export const SESSION_MARKER = "KEKTURA_ORCHESTRATOR_SESSION";

export const oneLine = (text, max = 240) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const withoutComments = (text) => String(text ?? "").replace(/<!--[\s\S]*?-->/g, "");
const login = (actor) => (typeof actor === "string" ? actor : actor?.login) ?? "";
export const labelNames = (labels) => (labels ?? []).map((label) => (typeof label === "string" ? label : label.name));

export function openQuestions(body) {
  const lines = withoutComments(body).split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+Open questions\s*$/i.test(line));
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s/.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

export function foreignAuthors(thread, owner) {
  const authors = [thread?.author, ...(thread?.comments ?? []).map((c) => c.author), ...(thread?.reviews ?? []).map((r) => r.author)].map(login);
  return [...new Set(authors.filter((name) => name && name !== owner))];
}

export function planQueue(issues, owner) {
  return [...issues]
    .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || a.number - b.number)
    .map((issue) => {
      const labels = labelNames(issue.labels);
      const questions = openQuestions(issue.body);
      const others = foreignAuthors({ comments: issue.comments }, owner);
      let why = "";
      if (!labels.includes("task") || !labels.includes("auto")) why = "not labelled both task and auto";
      else if (login(issue.author) !== owner) why = `opened by ${login(issue.author) || "someone"}, not by the repository owner`;
      else if (others.length) why = `it has comments by ${others.join(", ")}, which a session must not read`;
      else if (labels.includes(IN_PROGRESS)) why = `labelled "${IN_PROGRESS}": someone is already on it`;
      else if (questions) why = `its Open questions are not settled: ${oneLine(questions, 120)}`;
      return { number: issue.number, title: issue.title, why };
    });
}

export function issueFile(thread, owner) {
  const comments = (thread.comments ?? []).filter((c) => login(c.author) === owner);
  return [
    `# #${thread.number}: ${thread.title}`,
    "",
    String(thread.body ?? "").trim(),
    "",
    ...comments.flatMap((c) => [`## Comment by the owner, ${c.createdAt ?? ""}`.trim(), "", String(c.body ?? "").trim(), ""]),
  ].join("\n");
}

export function markRequirements(body, marks) {
  let text = String(body ?? "");
  const unknown = [];
  for (const line of String(marks ?? "").split(/\r?\n/)) {
    const mark = /^\s*(R-\d+)\s*:\s*(done|struck)\s*(?::\s*(.+))?$/i.exec(line);
    if (!mark) continue;
    const [, id, kind, why] = mark;
    const row = new RegExp(`^([ \\t]*[-*] )\\[ \\] (\\*\\*${id}\\*\\*.*)$`, "m");
    if (!row.test(text)) {
      const settled = new RegExp(`^[ \\t]*[-*] \\[[ xX]\\] (~~)?\\*\\*${id}\\*\\*`, "m");
      if (!settled.test(text)) unknown.push(id);
      continue;
    }
    text = kind.toLowerCase() === "done" ? text.replace(row, "$1[x] $2") : text.replace(row, (_m, lead, rest) => `${lead}[ ] ~~${rest}~~ (struck: ${oneLine(why ?? "no reason given", 200)})`);
  }
  return { body: text, unknown };
}

export function slug(title) {
  const words = String(title ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (words.length <= 40) return words || "task";
  const cut = words.slice(0, 41).lastIndexOf("-");
  return cut > 0 ? words.slice(0, cut) : words.slice(0, 40);
}

export const branchFor = (number, title) => `tasks/${number}-${slug(title)}`;

export const bootTime = (nowMs, uptimeSeconds) => Math.round((nowMs - uptimeSeconds * 1000) / 60_000) * 60_000;

// The boot time is computed from two clocks read a moment apart, and NTP may nudge the wall clock: equal within two minutes is the same boot.
export const sameBoot = (a, b) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 2 * 60_000;

export function verdict(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^`+|`+$/g, "").replace(/^\*\*|\*\*$/g, "").trim())
    .filter(Boolean)
    .reverse();
  for (const line of lines) {
    const stop = /^ORCH-STOP:\s*(.+)$/.exec(line);
    if (stop) return { kind: "stop", reason: stop[1].trim() };
    if (/^ORCH-OK$/.test(line)) return { kind: "ok" };
    const review = /^ORCH-REVIEW:\s*(no findings|findings)$/i.exec(line);
    if (review) return { kind: review[1].toLowerCase() === "findings" ? "findings" : "clean" };
  }
  return null;
}

export function migrationVerdict(text) {
  const found = [...String(text ?? "").matchAll(/^[`*\s]*ORCH-MIGRATIONS:\s*(compatible|not compatible)\b/gim)];
  return found.length ? found.at(-1)[1].toLowerCase() : null;
}

const parseJson = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null; // claude may print lines that are not JSON before its result
  }
};

export function sessionOutcome(out, exit, role) {
  const result = String(out ?? "").trim().split(/\r?\n/).reverse().map(parseJson).find((parsed) => parsed?.type === "result");
  if (!result) return { ok: false, problem: `the session ended (exit code ${String(exit ?? "?").trim()}) without a result` };
  const denials = result.permission_denials ?? [];
  if (denials.length) {
    return {
      ok: false,
      deniedTools: [...new Set(denials.map((d) => String(d.tool_name)))],
      denied: denials.map((d) => oneLine(`${d.tool_name}${d.tool_input?.command ? ` ${d.tool_input.command}` : ""}`, 300)),
      text: result.result ?? "",
    };
  }
  if (result.is_error) return { ok: false, problem: `the session failed: ${oneLine(result.result ?? result.subtype, 160)}` };
  const found = verdict(result.result);
  const expected = role === "review" ? ["clean", "findings", "stop"] : ["ok", "stop"];
  if (!found || !expected.includes(found.kind)) return { ok: false, problem: "the session ended without its verdict line" };
  return { ok: true, verdict: found, text: String(result.result ?? "") };
}

const READ_ONLY = ["Read", "Grep", "Glob", "Bash(ls*)", "Bash(cat *)", "Bash(head *)", "Bash(tail *)", "Bash(wc *)", "Bash(grep *)"];
const GIT_READ = ["status", "log", "diff", "show", "rev-parse", "ls-files", "merge-base"]
  // A whole word: a bare prefix (git diff*) also lets through git difftool --extcmd=<cmd>, which starts a program.
  .flatMap((sub) => [`Bash(git ${sub})`, `Bash(git ${sub} *)`]);
const NPM_SCRIPTS = ["check", "typecheck", "lint", "test", "build", "types:gen", "types:check", "testdb:start", "testdb:reset", "testdb:stop"];

export function allowedTools(role) {
  if (role === "review") {
    return [...READ_ONLY, ...GIT_READ, "Bash(git branch --show-current)", "Bash(git fetch origin)", "Bash(git fetch origin main)", "Bash(npm run check)"];
  }
  return [
    ...READ_ONLY,
    "Edit",
    "Write",
    "NotebookEdit",
    "TodoWrite",
    ...GIT_READ,
    "Bash(git branch --show-current)",
    "Bash(git add *)",
    "Bash(git commit *)",
    "Bash(git restore *)",
    "Bash(git rm *)",
    "Bash(git mv *)",
    "Bash(git stash)",
    "Bash(git stash push*)",
    "Bash(git stash pop*)",
    "Bash(git stash list*)",
    "Bash(mkdir *)",
    ...NPM_SCRIPTS.map((script) => `Bash(npm run ${script})`),
    "Bash(npm test)",
    "Bash(npm test -- *)",
    "Bash(node scripts/build-data.mjs *)",
    "Bash(npx tsc --noEmit)",
    "Bash(npx tsc --noEmit *)",
    "Bash(npx eslint)",
    "Bash(npx eslint *)",
    "Bash(npx vitest run)",
    "Bash(npx vitest run *)",
  ];
}

// node_modules of a task's worktree is a junction to the primary checkout's: an install there changes the primary's.
export const DENIED_TOOLS = [
  "Bash(git push*)",
  "Bash(git -C*)",
  "Bash(git -c*)",
  "Bash(git remote*)",
  "Bash(git config*)",
  // All of git grep: -O<cmd> starts a program, bundled (-nO<cmd>) or abbreviated (--op=<cmd>) too. Grep and grep search instead.
  "Bash(git grep*)",
  // --output=<file> (or --out=…) on log, diff and show writes any file, a git hook included.
  "Bash(git *--ou*)",
  "Bash(npm install*)",
  "Bash(npm i)",
  "Bash(npm i *)",
  "Bash(npm ci*)",
  "Bash(gh pr merge*)",
  "Bash(gh *--admin*)",
  "Bash(gh api*)",
];

/** @param {{ role: string, sessionId: string, resume?: boolean, addDir?: string | null, appendSystemPrompt?: string | null, name?: string | null }} options */
export function claudeArgs({ role, sessionId, resume, addDir, appendSystemPrompt, name }) {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--strict-mcp-config",
    "--setting-sources",
    "project",
    "--permission-mode",
    "acceptEdits",
    "--permission-prompts",
    "none",
    "--allowedTools",
    ...allowedTools(role),
    "--disallowedTools",
    ...DENIED_TOOLS,
  ];
  args.push(...(resume ? ["--resume", sessionId] : ["--session-id", sessionId]));
  if (role === "review") args.push("--agent", "fresh-reviewer");
  if (appendSystemPrompt) args.push("--append-system-prompt", oneLine(appendSystemPrompt, 4000));
  if (addDir) args.push("--add-dir", addDir);
  if (name && !resume) args.push("--name", name);
  return args;
}

const SECRET_VARIABLES = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "SUPABASE_ACCESS_TOKEN"];

export function sessionVariables(env) {
  const present = Object.keys(env).filter((key) => /^(TELEGRAM_|SUPABASE_|NEXT_PUBLIC_SUPABASE_)/i.test(key) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key));
  return { set: { ENABLE_CLAUDEAI_MCP_SERVERS: "false", [SESSION_MARKER]: "1" }, clear: [...new Set([...SECRET_VARIABLES, ...present])].sort() };
}

export function withSessionVariables(variables) {
  const { set, clear } = sessionVariables(variables);
  const result = { ...variables, ...set };
  for (const key of clear) delete result[key];
  return result;
}

export function sessionScript(platform, { cwd, claude, args, prompt, out, err, exit, variables }) {
  if (platform === "win32") {
    // `call` expands %…% a second time, so no escaping of % survives it.
    const quote = (value) => {
      if (/["%\r\n]/.test(value)) throw new Error(`${JSON.stringify(value)} cannot be passed through a batch file`);
      return value === "" || /[\s()&|<>^*,;=!]/.test(value) ? `"${value}"` : value;
    };
    // `call` returns to this script after claude.cmd ends; without it the exit code line would never run.
    // `>file echo` puts the redirection first: `echo 0>file` would redirect handle 0 instead.
    return [
      "@echo off",
      ...Object.entries(variables.set).map(([key, value]) => `set "${key}=${value}"`),
      ...variables.clear.map((key) => `set "${key}="`),
      `cd /d ${quote(cwd)}`,
      `call ${quote(claude)} ${args.map(quote).join(" ")} < ${quote(prompt)} > ${quote(out)} 2> ${quote(err)}`,
      `>${quote(exit)} echo %ERRORLEVEL%`,
      "",
    ].join("\r\n");
  }
  const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
  return [
    "#!/bin/sh",
    ...Object.entries(variables.set).map(([key, value]) => `export ${key}=${quote(value)}`),
    ...variables.clear.map((key) => `unset ${key}`),
    `cd ${quote(cwd)} || exit 1`,
    `${quote(claude)} ${args.map(quote).join(" ")} < ${quote(prompt)} > ${quote(out)} 2> ${quote(err)}`,
    `echo $? > ${quote(exit)}`,
    "",
  ].join("\n");
}

export function launcher(platform, { ps1, script, cwd }) {
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps1, "-Script", script, "-Directory", cwd],
      image: "cmd.exe",
      detached: false,
    };
  }
  return { command: "sh", args: [script], image: "sh", detached: true };
}

export const launchedPid = (stdout) => {
  const found = /^pid=(\d+)\s*$/m.exec(String(stdout ?? ""));
  return found ? Number(found[1]) : null;
};

export function changedRemotes(before, after) {
  return Object.keys(before ?? {}).filter((name) => before[name] !== null && after?.[name] !== undefined && after[name] !== null && after[name] !== before[name]);
}

const ORCHESTRATOR_FILES = ["scripts/orchestrator.mjs", "scripts/lib/orchestrator.mjs", "scripts/tidy.mjs", "scripts/check-review-recorded.mjs", "scripts/notify-telegram.mjs", "scripts/lib/deploy.mjs"];

export function sensitiveChanges(files, packageScriptsChanged) {
  const found = files.filter((file) => /^\.githooks\/|^\.github\/|^\.claude\/|^scripts\/orchestrator\//.test(file) || ORCHESTRATOR_FILES.includes(file));
  return packageScriptsChanged ? [...found, "package.json (scripts)"] : found;
}

export const dependencyChanges = (files) => files.filter((file) => file === "package.json" || file === "package-lock.json");

export const seedChanges = (files) => files.filter((file) => /^supabase\/seed[^/]*\.sql$/.test(file));

export function fill(template, values) {
  return String(template).replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    if (!(key in values)) throw new Error(`the prompt template has {{${key}}}, which has no value`);
    return String(values[key]);
  });
}

const xml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const winArg = (value) => (/\s/.test(value) ? `"${value}"` : value);

export function schedulerXml({ userId, wscript, vbs, node, script, workingDirectory, start }) {
  const repeat = "<Repetition><Interval>PT10M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>";
  const args = ["//B", "//Nologo", vbs, node, script, "tick"].map(winArg).join(" ");
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    `    <Description>${xml(`One tick of the Kektura task orchestrator (${script}) at logon and every 10 minutes, without a window.`)}</Description>`,
    "  </RegistrationInfo>",
    "  <Triggers>",
    `    <LogonTrigger><Enabled>true</Enabled><UserId>${xml(userId)}</UserId>${repeat}</LogonTrigger>`,
    `    <TimeTrigger><Enabled>true</Enabled><StartBoundary>${xml(start)}</StartBoundary>${repeat}</TimeTrigger>`,
    "  </Triggers>",
    "  <Principals>",
    `    <Principal id="Author"><UserId>${xml(userId)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>`,
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <StartWhenAvailable>true</StartWhenAvailable>",
    "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <ExecutionTimeLimit>PT20M</ExecutionTimeLimit>",
    "    <Priority>7</Priority>",
    "  </Settings>",
    '  <Actions Context="Author">',
    `    <Exec><Command>${xml(wscript)}</Command><Arguments>${xml(args)}</Arguments><WorkingDirectory>${xml(workingDirectory)}</WorkingDirectory></Exec>`,
    "  </Actions>",
    "</Task>",
    "",
  ].join("\r\n");
}

export const schtasksCreate = (xmlFile) => ["/Create", "/TN", SCHEDULER_TASK, "/XML", xmlFile, "/F"];
export const schtasksDelete = () => ["/Delete", "/TN", SCHEDULER_TASK, "/F"];

export function requiredChecks(ruleset) {
  const rule = (ruleset?.rules ?? []).find((r) => r.type === "required_status_checks");
  return (rule?.parameters?.required_status_checks ?? []).map((check) => check.context);
}

export function checksState(checks, required) {
  const seen = new Set(checks.map((check) => check.name));
  const missing = required.filter((name) => !seen.has(name));
  const pending = checks.filter((check) => check.bucket === "pending").map((check) => check.name);
  if (pending.length || missing.length) return { state: "pending", names: [...pending, ...missing] };
  const failed = checks.filter((check) => check.bucket === "fail" || check.bucket === "cancel").map((check) => check.name);
  return failed.length ? { state: "fail", names: failed } : { state: "pass", names: [] };
}

export const NOT_REVIEWED = "Reviewed commit: `<short sha>` (the fresh-context review is still ahead)";

export function withReviewedCommit(body, sha) {
  const line = sha ? `Reviewed commit: \`${sha.slice(0, 7)}\`` : NOT_REVIEWED;
  const text = String(body ?? "");
  if (/^[ \t]*Reviewed commit:.*$/m.test(text)) return text.replace(/^[ \t]*Reviewed commit:.*$/gm, line);
  return `${text.trimEnd()}\n\n## Review findings\n\n${line}\n`;
}

export const appendNote = (body, note) => `${String(body ?? "").trimEnd()}\n\n${note}\n`;

export function bodyProblems(body, number) {
  const text = withoutComments(body);
  const problems = [];
  if (!new RegExp(`^Closes #${number}[ \\t]*\\r?$`, "m").test(text)) problems.push(`no "Closes #${number}" line`);
  const specChanges = /^## Spec changes[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text);
  if (!specChanges || !specChanges[1].trim()) problems.push('an empty "Spec changes" section');
  return problems;
}

export function holdMessage({ number, step, reason, logs }) {
  return [
    `The task orchestrator (spec 0040) put #${number} on hold at the step "${step}":`,
    "",
    `> ${oneLine(reason, 1000)}`,
    "",
    `Its logs are in \`${logs}\` on the machine that runs it. Once this is settled, \`node scripts/orchestrator.mjs resume ${number}\` continues the task; \`drop ${number}\` gives it up.`,
  ].join("\n");
}

export function dropMessage({ number, step, branch, pr }) {
  return [
    `The task orchestrator (spec 0040) dropped #${number} at the step "${step}" on the owner's command and took the labels \`auto\` and \`${IN_PROGRESS}\` off it.`,
    `The branch \`${branch}\`${pr ? ` and pull request #${pr}` : ""} are left as they are.`,
  ].join(" ");
}

const clock = (ms) => (typeof ms === "number" ? new Date(ms).toISOString().replace("T", " ").slice(0, 16) : "?");

/** @param {{ state: any, paused: boolean, queue: { number: number, title: string, why: string }[] | null, stateDir: string, scheduler?: boolean | null }} view */
export function statusLines({ state, paused, queue, stateDir, scheduler }) {
  const lines = [`Orchestrator: ${paused ? "paused (resume lifts it)" : "active"}${scheduler == null ? "" : `; scheduled task: ${scheduler ? "installed" : "not installed"}`}`];
  lines.push(`State and logs: ${stateDir} (state.json, progress.ndjson, logs/)`);
  const task = state.task;
  if (task) {
    lines.push(`Current task: #${task.number} ${task.title}`);
    lines.push(`  Step: ${task.step}${task.step === "review" ? ` (review ${task.reviews} of ${MAX_REVIEWS})` : ""}, ${task.status}${task.waiting ? `: ${task.waiting}` : ""}`);
    lines.push(`  Attempts: ${task.attempts} of ${MAX_ATTEMPTS}${task.lastError ? `; last failure: ${task.lastError}` : ""}`);
    lines.push(`  Last verdict: ${task.lastVerdict ?? "none yet"}`);
    if (task.pr) lines.push(`  Pull request: #${task.pr}`);
    if (task.session) {
      lines.push(`  Session: ${task.session.sessionId} (${task.session.role}, pid ${task.session.pid ?? "?"}, started ${clock(task.session.startedAt)} UTC${task.session.resumes ? `, resumed ${task.session.resumes}x` : ""})`);
      lines.push(`  Session log: ${task.session.files.out} and ${task.session.files.err}`);
    }
    if (task.hold) {
      lines.push(`  ON HOLD since ${task.hold.at}: ${task.hold.reason} (resume ${task.number} continues it${task.hold.approve ? " and approves this head" : ""}; drop ${task.number} gives it up)`);
      if (task.hold.detail) lines.push(`  Details: ${task.hold.detail}`);
    }
  } else lines.push("Current task: none");
  lines.push("Queue (open issues labelled task and auto, oldest first):");
  if (!queue) lines.push("  (not read)");
  else if (!queue.length) lines.push("  empty");
  else for (const item of queue) lines.push(`  #${item.number} ${item.title}: ${task?.number === item.number ? "current" : item.why ? `not started, ${item.why}` : "ready"}`);
  for (const done of (state.history ?? []).slice(-3)) {
    lines.push(done.dropped ? `Dropped: #${done.number} at the step "${done.step}" at ${done.at}` : `Finished: #${done.number} through pull request #${done.pr} at ${done.at}`);
  }
  return lines;
}
