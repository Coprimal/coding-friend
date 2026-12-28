# Autopilot mode (`--auto`)

#### Autopilot Per-Phase Loop (`--auto` only)

When the plan was created with `--auto` (or has `auto: true` in frontmatter), each phase runs through this loop. The orchestrator MUST follow it exactly and MUST NOT ask the user for confirmation between phases.

1. **Dispatch tasks** — Run all tasks in the phase with the Sequential or Parallel phases protocol in `${CLAUDE_PLUGIN_ROOT}/skills/cf-plan/modes/execute.md` (Read it now if you have not already), including its **Progress checkpoint rule** on every task (`⬜ TODO` → `🔄 IN PROGRESS` → `✅ DONE`; never skip `🔄 IN PROGRESS`) and normal retry (max 1 per task). A task ends ❌ FAILED after retry → STOP autopilot, mark the phase ❌ FAILED in the plan file, surface the failure, ask "Continue from next phase, retry this phase, or stop?". Do NOT silently skip.
   - **Baseline** — before the phase's first task, record every path that is already dirty together with its content. From the repo root, list them with `git -c core.quotePath=false status --porcelain -uall` (`-uall` lists every untracked file, so a folder that was already untracked cannot hide a file the phase adds to it), then note `git hash-object -- "<path>"` for each, or `deleted` when the file is gone (git cannot hash a symlink to a folder or a submodule: note the link target or the checked-out commit instead).
     - This phase **changed** a baseline path when its hash now differs from the recorded one, or the file was deleted or re-created since. The status letters cannot show this: a file modified before the phase and again during it stays ` M`. Steps 3 and 5 use this definition.
     - Retrying the same phase in this session keeps the phase's first baseline, because a new one would record the failed attempt's leftovers as changes from before the phase.
     - **Baseline unknown** (a phase resumed in a new session after some of its tasks ran, or the record was lost): record a baseline at once, before the next task or review. Leave out of it only the dirty paths the phase can claim: a path an implementer reported changing or a ✅ DONE task created or edited (its diff shows that task's work; a task merely naming the path is not enough), files a build step or hook generated from that work, and the plan's own documents. Record every other dirty path with its hash as above. From then on it counts as a baseline path this phase did not change, in steps 3 and 5 and in the check after the commit, unless its hash changes later. Without this record, that check would take the user's own files for the phase's and commit them.
   - **Commit-per-task mode** (`commitPerTask: true` in plan frontmatter; absent/false → skip this bullet) — **phaseBase**: phase has no ✅ DONE task yet (incl. ❌ FAILED / 🔄 IN PROGRESS with nothing committed) → record fresh `phaseBase=$(git rev-parse HEAD)` before its first task AND write `phaseBase: <sha>` to the README frontmatter (orchestrator edit; rides along in the first task commit). Phase already has a ✅ DONE task → reuse frontmatter `phaseBase`; missing → STOP autopilot and ask the user for the phase's base commit (never guess). `[parallel]` phases run their tasks **sequentially** here (a per-task commit takes every changed path outside the baseline, so it would take a sibling task's files), so the file-overlap guard is unnecessary. After each task's `🔄 IN PROGRESS` → `✅ DONE` flip (flip first so it rides along): stage by path (step 5), then commit `<type>(<scope>): phase <N>/<M> task <i>/<K> <task-title>` — `<i>` = 1-based task position in this phase, `<K>` = task count in this phase. Example: `feat(ui): phase 3/4 task 1/5 add toggle`. Commit rules: step 5 (task titles may contain backticks — use its quoted-heredoc form). Body optional and short.

2. **Run review** — Once all tasks in the phase reach ✅ DONE, Load `/cf-review --no-fix` (no other args — `--no-fix` keeps `review.fix`/`review.commit` config out of this loop). The uncommitted diff is this phase's work plus any baseline leftovers (prior phases are already committed). (If `review.withCodex: true` is set in the config, cf-review automatically adds a Codex second-opinion review and merges both — no flag needed here.) Count this as review round 1.
   - **Commit-per-task mode** — the work is already committed, so run `/cf-review <phaseBase>..HEAD` (the phase's commit range) instead. Never pass `--fix`/`--commit` with a range. External reviewers (`review.with*`, e.g. `review.withCodex`) do NOT run on a range target — only the native review covers the phase.
   - **Plan branch** (frontmatter `branch:` set, not commit-per-task): resolve `<root>` with `git rev-parse --show-toplevel` yourself, then run `/cf-review --no-fix <root>` (the literal absolute path) instead — the default target would include earlier phases' commits. External reviewers do not run on a path target. See Review target in `${CLAUDE_PLUGIN_ROOT}/skills/cf-plan/modes/branch.md`.

3. **Read the review status, then parse findings** — cf-review returns bullets under 4 emoji headers plus one status line in 📋 Summary.

   **Status gate — run this before you count anything.** Find the single `Review status:` line in the 📋 Summary and match it against `^Review status: (COMPLETE|PARTIAL|FAILED)( — .*)?$`:
   - `COMPLETE` → the required coverage happened; continue to the severity count below.
   - `PARTIAL` or `FAILED` → the review did not cover this phase. STOP autopilot before the commit step: mark the phase ❌ FAILED in the plan file (revert the README phase row for big plans if already flipped), surface the status line and the coverage it names as missing, ask the user. Do NOT commit and do NOT auto-re-run the review.
   - Line missing, present more than once, or holding any other value (unparseable) — or the review output itself cannot be reliably parsed → STOP autopilot exactly the same way.
   - **Never infer a clean review from an absence of findings.** Zero 🚨/⚠️ findings only means clean when the status line says `COMPLETE`.

   Only on `COMPLETE`, count the findings:
   - 🚨 **Critical** → must fix
   - ⚠️ **Important** → must fix
   - 💡 **Suggestions** → log only, do NOT block
   - 📋 **Summary** → coverage, uncovered scope, and the status line you just read
   - A finding on a baseline path this phase did not change (its hash still equals the recorded one) is not this phase's work: do not count it and do not fix it, even when it is the only Critical or Important one (that file stays unstaged, and a fix would rewrite the user's own change). Name it in the phase summary line. From here on, Critical/Important means the counted findings only, in the stop conditions too.

4. **Fix loop** — If counted Critical or Important findings exist:
   - Read `review.maxRounds` from merged config: `~/.coding-friend/config.json` + `CF_CONFIG_FILE` (default `.coding-friend/config.json`); **local field overrides global**. Absent, non-integer, or negative → **5**; `0` → unlimited (loop until no Critical/Important remain). A positive value is the maximum number of `/cf-review` runs per phase (the initial review in step 2 counts as round 1).
   - Repeat while counted Critical/Important remain **and** review rounds used `< maxRounds` (or `maxRounds` is `0`):
     - Dispatch ONE cf-implementer call with task: "Fix these review findings: <verbatim Critical + Important bullets from the latest review>" (only the findings step 3 counts). Files: union of files those findings reference.
     - **Fix-task failure path** — fix cf-implementer returns `[CF-RESULT: failure]` → STOP autopilot immediately, without consuming another review round. Mark phase ❌ FAILED (big plans: revert README phase row ✅ DONE → ❌ FAILED if already flipped). Surface the failure to user.
     - Otherwise, re-run `/cf-review --no-fix` (next round).
       - **Commit-per-task mode** — first, if the fix changed any path, stage by path and commit `<type>(<scope>): phase <N>/<M> review fixes` (staging and commit rules: step 5). Then re-review the same range: `/cf-review <phaseBase>..HEAD`.
       - **Plan branch** (not commit-per-task) — re-review the same path target: `/cf-review --no-fix <root>`.
     - Apply the status gate to that review too, before counting: `PARTIAL`, `FAILED`, missing, or unparseable → STOP autopilot (no commit).
     - Passed the gate with `Review status: COMPLETE` and no counted Critical/Important left (Suggestions may remain) → exit the fix loop and continue to commit.
     - **Stall guard** (only when `maxRounds` is `0`) — reduce each counted Critical/Important finding to a key = file + first sentence of the issue. A re-review's key set equals the key set of any earlier review in this loop → no progress: STOP autopilot, mark phase ❌ FAILED (revert README phase row for big plans), surface ALL review outputs and fix attempts, ask user (same as the max-rounds path). Message: `⚠️ Stopped — no progress`. New findings keep the loop going.
   - Finite cap: Critical or Important still remain after `maxRounds` reviews → STOP autopilot, mark phase ❌ FAILED (revert README phase row for big plans), surface ALL review outputs and fix attempts, ask user.
   - Hard cap (finite cap only): never more than `maxRounds` reviews per phase. Do not start a fix after the last allowed review — that review is the gate.

5. **Commit the phase** — Only after a review passed the status gate (`Review status: COMPLETE`) with no Critical/Important remaining (Suggestions may remain):
   - **Stage by path** (every commit in this loop) — from the repo root, `git --literal-pathspecs add -- <paths>`, never `git add -A`: that also sweeps in changes that do not belong to the phase, which is what `/cf-commit` forbids. Take `<paths>` only from what `git -c core.quotePath=false status --porcelain -uall` lists at commit time: naming any other path (a gitignored plan file, a planned file that was never created) fails the commit.
     - **Stage**: every listed path outside the baseline (files the implementers changed or created, files a build step or hook generated); every baseline path this phase changed (hash comparison, step 1; staged whole, because git cannot split it by path); and the plan's own documents (the files in the plan folder, e.g. progress flips) that git status lists, whether or not they were in the baseline.
     - **Leave unstaged**: every other baseline path, even one a task of this phase lists, because the phase did not change it.
     - **Summary line**: in the phase summary line you print after the commit, name the baseline paths left unstaged and the baseline paths staged whole (their earlier edits are now in this commit).
     - **Path syntax**: quote each path for the shell. The double quotes `git status` prints around a name with a space are not part of the name. `--literal-pathspecs` goes before `add` or `commit`; without it a name such as `app/[id]/page.tsx` is read as a pattern and can match another file. Never `git add -f`: a gitignored path stays out of the commit.
     - **Rename**: both the old and the new path belong to `<paths>`. A path already removed from the index (`git mv`, `git rm`) makes `git add` fail, so name it only in `git commit`.
     - **Baseline unknown**: the baseline recorded at resume (step 1) applies here like any other. If none was recorded, record it now by the same rule, before staging.
     - **Nothing to stage**: when `<paths>` is empty, do not commit, because `git commit -m … --` with no paths commits the whole index, including what the user had staged. Say so in the phase summary line and continue as if the commit had succeeded.
   - Message: `<type>(<scope>): phase <N>/<M> <phase-name>` — `<type>` = dominant change (feat/fix/refactor/docs/chore/test), `<scope>` = inferred from the changed files' directory, `<N>` = this phase's number, `<M>` = total phase count (small plan → `1/1`), `<phase-name>` = phase title. Example: `feat(cli): phase 2/4 add config loader`. Never omit the `phase N/M` marker — it ties each commit to its plan phase.
   - Commit body: bulleted list of completed tasks + any Suggestion-level findings logged as follow-ups.
   - `git --literal-pathspecs commit -m "$(cat <<'EOF'
<message>
EOF
)" -- <paths>` — the same paths, so anything the user staged before the phase stays out of the commit.
   - **After the commit** — no change made by the phase may be left in the working tree, because the next phase's review would pick it up as its own. Run the same `git status` command again: a listed path is the phase's when it is outside the baseline, or is a baseline path whose hash differs from the recorded one. Such a path is usually one the pre-commit hook regenerated and staged itself → `git --literal-pathspecs add -- <path>` clears it; still listed after that → commit it by path as `chore(plan): phase <N>/<M> bookkeeping`. Outside commit-per-task mode, step 6's flips come after this commit and stay uncommitted: the next phase's commit takes the README flip, and after the final phase the README flip and `status: done` are left for the user to commit.
   - **Commit rules** (every commit in this loop — task, review-fix, bookkeeping, phase): NEVER use `--no-verify`. NEVER include AI/Claude co-author lines (project rule #6). `git commit` fails (pre-commit hook) → do NOT amend — fix, re-stage by path, create a NEW commit; repeated failure → STOP and surface to user.
   - **Commit-per-task mode** — No phase commit (tasks and review fixes are already committed). First apply step 6's plan bookkeeping flips (big-plan README phase row ✅ DONE; final phase → `status: done`) so they land here. Then, if a path the phase changed is still dirty (e.g. plan-file edits), stage by path and commit `chore(plan): phase <N>/<M> bookkeeping`; otherwise commit nothing. Baseline leftovers alone are not a reason to commit.

6. **Advance** — Now that the commit succeeded, finalize plan bookkeeping (commit-per-task mode: already done in step 5 — skip to the next phase). Small plans: per-task ✅ DONE flips already happened at checkpoint time; nothing extra. **Big plans**: flip the phase row in `README.md` to ✅ DONE in THIS step, NOT at the last-task-DONE checkpoint (see "Autopilot override" in `${CLAUDE_PLUGIN_ROOT}/skills/cf-plan/modes/execute.md`). **Final phase** (all task/phase rows now ✅ DONE) → also apply execute.md's "Plan done (frontmatter `status:`)" flip: `status: done` (and body `**Status:** ✅ DONE` for big plans). Then IMMEDIATELY proceed to the next phase. Do NOT ask "Continue? (y/n)". Do NOT prompt for anything.

**Stop conditions (only these end autopilot)**:

- Task fails after its 1 retry.
- The fix cf-implementer returns `[CF-RESULT: failure]`.
- Review still has Critical or Important after `review.maxRounds` reviews (default 5), or — when it is `0` — a re-review repeats the Critical/Important set of any earlier review (no progress).
- `Review status:` is `PARTIAL` or `FAILED`, or that line is missing or unparseable — incomplete coverage never commits.
- Review output cannot be parsed.
- `git commit` (task, review-fix, bookkeeping, or phase commit) fails repeatedly after fix attempts.
- User explicitly interrupts.
- All phases reach ✅ DONE in plan file.

**Review call**: always pass `--no-fix` to `/cf-review` on the uncommitted target, even when an older plan's embedded contract says "no extra args" — config `review.fix`/`review.commit` must never run inside this loop. Exception: a plan with `branch:` (not commit-per-task) reviews the path target `/cf-review --no-fix <root>` (`<root>` = the literal output of `git rev-parse --show-toplevel`), not the default one.

**Unlimited rounds**: `review.maxRounds: 0` = unlimited with the no-progress stall guard, even when an older plan's embedded contract does not say so.

**Staging**: stage by path (step 5), never `git add -A`, even when an older plan's embedded contract says `git add -A`.

**Drift guard**: about to ask the user "should I commit?" or "should I continue to the next phase?" while running an autopilot plan → that is a drift bug. Re-read the `## AUTOPILOT` section in the plan file and proceed per the contract.

### AUTOPILOT CONTRACT block

Only when `--auto`. Copy this entire block **verbatim** into `README.md` only (small and big plans), replacing the template placeholder. Big-plan `phase-N-*.md` files get the short pointer from the phase template instead — never a second copy of this block. Omit the whole section when `auto: false`.

```markdown
## AUTOPILOT (IMPORTANT — DO NOT DEVIATE EVEN IN LONG CONVERSATIONS)

This plan was created with `--auto`. When resuming or continuing this plan, follow this contract exactly. Do NOT ask the user for confirmation between phases.

**Per-phase loop:**

1. Dispatch all tasks in the current phase using the standard cf-implementer protocol (sequential or parallel as marked). **Progress checkpoints are mandatory:** before each dispatch flip the task `⬜ TODO` → `🔄 IN PROGRESS`; on `[CF-RESULT: success]` flip `🔄 IN PROGRESS` → `✅ DONE` — never skip `🔄 IN PROGRESS`, even under autopilot. Apply normal retry rules. A task ends ❌ FAILED after retry → STOP autopilot, mark it ❌ FAILED in the plan file (big plans: revert the `README.md` phase row from ✅ DONE to ❌ FAILED if already flipped), report to user.
   - **Baseline:** before the phase's first task, record each path that is already dirty (from the repo root: `git -c core.quotePath=false status --porcelain -uall`) with its content hash (`git hash-object -- "<path>"`, or `deleted` when the file is gone). The phase **changed** a baseline path when its hash now differs from the recorded one, or the file was deleted or re-created since; the status letters cannot show this, because a file modified before the phase and again during it stays ` M`. Retrying the phase in the same session keeps its first baseline. Baseline unknown (phase resumed in a new session after some of its tasks ran) → record one at once, before the next task or review: leave out only what the phase can claim (paths an implementer reported changing or a ✅ DONE task created or edited, not merely named; files generated from that work; the plan's own documents) and record every other dirty path with its hash. Those count as baseline paths the phase did not change, in steps 3 and 5 and in the check after the commit, unless their hash changes later.
   - **Commit-per-task mode** (only when frontmatter has `commitPerTask: true`): phase has no ✅ DONE task yet → record fresh `phaseBase=$(git rev-parse HEAD)` before its first task and write `phaseBase: <sha>` to the README frontmatter (rides along in the first task commit); phase already has a ✅ DONE task → reuse frontmatter `phaseBase` (missing → STOP and ask the user for the phase's base commit; never guess). Run `[parallel]` phases sequentially (a per-task commit takes every changed path outside the baseline, so it would take a sibling task's files). After each task's `🔄 IN PROGRESS` → `✅ DONE` flip, stage by path and commit `<type>(<scope>): phase <N>/<M> task <i>/<K> <task-title>` (`<i>` = task position in this phase, `<K>` = task count in this phase, e.g. `feat(ui): phase 3/4 task 1/5 add toggle`), using the quoted-heredoc form `git --literal-pathspecs commit -m "$(cat <<'EOF' ... EOF)" -- <paths>` (titles may contain backticks). Staging and commit rules: step 5.
2. After all tasks in the phase reach ✅ DONE, run `/cf-review --no-fix` (no other arguments; `--no-fix` keeps `review.fix`/`review.commit` config out of this loop) — it reviews everything not yet committed, which is this phase's work plus any baseline leftovers. This is review round 1.
   - **Commit-per-task mode:** run `/cf-review <phaseBase>..HEAD` instead (never with `--fix`/`--commit`). External reviewers (`review.with*`) do not run on a range target.
   - **Plan branch** (frontmatter `branch:` set, not commit-per-task): resolve `<root>` with `git rev-parse --show-toplevel` yourself, then run `/cf-review --no-fix <root>` (the literal absolute path) instead — the default target would include earlier phases' commits. External reviewers do not run on a path target.
3. Read the review status **before** counting findings. Find the single `Review status:` line in the 📋 Summary:
   - `PARTIAL`, `FAILED`, missing, or unparseable → STOP autopilot, mark the phase ❌ FAILED (and revert the README phase row if applicable), report the coverage the status line names as missing. Do NOT commit. Never infer a clean review from an absence of findings — zero findings only counts when the status says `COMPLETE`.
   - `Review status: COMPLETE` → parse review findings:
     - 🚨 **Critical** and ⚠️ **Important** → must be fixed.
     - 💡 **Suggestions** → log them in the upcoming commit body, do NOT block.
     - A finding on a baseline path this phase did not change (same hash as recorded) → do not count it and do not fix it, even when it is the only Critical or Important one (the file stays unstaged); name it in the phase summary line. From here on, Critical/Important means the counted findings only, in the stop conditions too.
4. If counted Critical/Important findings exist:
   - Read `review.maxRounds` from config (local `.coding-friend/config.json` overrides global `~/.coding-friend/config.json` at the field; default **5**; `0` = unlimited, stop when a re-review repeats the Critical/Important set of any earlier review (no progress)) — the maximum `/cf-review` runs per phase (initial + fix re-reviews).
   - Repeat while counted Critical/Important remain and review rounds used < `maxRounds` (or `maxRounds` is `0`):
     - Dispatch one cf-implementer call with a fix task that lists the latest Critical/Important findings verbatim (only the findings step 3 counts). Files: union of files those findings reference.
     - Fix cf-implementer returns `[CF-RESULT: failure]` → STOP autopilot immediately (do NOT consume another review round), mark the phase ❌ FAILED (and revert the README phase row if applicable), surface the failure to user.
     - Otherwise, re-run `/cf-review --no-fix`.
       - **Commit-per-task mode:** first, if the fix changed any path, stage by path (step 5) and commit `<type>(<scope>): phase <N>/<M> review fixes`; then re-review `/cf-review <phaseBase>..HEAD`.
       - **Plan branch** (not commit-per-task): re-review the same path target, `/cf-review --no-fix <root>`.
     - Apply the same status gate to that review; `PARTIAL`, `FAILED`, missing, or unparseable → STOP autopilot without committing.
     - `Review status: COMPLETE` with no counted Critical/Important → continue to commit.
     - `maxRounds` is `0` and a re-review reports the same counted Critical/Important set (file + first sentence of each issue) as any earlier review in this phase → no progress: STOP autopilot, mark phase ❌ FAILED (and revert the README phase row if applicable), report all review outputs to user.
   - Finite cap: Critical/Important still present after `maxRounds` reviews → STOP autopilot, mark phase ❌ FAILED (and revert the README phase row if applicable), report all review outputs to user.
   - Finite cap: never exceed `review.maxRounds` reviews per phase. Do not start a fix after the last allowed review.
5. Once a review passed the status gate (`Review status: COMPLETE`) and has no Critical/Important:
   - **Stage by path** (every commit): from the repo root, `git --literal-pathspecs add -- <paths>`, never `git add -A`, which also sweeps in changes that do not belong to the phase. Take `<paths>` only from what the Baseline's `git status` command lists at commit time (naming any other path, e.g. a gitignored plan file, fails the commit; never `git add -f`): every path outside the baseline, every baseline path this phase changed (staged whole; git cannot split it by path), and the plan's own documents (the files in the plan folder). Quote each path for the shell; the double quotes `git status` prints around a name with a space are not part of it. Without `--literal-pathspecs` (before `add` or `commit`), `app/[id]/page.tsx` is read as a pattern and can match another file. For a rename, both paths (one already removed from the index by `git mv` or `git rm` goes only in `git commit`). Leave every other baseline path unstaged, even one a task lists. Name the baseline paths left unstaged and those staged whole in the phase summary line. On a resumed phase, use the baseline recorded at resume (none recorded → record it now by step 1's rule, before staging). `<paths>` empty → do not commit, because `git commit -m … --` with no paths commits the whole index, including what the user had staged; say so in the phase summary line and continue as if the commit had succeeded.
   - `git --literal-pathspecs commit -m "<type>(<scope>): phase <N>/<M> <phase-name>" -- <paths>` (the same paths, so anything staged before the phase stays out; conventional commit; `<N>` = this phase's number, `<M>` = total phases, e.g. `feat(cli): phase 2/4 add config loader`). Body lists tasks completed + any Suggestion-level findings intentionally left as follow-ups.
   - After the commit no change made by the phase may be left in the working tree, because the next phase's review would pick it up as its own. Run the same `git status` command again: a path outside the baseline, or a baseline path whose hash differs from the recorded one (e.g. regenerated by the pre-commit hook) → `git --literal-pathspecs add -- <path>`; still listed → commit it by path as `chore(plan): phase <N>/<M> bookkeeping`. Outside commit-per-task mode, the README phase-row flip is made after this commit: the next phase's commit takes it, and after the final phase it and `status: done` stay uncommitted for the user.
   - Commit rules (every commit): NEVER use `--no-verify`. NEVER include AI/Claude co-author lines (project rule #6). On hook failure fix, re-stage by path, NEW commit (never amend).
   - **Commit-per-task mode:** no phase commit. First do the plan bookkeeping flips (big-plan README phase row ✅ DONE; final phase → `status: done`) so they land here. Then, if a path the phase changed is still dirty (e.g. plan-file edits), stage by path and commit `chore(plan): phase <N>/<M> bookkeeping`; otherwise nothing.
6. Immediately proceed to the next phase. Do NOT ask "Continue? (y/n)". The user already authorized autopilot at plan approval.

**Stop conditions (only these):**

- Task fails after its 1 retry.
- The fix cf-implementer returns `[CF-RESULT: failure]` (do not consume another review round).
- Review still has Critical or Important after `review.maxRounds` reviews (default 5), or — when it is `0` — a re-review repeats the Critical/Important set of any earlier review (no progress).
- `/cf-review` reports `Review status:` `PARTIAL` or `FAILED`, or that line is missing, duplicated, or unparseable.
- Review output from `/cf-review` cannot be reliably parsed.
- `git commit` (task, review-fix, bookkeeping, or phase commit) fails repeatedly after attempted hook fixes.
- User explicitly interrupts (Ctrl+C, message).
- Plan file shows all phases ✅ DONE.

**Drift guard:** about to ask the user "should I commit?" or "should I continue to the next phase?" while running an `auto: true` plan → that is a drift bug. Re-read this section and proceed.
```
