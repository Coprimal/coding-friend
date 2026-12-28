# Autopilot Post-Implementation Loop

## Autopilot Post-Implementation Loop (`--auto` only)

This section activates **iff `--auto` is present in the current cf-tdd invocation's arguments**.

That single check is sufficient — you do NOT need to introspect whether cf-tdd was loaded transitively. Why: cf-plan owns the autopilot loop when a plan has `auto: true`, and cf-plan's contract explicitly forbids propagating `--auto` to cf-implementer (see "Autopilot note" in the Subagent Dispatch section above). So a transitively-loaded cf-tdd (e.g. cf-plan falling back to inline TDD when cf-implementer fails) will never see `--auto` in its own arguments, and this section will not fire. Direct user invocations like `/cf-tdd --auto …` always carry the flag and correctly activate this loop.

**Baseline** — before implementation starts, record every path that is already dirty together with its content, so the loop can tell the user's own changes from this task's. From the repo root, list them with `git -c core.quotePath=false status --porcelain -uall`, then note `git hash-object -- "<path>"` for each, or `deleted` when the file is gone (git cannot hash a symlink to a folder or a submodule: note the link target or the checked-out commit instead). The task **changed** a baseline path when its hash now differs from the recorded one, or the file was deleted or re-created since; the status letters cannot show this, because a file modified before the task and again during it stays ` M`. If implementation is already done and no baseline exists, the baseline is unknown: only the files this conversation created or edited (files its commands generated included) belong to the task, and every other dirty path counts as a baseline path the task did not change.

When active, after implementation completes its own verification (existing tests pass + typecheck/lint clean), run this loop instead of the standard Review Reminder:

1. **Run review** — Load `/cf-review --no-fix` (no other args — `--no-fix` keeps `review.fix`/`review.commit` config out of this loop). cf-review will analyze uncommitted changes. Count this as review round 1.

2. **Read the review status, then parse findings** — cf-review returns bullets under 4 emoji headers plus one status line in 📋 Summary.

   **Status gate — run this before you count anything.** Find the single `Review status:` line in the 📋 Summary and match it against `^Review status: (COMPLETE|PARTIAL|FAILED)( — .*)?$`:
   - `COMPLETE` → continue to the severity count below.
   - `PARTIAL` or `FAILED` → the review did not cover these changes. STOP autopilot before the commit step, surface the status line and the coverage it names as missing. Do NOT commit and do NOT auto-re-run the review.
   - Line missing, present more than once, or holding any other value (unparseable) → STOP autopilot exactly the same way.
   - **Never infer a clean review from an absence of findings.** Zero 🚨/⚠️ findings only means clean when the status line says `COMPLETE`.

   Only on `COMPLETE`, count the findings:
   - 🚨 **Critical** → must fix
   - ⚠️ **Important** → must fix
   - 💡 **Suggestions** → log only, do NOT block
   - 📋 **Summary** → coverage, uncovered scope, and the status line you just read
     If output is unparseable, STOP autopilot and surface to user.
   - A finding on a baseline path the task did not change is not this task's work: do not count it and do not fix it, even when it is the only Critical or Important one (that file stays unstaged, and a fix would rewrite the user's own change). Name it in the report (step 5). From here on, Critical/Important means the counted findings only, in the loop condition and the stall guard too.

3. **Fix loop** — If Critical or Important findings exist:
   - Read `review.maxRounds` from merged config: `~/.coding-friend/config.json` + local `.coding-friend/config.json`; **local field overrides global**. Absent, non-integer, or negative → **5**; `0` → unlimited (loop until no Critical/Important remain). A positive value is the maximum number of `/cf-review` runs (the initial review in step 1 counts as round 1).
   - Repeat while Critical/Important remain **and** review rounds used `< maxRounds` (or `maxRounds` is `0`):
     - Dispatch ONE cf-implementer with task "Fix these review findings: <verbatim Critical + Important bullets from the latest review>" (only the findings step 2 counts). Files: union of files those findings reference.
     - **Fix-task failure path** — If the fix cf-implementer returns `[CF-RESULT: failure]`, STOP autopilot immediately. Do NOT consume another review round. Surface the failure to user.
     - Otherwise, re-run `/cf-review --no-fix` (next round).
     - Apply the status gate to that review too, before counting: `PARTIAL`, `FAILED`, missing, or unparseable → STOP autopilot (no commit), same as the first review.
     - **Stall guard (only when `maxRounds` is `0`)** — Reduce each Critical/Important finding to a key = file + first sentence of the issue. If this review's key set equals the key set of any earlier review in this loop → STOP autopilot (`⚠️ Stopped — no progress`), surface all review outputs and fix attempts, ask user (same as the max-rounds path). New findings keep the loop going.
     - If it passed the gate with `Review status: COMPLETE` and no Critical/Important left (Suggestions may remain) → exit the fix loop and continue to commit.
   - Finite cap only (`maxRounds` ≥ 1): if Critical or Important still remain after `maxRounds` reviews → STOP autopilot, surface all review outputs and fix attempts, ask user.
   - Hard cap (finite `maxRounds` only): never more than `maxRounds` reviews. Do not start a fix after the last allowed review.

4. **Commit** — Only after a review passed the status gate (`Review status: COMPLETE`) with no Critical/Important remaining (Suggestions may remain):
   - Stage by path: from the repo root, `git --literal-pathspecs add -- <paths>`, where `<paths>` are the files the implementation and the fix rounds changed, generated files included: every dirty path outside the baseline, and every baseline path the task changed (staged whole, because git cannot split it by path). Baseline unknown → only the files this conversation created or edited, generated files included. Name only paths that `git -c core.quotePath=false status --porcelain -uall` lists; any other, e.g. a gitignored file, fails the commit (never `git add -f`). Quote each path for the shell; the double quotes `git status` prints around a name with a space are not part of the name. `--literal-pathspecs` goes before `add` or `commit`; without it a name such as `app/[id]/page.tsx` is read as a pattern and can match another file. For a rename name both paths, but one already removed from the index (`git mv`, `git rm`) only in `git commit`. Never `git add -A`: it also sweeps in changes that do not belong to this task, which is what `/cf-commit` forbids. Leave every other dirty path unstaged and name it in the report (step 5).
   - When `<paths>` is empty, do not commit, because `git commit -m … --` with no paths commits the whole index, including what the user had staged. Say so in the report.
   - Generate conventional commit message: `<type>(<scope>): <task summary>` where `<type>` is feat/fix/refactor/docs/chore/test based on the dominant change, `<scope>` is inferred from the changed files' directory.
   - Commit body: brief summary + any Suggestion findings logged as follow-ups.
   - `git --literal-pathspecs commit -m "$(cat <<'EOF'
<message>
EOF
)" -- <paths>` — the same paths, so anything already staged for other work stays out of the commit.
   - NEVER use `--no-verify`. NEVER include AI/Claude co-author lines (project rule #6).
   - If `git commit` fails (pre-commit hook), do NOT amend — fix the issue, re-stage by path, create a NEW commit. Repeated failure → STOP and surface to user.

5. **Report** — Print a brief summary of what was implemented, reviewed, fixed, and committed. Name the dirty paths left unstaged, the findings not counted because they are on such a path, and the baseline paths staged whole (their earlier edits are now in this commit).

**Stop conditions (only these end autopilot)**:

- Implementation fails its own verification (typecheck/test failure that cannot be auto-fixed).
- The fix cf-implementer returns `[CF-RESULT: failure]` (do not consume another review round).
- Review still has Critical or Important after `review.maxRounds` reviews (default 5), or — when it is `0` — a re-review repeats the Critical/Important set of any earlier review (no progress).
- `Review status:` is `PARTIAL` or `FAILED`, or that line is missing or unparseable — incomplete coverage never commits.
- Review output cannot be parsed.
- `git commit` fails repeatedly.
- User explicitly interrupts.

**Drift guard**: if you find yourself about to ask the user "should I commit?" or "should I run review?" while autopilot is active, that is a drift bug. Re-read this section and proceed per the loop.

**Note on propagation from cf-plan**: When cf-plan dispatches cf-implementer for an `auto: true` plan, cf-plan owns the review/fix/commit loop. cf-implementer does NOT run this loop. This Autopilot Post-Implementation Loop only fires when cf-tdd itself is the top-level skill handling the user's request.
