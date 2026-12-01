# Daily log

Newest at the bottom. One entry per run: date, task, PR, result, follow-ups.

- 2026-11-27: Repo created from `~/Downloads/fleecereportv5.0` (v5.0) and
  `~/Downloads/fleece-fixtures`. Harness generalized to compare against the last
  commit; `tests/check.sh` passes on 4 leagues (0 grade changes, 0 zero-sum,
  0 oracle mismatches). Daily agent set up (Mon–Sat 8:15am CT).
- 2026-11-27 (live with Chip): Chip reported mid-season never worked for
  him. Repo code graded Cam's 2026 fine; the real bug was old IDs never
  reaching the live season. Built v5.1: forward season walk + username
  lookup. 0 grade changes; check.sh PASS. Chip confirmed FLEECED stays
  A vs D-or-F.
- 2026-11-27 (live with Chip): first-time visitor pass → v5.2 (stacked on
  v5.1, PR #1). How-it-works panel + wrong-input handling. 0 grade changes;
  check.sh PASS; 26/26 headless cases.
- 2026-11-30 (live with Chip): Chip decided the playoff weight applies to all
  rosters (as coded) and cut it 1.2 → 1.15 → v5.7. Measured on 4 finished
  leagues: 0 letter / fleece changes, 89 nets move ≤ 4.6 pts. Zero-sum,
  oracle, lookups PASS.
