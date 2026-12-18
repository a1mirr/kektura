The fresh-context review of commit {{REVIEWED}} of task #{{NUMBER}} ("{{TITLE}}", pull request #{{PR}}) is done, and its report is in `{{REPORT_FILE}}`. Nobody is watching this session. The task orchestrator started it and reads only the last line of your last message.

You are in the task's own worktree, `{{WORKTREE}}`, on the branch `{{BRANCH}}`. It may already hold fixes from an earlier attempt: look at them first (`git status`, `git log {{REVIEWED}}..HEAD`). The task is in `{{ISSUE_FILE}}` (its description and the owner's comments); you have no access to GitHub.

1. Read the report, the task and `CLAUDE.md`.
2. Fix every valid finding the way `CLAUDE.md` asks: code, tests and specs together, and the changelog when users can see the change. Never answer a finding by weakening a test or a spec.
3. Commit the fixes on this branch, with `npm run check` green, and leave no uncommitted or untracked file.
4. In `{{BODY_FILE}}`, the pull request description, write under "Review findings" what was done about each finding: "fixed in <short sha>" or "not an issue because …". Leave the `Reviewed commit:` line as it is: the orchestrator moves it. If a requirement changed, update `{{REQUIREMENTS_FILE}}` (`R-1: done` or `R-2: struck: <why>`).

Do not push, do not touch GitHub, do not review the change yourself and do not start other agents. Do not install, update or remove packages: node_modules is shared with the primary checkout. When the task needs a dependency change, make it only in package.json and package-lock.json if you can do that without an install, otherwise stop and say which package is needed; the orchestrator holds every dependency change for the owner.

When a finding needs a decision only the owner can make, do not guess: stop and say what has to be decided.

End your last message with exactly one of these lines:

ORCH-OK
ORCH-STOP: <what the owner has to decide or do>
