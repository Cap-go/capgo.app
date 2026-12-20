---
name: agent-context-audit
description: Audits all agent-facing prose in a repository (AGENTS.md, CLAUDE.md, skills, Cursor rules, architecture and spec markdown) and replaces as much as possible with executable code, types, lints and tests, then proves with a blinded ablation eval which remaining text earns its context window. Covers the claim inventory (restates code / enforceable / judgment call), converting rules into CI checks, pre-registering a prune rule, running isolated replicates per condition (full instructions vs domain-only vs minimal root), auditing transcripts for which files were actually opened, blinded judging of diffs and built artifacts, and the scorecard and deletions. Use when instructions or skills have grown large, agents ignore or contradict them, context cost is a concern, or the user asks which docs or skills actually help. Do not use for writing or tightening a single skill (skill-creator) or for app documentation and READMEs aimed at humans.
---

# Agent Context Audit

Prose that an agent must read costs context on every task and drifts from the code. Prove what each piece of text is worth: delete what restates code, turn what can be checked into checks, and keep only judgment that measurably improves results.

## When to Use

TRIGGER when:
- `AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, skills or spec docs have grown and nobody knows what still matters
- Agents ignore, contradict or misapply written rules
- The same review comment keeps recurring despite being "documented"
- The user asks which instructions or skills actually help, or wants to cut context cost

Do not use when:
- Authoring, splitting or tightening one skill: `skill-creator`
- Writing human-facing docs, READMEs, changelogs or marketing copy

## Hard Rules

1. **Enforce before you delete enforceable rules.** A mechanically enforceable rule leaves the prose only after a lint, type, test or CI check enforces it and that check fails on a deliberate violation. Restating claims are deleted outright, and judgment claims are deleted when they fail the pre-registered prune rule (Phase 4).
2. **Pre-register the prune rule** in a committed file before running any eval condition. Do not change it after seeing results.
3. **Conditions differ only in the text under test.** Same base commit, same model, same tools, same task prompt, same budget.
4. **Fresh, isolated replicates.** Each run starts in a clean checkout and a new session with no shared memory, cache or prior transcript.
5. **Blind the judge.** The grader sees only the diff and the built artifacts, never the condition label, branch, SHA, transcript or agent notes.
6. **Recurring failures become checks, not prose.** Never answer a failure by adding more instructions.
7. **In a skills repository, the skills are the product.** Audit the repo's own agent instructions this way. Evaluate a product skill only against tasks from its target users, never by whether it helps maintain this repo.

## Phase 1: Inventory

1. List every agent-facing text file with its byte size: root and nested `AGENTS.md` / `CLAUDE.md`, `.cursor/rules/**`, `.github/copilot-instructions.md`, skills (`SKILL.md` and its references), architecture, ADR and spec markdown that agents are told to read.
2. Split each file into atomic claims (one rule or fact per line) and classify each one:

| Class | Test | Action |
|---|---|---|
| Restates code or types | The code, types, config or a `--help` output already says it | Delete |
| Mechanically enforceable | A linter rule, compiler or type constraint, typed API, test or CI step could reject a violation | Convert, verify, then delete the prose |
| Irreducible judgment | Needs taste, product context or trade-off reasoning that no check can decide | Candidate to keep, only if concise |

3. Record the table in `audit/inventory.md`: file, bytes, claim, class, target check.

Completion: every file is listed, and every claim has a class.

## Phase 2: Prune and enforce

1. For each enforceable claim, pick the strongest mechanism available: type or API shape > compiler or lint rule > unit or integration test > CI script. Write it, then prove it by committing a violation, watching it fail, and reverting.
2. Delete the restating claims and the claims now enforced.
3. Shrink root instructions to what checks cannot catch: how to run and verify, where things live when it isn't obvious, and judgment calls. Point to commands instead of describing behavior.
4. Run the full test and lint suite; it must pass on the pruned tree.

Completion: CI is green, each deleted rule maps to a check or to "restated", and the remaining text is listed with byte sizes.

## Phase 3: Blinded ablation eval

### Set up

1. **Tasks:** pick 1 or 2 representative real tasks from this repo's history, for example a merged issue or PR, reset to its parent commit. Each needs an objective rubric (0–10 points) and stress or probe tests the agent cannot see.
2. **Pre-register** in `audit/preregistration.md` and commit it before any run. Use the template in [references/templates.md](references/templates.md). Example rule: "Drop the larger text set unless its median score beats the smaller set by at least 2 points."
3. **Conditions**, each a commit on the same base that differs only in agent-facing text:
   - **A: full**: all current instructions, skills and docs
   - **B: domain-only**: root instructions plus the domain docs or skills relevant to the task
   - **C: minimal**: minimal root instructions only, with no skills or extra docs
4. **Replicates:** 3 per condition per task, each in a fresh, history-free checkout and a new agent session. Randomize the run order.
5. **Isolate history.** A `git worktree` or a normal clone shares refs and objects with the source, so `git log` can reveal the merged solution. Build each condition from an exported tree (`git archive <commit> | tar -x` into an empty directory, then `git init` and one commit), or a clone with every ref past the parent commit deleted and the objects garbage-collected. Record in the pre-registration whether the agent may run `git`, and confirm that `git log --all` in the checkout shows no later commits.

### Run

- Use the same model, effort, tool permissions, time and token budget, and task prompt for every run.
- Save for each run: transcript, tool-call log, final diff, built artifacts, wall time and tokens.

### Leak audit

For each run, list which instruction, skill and doc files were actually opened (file-read tool calls) versus only present in the system prompt or skill index. Flag any leaks:
- condition C opening files that exist only in A or B
- shared caches or memory carrying over between runs
- the task answer present in the repo or history

Re-run any contaminated replicate.

### Grade blind

1. Strip identifiers from each diff and artifact: branch names, SHAs, commit messages, file paths that name the condition, and agent notes. Shuffle and assign opaque IDs.
2. Run the hidden probe tests on each build for an automated score.
3. Have a separate judge model, different from the agent under test, score each anonymized diff against the rubric. Give it only the rubric, the diff, the artifacts and the probe results.
4. Unblind only after all scores are recorded.

## Phase 4: Report and delete

Produce the scorecard (format in [references/templates.md](references/templates.md)):
- the median and range per condition per task, including probe pass rate, judge score, tokens and time
- the pre-registered rule applied verbatim, with its verdict
- files and skills never opened in any run
- cases where extra text hurt (lower score, wrong rule applied, more tokens for the same score) or helped (name the claim that made the difference)

Then:
- Delete everything that fails the pre-registered rule.
- Before deleting never-opened files, define the protected set: any text injected into the surviving condition's context (system prompt, rules, skill index, auto-loaded files) is protected even if never opened, because removing it was not measured. Delete a never-opened file only if it was absent from the surviving condition's context or failed in its own ablated condition.
- Convert each recurring failure mode seen in transcripts into a test or lint, not new prose.
- Commit the scorecard, the pre-registration and the inventory under `audit/`, so the next audit has a baseline.

## Traps

- **Three replicates is low power.** Treat the pre-registered margin as the decision. Do not reinterpret a near miss as a win for keeping text.
- **The system prompt counts too.** A file can influence the run without being opened if the harness injects it. Record what the harness injects for each condition.
- **Task leakage.** Picking tasks whose solution is described in the docs under test inflates condition A. Prefer tasks whose solution is not written down anywhere.
- **The judge prefers longer diffs.** Anchor the rubric on correctness, the probe tests and scope, and penalize unrelated changes.
- **Convenient deletions.** An enforceable rule you "converted" without proving the check fails on a violation is not enforced. Keep its prose until it is.
- **Cost.** 3 conditions × 3 replicates × up to 2 tasks is up to 18 agent runs plus judging. Confirm budget with the user before running.

## Verification

- Every deleted claim maps to one of: "restated" (Phase 1), a check that fails on a committed violation (enforceable claims), or the recorded prune verdict (judgment claims).
- The pre-registration commit predates the first eval run.
- Each condition's commit differs from the base only in instruction, skill or doc files (`git diff --stat` shows nothing else).
- `git log --all` in every run checkout shows no commit after the task's parent.
- The judge inputs contain no condition labels, SHAs or branch names (grep the judge prompts).
- CI passes on the final pruned tree.

## Output

1. Inventory summary: files, bytes before and after, and claims per class.
2. Checks added: rule → mechanism → proof that it fails on a violation.
3. Scorecard and the prune verdict.
4. Never-opened files, and where text hurt or helped.
5. Deletions made and new checks from failure modes.
