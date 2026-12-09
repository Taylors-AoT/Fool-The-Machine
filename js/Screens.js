/**
 * Fool the Machine: Title / Setup / Rules / Leaderboard screens.
 * Sits on top of the existing booth UI and talks to it only through the public
 * window.FoolTheMachine.startRound() API and the window "ftm:round-complete" event.
 */
(function () {
  'use strict';

  const KEY = 'ftmLeaderboard';
  const SCREENS = ['screen-title', 'screen-setup', 'screen-rules', 'screen-board'];
  const $ = (id) => document.getElementById(id);

  function show(id) {
    SCREENS.forEach((s) => $(s).classList.toggle('hidden', s !== id));
  }
  function hideAll() {
    SCREENS.forEach((s) => $(s).classList.add('hidden'));
  }
  function isOpen() {
    return SCREENS.some((s) => !$(s).classList.contains('hidden'));
  }

  /* ---- Leaderboard storage (this browser only) ---- */
  function load() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY));
      return Array.isArray(data) ? data : [];
    } catch (_err) {
      return [];
    }
  }
  function save(list) {
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch (_err) {
      /* storage full or blocked: ignore */
    }
  }

  /* One entry per team name, keeping that team's best confidence. */
  function recordRound(result) {
    if (!result || !result.teamB) return;
    const name = result.teamB.name;
    const pct = Math.round((result.teamB.peakScore || 0) * 100);
    if (!name || pct <= 0) return;

    const list = load();
    const entry = { name, pct, won: result.winner === 'teamB', at: Date.now() };
    const i = list.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
    if (i === -1) list.push(entry);
    else if (pct > list[i].pct) list[i] = entry;

    list.sort((a, b) => b.pct - a.pct);
    save(list.slice(0, 50));
  }

  function renderBoard() {
    const ol = $('board-list');
    ol.textContent = '';
    const top = load().slice(0, 5);

    if (top.length === 0) {
      const li = document.createElement('li');
      li.className = 'board-empty';
      li.textContent = 'No scores yet. Play a round!';
      ol.appendChild(li);
      return;
    }

    top.forEach((e, i) => {
      const li = document.createElement('li');
      li.className = 'board-row';
      [
        ['board-rank', String(i + 1)],
        ['board-name', e.name],
        ['board-pct', e.pct + '%'],
        ['board-tag', e.won ? 'Fooled it' : 'AI held'],
      ].forEach(([cls, text]) => {
        const span = document.createElement('span');
        span.className = cls;
        span.textContent = text;
        li.appendChild(span);
      });
      ol.appendChild(li);
    });
  }

  /* ---- Wiring ---- */
  $('btn-title-play').addEventListener('click', () => show('screen-setup'));
  $('btn-title-rules').addEventListener('click', () => show('screen-rules'));
  $('btn-title-board').addEventListener('click', () => {
    renderBoard();
    show('screen-board');
  });
  ['btn-setup-back', 'btn-rules-back', 'btn-board-back'].forEach((id) => {
    $(id).addEventListener('click', () => show('screen-title'));
  });
  $('btn-menu').addEventListener('click', () => show('screen-title'));

  $('btn-board-clear').addEventListener('click', () => {
    if (window.confirm('Clear the leaderboard? This cannot be undone.')) {
      save([]);
      renderBoard();
    }
  });

  $('setup-form').addEventListener('submit', (e) => {
    e.preventDefault();
    window.FoolTheMachine.startRound({
      teamAName: $('setup-team-a').value.trim() || 'Team A',
      teamBName: $('setup-team-b').value.trim() || 'Team B',
      secretSignName: $('setup-sign').value.trim() || 'Secret sign',
    });
    hideAll();
  });

  window.addEventListener('ftm:round-complete', (e) => recordRound(e.detail));

  /* Space / S must not trigger a capture while a menu screen is covering the booth. */
  window.addEventListener(
    'keydown',
    (e) => {
      if (isOpen() && (e.code === 'Space' || e.code === 'KeyS')) e.stopImmediatePropagation();
    },
    true
  );
})();
