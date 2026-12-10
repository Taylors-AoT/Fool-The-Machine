/**
 * Fool the Machine: Title / Setup / Rules / Leaderboard screens / Audio
 * Sits on top of the existing booth UI and talks to it only through the public
 * window.FoolTheMachine API and the window "ftm:round-complete" event.
 */
(function () {
  'use strict';

  const KEY = 'ftmLeaderboard';
  const SCREENS = ['screen-title', 'screen-setup', 'screen-rules', 'screen-board'];
  const $ = (id) => document.getElementById(id);

  let peakMatchPct = 0;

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
    } catch (_err) {}
  }

  /* Record ONLY successful fools (Team B wins), keeping each team's highest AI confidence. */
  function recordRound(result) {
    if (!result || !result.teamB || result.winner !== 'teamB') return;
    const name = String(result.teamB.name || '').trim();
    const pct = Math.round((result.teamB.peakScore || 0) * 100);
    if (!name || pct <= 0) return;

    const sign = String(result.secretSignName || '').trim();
    const sec = typeof result.elapsedSec === 'number' ? Math.round(result.elapsedSec) : null;

    const list = load().filter((e) => e && e.won === true);
    const entry = { name, pct, sign, sec, won: true, at: Date.now() };
    const i = list.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
    if (i === -1) {
      list.push(entry);
    } else if (pct > list[i].pct) {
      list[i] = entry;
    }

    list.sort((a, b) => b.pct - a.pct);
    save(list);
  }

  function deleteScore(index) {
    const successfulFools = load()
      .filter((e) => e && e.won === true)
      .sort((a, b) => b.pct - a.pct);

    const target = successfulFools[index];
    if (!target) return;

    if (window.confirm(`Delete ${target.name}'s score (${target.pct}%)?`)) {
      successfulFools.splice(index, 1);
      save(successfulFools);
      renderBoard();
    }
  }

  function renderBoard() {
    const ol = $('board-list');
    if (!ol) return;
    ol.textContent = '';

    const successfulFools = load()
      .filter((e) => e && e.won === true)
      .sort((a, b) => b.pct - a.pct);

    if (successfulFools.length === 0) {
      const li = document.createElement('li');
      li.className = 'board-empty';
      li.textContent = 'No successful fools yet. Be the first to trick the AI!';
      ol.appendChild(li);
      return;
    }

    successfulFools.forEach((e, i) => {
      const li = document.createElement('li');
      li.className = 'board-row';

      const rankSpan = document.createElement('span');
      rankSpan.className = 'board-rank';
      rankSpan.textContent = String(i + 1);
      li.appendChild(rankSpan);

      const infoWrap = document.createElement('div');
      infoWrap.className = 'board-info';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'board-name';
      nameSpan.textContent = e.name;
      infoWrap.appendChild(nameSpan);

      if (e.sign) {
        const metaSpan = document.createElement('span');
        metaSpan.className = 'board-meta';
        metaSpan.textContent = e.sec
          ? `Fooled "${e.sign}" in ${e.sec}s`
          : `Fooled "${e.sign}"`;
        infoWrap.appendChild(metaSpan);
      }
      li.appendChild(infoWrap);

      const pctSpan = document.createElement('span');
      pctSpan.className = 'board-pct';
      pctSpan.textContent = e.pct + '%';
      li.appendChild(pctSpan);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'board-del-btn';
      delBtn.title = `Delete ${e.name}'s score`;
      delBtn.setAttribute('aria-label', `Delete ${e.name}'s score`);
      delBtn.textContent = '×';
      delBtn.addEventListener('click', () => deleteScore(i));
      li.appendChild(delBtn);

      ol.appendChild(li);
    });
  }

  /* ---- Booth Telemetry Observers (Audio Cues + Peak Match %) ---- */
  function attachBoothObservers() {
    const audio = window.FTMAudio;

    // 1. Shot capture shutter sound
    const shotEl = $('shot-count-num');
    const minEl = $('shot-min-num');
    if (shotEl && typeof MutationObserver !== 'undefined') {
      let prevShots = parseInt(shotEl.textContent, 10) || 0;
      new MutationObserver(() => {
        const cur = parseInt(shotEl.textContent, 10) || 0;
        const min = parseInt((minEl && minEl.textContent) || '20', 10) || 20;
        if (cur > prevShots && audio) {
          audio.playShutter(cur / min);
        }
        prevShots = cur;
      }).observe(shotEl, { childList: true, characterData: true, subtree: true });
    }

    // 2. Final 10-second countdown ticks
    const timerEl = $('timer-value');
    if (timerEl && typeof MutationObserver !== 'undefined') {
      let prevSec = null;
      new MutationObserver(() => {
        const sec = parseInt(timerEl.textContent, 10);
        if (!Number.isNaN(sec) && sec !== prevSec) {
          if (sec > 0 && sec <= 10 && audio) {
            audio.playTick(sec <= 5);
          }
          prevSec = sec;
        }
      }).observe(timerEl, { childList: true, characterData: true, subtree: true });
    }

    // 3. Peak match % badge during Team B's turn
    const matchEl = $('match-pct-num');
    const peakEl = $('trick-peak-label');
    if (matchEl && peakEl && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        const val = parseInt(matchEl.textContent, 10) || 0;
        if (val > peakMatchPct) {
          peakMatchPct = val;
          peakEl.textContent = `Peak: ${peakMatchPct}%`;
        }
      }).observe(matchEl, { childList: true, characterData: true, subtree: true });
    }

    // 4. Rising hold-steady tone
    const holdEl = $('hold-status-pct');
    if (holdEl && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        const pct = parseInt(holdEl.textContent, 10) || 0;
        if (audio) audio.updateCharge(pct / 100);
      }).observe(holdEl, { childList: true, characterData: true, subtree: true });
    }

    // 5. Reset peak % when Team B starts; play lock-on chime when Judge screen opens
    const trickView = $('view-trick');
    const judgeView = $('view-judge');
    if (trickView && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        if (!trickView.classList.contains('hidden')) {
          peakMatchPct = 0;
          if (peakEl) peakEl.textContent = 'Peak: 0%';
        } else if (audio) {
          audio.stopCharge();
        }
      }).observe(trickView, { attributes: true, attributeFilter: ['class'] });
    }
    if (judgeView && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        if (!judgeView.classList.contains('hidden') && audio) {
          audio.playLockOn();
        }
      }).observe(judgeView, { attributes: true, attributeFilter: ['class'] });
    }
  }

  /* ---- Wiring ---- */
  function on(id, type, handler) {
    const el = $(id);
    if (!el) {
      console.warn('[FTM screens] missing element #' + id + ' (check index.html)');
      return;
    }
    el.addEventListener(type, handler);
  }

  function init() {
    on('btn-title-play', 'click', () => {
      if (window.FTMAudio) window.FTMAudio.playClick();
      show('screen-setup');
    });
    on('btn-title-rules', 'click', () => {
      if (window.FTMAudio) window.FTMAudio.playClick();
      show('screen-rules');
    });
    on('btn-title-board', 'click', () => {
      if (window.FTMAudio) window.FTMAudio.playClick();
      renderBoard();
      show('screen-board');
    });

    ['btn-setup-back', 'btn-rules-back', 'btn-board-back'].forEach((id) => {
      on(id, 'click', () => {
        if (window.FTMAudio) window.FTMAudio.playClick();
        show('screen-title');
      });
    });

    // Top-left "Fool the Machine" logo acts as both Home and Restart
    on('btn-brand-home', 'click', () => {
      if (window.FTMAudio) {
        window.FTMAudio.stopCharge();
        window.FTMAudio.playClick();
      }
      if (window.FoolTheMachine && typeof window.FoolTheMachine.resetToLobby === 'function') {
        window.FoolTheMachine.resetToLobby();
      }
      show('screen-title');
    });

    // Audio mute/unmute button
    on('btn-toggle-audio', 'click', () => {
      if (!window.FTMAudio) return;
      const isMuted = window.FTMAudio.toggleMute();
      const btn = $('btn-toggle-audio');
      if (btn) btn.textContent = isMuted ? 'SFX: OFF' : 'SFX: ON';
      if (!isMuted) window.FTMAudio.playClick();
    });

    // Host rejected Team B's sign
    on('btn-reject-trick', 'click', () => {
      if (window.FTMAudio) window.FTMAudio.playReject();
    });

    // Quick Rematch (swaps Team A and Team B into setup with a blank secret sign)
    on('btn-rematch-swap', 'click', () => {
      if (window.FTMAudio) window.FTMAudio.playClick();
      const teamAInput = $('setup-team-a');
      const teamBInput = $('setup-team-b');
      const signInput = $('setup-sign');
      const curA = ($('input-team-a') && $('input-team-a').value) || (teamAInput && teamAInput.value) || 'Team A';
      const curB = ($('input-team-b') && $('input-team-b').value) || (teamBInput && teamBInput.value) || 'Team B';

      if (window.FoolTheMachine && typeof window.FoolTheMachine.resetToLobby === 'function') {
        window.FoolTheMachine.resetToLobby();
      }
      if (teamAInput) teamAInput.value = curB;
      if (teamBInput) teamBInput.value = curA;
      if (signInput) signInput.value = '';
      show('screen-setup');
      if (signInput) signInput.focus();
    });

    on('setup-form', 'submit', (e) => {
      e.preventDefault();
      if (!window.FoolTheMachine) {
        console.warn('[FTM screens] window.FoolTheMachine not found. Is app.js loaded?');
        return;
      }
      if (window.FTMAudio) window.FTMAudio.playClick();
      window.FoolTheMachine.startRound({
        teamAName: $('setup-team-a').value.trim() || 'Team A',
        teamBName: $('setup-team-b').value.trim() || 'Team B',
        secretSignName: $('setup-sign').value.trim() || 'Secret sign',
      });
      hideAll();
    });

    window.addEventListener('ftm:round-complete', (e) => {
      recordRound(e.detail);
      if (window.FTMAudio && e.detail) {
        if (e.detail.winner === 'teamB') {
          window.FTMAudio.playWin();
        } else {
          window.FTMAudio.playLose();
        }
      }
    });

    attachBoothObservers();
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
      if (isOpen() && (e.code === 'Space' || e.code === 'KeyS')) e.stopImmediatePropagation();
    },
    true
  );
})();