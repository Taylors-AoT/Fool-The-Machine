/**
 * Fool the Machine — Minimalist Booth Controller
 *
 * Connects:
 *  - FTMMLEngine   (TensorFlow.js MobileNet + KNN Classifier + Auto-Background Calibration)
 *  - FTMCamera     (Webcam + Centered 224x224 Square ROI + Simulated Feed Fallback)
 *  - FTMGameEngine (2-Team Build -> Handoff -> Trick -> Referee Check -> Reveal)
 *
 * Exposes `window.FoolTheMachine` and `ftm:*` window events for peer Leaderboard integration.
 */
(function () {
  'use strict';

  const PHASES = window.FTMGameEngine.PHASES;
  const BURST_COUNT = 3;
  const BURST_STEP_MS = 110;

  const el = {
    btnRestartTop: document.getElementById('btn-restart-top'),
    btnOpenSettings: document.getElementById('btn-open-settings'),

    teamAvatar: document.getElementById('team-avatar'),
    teamRoleLabel: document.getElementById('team-role-label'),
    teamNameLabel: document.getElementById('team-name-label'),
    signNameInput: document.getElementById('sign-name-input'),
    signNameStatic: document.getElementById('sign-name-static'),
    statusPill: document.getElementById('status-pill'),

    video: document.getElementById('webcam-video'),
    overlay: document.getElementById('overlay-canvas'),
    camDot: document.getElementById('cam-dot'),
    camStatusText: document.getElementById('cam-status-text'),
    btnWebcamQuick: document.getElementById('btn-webcam-quick'),
    handGuide: document.getElementById('hand-guide'),
    synthBar: document.getElementById('synth-bar'),

    pipeStep1: document.getElementById('pipe-step-1'),
    pipeText1: document.getElementById('pipe-text-1'),
    pipeLine1: document.getElementById('pipe-line-1'),
    pipeStep2: document.getElementById('pipe-step-2'),
    pipeText2: document.getElementById('pipe-text-2'),
    pipeLine2: document.getElementById('pipe-line-2'),
    pipeStep3: document.getElementById('pipe-step-3'),
    pipeText3: document.getElementById('pipe-text-3'),

    timerTitle: document.getElementById('timer-title'),
    btnPauseInline: document.getElementById('btn-pause-inline'),
    timerMaxText: document.getElementById('timer-max-text'),
    timerValue: document.getElementById('timer-value'),
    timerBarFill: document.getElementById('timer-bar-fill'),

    viewTeach: document.getElementById('view-teach'),
    shotCountNum: document.getElementById('shot-count-num'),
    shotMinNum: document.getElementById('shot-min-num'),
    shotBarFill: document.getElementById('shot-bar-fill'),
    btnCaptureBurst: document.getElementById('btn-capture-burst'),
    teachMicroHint: document.getElementById('teach-micro-hint'),
    btnResetShots: document.getElementById('btn-reset-shots'),

    viewHandoff: document.getElementById('view-handoff'),
    btnStartTrick: document.getElementById('btn-start-trick'),

    viewTrick: document.getElementById('view-trick'),
    matchPctNum: document.getElementById('match-pct-num'),
    goalPctNum: document.getElementById('goal-pct-num'),
    matchBarFill: document.getElementById('match-bar-fill'),
    trickStatusHint: document.getElementById('trick-status-hint'),
    holdStatusPct: document.getElementById('hold-status-pct'),
    holdTrackWrap: document.getElementById('hold-track-wrap'),
    holdBarFill: document.getElementById('hold-bar-fill'),

    viewJudge: document.getElementById('view-judge'),
    judgeTrickImg: document.getElementById('judge-trick-img'),
    btnConfirmTrick: document.getElementById('btn-confirm-trick'),
    btnRejectTrick: document.getElementById('btn-reject-trick'),

    viewReveal: document.getElementById('view-reveal'),
    revealHeadline: document.getElementById('reveal-headline'),
    revealSubline: document.getElementById('reveal-subline'),
    revealSecretImg: document.getElementById('reveal-secret-img'),
    revealTrickCaption: document.getElementById('reveal-trick-caption'),
    revealTrickImg: document.getElementById('reveal-trick-img'),
    revealWhyText: document.getElementById('reveal-why-text'),

    btnBottomAction: document.getElementById('btn-bottom-action'),

    drawerBackdrop: document.getElementById('drawer-backdrop'),
    settingsDrawer: document.getElementById('settings-drawer'),
    btnCloseSettings: document.getElementById('btn-close-settings'),
    inputTeamA: document.getElementById('input-team-a'),
    inputTeamB: document.getElementById('input-team-b'),
    cameraSelect: document.getElementById('camera-select'),
    mirrorSelect: document.getElementById('mirror-select'),
    ctrlStrictness: document.getElementById('ctrl-strictness'),
    ctrlThreshold: document.getElementById('ctrl-threshold'),
    valThreshold: document.getElementById('val-threshold'),
    ctrlHold: document.getElementById('ctrl-hold'),
    valHold: document.getElementById('val-hold'),
    ctrlMinshots: document.getElementById('ctrl-minshots'),
    valMinshots: document.getElementById('val-minshots'),
    ctrlDuration: document.getElementById('ctrl-duration'),
    valDuration: document.getElementById('val-duration'),
    btnAddDecoy: document.getElementById('btn-add-decoy'),
    diagBackend: document.getElementById('diag-backend'),
    diagFps: document.getElementById('diag-fps'),
    diagMs: document.getElementById('diag-ms'),
    diagTensors: document.getElementById('diag-tensors'),
    diagSecret: document.getElementById('diag-secret'),
    diagOther: document.getElementById('diag-other'),
    diagKnn: document.getElementById('diag-knn'),
    diagSim: document.getElementById('diag-sim'),
    diagJson: document.getElementById('diag-json'),
  };

  const overlayCtx = el.overlay.getContext('2d');

  // Core Engine Instances
  const mlEngine = new window.FTMMLEngine({
    k: 11,
    minShotsPerClass: 20,
    threshold: 0.72,
    emaAlpha: 0.35,
    strictness: 'standard',
    useOpenSetGate: true,
  });

  const camera = new window.FTMCamera(el.video, {
    mirror: true,
    roiMode: 'square',
    roiScale: 0.62,
  });

  const game = new window.FTMGameEngine(mlEngine, {
    teachDurationMs: 60000,
    trickDurationMs: 60000,
    holdRequiredMs: 1500,
    verifyHoldMs: 950,
  });

  // Loop & UI State
  let isCapturingBurst = false;
  let captureFlashUntil = 0;
  let peripheralSlotCursor = 0;
  let lastAmbientSampleTs = 0;
  let isPredicting = false;
  let lastLoopTs = performance.now();
  let fpsSmoothed = 0;
  let peekingSecret = false;

  // Expose Public Peer Integration API (Team Management & Leaderboard)
  window.FoolTheMachine = {
    mlEngine,
    camera,
    game,
    startRound: (params = {}) => {
      if (params.teamAName) el.inputTeamA.value = params.teamAName;
      if (params.teamBName) el.inputTeamB.value = params.teamBName;
      if (params.secretSignName !== undefined) el.signNameInput.value = params.secretSignName;
      return game.startRound({
        autoStartTimer: false,
        ...params,
      });
    },
    resetToLobby: () => startFreshBuildStandby(),
    getState: () => game.getState(),
    getDiagnostics: () => mlEngine.getDiagnostics(),
    on: (event, handler) => game.on(event, handler),
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function startFreshBuildStandby() {
    peekingSecret = false;
    return game.startRound({
      teamAName: el.inputTeamA.value.trim() || 'Pixel Pals',
      teamBName: el.inputTeamB.value.trim() || 'Tricksters',
      secretSignName: el.signNameInput.value.trim() || 'Thumbs up',
      autoStartTimer: false,
    });
  }

  function openSettings() {
    el.drawerBackdrop.classList.remove('hidden');
    el.settingsDrawer.classList.remove('hidden');
  }

  function closeSettings() {
    el.drawerBackdrop.classList.add('hidden');
    el.settingsDrawer.classList.add('hidden');
  }

  async function initCameraWithFallback() {
    try {
      await camera.startWebcam();
      const devices = await camera.listCameras();
      populateCameraDropdown(devices, false);
      el.synthBar.classList.add('hidden');
      el.btnWebcamQuick.textContent = 'WEBCAM';
    } catch (err) {
      console.warn('[FTM] Physical webcam unavailable, using Simulated Test Feed:', err);
      await camera.startSyntheticFeed('empty');
      populateCameraDropdown([], true);
      el.cameraSelect.value = 'synthetic';
      el.synthBar.classList.remove('hidden');
      el.btnWebcamQuick.textContent = 'SIM CAM';
    }
    updateCameraReadyPill();
  }

  function updateCameraReadyPill() {
    if (!mlEngine.isLoaded) {
      el.camDot.className = 'cam-dot';
      el.camStatusText.textContent = 'LOADING AI...';
      return;
    }
    if (camera.isReady()) {
      el.camDot.className = 'cam-dot live';
      el.camStatusText.textContent = camera.isSynthetic ? 'SIMULATED READY' : 'CAMERA READY';
    } else {
      el.camDot.className = 'cam-dot';
      el.camStatusText.textContent = 'WAITING CAMERA';
    }
  }

  function populateCameraDropdown(devices, syntheticSelected) {
    el.cameraSelect.innerHTML = '';
    if (devices.length === 0) {
      const opt = document.createElement('option');
      opt.value = 'webcam';
      opt.textContent = 'Default Webcam';
      el.cameraSelect.appendChild(opt);
    } else {
      devices.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = `device:${d.deviceId}`;
        opt.textContent = d.label;
        if (d.deviceId === camera.activeDeviceId && !syntheticSelected) {
          opt.selected = true;
        }
        el.cameraSelect.appendChild(opt);
      });
    }
    const synthOpt = document.createElement('option');
    synthOpt.value = 'synthetic';
    synthOpt.textContent = 'Simulated Test Feed (No Webcam)';
    if (syntheticSelected) synthOpt.selected = true;
    el.cameraSelect.appendChild(synthOpt);
  }

  function collectPeripheralPatches(numPatches = 4) {
    const patches = [];
    if (!camera.isReady()) return patches;
    for (let i = 0; i < numPatches; i++) {
      const p = camera.capturePeripheralPatch(peripheralSlotCursor++);
      if (p) {
        const clone = document.createElement('canvas');
        clone.width = p.width;
        clone.height = p.height;
        clone.getContext('2d').drawImage(p, 0, 0);
        patches.push(clone);
      }
    }
    return patches;
  }

  /**
   * Captures a +3 sample burst of Team A's Secret Sign (or manual decoy if label === 'other').
   */
  async function triggerSampleBurst(label = 'secret', count = BURST_COUNT) {
    if (isCapturingBurst || !mlEngine.isLoaded || !camera.isReady()) return;
    if (game.phase !== PHASES.TEACH && game.phase !== PHASES.LOBBY) return;

    isCapturingBurst = true;
    el.btnCaptureBurst.disabled = true;

    try {
      for (let i = 0; i < count; i++) {
        if (label === 'secret' && game.phase !== PHASES.TEACH && game.phase !== PHASES.LOBBY) {
          break;
        }
        const roiCanvas = camera.captureFrameToROI();
        if (roiCanvas) {
          const thumb = camera.captureThumbnail(96);
          mlEngine.addExample(label, roiCanvas, {
            thumbnail: thumb,
            subtag: label === 'other' ? 'manual_decoy' : 'secret',
            skipDuplicateCheck: true,
          });
          captureFlashUntil = performance.now() + 260;

          if (label === 'secret') {
            // Also sample a peripheral outer-edge patch for background awareness
            const bgPatch = camera.capturePeripheralPatch(peripheralSlotCursor++);
            if (bgPatch) mlEngine.recordAmbientCandidate(bgPatch);
            game.notifyShotCaptured(camera.captureSnapshot());
          }
          renderUI();
        }
        if (i < count - 1) {
          await sleep(BURST_STEP_MS);
        }
      }

      if (label === 'secret') {
        mlEngine.ensureAutoNegatives(collectPeripheralPatches(3));
      }
    } finally {
      isCapturingBurst = false;
      el.btnCaptureBurst.disabled = !mlEngine.isLoaded;
      renderUI();
    }
  }

  function handleHandoffClick() {
    if (game.phase !== PHASES.TEACH) return;
    game.setSecretSignName(el.signNameInput.value);
    const snap = camera.isReady() ? camera.captureSnapshot() : null;
    const patches = collectPeripheralPatches(6);
    game.handOffToTeamB({
      snapshot: snap,
      peripheralSources: patches,
    });
  }

  function renderPipeline(state) {
    const counts = state.counts;
    const minReq = counts.minRequired;

    if (state.phase === PHASES.TEACH || state.phase === PHASES.LOBBY) {
      el.pipeText1.textContent = `1. Training shots (${counts.secret}/${minReq})`;
      el.pipeText2.textContent = '2. Embeddings';
      el.pipeText3.textContent = '3. Model ready';

      const s1 = counts.secret > 0;
      const s2 = counts.secret >= 3;
      const s3 = counts.secretReady;

      el.pipeStep1.classList.toggle('done', s1);
      el.pipeLine1.classList.toggle('done', s2);
      el.pipeStep2.classList.toggle('done', s2);
      el.pipeLine2.classList.toggle('done', s3);
      el.pipeStep3.classList.toggle('done', s3);
    } else {
      el.pipeText1.textContent = '1. Live camera';
      el.pipeText2.textContent = '2. Comparing sign';
      el.pipeText3.textContent =
        state.phase === PHASES.REVEAL ? '3. Round complete' : '3. Match check';

      const liveCompare =
        state.phase === PHASES.TRICK ||
        state.phase === PHASES.REFEREE_JUDGE ||
        state.phase === PHASES.REVEAL;
      const matched =
        state.phase === PHASES.REFEREE_JUDGE ||
        state.phase === PHASES.REVEAL ||
        Boolean(mlEngine.lastPrediction && mlEngine.lastPrediction.isMatch);

      el.pipeStep1.classList.add('done');
      el.pipeLine1.classList.toggle('done', liveCompare);
      el.pipeStep2.classList.toggle('done', liveCompare);
      el.pipeLine2.classList.toggle('done', matched);
      el.pipeStep3.classList.toggle('done', matched);
    }
  }

  function renderUI() {
    const state = game.getState();
    const phase = state.phase;
    const counts = state.counts;
    const minReq = counts.minRequired;
    const maxSec = Math.round(
      (phase === PHASES.TRICK ? state.settings.trickDurationMs : state.settings.teachDurationMs) /
        1000
    );

    // 1. Context Header (Team Card + Sign + Status Pill)
    if (phase === PHASES.TEACH || phase === PHASES.LOBBY) {
      el.teamAvatar.textContent = 'A';
      el.teamRoleLabel.textContent = 'TEAM A · BUILDS';
      el.teamNameLabel.textContent = state.round.teamAName;
      el.signNameInput.classList.remove('hidden');
      el.signNameStatic.classList.add('hidden');

      if (counts.secretReady) {
        el.statusPill.textContent = 'READY TO HAND OFF';
        el.statusPill.classList.add('ready');
      } else {
        el.statusPill.textContent = `COLLECT ${minReq} SHOTS`;
        el.statusPill.classList.remove('ready');
      }
    } else if (phase === PHASES.HANDOFF) {
      el.teamAvatar.textContent = 'B';
      el.teamRoleLabel.textContent = 'TEAM B · UP NEXT';
      el.teamNameLabel.textContent = state.round.teamBName;
      el.signNameInput.classList.add('hidden');
      el.signNameStatic.classList.remove('hidden');
      el.signNameStatic.textContent = 'Hidden';
      el.signNameStatic.classList.add('masked');

      el.statusPill.textContent = 'READY FOR TEAM B';
      el.statusPill.classList.add('ready');
    } else if (phase === PHASES.TRICK) {
      el.teamAvatar.textContent = 'B';
      el.teamRoleLabel.textContent = 'TEAM B · TRICKS';
      el.teamNameLabel.textContent = state.round.teamBName;
      el.signNameInput.classList.add('hidden');
      el.signNameStatic.classList.remove('hidden');
      el.signNameStatic.textContent = 'Hidden';
      el.signNameStatic.classList.add('masked');

      const matching = Boolean(mlEngine.lastPrediction && mlEngine.lastPrediction.isMatch);
      el.statusPill.textContent = matching ? 'MATCHING · HOLD!' : 'TRY TO FOOL AI';
      el.statusPill.classList.toggle('ready', matching);
    } else if (phase === PHASES.REFEREE_JUDGE) {
      el.teamAvatar.textContent = '?';
      el.teamRoleLabel.textContent = 'HOST · VERIFY';
      el.teamNameLabel.textContent = state.round.teamBName;
      el.signNameInput.classList.add('hidden');
      el.signNameStatic.classList.remove('hidden');
      el.signNameStatic.textContent = peekingSecret
        ? state.round.secretSignName || 'Secret Sign'
        : 'Hidden';
      el.signNameStatic.classList.toggle('masked', !peekingSecret);

      el.statusPill.textContent = 'CLOCK PAUSED';
      el.statusPill.classList.add('ready');
    } else if (phase === PHASES.REVEAL) {
      const res = state.round.result;
      const teamBWon = res && res.winner === 'teamB';
      el.teamAvatar.textContent = teamBWon ? 'B' : 'A';
      el.teamRoleLabel.textContent = 'ROUND · WINNER';
      el.teamNameLabel.textContent = teamBWon
        ? state.round.teamBName
        : state.round.teamAName;
      el.signNameInput.classList.add('hidden');
      el.signNameStatic.classList.remove('hidden');
      el.signNameStatic.textContent = state.round.secretSignName || 'Secret Sign';
      el.signNameStatic.classList.remove('masked');

      el.statusPill.textContent = teamBWon ? 'AI FOOLED!' : 'AI HELD STRONG';
      el.statusPill.classList.add('ready');
    }

    // Fade hand guide once first sample is captured or outside Teach
    el.handGuide.classList.toggle('faded', counts.secret > 0 || phase !== PHASES.TEACH);

    // 2. Timer Block
    el.timerMaxText.textContent = `${maxSec}S MAX`;
    if (phase === PHASES.TEACH || phase === PHASES.LOBBY) {
      el.timerTitle.textContent = '⏱ BUILD TIME';
      const secLeft = Math.ceil(state.remainingMs / 1000);
      el.timerValue.textContent = state.overtime ? '0s' : `${secLeft}s`;
      el.timerValue.classList.toggle('urgent', secLeft <= 10 && !state.waitingForFirstShot);
      const ratio = state.remainingMs / Math.max(1, state.settings.teachDurationMs);
      el.timerBarFill.style.width = `${Math.max(0, Math.min(100, ratio * 100)).toFixed(1)}%`;

      const showPause = !state.waitingForFirstShot && state.remainingMs > 0;
      el.btnPauseInline.classList.toggle('hidden', !showPause);
      el.btnPauseInline.textContent = state.timerPaused ? 'Resume' : 'Pause';
    } else if (phase === PHASES.HANDOFF) {
      el.timerTitle.textContent = '⏱ TRICK TIME';
      const trickSec = Math.round(state.settings.trickDurationMs / 1000);
      el.timerValue.textContent = `${trickSec}s`;
      el.timerValue.classList.remove('urgent');
      el.timerBarFill.style.width = '100%';
      el.btnPauseInline.classList.add('hidden');
    } else if (phase === PHASES.TRICK || phase === PHASES.REFEREE_JUDGE) {
      el.timerTitle.textContent =
        phase === PHASES.REFEREE_JUDGE ? '⏱ CLOCK PAUSED' : '⏱ TRICK TIME';
      const secLeft = Math.ceil(state.remainingMs / 1000);
      el.timerValue.textContent = `${secLeft}s`;
      el.timerValue.classList.toggle('urgent', secLeft <= 10 && phase === PHASES.TRICK);
      const ratio = state.remainingMs / Math.max(1, state.settings.trickDurationMs);
      el.timerBarFill.style.width = `${Math.max(0, Math.min(100, ratio * 100)).toFixed(1)}%`;

      el.btnPauseInline.classList.toggle('hidden', phase !== PHASES.TRICK);
      el.btnPauseInline.textContent = state.timerPaused ? 'Resume' : 'Pause';
    } else if (phase === PHASES.REVEAL) {
      const res = state.round.result;
      el.timerTitle.textContent = '⏱ ROUND RESULT';
      el.timerValue.textContent = res && res.winner === 'teamB' ? 'FOOLED' : 'SAFE';
      el.timerValue.classList.remove('urgent');
      el.timerBarFill.style.width = '100%';
      el.btnPauseInline.classList.add('hidden');
    }

    // 3. Switch Active Middle Card View
    el.viewTeach.classList.toggle('hidden', phase !== PHASES.TEACH && phase !== PHASES.LOBBY);
    el.viewHandoff.classList.toggle('hidden', phase !== PHASES.HANDOFF);
    el.viewTrick.classList.toggle('hidden', phase !== PHASES.TRICK);
    el.viewJudge.classList.toggle('hidden', phase !== PHASES.REFEREE_JUDGE);
    el.viewReveal.classList.toggle('hidden', phase !== PHASES.REVEAL);

    if (phase === PHASES.TEACH || phase === PHASES.LOBBY) {
      el.shotCountNum.textContent = counts.secret;
      el.shotMinNum.textContent = minReq;
      const pct = Math.min(100, (counts.secret / Math.max(1, minReq)) * 100);
      el.shotBarFill.style.width = `${pct.toFixed(1)}%`;

      if (mlEngine.isLoaded) {
        el.btnCaptureBurst.textContent = isCapturingBurst
          ? 'CAPTURING...'
          : `CAPTURE SAMPLE (+${BURST_COUNT})`;
        el.btnCaptureBurst.disabled = isCapturingBurst;
      }
      el.btnResetShots.classList.toggle('hidden', counts.secret === 0);
      el.teachMicroHint.textContent = counts.secretReady
        ? 'Model ready! Capture more angles or hand off.'
        : counts.secret > 0
        ? 'Tilt or move slightly between clicks'
        : 'Place your sign in the dashed box';

      el.btnBottomAction.textContent = 'HAND OFF TO TEAM B →';
      el.btnBottomAction.disabled = !counts.secretReady;
      el.btnBottomAction.classList.toggle('ready-glow', counts.secretReady);
    } else if (phase === PHASES.HANDOFF) {
      el.btnBottomAction.textContent = '← RESTART BUILD';
      el.btnBottomAction.disabled = false;
      el.btnBottomAction.classList.remove('ready-glow');
    } else if (phase === PHASES.TRICK) {
      el.goalPctNum.textContent = `${Math.round(mlEngine.config.threshold * 100)}%`;
      if (mlEngine.smoothedScore === 0) {
        el.matchPctNum.textContent = '0%';
        el.matchBarFill.style.width = '0%';
        el.matchBarFill.style.backgroundColor = '#60a5fa';
        el.trickStatusHint.textContent = 'Show a different gesture or object';
        el.holdTrackWrap.classList.add('hidden');
        el.holdBarFill.style.width = '0%';
        el.holdStatusPct.textContent = '';
      }
      el.btnBottomAction.textContent = 'END ROUND EARLY';
      el.btnBottomAction.disabled = false;
      el.btnBottomAction.classList.remove('ready-glow');
    } else if (phase === PHASES.REFEREE_JUDGE) {
      const trig = state.round.trickState.candidateTrigger;
      const secretSnap = state.round.secretReferenceSnapshot;
      const fallbackSecretThumb =
        mlEngine.examples.secret.length > 0
          ? mlEngine.examples.secret[Math.floor(mlEngine.examples.secret.length / 2)].thumbnail
          : null;
      const secretUrl = secretSnap && secretSnap.dataUrl ? secretSnap.dataUrl : fallbackSecretThumb;
      if (peekingSecret && secretUrl) {
        el.judgeTrickImg.src = secretUrl;
      } else if (trig && trig.snapshot && trig.snapshot.dataUrl) {
        el.judgeTrickImg.src = trig.snapshot.dataUrl;
      }
      el.btnBottomAction.textContent = peekingSecret
        ? 'SHOWING TEAM A SIGN...'
        : "HOLD TO PEEK TEAM A'S SIGN";
      el.btnBottomAction.disabled = false;
      el.btnBottomAction.classList.remove('ready-glow');
    } else if (phase === PHASES.REVEAL) {
      el.btnBottomAction.textContent = 'PLAY NEXT ROUND →';
      el.btnBottomAction.disabled = false;
      el.btnBottomAction.classList.add('ready-glow');
    }

    el.btnAddDecoy.disabled =
      !mlEngine.isLoaded || (phase !== PHASES.TEACH && phase !== PHASES.LOBBY);

    renderPipeline(state);
  }

  async function populateRevealDetails(result) {
    if (!result) return;
    const teamBWon = result.winner === 'teamB';

    el.revealHeadline.textContent = teamBWon
      ? `${result.teamB.name.toUpperCase()} FOOLED THE AI!`
      : `${result.teamA.name.toUpperCase()}'S AI HELD STRONG!`;
    el.revealHeadline.style.color = teamBWon ? 'var(--mint)' : '#ffffff';

    el.revealSubline.textContent = teamBWon
      ? `Fooled in ${result.teamB.trickTimeUsedSec}s (${Math.round(
          result.teamB.peakScore * 100
        )}% visual match)`
      : `60s finished — closest attempt reached ${Math.round(result.teamB.peakScore * 100)}%`;

    el.revealTrickCaption.textContent = teamBWon ? 'Team B Trick' : 'Closest Try';

    if (result.snapshots.secretDataUrl) {
      el.revealSecretImg.src = result.snapshots.secretDataUrl;
      el.revealSecretImg.classList.remove('hidden');
    } else {
      el.revealSecretImg.removeAttribute('src');
      el.revealSecretImg.classList.add('hidden');
    }

    if (result.snapshots.trickDataUrl) {
      el.revealTrickImg.src = result.snapshots.trickDataUrl;
      el.revealTrickImg.classList.remove('hidden');
    } else {
      el.revealTrickImg.removeAttribute('src');
      el.revealTrickImg.classList.add('hidden');
    }

    const fp = result.finalPrediction;
    el.revealWhyText.textContent = fp
      ? `KNN neighbors matched ${Math.round(fp.knnVoteSecret * 100)}% with ${(
          fp.simSecret * 100
        ).toFixed(0)}% feature similarity.`
      : 'No matching trick attempt was recorded.';

    // Update Settings Diagnostic Peer Payload
    const cleanPayload = JSON.parse(
      JSON.stringify(result, (key, val) => {
        if (key === 'secretCanvas' || key === 'trickCanvas') return undefined;
        if (typeof val === 'string' && val.startsWith('data:image/')) {
          return '[image-data-url]';
        }
        return val;
      })
    );
    el.diagJson.textContent = JSON.stringify(cleanPayload, null, 2);

    try {
      const exp = await mlEngine.explainComparison(
        result.snapshots.secretCanvas,
        result.snapshots.trickCanvas
      );
      if (exp && (exp.secretTopFeatures.length || exp.trickTopFeatures.length)) {
        const sTag = exp.secretTopFeatures[0]
          ? exp.secretTopFeatures[0].className.split(',')[0]
          : 'custom shape';
        const tTag = exp.trickTopFeatures[0]
          ? exp.trickTopFeatures[0].className.split(',')[0]
          : 'different shape';
        el.revealWhyText.textContent += ` MobileNet saw "${sTag}" textures vs "${tTag}".`;
      }
    } catch (_err) {
      // Keep base KNN summary if explainComparison skipped
    }
  }

  function updateLiveTrickMeter(prediction) {
    if (game.phase !== PHASES.TRICK || !prediction || !prediction.ready) return;

    const pct = Math.round(prediction.smoothedScore * 100);
    el.matchPctNum.textContent = `${pct}%`;
    el.matchBarFill.style.width = `${Math.min(100, pct)}%`;

    const threshold = mlEngine.config.threshold;
    if (prediction.smoothedScore >= threshold) {
      el.matchBarFill.style.backgroundColor = 'var(--mint)';
      el.trickStatusHint.textContent = 'Matching! Hold steady...';
    } else if (prediction.smoothedScore >= threshold * 0.72) {
      el.matchBarFill.style.backgroundColor = 'var(--amber)';
      el.trickStatusHint.textContent = 'Very close — adjust slightly!';
    } else if (prediction.smoothedScore >= threshold * 0.4) {
      el.matchBarFill.style.backgroundColor = '#60a5fa';
      el.trickStatusHint.textContent = 'Warming up — getting closer!';
    } else {
      el.matchBarFill.style.backgroundColor = '#60a5fa';
      el.trickStatusHint.textContent = 'Cold — try another shape or angle';
    }

    const holdRatio = game.round.trickState.holdProgressRatio;
    if (holdRatio > 0.02) {
      el.holdTrackWrap.classList.remove('hidden');
      const holdPct = Math.round(holdRatio * 100);
      el.holdBarFill.style.width = `${holdPct}%`;
      el.holdStatusPct.textContent = `${holdPct}% locked`;
    } else {
      el.holdTrackWrap.classList.add('hidden');
      el.holdBarFill.style.width = '0%';
      el.holdStatusPct.textContent = '';
    }
  }

  function drawTargetOverlay(now, prediction) {
    const rect = el.overlay.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const targetW = Math.round(rect.width);
      const targetH = Math.round(rect.height);
      if (el.overlay.width !== targetW || el.overlay.height !== targetH) {
        el.overlay.width = targetW;
        el.overlay.height = targetH;
      }
    }

    const cw = el.overlay.width;
    const ch = el.overlay.height;
    overlayCtx.clearRect(0, 0, cw, ch);

    // Compute centered square target box matching camera.getSourceCropRect()
    let rx;
    let ry;
    let rw;
    let rh;
    if (camera.isReady()) {
      const { sx, sy, sw, sh, vw, vh } = camera.getSourceCropRect();
      const scale = Math.max(cw / vw, ch / vh);
      const offsetX = (cw - vw * scale) / 2;
      const offsetY = (ch - vh * scale) / 2;
      rx = Math.round(offsetX + sx * scale);
      ry = Math.round(offsetY + sy * scale);
      rw = Math.round(sw * scale);
      rh = Math.round(sh * scale);
    } else {
      const side = Math.round(Math.min(cw, ch) * 0.62);
      rx = Math.round((cw - side) / 2);
      ry = Math.round((ch - side) / 2);
      rw = side;
      rh = side;
    }

    const isFlashingCapture = now < captureFlashUntil;
    const isMatchingTrick =
      game.phase === PHASES.TRICK && prediction && prediction.ready && prediction.isMatch;

    overlayCtx.save();
    overlayCtx.setLineDash([7, 6]);
    if (isFlashingCapture || isMatchingTrick) {
      overlayCtx.strokeStyle = '#4ade80';
      overlayCtx.lineWidth = 3;
    } else {
      overlayCtx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
      overlayCtx.lineWidth = 2;
    }
    overlayCtx.strokeRect(rx, ry, rw, rh);
    overlayCtx.restore();

    // Draw slim lock-in progress bar along top edge of target square when holding match
    if (game.phase === PHASES.TRICK && game.round.trickState.holdProgressRatio > 0.02) {
      const fillW = Math.min(1, game.round.trickState.holdProgressRatio) * rw;
      overlayCtx.fillStyle = '#4ade80';
      overlayCtx.fillRect(rx, ry - 4, fillW, 4);
    }
  }

  function updateSettingsDiagnostics(prediction) {
    if (el.settingsDrawer.classList.contains('hidden')) return;
    const diag = mlEngine.getDiagnostics();
    el.diagBackend.textContent = diag.backend;
    el.diagFps.textContent = Math.round(fpsSmoothed);
    el.diagMs.textContent = `${diag.lastInferenceMs.toFixed(1)} ms`;
    el.diagTensors.textContent = diag.numTensors;
    el.diagSecret.textContent = diag.counts.secret;
    el.diagOther.textContent = diag.counts.other;
    if (prediction && prediction.ready) {
      el.diagKnn.textContent = `${Math.round(prediction.knnVoteSecret * 100)}%`;
      el.diagSim.textContent = prediction.simSecret.toFixed(2);
    }
  }

  // Main Animation & Inference Loop
  async function mainLoop(now) {
    const dtMs = Math.min(200, Math.max(1, now - lastLoopTs));
    lastLoopTs = now;
    const instFps = 1000 / dtMs;
    fpsSmoothed = fpsSmoothed === 0 ? instFps : 0.9 * fpsSmoothed + 0.1 * instFps;

    const prevSec = Math.ceil(game.remainingMs / 1000);
    const prevPhase = game.phase;
    game.tickTimer(dtMs);
    if (Math.ceil(game.remainingMs / 1000) !== prevSec || game.phase !== prevPhase) {
      renderUI();
    } else if (game.phase === PHASES.TEACH || game.phase === PHASES.TRICK) {
      // Smooth continuous progress bar update
      const maxDur =
        game.phase === PHASES.TRICK
          ? game.settings.trickDurationMs
          : game.settings.teachDurationMs;
      const ratio = game.remainingMs / Math.max(1, maxDur);
      el.timerBarFill.style.width = `${Math.max(0, Math.min(100, ratio * 100)).toFixed(1)}%`;
    }

    // Passively buffer clean ambient room embeddings before Team A starts capturing
    if (
      mlEngine.isLoaded &&
      camera.isReady() &&
      !isCapturingBurst &&
      game.phase === PHASES.TEACH &&
      mlEngine.examples.secret.length === 0 &&
      now - lastAmbientSampleTs >= 450
    ) {
      lastAmbientSampleTs = now;
      const roi = camera.captureFrameToROI();
      if (roi) mlEngine.recordAmbientCandidate(roi);
    }

    // Run real-time MobileNet + KNN prediction during Team B's Trick phase
    let latestPred = mlEngine.lastPrediction;
    const shouldPredict =
      mlEngine.isLoaded &&
      camera.isReady() &&
      !isPredicting &&
      !isCapturingBurst &&
      game.phase === PHASES.TRICK &&
      mlEngine.examples.secret.length > 0 &&
      mlEngine.examples.other.length > 0;

    if (shouldPredict) {
      isPredicting = true;
      try {
        const roiCanvas = camera.captureFrameToROI();
        if (roiCanvas) {
          latestPred = await mlEngine.predict(roiCanvas);
          game.processPrediction(latestPred, dtMs, () => camera.captureSnapshot());
          updateLiveTrickMeter(latestPred);
          renderPipeline(game.getState());
        }
      } finally {
        isPredicting = false;
      }
    }

    drawTargetOverlay(now, latestPred);
    updateSettingsDiagnostics(latestPred);

    requestAnimationFrame(mainLoop);
  }

  function bindEvents() {
    game.on('phase-change', (state) => {
      renderUI();
      if (state.phase === PHASES.REVEAL && state.round.result) {
        populateRevealDetails(state.round.result);
      }
    });
    game.on('state-update', renderUI);

    // Top Header Buttons
    el.btnRestartTop.addEventListener('click', () => startFreshBuildStandby());
    el.btnOpenSettings.addEventListener('click', openSettings);
    el.btnWebcamQuick.addEventListener('click', openSettings);
    el.btnCloseSettings.addEventListener('click', closeSettings);
    el.drawerBackdrop.addEventListener('click', closeSettings);

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !el.settingsDrawer.classList.contains('hidden')) {
        closeSettings();
        return;
      }
      if (e.repeat) return;
      const activeEl = document.activeElement;
      const tag = activeEl ? activeEl.tagName : '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return;
      if (tag === 'BUTTON' && activeEl !== el.btnCaptureBurst) return;

      // Space or [S] triggers +3 capture during Team A Build
      if (
        (e.code === 'Space' || e.code === 'KeyS') &&
        game.phase === PHASES.TEACH &&
        el.settingsDrawer.classList.contains('hidden')
      ) {
        e.preventDefault();
        triggerSampleBurst('secret', BURST_COUNT);
      }
    });

    // Editable Sign Name & Team Names
    el.signNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.signNameInput.blur();
      }
    });
    el.signNameInput.addEventListener('input', () => {
      game.setSecretSignName(el.signNameInput.value);
    });
    el.inputTeamA.addEventListener('input', () => {
      game.setTeamNames({ teamAName: el.inputTeamA.value });
    });
    el.inputTeamB.addEventListener('input', () => {
      game.setTeamNames({ teamBName: el.inputTeamB.value });
    });

    // Timer Pause Toggle
    el.btnPauseInline.addEventListener('click', () => game.togglePause());

    // Team A Capture (+3) & Reset
    el.btnCaptureBurst.addEventListener('click', () => triggerSampleBurst('secret', BURST_COUNT));
    el.btnResetShots.addEventListener('click', () => {
      mlEngine.clearAll();
      if (game.round) {
        game.round.secretReferenceSnapshot = null;
        game.round.teachTimeUsedMs = 0;
      }
      game.remainingMs = game.settings.teachDurationMs;
      game.overtime = false;
      game.waitingForFirstShot = true;
      game.timerPaused = true;
      renderUI();
    });

    // Handoff -> Start Team B Trick Timer
    el.btnStartTrick.addEventListener('click', () => game.startTrickPhase());

    // Referee Ruling
    el.btnConfirmTrick.addEventListener('click', () => game.confirmTrickValid());
    el.btnRejectTrick.addEventListener('click', () => game.rejectTrickAsSameSign());

    // Context-Aware Bottom Action Button
    el.btnBottomAction.addEventListener('click', () => {
      if (game.phase === PHASES.TEACH) {
        handleHandoffClick();
      } else if (game.phase === PHASES.HANDOFF) {
        startFreshBuildStandby();
      } else if (game.phase === PHASES.TRICK) {
        game.endTrickEarly(camera.isReady() ? camera.captureSnapshot() : null);
      } else if (game.phase === PHASES.REVEAL) {
        startFreshBuildStandby();
      }
    });

    // Hold-to-Peek on Bottom Button during Referee Judge
    const startPeek = () => {
      if (game.phase !== PHASES.REFEREE_JUDGE) return;
      peekingSecret = true;
      renderUI();
    };
    const endPeek = () => {
      if (!peekingSecret) return;
      peekingSecret = false;
      renderUI();
    };
    el.btnBottomAction.addEventListener('pointerdown', startPeek);
    window.addEventListener('pointerup', endPeek);
    window.addEventListener('pointercancel', endPeek);

    // Camera & Synthetic Controls in Settings
    el.cameraSelect.addEventListener('change', async () => {
      const val = el.cameraSelect.value;
      if (val === 'synthetic') {
        await camera.startSyntheticFeed('empty');
        el.synthBar.classList.remove('hidden');
        el.btnWebcamQuick.textContent = 'SIM CAM';
      } else {
        const devId = val.startsWith('device:') ? val.slice(7) : null;
        try {
          await camera.startWebcam(devId);
          el.synthBar.classList.add('hidden');
          el.btnWebcamQuick.textContent = 'WEBCAM';
        } catch (_err) {
          el.cameraSelect.value = 'synthetic';
          await camera.startSyntheticFeed('empty');
          el.synthBar.classList.remove('hidden');
          el.btnWebcamQuick.textContent = 'SIM CAM';
        }
      }
      updateCameraReadyPill();
    });

    el.mirrorSelect.addEventListener('change', () => {
      camera.setMirror(el.mirrorSelect.value === 'on');
    });

    document.querySelectorAll('.synth-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.synth-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        camera.setSyntheticPattern(btn.dataset.pattern);
      });
    });

    // AI & Game Settings Sliders
    el.ctrlStrictness.addEventListener('change', () => {
      mlEngine.updateConfig({
        useOpenSetGate: true,
        strictness: el.ctrlStrictness.value,
      });
    });

    el.ctrlThreshold.addEventListener('input', () => {
      const threshold = parseFloat(el.ctrlThreshold.value);
      el.valThreshold.textContent = `${Math.round(threshold * 100)}%`;
      mlEngine.updateConfig({ threshold });
      renderUI();
    });

    el.ctrlHold.addEventListener('input', () => {
      const sec = parseFloat(el.ctrlHold.value);
      el.valHold.textContent = `${sec}s`;
      game.updateSettings({ holdRequiredMs: Math.round(sec * 1000) });
    });

    el.ctrlMinshots.addEventListener('input', () => {
      const minShotsPerClass = parseInt(el.ctrlMinshots.value, 10);
      el.valMinshots.textContent = minShotsPerClass;
      mlEngine.updateConfig({ minShotsPerClass });
      renderUI();
    });

    el.ctrlDuration.addEventListener('input', () => {
      const sec = parseInt(el.ctrlDuration.value, 10);
      el.valDuration.textContent = `${sec}s`;
      const ms = sec * 1000;
      game.updateSettings({ teachDurationMs: ms, trickDurationMs: ms });
      if (game.phase === PHASES.TEACH && game.waitingForFirstShot) {
        game.remainingMs = ms;
      }
      renderUI();
    });

    el.btnAddDecoy.addEventListener('click', () => {
      triggerSampleBurst('other', BURST_COUNT);
    });
  }

  async function bootstrap() {
    bindEvents();
    startFreshBuildStandby();

    await initCameraWithFallback();

    try {
      await mlEngine.init();
      updateCameraReadyPill();
      el.btnCaptureBurst.disabled = false;
      renderUI();
    } catch (err) {
      console.error('[FTM] MobileNet failed to load:', err);
      el.camStatusText.textContent = 'OFFLINE (NEED MODEL CACHE)';
      el.btnCaptureBurst.textContent = 'AI LOAD FAILED';
    }

    lastLoopTs = performance.now();
    requestAnimationFrame(mainLoop);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();

// Top Header Buttons
    if (el.btnRestartTop) {
      el.btnRestartTop.addEventListener('click', () => startFreshBuildStandby());
    }
    el.btnOpenSettings.addEventListener('click', openSettings);
