# 0040: Task orchestrator

Status: Done
Owner code: `scripts/orchestrator.mjs`, `scripts/lib/orchestrator.mjs`, `scripts/orchestrator/build.md`, `scripts/orchestrator/fix.md`,
`scripts/orchestrator/continue.md`, `scripts/orchestrator/review.md`, `scripts/orchestrator/hidden.vbs`,
`scripts/orchestrator/start-hidden.ps1`, `.gitignore`

## Goal

The orchestrator carries a task issue that the owner marked for it through the workflow of `CLAUDE.md` (worktree, build,
specs, pull request, fresh-context review, fixes, CI, merge, clean-up) without a person driving each step. The building and
the reviewing are headless Claude Code sessions; everything that leaves the machine (pushes, GitHub, the merge) is the
orchestrator's own git and `gh`. It works in short ticks with its state on disk, so a crash, a closed laptop or a reboot loses
no work and repeats no step, and where it cannot go on by the rules it stops and asks.

## Behaviour

### The queue

- **AC-1**: The queue is the open issues labelled both `task` and `auto`, oldest first (by creation). The owner alone puts
  `auto` on an issue. One task is worked on at a time: a tick takes the next ready issue only when there is no current task,
  and a task on hold blocks the queue until it is resumed (AC-16). An issue is not started, and `status` says why for each,
  when it is labelled `in progress` (someone is on it), was opened by someone other than the repository's owner, carries a
  comment by someone other than the owner (AC-4), or has an "Open questions" section with any content once HTML comments are
  dropped.

### Ticks and steps

- **AC-2**: `node scripts/orchestrator.mjs tick` advances the current task by at most one step and exits; there is no process
  that stays. The steps, in the order of `CLAUDE.md` "Workflow":
  1. `start`: `git fetch origin`, the label `in progress` on the issue, a worktree `.claude/worktrees/<N>-<slug>` on a new
     branch `tasks/<N>-<slug>` (the slug is the title in lower case, at most 40 characters, cut at a word) from `origin/main`,
     and a `node_modules` junction to the primary checkout's;
  2. `build`: the builder session (AC-3) reads the task from the file the orchestrator wrote (AC-4), builds it, makes the
     specs true, adds the changelog entry, commits, and writes into the task's folder of the state the pull request
     description (from `.github/pull_request_template.md`), its title, and a line per requirement (`R-1: done` or
     `R-2: struck: <why>`);
  3. `check`: the worktree is clean, the branch has a commit of its own, the description has `Closes #N` and a filled "Spec
     changes" section, the title is there, and `npm run check` passes (its output goes to the logs);
  4. `publish`: a branch that changes what runs with the orchestrator's, CI's or git's rights is held first (AC-16); the
     session's requirement lines are applied to the issue (`- [ ]` becomes `- [x]`, a struck one is crossed out with its
     reason; a requirement the issue does not have is journaled); the description (with its `Reviewed commit:` line, AC-6)
     goes up, then the branch is pushed, and a draft pull request is opened with
     `gh pr create --draft --base main --head <branch> --title … --body-file …`; then a review when the description's reviewed
     commit does not cover the head (AC-6), otherwise CI;
  5. `review` and `fix` (AC-6); 6. `ci` (AC-7); 7. `update` (AC-8); 8. `merge` (AC-9); 9. `cleanup` (AC-10).

  A session that says it is done but left uncommitted files, no commit of its own, or no usable description puts the task on
  hold.

### The Claude sessions

- **AC-3**: The builder (steps `build` and `fix`) and the reviewer (step `review`) are `claude -p --output-format json`
  sessions started in the task's worktree, so the repository's hooks (the Stop gate, the worktree guard) apply to them. The
  session id is chosen beforehand (`--session-id <uuid>`); it, the start time, the boot (AC-13), the head and the state of the
  remotes (AC-4) are written to the state before the launch, the pid right after it. The folder a session reads its input
  from exists before the launch and is given to it with `--add-dir`: the task's folder for the builder, and for the reviewer
  `tasks/<N>/review-input/`, which holds only its two files (AC-4), not the earlier review reports. The session runs apart
  from the tick: a script in
  `.claude/orchestrator/logs/` feeds it its prompt on stdin and writes its output, its error output and its exit code to
  files named after the task, the step and the session id (a resume gets its own), so a file of an earlier session is never
  read as this one's. On Windows the script is a batch file that `scripts/orchestrator/start-hidden.ps1` starts through WMI
  (`Win32_Process.Create`, window hidden): the process is created by the WMI service, outside the tick's process tree and
  outside the job in which Task Scheduler runs the tick, so the end of the tick or the task's time limit (AC-20) does not stop
  it; WMI returns its pid, and its console programs (git, npm) share its hidden console. Elsewhere it is `sh` in a process
  group of its own. A tick only looks at a running session (the exit-code file, the pid) and never waits for one; a session
  that has run for more than four hours is stopped and counts as a failed attempt.
- **AC-4**: A session is not a sandbox: whatever it runs (`npm run check` runs the tests, which are code of the branch) runs
  with the user's rights, and its allowlist governs only Claude's own tool calls. The boundary is therefore what a session
  reads, and neither session has GitHub access of its own. Before every builder session the orchestrator writes
  `tasks/<N>/issue.md`: the issue's title and body and the comments of the repository's owner, nothing else. Before every
  review it writes the same text to `tasks/<N>/review-input/issue.md` and the pull request description to
  `tasks/<N>/review-input/pull-request.md`, and `review.md` tells the reviewer to read those wherever its brief says
  `gh issue view` or `gh pr view`. An issue opened by someone else is not queued (AC-1); a comment or a review by anyone other
  than the owner on the issue or the pull request puts the task on hold (AC-16) before every session (the review included)
  and again before the verdict of any session is accepted, which is then discarded, because anyone can write on a public
  repository. The flags: no MCP
  servers (`--strict-mcp-config` without `--mcp-config`, and `ENABLE_CLAUDEAI_MCP_SERVERS=false`), only the repository's own
  settings (`--setting-sources project`, so no user-level or `settings.local.json` permissions),
  `--permission-mode acceptEdits`, and `--permission-prompts none` (whatever is not allowed is denied, nothing waits for an
  answer). Its commands are an explicit allowlist, matched by Claude Code from the start of the command: both get the reading
  tools, `ls`, `cat`, `head`, `tail`, `wc`, `grep`, and the reading `git` subcommands (`status`, `log`, `diff`, `show`,
  `rev-parse`, `ls-files`, `merge-base`); the builder also the file tools, `git add`, `git commit`, `git restore`, `git rm`,
  `git mv`, `git stash` (with `push`, `pop`, `list`), `git branch --show-current`, `mkdir`, the named
  `npm run` scripts `check`, `typecheck`, `lint`, `test`, `build`, `types:gen`, `types:check`, `testdb:start`, `testdb:reset`
  and `testdb:stop`, `npm test`, `npx tsc --noEmit`, `npx eslint` and `npx vitest run` (each with or without arguments) and
  `node scripts/build-data.mjs` (trail data, spec 0004), but nothing that installs packages: the worktree's `node_modules` is a
  junction to the primary checkout's, so an install would change the primary's; the reviewer instead
  `git branch --show-current`, `git fetch origin` (with or without `main`) and `npm run check`. Every command the
  prompts and the reviewer's brief tell a session to run is on its role's list. Denied to both: `git push`, `git -C`,
  `git -c`, `git remote`, `git config`, `git grep` (its `-O`, also bundled as `-nO…`, and `--open-files-in-pager`, also abbreviated as `--op…`, start a
  program; the Grep tool and `grep` search instead), a `git` command with `--output` (also abbreviated: it writes any
  file), `npm install`, `npm i` and
  `npm ci`, `gh pr merge`, `gh api` and a `gh` command with `--admin` (a search for the text `--admin` stays allowed); neither may push, merge, fetch from another remote, add a worktree, change git's
  configuration or write to GitHub (a requirement is marked by the orchestrator, AC-2). Behind that: the variables of the
  Telegram bot and Supabase are cleared in the session's script; the marker variable `KEKTURA_ORCHESTRATOR_SESSION` is set,
  and while it is set the `pre-push` hook refuses every push (spec 0021 AC-12) and the orchestrator itself refuses to run
  (AC-21); the refs of every remote other than `origin` (the deploy remote) are listed when a session starts and when it ends
  or is found gone, and a change puts the task on hold with an alert (AC-16). The code of the branch that the orchestrator runs
  itself, `npm run check` in the `check` step, runs the same way: with the marker set, the same variables cleared, and the
  remotes listed before and after it. The reviewer runs as the `fresh-reviewer` agent (`--agent fresh-reviewer`) and its
  prompt is only `#N, base branch origin/main`.
- **AC-5**: The prompts are files: `scripts/orchestrator/build.md` and `scripts/orchestrator/fix.md` (filled with the task's
  number, title, worktree, branch, the task's file, the requirements file, the description's file and, for a fix, the reviewed
  commit and the report), `continue.md` for a resumed session, and `review.md` (filled with the reviewer's two files), which
  the reviewer gets as an addition to its system prompt. A builder session ends with the line `ORCH-OK` or `ORCH-STOP: <what the owner has to decide>`, the reviewer
  with `ORCH-REVIEW: no findings`, `ORCH-REVIEW: findings` or `ORCH-STOP: <why>` (and, when the diff touches
  `supabase/migrations/`, a line `ORCH-MIGRATIONS: compatible` or `ORCH-MIGRATIONS: not compatible: <why>` before it). The
  tick reads the verdict from the JSON result; an error result, a missing or wrong verdict line or no result at all is a failed
  attempt.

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
  counts as passed. A pull request whose head is not the local head goes back to `publish`; so does a failed "Review
  recorded" while the description does not cover the head (from there to a review). Any other failure, "Review recorded"
  included (it reads the description when it runs), gets one `gh run rerun <run> --failed` in that tick, counted; after two
  re-runs the third failure puts the task on hold.
- **AC-8**: The `update` step: when `origin/main` is not an ancestor of the branch, it is merged in (`git merge --no-edit
  origin/main`), and the task goes through `check` and `publish` again (no new review for what arrives from `main`). The commit
  of `origin/main` being merged is written to the state before the merge, so a tick that stopped after the merge but before it
  recorded the next step finds the branch containing it and goes on to `check`, never straight to `merge`. A conflict is
  aborted (`git merge --abort`) and puts the task on hold; a merge that fails without a conflict is a failed attempt; a merge
  left half done by an interrupted tick is aborted first.
- **AC-9**: The `merge` step merges only an open pull request whose head is the local head, whose required checks all passed,
  whose branch is not behind `origin/main` and whose description's reviewed commit covers the head; otherwise it goes back to
  the step that is missing (`ci`, `update`, `publish`). Two kinds of change are held before the merge until `resume <N>`
  approves that head: a change to `supabase/seed*.sql`, since a deploy does not apply seeds and the owner does by hand
  (`deploy/README.md`, "After the seeds change"); and a change under `supabase/migrations/` without `ORCH-MIGRATIONS:
  compatible` from the last review (a merge deploys, spec 0026). A draft is marked ready (`gh pr ready`), then
  `gh pr merge <n> --merge --match-head-commit <full sha of the head>`; never `--admin`, never a push to `main`.
- **AC-10**: The `cleanup` step, once GitHub says the pull request is merged: `git fetch origin`; the remote and the local
  branch must be contained in `origin/main` (otherwise hold); open pull requests based on the branch are retargeted to `main`;
  the remote branch is deleted (`git push origin --delete`); the worktree is detached at `origin/main` and the local branch
  deleted with `git branch -d`; the label `in progress` comes off; `scripts/tidy.mjs --apply` runs from the primary
  checkout. Neither the label nor a failure of `tidy` (journaled) stops the clean-up of a merged task. The task then leaves the
  state for its history.

### State and locking

- **AC-11**: The state lives in `.claude/orchestrator/` of the primary checkout (found from any worktree through git's common
  directory), ignored by git (`.gitignore`, and a `.gitignore` of `*` in the folder itself, so the worktree guard lets the
  builder write there): `state.json`, written to a temporary file and renamed over the old one after every change;
  `progress.ndjson`, a journal that is only appended to (every pick, step done, failure, session started, gone or resumed,
  interruption, hold with its local details, failed `tidy`, dropped task); `paused` (AC-17); `logs/` with each session's
  prompt, script, output, error output and exit code and the output of `npm run check`; `tasks/<N>/` with the task's file for
  the builder, the description, the title, the requirement lines, the review reports and `review-input/` (AC-4). A
  `state.json` that is not JSON stops the tick with a message instead of starting over.
- **AC-12**: Only one tick runs at a time: it takes `.claude/orchestrator/lock` with `fs.openSync(…, "wx")` and writes its pid,
  boot and time into it; a second tick finds it and exits. A lock whose process is gone, or from another boot, is taken over;
  an unreadable lock is left alone for a minute (its tick may be writing it), then taken over. The lock is removed when the
  tick ends.

### Continuing after a crash or a reboot

- **AC-13**: The boot is the time the machine started, `Date.now() - os.uptime() * 1000`, rounded to the minute; two boots
  within two minutes of each other are the same. A process recorded under another boot is gone, whatever its pid is now; under
  the same boot the pid must exist (on Windows with the expected program name, `cmd.exe` for a session and `node.exe` for a
  tick, since a pid can be reused).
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

- **AC-16**: The task goes on hold, with the reason, when: a step fails three times in a row; the review limit is reached
  (AC-6); a tool call of a session was denied (the result's `permission_denials`); a session ends with `ORCH-STOP`; someone
  other than the owner wrote on the issue or the pull request (checked before every session and before its verdict is
  accepted, AC-4); the issue is closed or no longer labelled both `task` and `auto` (the owner took it back), checked before
  the start, before every session and its verdict, before the push, before a CI re-run, before merging `origin/main` and before
  the merge (a session's verdict is then discarded); a remote other than `origin` changed while a session or `npm run check`
  ran (an alert: the comment and the Telegram message start with `ALERT:`); the branch changes `.githooks/`, `.github/`, `.claude/`, the orchestrator's own files (`scripts/orchestrator.mjs`,
  `scripts/lib/orchestrator.mjs`, `scripts/orchestrator/`) or the scripts it runs (`scripts/tidy.mjs`,
  `scripts/check-review-recorded.mjs`, `scripts/notify-telegram.mjs`, `scripts/lib/deploy.mjs`) or the `scripts` of
  `package.json` (before the push); the branch changes `package.json` or `package-lock.json` (before the push, "needs owner:
  dependency change": the owner installs in the primary checkout, then `resume` approves that head); a seed or a migration is to be merged (AC-9); or the next move is the owner's (a conflict, a
  closed pull request, foreign commits, a session's work that is not committed). The hold is written to the state and the
  journal (with the full denied commands), commented on the issue with `gh issue comment` (the step, the reason with local paths
  replaced, where the logs are, and the `resume` and `drop` commands), and sent through `notify()` of `scripts/notify-telegram.mjs` when the
  bot of spec 0017 is configured (`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` from the environment or the primary checkout's
  `.env.local`; never printed); the comment and the message name only the tools of denied calls, never their commands. While a
  task is on hold a tick does nothing else; `resume <N>` lifts it, with a new session and the attempts at zero, and for a hold
  about the files of AC-9 or of this AC approves the head it was about (a new head is held again); a task held at `check` goes
  back to the session step that wrote the work (`build` or `fix`).

### Commands

- **AC-17**: `pause` writes the file `.claude/orchestrator/paused`, apart from `state.json`, so a tick that saves its state
  cannot lose it. A tick checks it when it starts and before each change it makes (every write through git or `gh`, the
  worktree, `npm run check`, a launch): a pause given while a tick runs stops it before its next change, and the step goes on
  after `resume`. A running session is not stopped. `resume` without a number removes the file, `resume <N>` lifts the hold
  of task N; either refuses when there is nothing to lift.
- **AC-18**: `status` shows whether the orchestrator is paused, whether the scheduled task is installed (on Windows), where the
  state and the logs are, the current task with its step, status, attempts and last failure, the last verdict, the pull
  request, the session (id, role, pid, start, resumes, log files) and the hold with its local details, the queue with the
  reason an issue is not started, and the last tasks finished or dropped.
- **AC-19**: `tick --dry-run` reads (git, `gh`, `git fetch` included, the state) and prints the issue it would take and the first
  change the step would make, then stops: it takes no lock and writes no state, journal or file, and starts nothing.
- **AC-20**: `install` (Windows only) registers the Task Scheduler task "Kektura orchestrator" from an XML definition: a tick at
  the user's logon and every 10 minutes from the moment of the install, repeated indefinitely, one at a time (`IgnoreNew`),
  also on battery and as soon as possible after a missed start, as the user, with least privilege; a tick that runs for 20
  minutes is stopped (a session is not, AC-3). Its action is `wscript.exe //B //Nologo scripts/orchestrator/hidden.vbs <node>
  scripts/orchestrator.mjs tick` in the primary checkout, whose files it registers even when run from a worktree (it refuses
  when the primary checkout does not have them yet), so no console window appears and nothing takes the focus. `uninstall`
  deletes the task.
- **AC-21**: Every command but `status` refuses to run in a session the orchestrator started (the marker variable of AC-4),
  `tick --dry-run` and `drop` included, so a session cannot drive the orchestrator; there is no npm script for it either.
- **AC-22**: `drop <N>` gives up the current task N, on hold or not: a session of it that still runs is stopped, the labels
  `auto` (so the next tick does not take it straight back) and `in progress` come off the issue, a short comment on the issue
  says so, and the task leaves the state for its history as dropped (journaled with its step, branch and pull request). The
  branch, the worktree and the pull request are left as they are. It takes the tick lock, so it waits for a running tick, and
  refuses a number that is not the current task.

## Out of scope

Choosing which issues are `auto` (the owner labels them); answering a session's question or a hold (the owner does, then
`resume`); fixing a red CI by itself (it re-runs and then stops); several tasks at once; a sandbox for the sessions (AC-4 says
why the input is the boundary instead); machines other than Windows for the scheduler (the ticks themselves are plain Node
and git); the Supabase advisors and applying seeds, which stay manual (`CLAUDE.md` step 7).

## Notes

- **Running it.** From the primary checkout, after it is up to date (`git merge --ff-only origin/main`, which the worktree
  guard allows on `main`): `node scripts/orchestrator.mjs status` shows everything; `tick --dry-run` shows what the next tick
  would do; `tick` does it. `install` once to let Task Scheduler run the ticks (`schtasks /Query /TN "Kektura orchestrator"`
  shows it), `uninstall` to take it off; `pause` and `resume` stop and start it without touching the scheduler; `drop <N>`
  gives up a task that should not go on. Then put `auto` on a task whose open questions are settled.
- **Checking the continuation after a reboot.** While a build session runs (`status` shows its pid), restart Windows and log
  on: the logon tick finds the old boot, journals `session-gone` and `session-resumed` with the same session id in
  `progress.ndjson`, and `status` shows the resumed session. A tick killed in the middle of a step shows `interrupted` in the
  journal before the step runs again.
- Windows' Fast Startup turns a shutdown into a hibernation of the system: the boot time stays the same, but every process of
  the user is gone. That is why the pid is checked even when the boot is the same.
- Task Scheduler runs a task's process in a job object and ends everything in it when the task stops; a child started with
  `detached` stays in the job. That is why a session is created through WMI. A process created by WMI without its own
  environment gets the user's environment from the profile, not the tick's, which is why the session's script sets the
  marker and clears the secret variables itself.
- The sessions use the machine's own Claude Code login.
- The orchestrator merges on the owner's standing permission of `CLAUDE.md` step 7, under its conditions; the rules it follows
  are those of specs 0021 (pull requests, worktrees, clean-up), 0022 (the review and "Review recorded"), 0026 (a merge
  deploys) and 0034 (tasks).

## Coverage

| AC | Test |
| --- | --- |
| AC-1 | `tests/orchestrator.test.ts` (labels, order, `in progress`, an issue opened or commented on by someone else, open questions with and without comments), `tests/orchestrator-flow.test.ts` (the oldest ready issue is taken, the reasons when none is, nothing new while a task is on hold) |
| AC-2 | `tests/orchestrator-flow.test.ts` (one step per tick from `start` to `cleanup`, the order in the journal, the requirement lines applied to the issue, a session's work without a description held), `tests/orchestrator.test.ts` (branch names, the description's checks, the requirement lines) |
| AC-3 | `tests/orchestrator.test.ts` (the arguments, the batch file, the WMI launcher; the launch run for real with a stand-in for `claude`: prompt on stdin, arguments intact, the marker set, output, error output and exit code in their files), `tests/orchestrator-flow.test.ts` (session id, boot, pid and remotes in the state, the task's folder made before the launch, the reviewer's own input folder with `--add-dir`, a file per session, a running session only looked at, the four-hour limit) |
| AC-3, AC-4 (a real session) | manual (it needs the machine's Claude Code login and spends tokens): put `auto` on a small task, run `tick` twice, and check that `status` shows the build session and that its log in `.claude/orchestrator/logs/` ends with a JSON result carrying a verdict; `claude -p --strict-mcp-config --output-format stream-json --verbose` with the same flags lists no MCP server in its first line. Last checked: never recorded. |
| AC-4 | `tests/orchestrator.test.ts` (the flags; both allowlists, with the denied commands, matched the way Claude Code matches rules against pushes, `git -C`/`-c`, remotes, configuration, merges, worktrees, `git grep -O`, GitHub reads and writes and other scripts; every command of the prompts and the reviewer's brief allowed for its role; no install command in the builder's list, and the narrowed denies leave a plain search for `-O` or `--admin` alone; the variables set and cleared; the task's file holds only the owner's text; `npm run check` run for real with the marker set; the reviewer's agent), `tests/orchestrator-flow.test.ts` (a dependency change held for the owner; the reviewer's files and their place in its system prompt, no `gh` in its allowlist; a stranger's comment or review holds the task before a session, the review session included, and after one, discarding its verdict; a remote changed by a session or by `npm run check` holds the task with an alert; the reviewer's prompt is only the number and the base); `tests/git-hooks.test.ts` covers the `pre-push` refusal (spec 0021 AC-12) |
| AC-5 | `tests/orchestrator.test.ts` (the verdict lines, the JSON result, the prompt files and their placeholders, the commands they ask for) |
| AC-6 | `tests/orchestrator.test.ts` (the `Reviewed commit:` line), `tests/orchestrator-flow.test.ts` (findings, a fix and a second review; a Markdown-only fix goes to CI; a head or tree changed during the review held; the limit and resuming it) |
| AC-7 | `tests/orchestrator.test.ts` (required, missing, running, skipped and failed checks), `tests/orchestrator-flow.test.ts` (waiting; one re-run per tick, "Review recorded" counted with the rest, the hold on the third failure; back to `publish` for another head or an uncovered description) |
| AC-8 | `tests/orchestrator-flow.test.ts` (merging `origin/main`, a conflict aborted and held, a half-done merge aborted first, the merged commit written down before the merge, a tick that stopped after the merge goes on to `check`), `tests/orchestrator.test.ts` (against real repositories: behind `main`, a conflict seen as a merge in progress until aborted, the merged `main` contained in the branch) |
| AC-9 | `tests/orchestrator-flow.test.ts` (the merge with the full head, the draft made ready, no merge while CI is not green, the branch is behind or the head is not reviewed; seeds and migrations held and approved), `tests/orchestrator.test.ts` (the required checks are the ruleset's, seeds recognised) |
| AC-10 | `tests/orchestrator-flow.test.ts` (the clean-up commands in order, pull requests retargeted, a branch not in `origin/main` held, a failed `tidy` journaled, the task in the history), `tests/orchestrator.test.ts` (against real repositories: what `origin/main` contains) |
| AC-11 | `tests/orchestrator.test.ts` (temporary file and rename, the journal, the folder's own `.gitignore`, a broken `state.json`, `.gitignore`) |
| AC-12 | `tests/orchestrator.test.ts` (a living holder, a dead one, another boot, an unreadable lock) |
| AC-13 | `tests/orchestrator.test.ts` (the boot time and the tolerance), `tests/orchestrator-flow.test.ts` (a session of another boot is gone) |
| AC-13, AC-14 (a real reboot) | manual (it needs a reboot of the machine): follow "Checking the continuation after a reboot" in the Notes. Last checked: never recorded. |
| AC-14 | `tests/orchestrator-flow.test.ts` (resumed with the same session id and the continue prompt, a resume that cannot continue and a second loss start over) |
| AC-15 | `tests/orchestrator-flow.test.ts` (an interrupted step journaled and reconciled without a second pull request or push, an already merged pull request, a closed one, a diverged branch, an existing worktree, a foreign `origin` branch), `tests/orchestrator.test.ts` (against real repositories: the branch and its worktree, `origin` none, the same, behind or diverged) |
| AC-16 | `tests/orchestrator-flow.test.ts` (a dependency change held before the push and approved by `resume`, a denied tool call with only the tool names in public and the commands in the journal, `ORCH-STOP`, three failures, a changed remote with an alert, an unreadable remote not taken for a change, an issue closed during a session discarding its result, an issue closed or taken off `task` or `auto` before the start, the push, a CI re-run, an update and the merge, sensitive files held before the push and approved by `resume`, a task held at `check` resumed in its session step), `tests/orchestrator.test.ts` (the comment's text has no local path and names `resume` and `drop`, sensitive files and package scripts recognised against real repositories, scripts changed only on `main` not taken for the branch's); `tests/notify-telegram.test.ts` covers `notify()` itself |
| AC-17 | `tests/orchestrator-flow.test.ts` (paused ticks do nothing; a pause given during a tick stops it before its next change and survives its save; `resume` with and without a number), `tests/orchestrator.test.ts` (the pause file apart from `state.json`) |
| AC-18 | `tests/orchestrator.test.ts` (`statusLines`, finished and dropped tasks included) |
| AC-19 | `tests/orchestrator.test.ts` (every change of the real git and `gh` operations is only printed in a dry run), `tests/orchestrator-flow.test.ts` (a dry run tick writes nothing) |
| AC-20 | `tests/orchestrator.test.ts` (the task's XML: triggers, policy, the 20-minute limit, the hidden action; the `schtasks` arguments; the primary checkout's paths from a worktree; `hidden.vbs` waits with window style 0) |
| AC-20 (on Windows) | manual (it changes the machine's Task Scheduler): `install`, then `schtasks /Query /TN "Kektura orchestrator" /V /FO LIST` shows the two triggers every 10 minutes, a tick runs at the next logon without any window or change of focus and appears in `progress.ndjson` or `status`; a session started from a scheduled tick lives > 60 min while `schtasks /Query /TN "Kektura orchestrator" /V` shows the task not Running; `uninstall` removes it. Last checked: never recorded. |
| AC-21 | `tests/orchestrator.test.ts` (every command but `status`, `tick --dry-run` and `drop` included, refuses with the marker set; the usage for an unknown argument) |
| AC-22 | `tests/orchestrator-flow.test.ts` (a held task dropped: both labels off, the comment, nothing done to the branch or the pull request, the history and the journal, the next issue taken; a running session stopped; a number that is not the current task refused), `tests/orchestrator.test.ts` (the comment's text) |
