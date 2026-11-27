/* =========================================================================
 * app.js — wiring. Reads the input, drives fetch → score → copy → render.
 * No math, no markup-building, no jokes in this file.
 *
 * v4: the season is now part of the request. Pasting a league ID no longer
 * implies "analyze whatever season this ID happens to point at" — that was
 * the bug that made the app render a blank page for anyone who tested it
 * during the offseason or the opening weeks of a season. fetch.js resolves
 * the league's season chain and defaults to the most recent completed one;
 * the user can pick another from the picker render.js draws.
 * ========================================================================= */
(function () {
  'use strict';

  const EXAMPLE_LEAGUE = '1389755258460176384'; // v5.0: Cam’s League 2026 (live). 2025 is in the season picker.
  const C = window.SleeperCopy.STRINGS;

  const root = document.getElementById('app');
  const form = document.getElementById('league-form');
  const input = document.getElementById('league-input');
  const goBtn = document.getElementById('go-btn');

  document.getElementById('tagline').textContent = C.tagline;
  document.getElementById('input-label').textContent = C.inputLabel;
  input.placeholder = C.inputPlaceholder;
  goBtn.textContent = C.go;
  document.getElementById('example-lead').textContent = C.exampleLead;
  const exampleBtn = document.getElementById('example-btn');
  exampleBtn.textContent = C.exampleLink + ' →';

  let running = false;
  let blurbTimer = null;
  let currentPastedId = null;

  function extractLeagueId(raw) {
    // Accept a bare ID or a pasted sleeper.com URL.
    const m = String(raw).match(/\d{10,25}/);
    return m ? m[0] : String(raw).trim();
  }

  /**
   * Analyze one league-season.
   *
   * `seasonLeagueId` is the specific season's league id (they differ per
   * season on Sleeper). Omit it to let fetch.js pick the most recent
   * completed season from the chain.
   */
  async function analyzeLeague(leagueId, seasonLeagueId) {
    if (running) return;
    running = true;
    goBtn.disabled = true;
    currentPastedId = leagueId;

    const R = window.SleeperRender;
    R.renderLoading(root, { detail: 'Looking up the league…' });

    let blurbIdx = 0;
    clearInterval(blurbTimer);
    blurbTimer = setInterval(() => {
      R.updateLoading({ stage: null }, C.loadingBlurbs[blurbIdx++ % C.loadingBlurbs.length]);
    }, 3200);

    try {
      const dataset = await window.SleeperFetch.loadLeague(
        leagueId,
        (p) => R.updateLoading(p),
        seasonLeagueId ? { season: seasonLeagueId } : undefined
      );
      const analysis = window.SleeperScoring.analyze(dataset);
      clearInterval(blurbTimer);

      // Picking a season re-runs the pipeline for that season's league id.
      const onPickSeason = (pickedLeagueId) => {
        running = false;
        // A card link belongs to one season; don't carry it across.
        try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* ignore */ }
        analyzeLeague(currentPastedId, pickedLeagueId);
      };

      R.renderResults(root, dataset, analysis, onPickSeason);

      // Keep the URL shareable, including which season is being shown. A
      // #trade-N hash (a shared card) is preserved.
      let linkedHash = '';
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('league', dataset.meta.pastedLeagueId || leagueId);
        url.searchParams.set('season', dataset.meta.season);
        linkedHash = url.hash;
        history.replaceState(null, '', url.toString());
      } catch (e) { /* file:// or odd contexts — fine */ }

      // A shared trade link lands on its card; everything else lands on the
      // league masthead.
      if (!R.revealLinkedTrade(root, linkedHash)) {
        const head = root.querySelector('.league-head');
        if (head) head.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      }
    } catch (err) {
      clearInterval(blurbTimer);
      const msg = err && err.kind === 'notfound' ? C.errNotFound(extractLeagueId(leagueId))
        : err && err.kind === 'network' ? C.errNetwork
          : (err && err.message) || 'Something went sideways. Try again.';
      window.SleeperRender.renderError(root, msg);
      if (window.console && console.error) console.error(err);
    } finally {
      running = false;
      goBtn.disabled = false;
    }
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = extractLeagueId(input.value);
    if (id) analyzeLeague(id);
  });

  exampleBtn.addEventListener('click', () => {
    input.value = EXAMPLE_LEAGUE;
    analyzeLeague(EXAMPLE_LEAGUE);
  });

  // ?league=…&season=… deep link support.
  try {
    const qs = new URL(window.location.href).searchParams;
    const lg = qs.get('league');
    if (lg && /\d{10,25}/.test(lg)) {
      input.value = extractLeagueId(lg);
      // A season in the URL is a year; fetch.js matches it against the chain.
      const season = qs.get('season');
      analyzeLeague(input.value, season && /^\d{4}$/.test(season) ? season : undefined);
    }
  } catch (e) { /* ignore */ }
})();
