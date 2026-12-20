# Templates

## Pre-registration (`audit/preregistration.md`)

Commit this before the first eval run.

```markdown
# Pre-registration: agent context ablation

Date:
Base commit:
Agent model / effort:
Judge model (must differ from agent):
Budget per run (time, tokens):

## Tasks
1. <title>: source <issue/PR link>, reset to <parent SHA>
   - Rubric (0-10): <criteria and points>
   - Hidden probe tests: <paths or commands>
2. ...

## Conditions (one commit each, text-only differences)
- A full: <commit>, files included: ...
- B domain-only: <commit>, files included: ...
- C minimal: <commit>, files included: ...

## Replicates
3 per condition per task, fresh worktree + new session, randomized order.

## Primary metric
Median of (probe pass rate x 10 + judge score) / 2 per condition per task.

## Prune rule
Drop the larger text set unless its median beats the smaller set by >= 2 points on every task.
Comparisons: A vs B, then the survivor vs C.
Ties or missing data: drop the larger set.

## Isolation
Checkouts: history-free export per condition (no refs past the parent commit). Agent git access: <allowed / blocked>. Check: `git log --all` shows only the snapshot commit.

## Leak policy
A replicate is contaminated if <criteria>. Contaminated replicates are re-run, not discarded silently.
```

## Inventory row (`audit/inventory.md`)

```markdown
| File | Bytes | Claim | Class | Target check / action |
|---|---|---|---|---|
| AGENTS.md | 4120 | "Do not commit package-lock.json" | Enforceable | CI: fail if package-lock.json is tracked |
| AGENTS.md | 4120 | "Prefer small PRs" | Judgment | Keep (one line) |
| docs/arch.md | 9800 | "Service X calls Y" | Restates code | Delete |
```

## Scorecard (`audit/scorecard.md`)

```markdown
| Task | Condition | Run scores | Median | Probe pass | Judge | Tokens (median) | Time (median) |
|---|---|---|---|---|---|---|---|
| T1 | A full | 7, 8, 6 | 7 | 80% | 6.5 | 412k | 14m |
| T1 | B domain | 8, 7, 8 | 8 | 90% | 7 | 260k | 11m |
| T1 | C minimal | 7, 6, 7 | 7 | 80% | 6 | 180k | 10m |

Prune rule applied: B vs A: B >= A, so drop A's extra text. B vs C: +1 < 2, so drop B's extra text.

Never opened in any run: docs/legacy-arch.md, skills/foo/references/bar.md
Text that hurt: <claim> led to <wrong behavior> in runs A2, A3
Text that helped: <claim> enabled <behavior> in B1-B3
Deleted: ...
New checks from failure modes: ...
```
