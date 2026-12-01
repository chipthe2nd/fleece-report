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
 *
 * v5.1: the box also takes a Sleeper username (lookupUser → league picker),
 * and an old season's ID now opens the live season (fetch.js walks forward).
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
  document.getElementById('input-hint').textContent = C.inputHint;
  input.placeholder = C.inputPlaceholder;
  goBtn.textContent = C.go;
  document.getElementById('example-lead').textContent = C.exampleLead;
  const exampleBtn = document.getElementById('example-btn');
  exampleBtn.textContent = C.exampleLink + ' →';

  let running = false;
  let blurbTimer = null;
  let currentPastedId = null;
  // v5.6: the username league list a report was opened from, so the report
  // can offer a way back to it. Cleared by any fresh search.
  let backTo = null;

  function extractLeagueId(raw) {
    // Accept a bare ID or a pasted sleeper.com URL.
    const m = String(raw).match(/\d{10,25}/);
    return m ? m[0] : String(raw).trim();
  }

  // v5.2: links from other fantasy sites, so we can say "Sleeper only"
  // instead of "that's not a username".
  const OTHER_SITES = [
    [/espn\./i, 'ESPN'], [/yahoo\./i, 'Yahoo'], [/nfl\.com/i, 'NFL.com'],
    [/cbssports\./i, 'CBS'], [/fleaflicker\./i, 'Fleaflicker'],
    [/myfantasyleague\./i, 'MFL'], [/fantrax\./i, 'Fantrax'],
  ];

  // v5.1: what did they type? A league ID / league link, a Sleeper
  // username, or neither. v5.2 adds invite links, other sites, short numbers.
  function classifyInput(raw) {
    const v = String(raw || '').trim();
    if (!v) return null;
    if (/sleeper\.(com|app)\/i\//i.test(v)) return { kind: 'invite', value: v };
    for (const [re, site] of OTHER_SITES) if (re.test(v)) return { kind: 'othersite', value: site };
    const id = v.match(/\d{10,25}/);
    if (id) return { kind: 'league', value: id[0] };
    const name = v.replace(/^@/, '');
    if (/^\d+$/.test(name)) return { kind: 'short', value: name };
    if (/^[A-Za-z0-9_]{2,40}$/.test(name)) return { kind: 'user', value: name };
    // v5.6: "Chip Bloch" — people type the name the way it looks. Sleeper
    // usernames have no spaces, so try it squeezed together.
    const squeezed = name.replace(/\s+/g, '');
    if (/\s/.test(name) && /^[A-Za-z0-9_]{2,40}$/.test(squeezed)) return { kind: 'user', value: squeezed };
    return { kind: 'bad', value: v };
  }

  // A new view (league list, report, another season) gets its own history
  // entry so Back returns to the previous one. Re-rendering the view already
  // in the address bar, or restoring one from Back/Forward, only replaces.
  let restoring = false;
  const HOME_TITLE = document.title;
  function navigate(url) {
    try {
      const next = String(url);
      if (restoring || next === window.location.href) history.replaceState(null, '', next);
      else history.pushState(null, '', next);
    } catch (e) { /* file:// or odd contexts — fine */ }
  }

  function setUrlParams(params) {
    try {
      const url = new URL(window.location.href);
      for (const k of ['league', 'season', 'user']) url.searchParams.delete(k);
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      url.hash = '';
      navigate(url.toString());
    } catch (e) { /* file:// or odd contexts — fine */ }
  }

  /**
   * v5.1: a username. One league → straight to its report. Several → a
   * picker. Every lookup is a public Sleeper GET; nothing is stored.
   */
  async function lookupUser(username) {
    if (running) return;
    running = true;
    goBtn.disabled = true;
    const R = window.SleeperRender;
    R.renderLoading(root, { detail: 'Looking up ' + username + '…' });
    let found = null;
    try {
      found = await window.SleeperFetch.findUserLeagues(username, (p) => R.updateLoading(p));
    } catch (err) {
      const msg = err && err.kind === 'nouser' ? C.errNoUser(err.username || username)
        : err && err.kind === 'network' ? C.errNetwork
          : (err && err.message) || 'Something went sideways. Try again.';
      R.renderError(root, msg);
      // An unknown username is a normal answer, not a bug.
      if (!(err && err.kind === 'nouser') && window.console && console.error) console.error(err);
      return;
    } finally {
      running = false;
      goBtn.disabled = false;
    }
    if (!found.leagues.length) {
      R.renderError(root, C.errNoLeagues(found.username, found.season));
      return;
    }
    if (found.leagues.length === 1) {
      input.value = found.leagues[0].leagueId;
      analyzeLeague(found.leagues[0].leagueId);
      return;
    }
    setUrlParams({ user: username });
    showPicker(username, found);
  }

  function showPicker(username, found, focusLeagueId) {
    const pick = (l) => {
      backTo = { username, found, leagueId: l.leagueId };
      input.value = l.leagueId;
      analyzeLeague(l.leagueId);
    };
    window.SleeperRender.renderLeaguePicker(root, found, pick, focusLeagueId);
  }

  // v5.6: put the "back to your leagues" link on whatever just rendered.
  function addBackLink() {
    if (!backTo) return;
    const b = backTo;
    window.SleeperRender.renderBackLink(root, C.backToLeagues(b.found.username), () => {
      if (running) return;
      backTo = null;
      input.value = b.username;
      setUrlParams({ user: b.username });
      showPicker(b.username, b.found, b.leagueId);
      window.scrollTo(0, 0);
    });
  }

  function submit(raw) {
    const c = classifyInput(raw);
    if (!c) return;
    backTo = null;
    if (c.kind === 'league') analyzeLeague(c.value);
    else if (c.kind === 'user') lookupUser(c.value);
    else if (c.kind === 'invite') window.SleeperRender.renderError(root, C.errInvite);
    else if (c.kind === 'othersite') window.SleeperRender.renderError(root, C.errOtherSite(c.value));
    else if (c.kind === 'short') window.SleeperRender.renderError(root, C.errShortNumber(c.value));
    else window.SleeperRender.renderError(root, C.errBadInput);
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
    let next = null; // v5.2: where to go if this number turns out not to be a league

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
        // A card link belongs to one season; don't carry it across. The new
        // season's URL is pushed once it renders, so Back returns here.
        try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* ignore */ }
        analyzeLeague(currentPastedId, pickedLeagueId);
      };

      R.renderResults(root, dataset, analysis, onPickSeason);
      // v5.3: the tab title (and what Safari's share sheet suggests) names
      // the league. Chat-app previews can't see this — they don't run JS.
      document.title = C.docTitle(dataset.meta.name, dataset.meta.season);

      // Keep the URL shareable, including which season is being shown. A
      // #trade-N hash (a shared card) is preserved.
      let linkedHash = '';
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('user');
        url.searchParams.set('league', dataset.meta.pastedLeagueId || leagueId);
        url.searchParams.set('season', dataset.meta.season);
        linkedHash = url.hash;
        navigate(url.toString());
      } catch (e) { /* file:// or odd contexts — fine */ }

      addBackLink();

      // A shared trade link lands on its card; everything else lands on the
      // league masthead.
      if (!R.revealLinkedTrade(root, linkedHash)) {
        const head = root.querySelector('.back-link') || root.querySelector('.league-head');
        if (head) head.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      }
    } catch (err) {
      clearInterval(blurbTimer);
      // v5.2: a long number that isn't a league is usually a user ID or a
      // draft link. Follow it instead of giving up.
      if (err && err.kind === 'notfound' && !seasonLeagueId) {
        let found = null;
        try { found = await window.SleeperFetch.identifyId(leagueId); } catch (e) { /* fall through */ }
        if (found) { next = found; return; }
      }
      const msg = err && err.kind === 'notfound' ? C.errNotFound(extractLeagueId(leagueId))
        : err && err.kind === 'network' ? C.errNetwork
          : err && err.kind === 'sport' ? C.errSport(err.sport)
            : (err && err.message) || 'Something went sideways. Try again.';
      window.SleeperRender.renderError(root, msg);
      addBackLink();
      const expected = err && (err.kind === 'notfound' || err.kind === 'sport' || err.kind === 'badinput');
      if (!expected && window.console && console.error) console.error(err);
    } finally {
      running = false;
      goBtn.disabled = false;
      if (next && next.kind === 'user') { input.value = next.username; lookupUser(next.username); }
      else if (next && next.kind === 'draft') { input.value = next.leagueId; analyzeLeague(next.leagueId); }
    }
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit(input.value);
  });

  exampleBtn.addEventListener('click', () => {
    backTo = null;
    input.value = EXAMPLE_LEAGUE;
    analyzeLeague(EXAMPLE_LEAGUE);
  });

  // ?league=…&season=… deep link support. Also restores a view on Back /
  // Forward, so it never pushes: the URL is already the one being shown.
  function routeFromUrl() {
    restoring = true;
    try {
      const qs = new URL(window.location.href).searchParams;
      const lg = qs.get('league');
      const user = qs.get('user');
      if (!lg && user && classifyInput(user) && classifyInput(user).kind === 'user') {
        input.value = user;
        lookupUser(classifyInput(user).value);
      } else if (lg && /\d{10,25}/.test(lg)) {
        input.value = extractLeagueId(lg);
        // A season in the URL is a year; fetch.js matches it against the chain.
        const season = qs.get('season');
        analyzeLeague(input.value, season && /^\d{4}$/.test(season) ? season : undefined);
      } else {
        backTo = null;
        input.value = '';
        document.title = HOME_TITLE;
        window.SleeperRender.renderWelcome(root);
      }
    } catch (e) { window.SleeperRender.renderWelcome(root); }
    // The async loaders above write their URL after awaiting; keep replacing
    // until this restore has settled.
    setTimeout(() => { restoring = running; if (running) waitRestore(); }, 0);
  }
  function waitRestore() {
    const t = setInterval(() => { if (!running) { restoring = false; clearInterval(t); } }, 100);
  }

  window.addEventListener('popstate', () => {
    if (running) return;        // a load is mid-flight; let it finish
    routeFromUrl();
  });

  routeFromUrl();
})();
