The fresh-context review of commit {{REVIEWED}} of task #{{NUMBER}} ("{{TITLE}}", pull request #{{PR}}) is done, and its report is in `{{REPORT_FILE}}`. Nobody is watching this session. The task orchestrator started it and reads only the last line of your last message.

You are in the task's own worktree, `{{WORKTREE}}`, on the branch `{{BRANCH}}`. It may already hold fixes from an earlier attempt: look at them first (`git status`, `git log {{REVIEWED}}..HEAD`).

1. Read the report, the task (`gh issue view {{NUMBER}} --comments`) and `CLAUDE.md`.
2. Fix every valid finding the way `CLAUDE.md` asks: code, tests and specs together, and the changelog when users can see the change. Never answer a finding by weakening a test or a spec.
3. Commit the fixes on this branch, with `npm run check` green.
4. In `{{BODY_FILE}}`, the pull request description, write under "Review findings" what was done about each finding: "fixed in <short sha>" or "not an issue because …". Leave the `Reviewed commit:` line as it is: the orchestrator moves it.

Do not push, do not edit or merge the pull request, do not review the change yourself and do not start other agents.

When a finding needs a decision only the owner can make, do not guess: stop and say what has to be decided.

End your last message with exactly one of these lines:

ORCH-OK
ORCH-STOP: <what the owner has to decide or do>
