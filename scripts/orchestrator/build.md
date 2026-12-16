You are building task #{{NUMBER}} of the Kektura tracker on your own: "{{TITLE}}". Nobody is watching this session. The task orchestrator started it and reads only the last line of your last message.

You are in the task's own worktree, `{{WORKTREE}}`, on the branch `{{BRANCH}}`, which starts from `origin/main`. It may already hold commits or changed files from an earlier attempt: look at them first (`git status`, `git log origin/main..HEAD`) and carry on from there.

Do the work the way `CLAUDE.md` describes it in "Workflow", steps 1 to 4, including the part of step 2 that makes the specs true:

1. Read the task with `gh issue view {{NUMBER}} --comments`, every spec it lists and the rules in `CLAUDE.md`.
2. Build it, with tests that cite the ACs of the owning spec; edit the owning specs until they mirror the code as built; add the changelog entry when users can see the change.
3. Check off every requirement of the task in the issue, or strike it with the reason: write the new issue body into a file in the folder of `{{BODY_FILE}}`, then `gh issue edit {{NUMBER}} --body-file <that file>`.
4. Commit your work on this branch, in the style of the recent commits of `origin/main`, with `npm run check` green, and leave no uncommitted or untracked file in the worktree.

The orchestrator does the rest. Do not push, do not open, edit or merge a pull request, do not review the change yourself and do not start other agents. Instead write two files:

- `{{BODY_FILE}}`: the pull request description, a copy of `.github/pull_request_template.md` with `Closes #{{NUMBER}}`, the checklist and the "Spec changes" section filled in. Leave the `Reviewed commit:` line as it is: the orchestrator fills it in after the fresh-context review.
- `{{TITLE_FILE}}`: the pull request title, one line.

When something only the owner can decide stands in the way (an open question, a requirement that cannot hold as written, anything that touches production data or settings), do not guess: stop and say what has to be decided.

End your last message with exactly one of these lines:

ORCH-OK
ORCH-STOP: <what the owner has to decide or do>
