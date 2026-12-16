# 0040: Task orchestrator

Status: Done
Owner code: `scripts/orchestrator.mjs`, `scripts/lib/orchestrator.mjs`, `scripts/orchestrator/build.md`, `scripts/orchestrator/fix.md`,
`scripts/orchestrator/continue.md`, `scripts/orchestrator/review.md`, `scripts/orchestrator/hidden.vbs`, `.gitignore`

## Goal

The orchestrator carries a task issue that the owner marked for it through the workflow of `CLAUDE.md` (worktree, build,
specs, pull request, fresh-context review, fixes, CI, merge, clean-up) without a person driving each step. The building and
the reviewing are headless Claude Code sessions; everything else is git and `gh`. It works in short ticks with its state on
disk, so a crash, a closed laptop or a reboot loses no work and repeats no step, and where it cannot go on by the rules it
stops and asks.

## Behaviour

### The queue

- **AC-1**: The queue is the open issues labelled both `task` and `auto`, oldest first (by creation). The owner alone puts
  `auto` on an issue. One task is worked on at a time: a tick takes the next ready issue only when there is no current task,
  and a task on hold blocks the queue until it is resumed (AC-16). An issue labelled `in progress` (someone is on it) or whose
  "Open questions" section has any content once HTML comments are dropped is not started, and `status` says why for each.

### Ticks and steps

- **AC-2**: `node scripts/orchestrator.mjs tick` advances the current task by at most one step and exits; there is no process
  that stays. The steps, in the order of `CLAUDE.md` "Workflow":
  1. `start`: `git fetch origin`, the label `in progress` on the issue, a worktree `.claude/worktrees/<N>-<slug>` on a new
     branch `tasks/<N>-<slug>` (the slug is the title in lower case, at most 40 characters, cut at a word) from `origin/main`,
     and a `node_modules` junction to the primary checkout's;
  2. `build`: the builder session (AC-3) builds the task, makes the specs true, adds the changelog entry, commits, and writes
     the pull request description (from `.github/pull_request_template.md`) and its title into the task's folder of the state;
  3. `check`: the worktree is clean, the branch has a commit of its own, the description has `Closes #N` and a filled "Spec
     changes" section, the title is there, and `npm run check` passes (its output goes to the logs);
  4. `publish`: the description (with its `Reviewed commit:` line, AC-6) goes up first, then the branch is pushed, and a draft
     pull request is opened with `gh pr create --draft --base main --head <branch> --title … --body-file …`; then a review
     when the description's reviewed commit does not cover the head (AC-6), otherwise CI;
  5. `review` and `fix` (AC-6); 6. `ci` (AC-7); 7. `update` (AC-8); 8. `merge` (AC-9); 9. `cleanup` (AC-10).

  A session that says it is done but left uncommitted files, no commit of its own, or no usable description puts the task on
  hold.

### The Claude sessions

- **AC-3**: The builder (steps `build` and `fix`) and the reviewer (step `review`) are `claude -p --output-format json`
  sessions started in the task's worktree, so the repository's hooks (the Stop gate, the worktree guard) apply to them. The
  session id is chosen beforehand (`--session-id <uuid>`); it, the start time and the boot (AC-13) are written to the state
  before the launch, the pid right after it. The session runs detached from the tick: a script in `.claude/orchestrator/logs/`
  feeds it its prompt on stdin and writes its output, its error output and its exit code to files there. On Windows the
  script is a batch file started by `wscript.exe` with `scripts/orchestrator/hidden.vbs`, which runs it with no window and
  without taking the focus and lives as long as it does (its pid is the one recorded); elsewhere `sh`. A tick only looks at a
  running session (the exit-code file, the pid) and never waits for one; a session that has run for more than four hours is
  stopped and counts as a failed attempt.
- **AC-4**: A session gets no MCP servers (`--strict-mcp-config` without `--mcp-config`, and
  `ENABLE_CLAUDEAI_MCP_SERVERS=false`), only the repository's own settings (`--setting-sources project`, so no user-level or
  `settings.local.json` permissions), `--permission-mode acceptEdits`, and `--permission-prompts none` (whatever is not
  allowed is denied, nothing waits for an answer). Its commands are an explicit allowlist. Both get the reading tools,
  `ls`, `cat`, `head`, `tail`, `wc`, `grep` and the reading `gh` commands (`issue view`, `pr view`/`diff`/`checks`,
  `run view`/`list`); the builder also the file tools, `npm run`, `npm test`, `npx tsc`/`eslint`/`vitest`, `git`,
  `gh issue list`, `gh pr list` and `gh issue edit` of its own task; the reviewer only the reading `git` commands and
  `npm run check`. `git push`, `gh pr merge`, anything with `--admin` and `gh api` are denied to
  both. The variables of the Telegram bot and Supabase are not passed to a session, and a marker variable is
  (AC-21). The reviewer runs as the `fresh-reviewer` agent (`--agent fresh-reviewer`) and its prompt is only `#N, base branch
  origin/main`.
- **AC-5**: The prompts are files: `scripts/orchestrator/build.md` and `scripts/orchestrator/fix.md` (filled with the task's
  number, title, worktree, branch, the description's file and, for a fix, the reviewed commit and the report), `continue.md`
  for a resumed session, and `review.md`, which the reviewer gets as an addition to its system prompt. A builder session ends
  with the line `ORCH-OK` or `ORCH-STOP: <what the owner has to decide>`, the reviewer with `ORCH-REVIEW: no findings`,
  `ORCH-REVIEW: findings` or `ORCH-STOP: <why>` (and, when the diff touches `supabase/migrations/`, a line
  `ORCH-MIGRATIONS: compatible` or `ORCH-MIGRATIONS: not compatible: <why>` before it). The tick reads the verdict from the
  JSON result; an error result, a missing or wrong verdict line or no result at all is a failed attempt.

### Review, CI and merge

- **AC-6**: The reviewed commit is the head when the review started; the review must leave the head and the tree as they were,
  or the task is held. Its report is saved in the task's folder, and the description's `Reviewed commit:` line names the
  reviewed commit (before any review it reads `` `<short sha>` (the fresh-context review is still ahead) ``, which CI's
  "Review recorded" does not accept). No findings: a note is added to the description and the task goes on to `publish`.
  Findings: a fix session fixes them and answers the rest in the description, then `check` and `publish`. Whether another
  review is needed is the rule of "Review recorded" (spec 0022 AC-5, `scripts/check-review-recorded.mjs`): anything but
  Markdown changed by the branch after the reviewed commit (files that arrive by merging `origin/main` do not count). At most
  three reviews are started for a task; a fourth puts it on hold, and resuming it allows one more.
- **AC-7**: The `ci` step looks at CI once per tick with `gh pr checks <n> --json …`, never `--watch`. It waits while a
  required check of the ruleset ("Protect main", `.github/rulesets/protect-main.json`) is missing or running; a skipped one
  counts as passed. A failed "Review recorded" while the description covers the head is re-run alone (`gh run rerun <run>
  --job <job>`: it reads the description when it runs); while the description does not cover the head, the task goes back
  to `publish` and from there to a review. Other failures re-run the failed jobs (`gh run rerun <run>
  --failed`) twice; the third failure puts the task on hold. A pull request whose head is not the local head goes back to
  `publish`.
- **AC-8**: The `update` step: when `origin/main` is not an ancestor of the branch, it is merged in (`git merge --no-edit
  origin/main`), and the task goes through `check` and `publish` again (no new review for what arrives from `main`). A
  conflict is aborted (`git merge --abort`) and puts the task on hold; a merge left half done by an interrupted tick is aborted
  first.
- **AC-9**: The `merge` step merges only an open pull request whose head is the local head, whose required checks all passed,
  whose branch is not behind `origin/main` and whose description's reviewed commit covers the head; a pull request that
  changes a file under `supabase/migrations/` also needs `ORCH-MIGRATIONS: compatible` from the last review (a merge deploys,
  spec 0026). Otherwise it goes back to the step that is missing (`ci`, `update`, `publish`) or, for a migration, on hold. A
  draft is marked ready (`gh pr ready`), then `gh pr merge <n> --merge --match-head-commit <full sha of the head>`; never
  `--admin`, never a push to `main`.
- **AC-10**: The `cleanup` step, once GitHub says the pull request is merged: `git fetch origin`; the remote and the local
  branch must be contained in `origin/main` (otherwise hold); open pull requests based on the branch are retargeted to `main`;
  the remote branch is deleted (`git push origin --delete`); the worktree is detached at `origin/main` and the local branch
  deleted with `git branch -d`; the label `in progress` comes off; `scripts/tidy.mjs --apply` runs from the primary
  checkout. Neither the label nor a failure of `tidy` (journaled) stops the clean-up of a merged task. The task then leaves the
  state for its history.

### State and locking

- **AC-11**: The state lives in `.claude/orchestrator/` of the primary checkout (found from any worktree through git's common
  directory), ignored by git (`.gitignore`, and a `.gitignore` of `*` in the folder itself, so the worktree guard lets the
  builder write the description there): `state.json`, written to a temporary file and renamed over the old one after every
  change; `progress.ndjson`, a journal that is only appended to (every pick, step done, failure, session started, gone or
  resumed, interruption, hold); `logs/` with each session's prompt, script, output, error output and exit code and the
  output of `npm run check`; `tasks/<N>/` with the description, the title and the review reports. A `state.json` that is not
  JSON stops the tick with a message instead of starting over.
- **AC-12**: Only one tick runs at a time: it takes `.claude/orchestrator/lock` with `fs.openSync(…, "wx")` and writes its pid,
  boot and time into it; a second tick finds it and exits. A lock whose process is gone, or from another boot, is taken over;
  an unreadable lock is left alone for a minute (its tick may be writing it), then taken over. The lock is removed when the
  tick ends.

### Continuing after a crash or a reboot

- **AC-13**: The boot is the time the machine started, `Date.now() - os.uptime() * 1000`, rounded to the minute; two boots
  within two minutes of each other are the same. A process recorded under another boot is gone, whatever its pid is now; under
  the same boot the pid must exist (on Windows with the expected program name, `wscript.exe` for a session and `node.exe` for
  a tick, since a pid can be reused).
- **AC-14**: A Claude step whose session is gone without an exit code is continued once with `--resume <session id>` and the
  prompt of `continue.md`. A resumed session that ends without a verdict, or is lost again, starts the step over with a new
  session, which counts as a failed attempt.
- **AC-15**: Every other step reconciles with git and GitHub before it acts and does only what is missing: a worktree that
  already has the branch is used, a local branch gets a worktree, an `origin` branch that nobody here has puts the task on
  hold; the pull request of the branch is reused (never a second one); the branch is pushed only when `origin` is behind it,
  and a branch on `origin` with commits the local one lacks puts the task on hold (never a forced push); a pull request already
  merged goes straight to `cleanup` (never a second merge); a closed one puts the task on hold. A step that was running when its
  tick stopped is journaled as interrupted before it runs again.

### Holds

- **AC-16**: The task goes on hold, with the reason, when: a step fails three times in a row, the review limit is reached
  (AC-6), a tool call of a session was denied (the result's `permission_denials`), a session ends with `ORCH-STOP`, or the next
  move is the owner's (a conflict, a closed pull request, foreign commits, a migration not found compatible, a session's work
  that is not committed). The hold is written to the state and the journal, commented on the issue with `gh issue comment`
  (the step, the reason with local paths replaced, where the logs are, and the `resume` command), and sent through
  `notify()` of `scripts/notify-telegram.mjs` when the bot of spec 0017 is configured (`TELEGRAM_BOT_TOKEN` and
  `TELEGRAM_CHAT_ID` from the environment or the primary checkout's `.env.local`; never printed). While a task is on hold a tick
  does nothing else; `resume <N>` lifts it, with a new session and the attempts at zero; a task held at `check` goes back to the
  session step that wrote the work (`build` or `fix`).

### Commands

- **AC-17**: `pause` makes every tick do nothing (a running session is not stopped); `resume` without a number lifts the
  pause, `resume <N>` the hold of task N; either refuses when there is nothing to lift.
- **AC-18**: `status` shows whether the orchestrator is paused, whether the scheduled task is installed (on Windows), where the
  state and the logs are, the current task with its step, status, attempts and last failure, the last verdict, the pull
  request, the session (id, role, pid, start, resumes, log files) and the hold, the queue with the reason an issue is not
  started, and the last tasks finished.
- **AC-19**: `tick --dry-run` reads (git, `gh`, `git fetch` included, the state) and prints the issue it would take and the first
  change the step would make, then stops: it takes no lock and writes no state, journal or file, and starts nothing.
- **AC-20**: `install` (Windows only) registers the Task Scheduler task "Kektura orchestrator" from an XML definition: a tick at
  the user's logon and every 10 minutes from the moment of the install, repeated indefinitely, one at a time
  (`IgnoreNew`), also on battery and as soon as possible after a missed start, as the user, with least privilege, and a tick that runs for an hour is stopped. Its action
  is `wscript.exe //B //Nologo scripts/orchestrator/hidden.vbs <node> scripts/orchestrator.mjs tick` in the primary checkout,
  so no console window appears and nothing takes the focus. `uninstall` deletes the task.
- **AC-21**: The commands that change something refuse to run in a session the orchestrator started (the marker variable of
  AC-4), so a session cannot drive the orchestrator; there is no npm script for it either (sessions may run `npm run`).

## Out of scope

Choosing which issues are `auto` (the owner labels them); answering a session's question or a hold (the owner does, then
`resume`); fixing a red CI by itself (it re-runs and then stops); several tasks at once; machines other than Windows for the
scheduler (the ticks themselves are plain Node and git); the Supabase advisors and seed regeneration, which stay manual
(`CLAUDE.md` step 7).

## Notes

- **Running it.** From the primary checkout, after it is up to date (`git merge --ff-only origin/main`, which the worktree
  guard allows on `main`): `node scripts/orchestrator.mjs status` shows everything; `tick --dry-run` shows what the next tick
  would do; `tick` does it. `install` once to let Task Scheduler run the ticks (`schtasks /Query /TN "Kektura orchestrator"`
  shows it), `uninstall` to take it off; `pause` and `resume` stop and start it without touching the scheduler. Then put
  `auto` on a task whose open questions are settled.
- **Checking the continuation after a reboot.** While a build session runs (`status` shows its pid), restart Windows and log
  on: the logon tick finds the old boot, journals `session-gone` and `session-resumed` with the same session id in
  `progress.ndjson`, and `status` shows the resumed session. A tick killed in the middle of a step shows `interrupted` in the
  journal before the step runs again.
- Windows' Fast Startup turns a shutdown into a hibernation of the system: the boot time stays the same, but every process of
  the user is gone. That is why the pid is checked even when the boot is the same.
- The sessions start through `hidden.vbs` rather than as a `detached` child of the tick: a detached process has no console
  at all, and each console program it starts (git, npm) would open a window of its own; under `hidden.vbs` they share one
  console that is never shown.
- The sessions use the machine's own Claude Code login. A tick started from inside another Claude Code session passes that
  session's environment on; the scheduled task has the user's plain environment.
- The orchestrator merges on the owner's standing permission of `CLAUDE.md` step 7, under its conditions; the rules it follows
  are those of specs 0021 (pull requests, worktrees, clean-up), 0022 (the review and "Review recorded"), 0026 (a merge
  deploys) and 0034 (tasks).

## Coverage

| AC | Test |
| --- | --- |
| AC-1 | `tests/orchestrator.test.ts` (labels, order, `in progress`, open questions with and without comments), `tests/orchestrator-flow.test.ts` (the oldest ready issue is taken, the reasons when none is, nothing new while a task is on hold) |
| AC-2 | `tests/orchestrator-flow.test.ts` (one step per tick from `start` to `cleanup`, the order in the journal, a session's work without a description held), `tests/orchestrator.test.ts` (branch names, the description's checks) |
| AC-3 | `tests/orchestrator.test.ts` (the arguments, the batch file, the launcher; the launcher run for real with a stand-in for `claude`: prompt on stdin, arguments intact, output, error output and exit code in their files), `tests/orchestrator-flow.test.ts` (session id, boot and pid in the state, a running session only looked at, the four-hour limit) |
| AC-3, AC-4 (a real session) | manual (it needs the machine's Claude Code login and spends tokens): put `auto` on a small task, run `tick` twice, and check that `status` shows the build session and that its log in `.claude/orchestrator/logs/` ends with a JSON result carrying a verdict; `claude -p --strict-mcp-config --output-format stream-json --verbose` with the same flags lists no MCP server in its first line. Last checked: never recorded. |
| AC-4 | `tests/orchestrator.test.ts` (the flags, both allowlists and the denied commands, the environment, the reviewer's agent), `tests/orchestrator-flow.test.ts` (the reviewer's prompt is only the number and the base) |
| AC-5 | `tests/orchestrator.test.ts` (the verdict lines, the JSON result, the prompt files and their placeholders) |
| AC-6 | `tests/orchestrator.test.ts` (the `Reviewed commit:` line), `tests/orchestrator-flow.test.ts` (findings, a fix and a second review; a Markdown-only fix goes to CI; the limit and resuming it) |
| AC-7 | `tests/orchestrator.test.ts` (required, missing, running, skipped and failed checks), `tests/orchestrator-flow.test.ts` (waiting, re-running "Review recorded", re-running failed jobs twice, then the hold) |
| AC-8 | `tests/orchestrator-flow.test.ts` (merging `origin/main`, a conflict aborted and held) |
| AC-9 | `tests/orchestrator-flow.test.ts` (the merge with the full head, the draft made ready, no merge while CI is not green, the branch is behind or the head is not reviewed, migrations), `tests/orchestrator.test.ts` (the required checks are the ruleset's) |
| AC-10 | `tests/orchestrator-flow.test.ts` (the clean-up commands in order, the task in the history) |
| AC-11 | `tests/orchestrator.test.ts` (temporary file and rename, the journal, the folder's own `.gitignore`, a broken `state.json`, `.gitignore`) |
| AC-12 | `tests/orchestrator.test.ts` (a living holder, a dead one, another boot, an unreadable lock) |
| AC-13 | `tests/orchestrator.test.ts` (the boot time and the tolerance), `tests/orchestrator-flow.test.ts` (a session of another boot is gone) |
| AC-13, AC-14 (a real reboot) | manual (it needs a reboot of the machine): follow "Checking the continuation after a reboot" in the Notes. Last checked: never recorded. |
| AC-14 | `tests/orchestrator-flow.test.ts` (resumed with the same session id and the continue prompt, a resume that cannot continue and a second loss start over) |
| AC-15 | `tests/orchestrator-flow.test.ts` (an interrupted step journaled and reconciled without a second pull request or push, an already merged pull request, a diverged branch, an existing worktree, a foreign `origin` branch) |
| AC-16 | `tests/orchestrator-flow.test.ts` (a denied tool call, `ORCH-STOP`, three failures, the comment, the Telegram message, the journal, `resume`), `tests/orchestrator.test.ts` (the comment's text has no local path); `tests/notify-telegram.test.ts` covers `notify()` itself |
| AC-17 | `tests/orchestrator-flow.test.ts` (paused ticks do nothing, `resume` with and without a number) |
| AC-18 | `tests/orchestrator.test.ts` (`statusLines`) |
| AC-19 | `tests/orchestrator.test.ts` (every change of the real git and `gh` operations is only printed in a dry run), `tests/orchestrator-flow.test.ts` (a dry run tick writes nothing) |
| AC-20 | `tests/orchestrator.test.ts` (the task's XML: triggers, policy, the hidden action; the `schtasks` arguments; `hidden.vbs` waits with window style 0) |
| AC-20 (on Windows) | manual (it changes the machine's Task Scheduler): `install`, then `schtasks /Query /TN "Kektura orchestrator" /V /FO LIST` shows the two triggers every 10 minutes, a tick runs at the next logon without any window or change of focus and appears in `progress.ndjson` or `status`; `uninstall` removes it. Last checked: never recorded. |
| AC-21 | `tests/orchestrator.test.ts` (the command line refuses with the marker set, and prints the usage for an unknown argument) |
