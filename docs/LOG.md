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
- 2026-11-27 (live with Chip): merged #1 and #2 at Chip's request. Link
  previews → v5.3. Waiting on the live URL for absolute image links.
- 2026-11-28: Daily pick #2: end-of-season switch-over → v5.5. Replayed
  Cam's 2025 as live (wk 17 in progress / final with Sleeper not flipped /
  winner not recorded). Fixed `${ROW()}` placeholder on finished cards
  (7 live cards), stale-champion crown, "live" picker labels. 0 grade
  changes; check.sh PASS incl. new switchover.js.
- 2026-11-27 (live with Chip): Privacy + Terms drafts → v5.4. Needs Chip's
  name, contact email and state before merge.
- 2026-11-30: Chip picked options 2 + 3 → v5.6. Username follow-ups (back
  link, full-manager forward walk, spaces) + playoff replay P14–P16. Found
  and fixed placement games counting as playoffs (display only); flagged the
  1.2× weighting mismatch vs project instructions. 0 grade changes; check.sh
  PASS; 16/16 headless UI.
