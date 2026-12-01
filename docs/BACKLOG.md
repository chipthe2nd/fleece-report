# Backlog

Chip edits this freely; the daily agent reads it every morning and keeps it
current. Top of each section = highest priority. Items marked **[Chip]** need a
decision or action from Chip before the agent can finish them.

## Now — launch the season recap to other leagues (before championship week)

1. **[Chip] In-app steps for finding a league ID** (v5.2 covers sleeper.com
   on a computer and usernames). One line in `copy.js` `findSteps`.
2. **Stress-test unfamiliar league shapes.** 12- and 14-team, full PPR,
   superflex, TE premium, 3+ team trades, leagues with zero trades, leagues
   mid-playoffs. Fix anything that breaks or reads wrong. **[Chip]** send a few
   real league IDs from friends' leagues to test with.
3. **[Chip] Live site address for link previews.** v5.3 shipped the card
   with a relative image path; send the URL to make it absolute + add og:url.
4. **[Chip] Fill in Privacy/Terms placeholders** (name, contact email,
   state) and approve the wording (v5.4). Lawyer review before email capture.
5. **Email capture.** "Get your league's final Fleece Report when the season
   ends" signup after a report renders. **[Chip]** pick the provider
   (Netlify Forms is the zero-setup option if the site is on Netlify; or an
   email tool like Buttondown/ConvertKit). Blocked on item 4.
6. **Count leagues analyzed.** Needs a privacy-friendly counter.
   **[Chip]** pick: Netlify Analytics (paid), Plausible / GoatCounter, or a
   tiny count via Netlify Functions. Disclose it in the Privacy Policy.
7. **Data credits line** in the footer (Sleeper; nflverse and Fantasy Football
   Calculator once Foresight ships).

## Next — Foresight vs Hindsight (approved Nov 21)

1. **Phase 3a:** swap `scoring.js`'s own `deriveRanks` and baselines into
   `foresight.js` and re-run the back-test. **[Chip]** add
   `fleece-foresight.zip` (from the Nov 21 chat) to the repo or attach it.
2. **Phase 3b:** `status_<season>.json` published by the `fleece-snapshots`
   Action (compact injury/status inputs).
3. **Phase 3c:** Foresight/Hindsight strip on trade cards, labels, per-manager
   label counts, "Upset of the Year", coin-flip-first copy.

## Later — roadmap

- Phone back button returns to the username league list (history.pushState).
- **[Chip] Per-league / per-trade preview cards** ("Trade 5: lennysins
  fleeced ReedH01" in the unfurl). Needs a Netlify Function (backend) — breaks
  the static-only rule, so it's your call.
- Single-trade lookup (funnel / shareability).
- Retroactive draft grading (proprietary ADP baseline).
- Dynasty support (needs offseason trade ingestion + pick scoring first).
- Trade Check mode (forward-looking).
- K/DEF valuation (known gap).
- Stable trade IDs for share links (positional numbers can shift if a
  commissioner reverses a trade).

## Open product decisions [Chip]

- Monetization: free + ads/affiliate + email vs. any paid tier. Three roadmap
  items imply paid; don't drift into it.
- Real domain and hosting (Netlify from GitHub recommended).
- Sleeper commercial-use approval (in progress).
- Trade IQ: dropped per the Phase 2 back-test unless Chip wants it back.

## Done

- v5.7 (Nov 30): playoff weight 1.2× → 1.15×, still applied to every roster
  (Chip's call). 0 letters / 0 fleece flags change; nets move ≤ 4.6 pts.
  **[Chip]** update the project instructions' "only for rosters still in the
  winners bracket" line.

- v5.6 (Nov 30): "back to your leagues" link; forward season walk asks every
  manager; "Chip Bloch" works; playoff-weeks replay (`tests/playoffs.js`) —
  5th/3rd-place games no longer count as "the playoffs"; no "next year" mid-season.
  Follow-ups: **[Chip]** 1.2× playoff weight — instructions say winners-bracket
  rosters only, code weights everyone (resolved in v5.7); phone back
  button after picking a league; title-week fallback before the bracket exists.

- v5.5 (Nov 28): end-of-season switch-over. Fixed a raw `${ROW()}` on 7
  finished-season cards (live today), a stale champion crown between the
  title game and Sleeper's status flip, and "live" picker labels on a
  finished season. `tests/switchover.js` replays the flip on Cam's 2025.
  Follow-up: replay a week-16-title league once we have one.

- v5.3 (Nov 27): link previews — preview card image, Open Graph/Twitter tags,
  FR icon, league name in the tab title.

- v5.4 (Nov 27): Privacy Policy + Terms drafts, linked in the footer; test
  that keeps the policy honest (no cookies/storage/new hosts).

- v5.2 (Nov 27): first-visit "How it works" panel; clear messages for invite
  links, other sites, short numbers, other sports; user IDs and draft links
  now resolve.

- v5.1 (Nov 27): old league IDs open the live season; Sleeper username
  lookup with a league picker. Follow-ups: "back to your leagues" link
  after picking; forward walk only asks 4 managers.

- v5.0 (Nov 21): mid-season support, including season-picker / default-season
  fixes. **[Chip]** confirm this closed the P0 season-selector bug.
