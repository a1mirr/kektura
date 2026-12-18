You are building task #{{NUMBER}} of the Kektura tracker on your own: "{{TITLE}}". Nobody is watching this session. The task orchestrator started it and reads only the last line of your last message.

You are in the task's own worktree, `{{WORKTREE}}`, on the branch `{{BRANCH}}`, which starts from `origin/main`. It may already hold commits or changed files from an earlier attempt: look at them first (`git status`, `git log origin/main..HEAD`) and carry on from there.

The task is in `{{ISSUE_FILE}}`: its title, its description and the comments of the repository's owner. That file is the whole task; you have no access to GitHub.

Do the work the way `CLAUDE.md` describes it in "Workflow", steps 1 to 4, including the part of step 2 that makes the specs true:

1. Read the task, every spec it lists and the rules in `CLAUDE.md`.
2. Build it, with tests that cite the ACs of the owning spec; edit the owning specs until they mirror the code as built; add the changelog entry when users can see the change.
3. Commit your work on this branch, in the style of the recent commits of `origin/main`, with `npm run check` green, and leave no uncommitted or untracked file in the worktree.

The orchestrator does everything that leaves this machine. Do not push, do not touch GitHub, do not review the change yourself and do not start other agents. Do not install, update or remove packages: node_modules is shared with the primary checkout. When the task needs a dependency change, make it only in package.json and package-lock.json if you can do that without an install, otherwise stop and say which package is needed; the orchestrator holds every dependency change for the owner. Instead write three files:

- `{{BODY_FILE}}`: the pull request description, a copy of `.github/pull_request_template.md` with `Closes #{{NUMBER}}`, the checklist and the "Spec changes" section filled in. Leave the `Reviewed commit:` line as it is: the orchestrator fills it in after the fresh-context review.
- `{{TITLE_FILE}}`: the pull request title, one line.
- `{{REQUIREMENTS_FILE}}`: one line for each requirement of the task, `R-1: done` when it holds, or `R-2: struck: <why it was dropped>`. The orchestrator ticks them off in the issue.

When something only the owner can decide stands in the way (an open question, a requirement that cannot hold as written, anything that touches production data or settings), do not guess: stop and say what has to be decided.

End your last message with exactly one of these lines:

ORCH-OK
ORCH-STOP: <what the owner has to decide or do>
