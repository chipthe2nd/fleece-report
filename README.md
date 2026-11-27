# The Fleece Report

Retroactive trade grades for any Sleeper fantasy football league. Paste a
league ID, get every trade graded with Points Over Replacement, a FLEECED
leaderboard, and shareable trade cards. Pure client-side; no backend.

## Layout

| Folder | What's in it |
|---|---|
| `site/` | The app. These 7 files are the whole website (Netlify publishes this folder). |
| `tests/` | Regression harness. `tests/check.sh` compares your change to the last commit across 4 real leagues. |
| `docs/AGENT.md` | Standing brief for the daily build agent. |
| `docs/BACKLOG.md` | Prioritized work list. Edit it anytime. |
| `docs/LOG.md` | One entry per daily run. |
| `docs/changes/` | Version change notes (v5.0 onward). |

## Run it locally

Open `site/index.html` in a browser, or serve the folder:
`python3 -m http.server -d site 8000`.

## Test

    tests/check.sh            # baseline = last commit
    tests/check.sh origin/main

## Ship

Merge the pull request into `main`. With Netlify connected to this repo, that
deploys. Without it, download `site/` and use Netlify Drop as before.
