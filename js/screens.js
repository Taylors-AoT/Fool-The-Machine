/**
 * Fool the Machine: Title / Setup / Rules / Leaderboard screens.
 * Sits on top of the existing booth UI and talks to it only through the public
 * window.FoolTheMachine API and the window "ftm:round-complete" event.
 */
(function () {
  'use strict';

  const KEY = 'ftmLeaderboard';
  const SCREENS = ['screen-title', 'screen-setup', 'screen-rules', 'screen-board'];
  const $ = (id) => document.getElementById(id);

  function show(id) {
    SCREENS.forEach((s) => {
      const el = $(s);
      if (el) el.classList.toggle('hidden', s !== id);
    });
  }

  function hideAll() {
    SCREENS.forEach((s) => {
      const el = $(s);
      if (el) el.classList.add('hidden');
    });
  }

  function isOpen() {
    return SCREENS.some((s) => $(s) && !$(s).classList.contains('hidden'));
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

  /* Record all successful fools ordered by highest AI confidence. */
  function recordRound(result) {
    if (!result || result.winner !== 'teamB' || !result.teamB) return;
    const name = result.teamB.name;
    const pct = Math.round((result.teamB.peakScore || 0) * 100);
    if (!name) return;

    const list = load();
    list.push({
      id: result.roundId || String(Date.now()),
      name,
      pct,
      won: true,
      at: Date.now(),
    });

    list.sort((a, b) => b.pct - a.pct);
    save(list);
  }

  function deleteScore(index) {
    const list = load();
    if (index >= 0 && index < list.length) {
      list.splice(index, 1);
      save(list);
      renderBoard();
    }
  }

  function renderBoard() {
    const ol = $('board-list');
    if (!ol) return;
    ol.textContent = '';

    const fools = load()
      .filter((e) => e.won !== false)
      .sort((a, b) => b.pct - a.pct);

    if (fools.length === 0) {
      const li = document.createElement('li');
      li.className = 'board-empty';
      li.textContent = 'No successful fools yet. Play a round and trick the machine!';
      ol.appendChild(li);
      return;
    }

    fools.forEach((e, i) => {
      const li = document.createElement('li');
      li.className = 'board-row';

      const spanRank = document.createElement('span');
      spanRank.className = 'board-rank';
      spanRank.textContent = String(i + 1);
      li.appendChild(spanRank);

      const spanName = document.createElement('span');
      spanName.className = 'board-name';
      spanName.textContent = e.name;
      li.appendChild(spanName);

      const spanPct = document.createElement('span');
      spanPct.className = 'board-pct';
      spanPct.textContent = e.pct + '%';
      li.appendChild(spanPct);

      const spanTag = document.createElement('span');
      spanTag.className = 'board-tag';
      spanTag.textContent = 'Fooled it';
      li.appendChild(spanTag);

      const btnDelete = document.createElement('button');
      btnDelete.type = 'button';
      btnDelete.className = 'delete-score-btn';
      btnDelete.innerHTML = '&#x1F5D1;';
      btnDelete.title = 'Delete this score';
      btnDelete.setAttribute('aria-label', `Delete ${e.name}'s score`);
      btnDelete.addEventListener('click', (event) => {
        event.stopPropagation();
        if (window.confirm(`Delete ${e.name}'s score (${e.pct}%)?`)) {
          const all = load();
          const targetIdx = all.findIndex(
            (item) => (item.id && item.id === e.id) || (item.at === e.at && item.name === e.name)
          );
          if (targetIdx !== -1) deleteScore(targetIdx);
        }
      });
      li.appendChild(btnDelete);

      ol.appendChild(li);
    });
  }

  /* ---- Wiring ---- */
  function on(id, type, handler) {
    const el = $(id);
    if (!el) return;
    el.addEventListener(type, handler);
  }

  function init() {
    on('btn-title-play', 'click', () => {
      if (window.FoolTheMachine) {
        window.FoolTheMachine.resetToLobby();
      }
      hideAll();
    });

    on('btn-title-rules', 'click', () => show('screen-rules'));

    on('btn-title-board', 'click', () => {
      renderBoard();
      show('screen-board');
    });

    ['btn-setup-back', 'btn-rules-back', 'btn-board-back'].forEach((id) => {
      on(id, 'click', () => show('screen-title'));
    });

    ['brand-logo-btn', 'brand-logo-btn-setup', 'brand-logo-btn-rules', 'brand-logo-btn-board'].forEach((id) => {
      on(id, 'click', () => {
        if (window.FoolTheMachine) {
          window.FoolTheMachine.resetToLobby();
        }
        show('screen-title');
      });
    });

    on('setup-form', 'submit', (e) => {
      e.preventDefault();
      if (window.FoolTheMachine) {
        window.FoolTheMachine.startRound({
          teamAName: $('setup-team-a').value.trim() || 'Team A',
          teamBName: $('setup-team-b').value.trim() || 'Team B',
          secretSignName: $('setup-sign').value.trim() || 'Secret sign',
        });
      }
      hideAll();
    });

    window.addEventListener('ftm:round-complete', (e) => recordRound(e.detail));
    console.log('[FTM screens] ready');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* Space / S must not trigger a capture while a menu screen is covering the booth. */
  window.addEventListener(
    'keydown',
    (e) => {
      if (isOpen() && (e.code === 'Space' || e.code === 'KeyS')) {
        e.stopImmediatePropagation();
      }
    },
    true
  );
})();
