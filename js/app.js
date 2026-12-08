/**
 * Fool the Machine — Prototype Controller & Live CV HUD
 *
 * Wires together:
 *  - FTMMLEngine   (MobileNet feature extraction + KNN + Open-Set calibration)
 *  - FTMCamera     (Webcam / USB camera switcher + 224x224 ROI + Synthetic feed)
 *  - FTMGameEngine (3-minute booth round loop + Referee decisions + Peer events)
 *
 * Exposes `window.FoolTheMachine` for peer integration (Team Management / Leaderboard).
 */
(function () {
  'use strict';

  const PHASES = window.FTMGameEngine.PHASES;
  const BURST_INTERVAL_MS = 135; // ~7.4 shots/sec when holding capture
  const SPARKLINE_LEN = 160;

  // DOM References
  const el = {
    modelBadge: document.getElementById('model-status-badge'),
    phaseBadge: document.getElementById('phase-badge'),
    telBackend: document.getElementById('tel-backend'),
    telDim: document.getElementById('tel-dim'),
    telMs: document.getElementById('tel-ms'),
    telFps: document.getElementById('tel-fps'),
    telTensors: document.getElementById('tel-tensors'),
    telMotion: document.getElementById('tel-motion'),

    video: document.getElementById('webcam-video'),
    overlay: document.getElementById('overlay-canvas'),
    cameraSelect: document.getElementById('camera-select'),
    btnMirror: document.getElementById('btn-mirror'),
    roiModePill: document.getElementById('roi-mode-pill'),
    timerPill: document.getElementById('timer-pill'),
    synthBar: document.getElementById('synth-bar'),

    warmthLabel: document.getElementById('warmth-label'),
    scoreReadout: document.getElementById('score-readout'),
    meterFill: document.getElementById('meter-fill'),
    meterThresholdLine: document.getElementById('meter-threshold-line'),
    holdReqLabel: document.getElementById('hold-req-label'),
    holdPctLabel: document.getElementById('hold-pct-label'),
    holdFill: document.getElementById('hold-fill'),
    subK: document.getElementById('sub-k'),
    subKnn: document.getElementById('sub-knn'),
    subSimS: document.getElementById('sub-sim-s'),
    subSimO: document.getElementById('sub-sim-o'),
    subGate: document.getElementById('sub-gate'),
    sparkline: document.getElementById('sparkline-canvas'),

    btnStartRound: document.getElementById('btn-start-round'),
    btnPauseTimer: document.getElementById('btn-pause-timer'),
    btnAddTime: document.getElementById('btn-add-time'),
    btnResetLobby: document.getElementById('btn-reset-lobby'),
    phaseInstructions: document.getElementById('phase-instructions'),

    panelTeach: document.getElementById('panel-teach'),
    teachHeading: document.getElementById('teach-heading'),
    secretCountPill: document.getElementById('secret-count-pill'),
    otherCountPill: document.getElementById('other-count-pill'),
    secretDivLabel: document.getElementById('secret-div-label'),
    otherDivLabel: document.getElementById('other-div-label'),
    btnCaptureSecret: document.getElementById('btn-capture-secret'),
    btnCaptureOther: document.getElementById('btn-capture-other'),
    btnUndoSecret: document.getElementById('btn-undo-secret'),
    btnClearSecret: document.getElementById('btn-clear-secret'),
    btnUndoOther: document.getElementById('btn-undo-other'),
    btnClearOther: document.getElementById('btn-clear-other'),
    secretThumbs: document.getElementById('secret-thumbs'),
    otherThumbs: document.getElementById('other-thumbs'),
    calAcc: document.getElementById('cal-acc'),
    calP10: document.getElementById('cal-p10'),
    calP90: document.getElementById('cal-p90'),
    calGate: document.getElementById('cal-gate'),
    calWarnings: document.getElementById('cal-warnings'),
    teachActions: document.getElementById('teach-actions'),
    btnFinishTeach: document.getElementById('btn-finish-teach'),
    btnForceLock: document.getElementById('btn-force-lock'),

    panelVerify: document.getElementById('panel-verify'),
    btnSkipVerify: document.getElementById('btn-skip-verify'),
    verifyStepNeutral: document.getElementById('verify-step-neutral'),
    verifyNeutralStatus: document.getElementById('verify-neutral-status'),
    verifyStepSecret: document.getElementById('verify-step-secret'),
    verifySecretStatus: document.getElementById('verify-secret-status'),

    panelHandoff: document.getElementById('panel-handoff'),
    btnStartTrick: document.getElementById('btn-start-trick'),

    panelTrick: document.getElementById('panel-trick'),
    trickPeakBadge: document.getElementById('trick-peak-badge'),
    trickHoldSec: document.getElementById('trick-hold-sec'),

    panelJudge: document.getElementById('panel-judge'),
    judgeTrickImg: document.getElementById('judge-trick-img'),
    judgeScoreMeta: document.getElementById('judge-score-meta'),
    judgeSecretImg: document.getElementById('judge-secret-img'),
    judgeSecretPlaceholder: document.getElementById('judge-secret-placeholder'),
    btnPeekSecret: document.getElementById('btn-peek-secret'),
    btnConfirmTrick: document.getElementById('btn-confirm-trick'),
    btnRejectTrick: document.getElementById('btn-reject-trick'),

    panelReveal: document.getElementById('panel-reveal'),
    revealWinnerBanner: document.getElementById('reveal-winner-banner'),
    btnNextRound: document.getElementById('btn-next-round'),
    revealSummaryText: document.getElementById('reveal-summary-text'),
    revealSecretImg: document.getElementById('reveal-secret-img'),
    revealSecretFeatures: document.getElementById('reveal-secret-features'),
    revealTrickTitle: document.getElementById('reveal-trick-title'),
    revealTrickImg: document.getElementById('reveal-trick-img'),
    revealTrickFeatures: document.getElementById('reveal-trick-features'),
    revealMlBreakdown: document.getElementById('reveal-ml-breakdown'),
    revealNnThumbs: document.getElementById('reveal-nn-thumbs'),
    revealJsonPayload: document.getElementById('reveal-json-payload'),

    ctrlK: document.getElementById('ctrl-k'),
    valK: document.getElementById('val-k'),
    ctrlThreshold: document.getElementById('ctrl-threshold'),
    valThreshold: document.getElementById('val-threshold'),
    ctrlHold: document.getElementById('ctrl-hold'),
    valHold: document.getElementById('val-hold'),
    ctrlStrictness: document.getElementById('ctrl-strictness'),
    ctrlRoi: document.getElementById('ctrl-roi'),
    ctrlMinshots: document.getElementById('ctrl-minshots'),
    valMinshots: document.getElementById('val-minshots'),
  };

  const overlayCtx = el.overlay.getContext('2d');
  const sparkCtx = el.sparkline.getContext('2d');

  // Instantiate Core Modules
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
    roiScale: 0.78,
  });
  const game = new window.FTMGameEngine(mlEngine, {
    teachDurationMs: 60000,
    trickDurationMs: 60000,
    holdRequiredMs: 1500,
    verifyHoldMs: 950,
  });

  //Runtime Loop State
  let activeCaptureClass = null; // 'secret' | 'other' | null
  let lastCaptureTime = 0;
  let isPredicting = false;
  let lastLoopTs = performance.now();
  let fpsSmoothed = 0;
  const scoreHistory = new Array(SPARKLINE_LEN).fill(0);

  // Expose Public Peer Integration Object
  window.FoolTheMachine = {
    mlEngine,
    camera,
    game,
    startRound: (params) => game.startRound(params),
    resetToLobby: () => game.resetToLobby(),
    getState: () => game.getState(),
    getDiagnostics: () => mlEngine.getDiagnostics(),
    on: (event, handler) => game.on(event, handler),
  };

  function formatTime(ms) {
    const totalSec = Math.max(0, ms) / 1000;
    const mins = Math.floor(totalSec / 60);
    const secs = (totalSec % 60).toFixed(1).padStart(4, '0');
    return `${String(mins).padStart(2, '0')}:${secs}`;
  }

  async function initCameraWithFallback() {
    try {
      await camera.startWebcam();
      const devices = await camera.listCameras();
      populateCameraDropdown(devices, false);
      el.synthBar.classList.add('hidden');
    } catch (camErr) {
      console.warn('[FTM] Physical webcam unavailable, starting Simulated Test Feed:', camErr);
      await camera.startSyntheticFeed('empty');
      populateCameraDropdown([], true);
      el.cameraSelect.value = 'synthetic';
      el.synthBar.classList.remove('hidden');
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

  function captureSingleTrainingShot(label, skipDuplicateCheck = false) {
    if (!mlEngine.isLoaded || !camera.isReady()) return null;
    if (game.phase !== PHASES.LOBBY && game.phase !== PHASES.TEACH) return null;

    const roiCanvas = camera.captureFrameToROI();
    if (!roiCanvas) return null;
    const thumb = camera.captureThumbnail(88);

    const res = mlEngine.addExample(label, roiCanvas, {
      thumbnail: thumb,
      skipDuplicateCheck,
    });

    if (res && res.accepted) {
      appendThumbnail(label, thumb);
      refreshTrainingUI();
    }
    return res;
  }

  function appendThumbnail(label, dataUrl) {
    if (game.blindfoldActive) return;
    const container = label === 'secret' ? el.secretThumbs : el.otherThumbs;
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = label;
    container.appendChild(img);
    container.scrollLeft = container.scrollWidth;
  }

  function rebuildThumbnails(label) {
    const container = label === 'secret' ? el.secretThumbs : el.otherThumbs;
    container.innerHTML = '';
    if (game.blindfoldActive) return;
    const list = mlEngine.examples[label] || [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].thumbnail) {
        const img = document.createElement('img');
        img.src = list[i].thumbnail;
        img.alt = label;
        container.appendChild(img);
      }
    }
  }

  function refreshTrainingUI() {
    const counts = mlEngine.getCounts();
    const minReq = counts.minRequired;

    el.secretCountPill.textContent = `${counts.secret} / ${minReq}+ shots`;
    el.secretCountPill.classList.toggle('met', counts.secret >= minReq);

    el.otherCountPill.textContent = `${counts.other} / ${minReq}+ shots`;
    el.otherCountPill.classList.toggle('met', counts.other >= minReq);

    const sDiv = mlEngine.getClassDiversity('secret');
    const oDiv = mlEngine.getClassDiversity('other');
    el.secretDivLabel.textContent =
      counts.secret >= 3 ? `${sDiv.score}% (${sDiv.status.replace('_', ' ')})` : '--';
    el.otherDivLabel.textContent =
      counts.other >= 3 ? `${oDiv.score}% (${oDiv.status.replace('_', ' ')})` : '--';

    el.btnFinishTeach.disabled = !counts.isReady;
    el.btnFinishTeach.textContent = counts.isReady
      ? `Lock In Model & Verify (${counts.secret} vs ${counts.other} shots)`
      : `Lock In Model & Verify (Need ≥${minReq} Secret & ≥${minReq} Other)`;

    const cal = mlEngine.calibration;
    if (cal && !game.blindfoldActive) {
      el.calAcc.textContent = `${(cal.loocvAccuracy * 100).toFixed(1)}%`;
      el.calP10.textContent = cal.intraSecretP10.toFixed(3);
      el.calP90.textContent = cal.crossOtherP90.toFixed(3);
      el.calGate.textContent = mlEngine.config.useOpenSetGate
        ? `[${cal.simFloor.toFixed(2)}..${cal.simCeil.toFixed(2)}]`
        : 'OFF';
      el.calWarnings.innerHTML = '';
      cal.warnings.forEach((w) => {
        const li = document.createElement('li');
        li.textContent = w;
        el.calWarnings.appendChild(li);
      });
    } else {
      el.calAcc.textContent = '--';
      el.calP10.textContent = '--';
      el.calP90.textContent = '--';
      el.calGate.textContent = '--';
      el.calWarnings.innerHTML = '';
    }
  }

  function syncPhasePanels() {
    const state = game.getState();
    const phase = state.phase;
    el.phaseBadge.textContent = `PHASE: ${phase}`;

    // Show/hide right-hand phase cards
    const showTeach = phase === PHASES.LOBBY || phase === PHASES.TEACH;
    if (!showTeach && activeCaptureClass) {
      activeCaptureClass = null;
      el.btnCaptureSecret.classList.remove('capturing');
      el.btnCaptureOther.classList.remove('capturing');
    }
    el.panelTeach.classList.toggle('hidden', !showTeach);
    el.teachActions.classList.toggle('hidden', phase !== PHASES.TEACH);
    el.teachHeading.textContent =
      phase === PHASES.TEACH
        ? `${state.round.teamAName} — Teach Secret Sign (~60s)`
        : 'Sandbox Mode — Free Transfer Learning Test';

    el.panelVerify.classList.toggle('hidden', phase !== PHASES.VERIFY);
    el.panelHandoff.classList.toggle('hidden', phase !== PHASES.HANDOFF);
    el.panelTrick.classList.toggle('hidden', phase !== PHASES.TRICK);
    el.panelJudge.classList.toggle('hidden', phase !== PHASES.REFEREE_JUDGE);
    el.panelReveal.classList.toggle('hidden', phase !== PHASES.REVEAL);

    // Timer & pause controls
    const hasTimer = phase === PHASES.TEACH || phase === PHASES.TRICK;
    el.timerPill.classList.toggle('hidden', !hasTimer);
    el.btnPauseTimer.classList.toggle('hidden', !hasTimer);
    el.btnAddTime.classList.toggle('hidden', !hasTimer);
    el.btnPauseTimer.textContent = state.timerPaused ? 'Resume' : 'Pause';

    if (state.blindfoldActive) {
      el.secretThumbs.innerHTML = '';
      el.otherThumbs.innerHTML = '';
    } else if (showTeach) {
      rebuildThumbnails('secret');
      rebuildThumbnails('other');
    }

    // Referee header guidance text
    const descriptions = {
      [PHASES.LOBBY]:
        'Sandbox ready: test live MobileNet + KNN training freely below, or click "Start New 3-Min Round" for a timed two-team match.',
      [PHASES.TEACH]:
        'Minute 1 (Teachers): Team B must look away! Team A captures ≥20 shots of the Secret Sign and ≥20 shots of Everything Else (background + decoys).',
      [PHASES.VERIFY]:
        'Sanity Check: Team A proves the model stays quiet on neutral background and triggers reliably on their Secret Sign.',
      [PHASES.HANDOFF]:
        'Blindfold Handoff: Secret thumbnails are hidden. Bring Team B to the webcam and start their 60-second clock.',
      [PHASES.TRICK]:
        'Minute 2 (Tricksters): Team B tries different gestures/props to fool the AI into accepting SOMETHING ELSE as the Secret Sign!',
      [PHASES.REFEREE_JUDGE]:
        'Clock paused! Referee confirms whether Team B used a valid trick ("something else") or actually did the Secret Sign.',
      [PHASES.REVEAL]:
        'Round finished! Review embedding similarity, closest KNN neighbors, and MobileNet feature attributions below.',
    };
    el.phaseInstructions.textContent = descriptions[phase] || '';

    if (phase === PHASES.REFEREE_JUDGE) {
      populateJudgePanel(state);
    } else if (phase === PHASES.REVEAL) {
      populateRevealPanel(state.round.result);
    }

    refreshTrainingUI();
  }

  function populateJudgePanel(state) {
    const trig = state.round.trickState.candidateTrigger;
    if (trig && trig.snapshot) {
      el.judgeTrickImg.src = trig.snapshot.dataUrl;
    }
    if (trig && trig.prediction) {
      const p = trig.prediction;
      el.judgeScoreMeta.textContent = `Match ${(p.smoothedScore * 100).toFixed(1)}% | KNN ${(
        p.knnVoteSecret * 100
      ).toFixed(0)}% | Sim ${p.simSecret.toFixed(3)}`;
    }
    const secSnap = state.round.secretReferenceSnapshot;
    const fallbackThumb =
      mlEngine.examples.secret.length > 0
        ? mlEngine.examples.secret[Math.floor(mlEngine.examples.secret.length / 2)].thumbnail
        : null;
    const secretUrl = secSnap ? secSnap.dataUrl : fallbackThumb;
    if (secretUrl) {
      el.judgeSecretImg.src = secretUrl;
    }
    el.judgeSecretImg.classList.add('hidden');
    el.judgeSecretPlaceholder.classList.remove('hidden');
  }

  async function populateRevealPanel(result) {
    if (!result) return;

    const teamBWon = result.winner === 'teamB';
    el.revealWinnerBanner.textContent = teamBWon
      ? `MACHINE FOOLED! ${result.teamB.name} Wins!`
      : `MACHINE HELD STRONG! ${result.teamA.name} Wins!`;
    el.revealWinnerBanner.style.color = teamBWon ? '#86efac' : '#38bdf8';

    el.revealSummaryText.textContent = teamBWon
      ? `Fooled in ${result.teamB.trickTimeUsedSec}s (${result.teamB.trickTimeRemainingSec}s left) with ${(
          result.teamB.peakScore * 100
        ).toFixed(1)}% match confidence.`
      : `60s expired! Team B's closest attempt reached ${(result.teamB.peakScore * 100).toFixed(
          1
        )}% (below ${(mlEngine.config.threshold * 100).toFixed(0)}% sustained lock-in).`;

    el.revealTrickTitle.textContent = teamBWon
      ? 'Team B: Winning Trick Shot'
      : 'Team B: Closest Attempt';

    if (result.snapshots.secretDataUrl) {
      el.revealSecretImg.src = result.snapshots.secretDataUrl;
    } else {
      el.revealSecretImg.removeAttribute('src');
    }

    if (result.snapshots.trickDataUrl) {
      el.revealTrickImg.src = result.snapshots.trickDataUrl;
    } else {
      el.revealTrickImg.removeAttribute('src');
    }

    const fp = result.finalPrediction;
    el.revealMlBreakdown.textContent = fp
      ? `KNN Vote: ${(fp.knnVoteSecret * 100).toFixed(0)}% (K=${fp.effectiveK}) | Secret Sim: ${fp.simSecret.toFixed(
          3
        )} | Other Sim: ${fp.simOther.toFixed(3)} | Gate: ${fp.simGate.toFixed(2)}`
      : 'No trick frames recorded.';

    // Nearest training neighbors strip
    el.revealNnThumbs.innerHTML = '';
    const nnList = result.snapshots.topMatchedSecretThumbnails || [];
    nnList.forEach((item) => {
      if (!item.thumbnail) return;
      const wrap = document.createElement('div');
      wrap.style.textAlign = 'center';
      wrap.style.fontFamily = 'var(--mono)';
      wrap.style.fontSize = '10px';
      const img = document.createElement('img');
      img.src = item.thumbnail;
      img.alt = 'Nearest neighbor';
      const cap = document.createElement('div');
      cap.textContent = `sim ${item.sim.toFixed(2)}`;
      wrap.appendChild(img);
      wrap.appendChild(cap);
      el.revealNnThumbs.appendChild(wrap);
    });

    // Render peer event JSON payload (strip DOM canvas refs)
    const cleanPayload = JSON.parse(
      JSON.stringify(result, (key, val) => {
        if (key === 'secretCanvas' || key === 'trickCanvas') return undefined;
        if (typeof val === 'string' && val.startsWith('data:image/')) {
          return `${val.slice(0, 32)}...[${val.length} chars]`;
        }
        return val;
      })
    );
    el.revealJsonPayload.textContent = JSON.stringify(cleanPayload, null, 2);

    // Run MobileNet top-3 ImageNet explainability asynchronously on both snapshots
    el.revealSecretFeatures.innerHTML = '<li>Analyzing MobileNet features...</li>';
    el.revealTrickFeatures.innerHTML = '<li>Analyzing MobileNet features...</li>';
    try {
      const exp = await mlEngine.explainComparison(
        result.snapshots.secretCanvas,
        result.snapshots.trickCanvas
      );
      if (exp) {
        result.explainability = exp;
        renderFeatureList(el.revealSecretFeatures, exp.secretTopFeatures);
        renderFeatureList(el.revealTrickFeatures, exp.trickTopFeatures);
        if (exp.directCosineSimilarity !== null && fp) {
          el.revealMlBreakdown.textContent += ` | Direct Snap Sim: ${exp.directCosineSimilarity.toFixed(
            3
          )}`;
        }
      }
    } catch (_e) {
      el.revealSecretFeatures.innerHTML = '';
      el.revealTrickFeatures.innerHTML = '';
    }
  }

  function renderFeatureList(ul, items) {
    ul.innerHTML = '';
    if (!items || !items.length) {
      ul.innerHTML = '<li>No snapshot captured</li>';
      return;
    }
    items.forEach((f) => {
      const li = document.createElement('li');
      const shortName = f.className.split(',')[0];
      li.textContent = `${(f.probability * 100).toFixed(1)}% ${shortName}`;
      ul.appendChild(li);
    });
  }

  function drawViewportOverlay(prediction) {
    const cw = el.overlay.width;
    const ch = el.overlay.height;
    overlayCtx.clearRect(0, 0, cw, ch);
    if (!camera.isReady()) return;

    const { sx, sy, sw, sh, vw, vh } = camera.getSourceCropRect();
    const scale = Math.max(cw / vw, ch / vh);
    const dispW = vw * scale;
    const dispH = vh * scale;
    const offsetX = (cw - dispW) / 2;
    const offsetY = (ch - dispH) / 2;

    const rx = Math.round(offsetX + sx * scale);
    const ry = Math.round(offsetY + sy * scale);
    const rw = Math.round(sw * scale);
    const rh = Math.round(sh * scale);

    // Dim non-ROI peripheral area so players see exact 224x224 MobileNet input zone
    if (camera.roiMode === 'square') {
      overlayCtx.fillStyle = 'rgba(7, 10, 15, 0.48)';
      overlayCtx.fillRect(0, 0, cw, ry);
      overlayCtx.fillRect(0, ry + rh, cw, ch - (ry + rh));
      overlayCtx.fillRect(0, ry, rx, rh);
      overlayCtx.fillRect(rx + rw, ry, cw - (rx + rw), rh);
    }

    // Choose ROI border color based on active capture or match score
    let strokeColor = 'rgba(148, 163, 184, 0.75)';
    let lineWidth = 2;
    if (activeCaptureClass === 'secret') {
      strokeColor = '#22c55e';
      lineWidth = 4;
    } else if (activeCaptureClass === 'other') {
      strokeColor = '#f59e0b';
      lineWidth = 4;
    } else if (prediction && prediction.ready) {
      if (prediction.isMatch) {
        strokeColor = '#22c55e';
        lineWidth = 4;
      } else if (prediction.smoothedScore >= mlEngine.config.threshold * 0.65) {
        strokeColor = '#f59e0b';
        lineWidth = 3;
      }
    }

    overlayCtx.strokeStyle = strokeColor;
    overlayCtx.lineWidth = lineWidth;
    overlayCtx.strokeRect(rx + 2, ry + 2, rw - 4, rh - 4);

    // Draw sustained hold progress bar along top edge of ROI box during TRICK / VERIFY
    let holdRatio = 0;
    if (game.phase === PHASES.TRICK) {
      holdRatio = game.round.trickState.holdProgressRatio;
    } else if (game.phase === PHASES.VERIFY) {
      const vs = game.round.verifyState;
      holdRatio = !vs.neutralPassed
        ? vs.neutralHoldMs / game.settings.verifyHoldMs
        : vs.secretHoldMs / game.settings.verifyHoldMs;
    }
    if (holdRatio > 0.01) {
      overlayCtx.fillStyle = '#22c55e';
      overlayCtx.fillRect(rx + 2, ry + 2, (rw - 4) * Math.min(1, holdRatio), 7);
    }
  }

  function drawSparkline() {
    const w = el.sparkline.width;
    const h = el.sparkline.height;
    sparkCtx.clearRect(0, 0, w, h);

    // Threshold dashed line
    const thY = h - mlEngine.config.threshold * h;
    sparkCtx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    sparkCtx.setLineDash([4, 4]);
    sparkCtx.beginPath();
    sparkCtx.moveTo(0, thY);
    sparkCtx.lineTo(w, thY);
    sparkCtx.stroke();
    sparkCtx.setLineDash([]);

    // Score curve
    sparkCtx.strokeStyle = '#38bdf8';
    sparkCtx.lineWidth = 2;
    sparkCtx.beginPath();
    for (let i = 0; i < scoreHistory.length; i++) {
      const x = (i / (scoreHistory.length - 1)) * w;
      const y = h - scoreHistory[i] * (h - 4) - 2;
      if (i === 0) sparkCtx.moveTo(x, y);
      else sparkCtx.lineTo(x, y);
    }
    sparkCtx.stroke();
  }

  function updateHUD(prediction) {
    const diag = mlEngine.getDiagnostics();
    el.telBackend.textContent = diag.backend;
    el.telDim.textContent = diag.embeddingDim ? `${diag.embeddingDim}D` : '--';
    el.telMs.textContent = `${diag.lastInferenceMs.toFixed(1)} ms`;
    el.telFps.textContent = Math.round(fpsSmoothed);
    el.telTensors.textContent = diag.numTensors;
    el.telMotion.textContent = camera.motionLevel.toFixed(2);

    // Timer display
    if (game.phase === PHASES.TEACH || game.phase === PHASES.TRICK) {
      el.timerPill.textContent = game.overtime
        ? 'OVERTIME'
        : formatTime(game.remainingMs);
      el.timerPill.classList.toggle('urgent', game.remainingMs <= 10000 || game.overtime);
    }

    // Verify checklist live progress
    if (game.phase === PHASES.VERIFY) {
      const vs = game.round.verifyState;
      const req = game.settings.verifyHoldMs;
      el.verifyStepNeutral.classList.toggle('passed', vs.neutralPassed);
      el.verifyNeutralStatus.textContent = vs.neutralPassed
        ? 'PASSED'
        : `${Math.round((vs.neutralHoldMs / req) * 100)}%`;
      el.verifyStepSecret.classList.toggle('passed', vs.secretPassed);
      el.verifySecretStatus.textContent = vs.secretPassed
        ? 'PASSED'
        : vs.neutralPassed
        ? `${Math.round((vs.secretHoldMs / req) * 100)}%`
        : 'Waiting';
    }

    if (!prediction || !prediction.ready) {
      el.scoreReadout.textContent = '0.0%';
      el.meterFill.style.width = '0%';
      el.warmthLabel.textContent = 'NEED ≥1 SECRET & ≥1 OTHER';
      el.holdFill.style.width = '0%';
      el.holdPctLabel.textContent = '0%';
      return;
    }

    const pct = prediction.smoothedScore * 100;
    el.scoreReadout.textContent = `${pct.toFixed(1)}%`;
    el.meterFill.style.width = `${Math.min(100, pct).toFixed(1)}%`;

    let barColor = '#38bdf8';
    if (prediction.isMatch) barColor = '#22c55e';
    else if (prediction.smoothedScore >= mlEngine.config.threshold * 0.65) barColor = '#f59e0b';
    el.meterFill.style.backgroundColor = barColor;

    if (game.phase === PHASES.TRICK) {
      el.warmthLabel.textContent = game.round.trickState.warmthZone;
      const holdPct = Math.round(game.round.trickState.holdProgressRatio * 100);
      el.holdFill.style.width = `${holdPct}%`;
      el.holdPctLabel.textContent = `${holdPct}%`;
      el.trickPeakBadge.textContent = `Peak Match: ${(
        game.round.trickState.peakScore * 100
      ).toFixed(1)}%`;
    } else {
      el.warmthLabel.textContent = prediction.isMatch ? 'MATCH (SECRET SIGN)' : 'OTHER';
      el.holdFill.style.width = prediction.isMatch ? '100%' : '0%';
      el.holdPctLabel.textContent = prediction.isMatch ? 'MATCH' : '0%';
    }

    el.subK.textContent = prediction.effectiveK;
    el.subKnn.textContent = `${Math.round(prediction.knnVoteSecret * 100)}%`;
    el.subSimS.textContent = prediction.simSecret.toFixed(3);
    el.subSimO.textContent = prediction.simOther.toFixed(3);
    el.subGate.textContent = prediction.simGate.toFixed(2);
  }

  // Main Real-Time CV & Game Loop
  async function mainLoop(now) {
    const dtMs = Math.min(200, Math.max(1, now - lastLoopTs));
    lastLoopTs = now;
    const instFps = 1000 / dtMs;
    fpsSmoothed = fpsSmoothed === 0 ? instFps : 0.9 * fpsSmoothed + 0.1 * instFps;

    game.tickTimer(dtMs);

    // Burst training capture while button/key is held
    if (
      activeCaptureClass &&
      (game.phase === PHASES.LOBBY || game.phase === PHASES.TEACH) &&
      now - lastCaptureTime >= BURST_INTERVAL_MS
    ) {
      lastCaptureTime = now;
      captureSingleTrainingShot(activeCaptureClass, false);
    }

    // Live MobileNet + KNN prediction
    let latestPred = mlEngine.lastPrediction;
    const canPredict =
      mlEngine.isLoaded &&
      camera.isReady() &&
      !isPredicting &&
      !activeCaptureClass &&
      game.phase !== PHASES.HANDOFF &&
      game.phase !== PHASES.REFEREE_JUDGE &&
      game.phase !== PHASES.REVEAL &&
      mlEngine.examples.secret.length > 0 &&
      mlEngine.examples.other.length > 0;

    if (canPredict) {
      isPredicting = true;
      try {
        const roiCanvas = camera.captureFrameToROI();
        if (roiCanvas) {
          latestPred = await mlEngine.predict(roiCanvas);
          scoreHistory.push(latestPred.smoothedScore);
          if (scoreHistory.length > SPARKLINE_LEN) scoreHistory.shift();
          game.processPrediction(latestPred, dtMs, () => camera.captureSnapshot());
        }
      } finally {
        isPredicting = false;
      }
    } else if (camera.isReady() && !activeCaptureClass) {
      camera.captureFrameToROI();
    }

    drawViewportOverlay(latestPred);
    drawSparkline();
    updateHUD(latestPred);

    requestAnimationFrame(mainLoop);
  }

  // Bind UI & Keyboard Events
  function bindEvents() {
    game.on('phase-change', syncPhasePanels);
    game.on('state-update', syncPhasePanels);

    // Hold-to-capture helper
    function bindHoldCapture(btn, label) {
      const start = (e) => {
        if (btn.disabled) return;
        e.preventDefault();
        activeCaptureClass = label;
        btn.classList.add('capturing');
        lastCaptureTime = performance.now();
        captureSingleTrainingShot(label, true); // First tap always records immediately
      };
      const stop = () => {
        if (activeCaptureClass === label) {
          activeCaptureClass = null;
          btn.classList.remove('capturing');
        }
      };
      btn.addEventListener('pointerdown', start);
      window.addEventListener('pointerup', stop);
      btn.addEventListener('pointercancel', stop);
    }

    bindHoldCapture(el.btnCaptureSecret, 'secret');
    bindHoldCapture(el.btnCaptureOther, 'other');

    // Keyboard shortcuts [S] and [E]/[O] for rapid hands-free booth teaching
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const tag = document.activeElement ? document.activeElement.tagName : '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (game.phase !== PHASES.LOBBY && game.phase !== PHASES.TEACH) return;

      if (e.code === 'KeyS') {
        activeCaptureClass = 'secret';
        el.btnCaptureSecret.classList.add('capturing');
        lastCaptureTime = performance.now();
        captureSingleTrainingShot('secret', true);
      } else if (e.code === 'KeyE' || e.code === 'KeyO') {
        activeCaptureClass = 'other';
        el.btnCaptureOther.classList.add('capturing');
        lastCaptureTime = performance.now();
        captureSingleTrainingShot('other', true);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyS' && activeCaptureClass === 'secret') {
        activeCaptureClass = null;
        el.btnCaptureSecret.classList.remove('capturing');
      } else if ((e.code === 'KeyE' || e.code === 'KeyO') && activeCaptureClass === 'other') {
        activeCaptureClass = null;
        el.btnCaptureOther.classList.remove('capturing');
      }
    });

    el.btnUndoSecret.addEventListener('click', () => {
      mlEngine.undoLast('secret', 5);
      rebuildThumbnails('secret');
      refreshTrainingUI();
    });
    el.btnClearSecret.addEventListener('click', () => {
      mlEngine.clearClass('secret');
      rebuildThumbnails('secret');
      refreshTrainingUI();
    });
    el.btnUndoOther.addEventListener('click', () => {
      mlEngine.undoLast('other', 5);
      rebuildThumbnails('other');
      refreshTrainingUI();
    });
    el.btnClearOther.addEventListener('click', () => {
      mlEngine.clearClass('other');
      rebuildThumbnails('other');
      refreshTrainingUI();
    });

    // Round Lifecycle Controls
    el.btnStartRound.addEventListener('click', () => game.startRound());
    el.btnNextRound.addEventListener('click', () => game.startRound());
    el.btnResetLobby.addEventListener('click', () => game.resetToLobby());
    el.btnPauseTimer.addEventListener('click', () => game.togglePause());
    el.btnAddTime.addEventListener('click', () => game.addTime(15000));

    el.btnFinishTeach.addEventListener('click', () => game.finishTeaching());
    el.btnForceLock.addEventListener('click', () =>
      game.forceLockIn(camera.isReady() ? camera.captureSnapshot() : null)
    );
    el.btnSkipVerify.addEventListener('click', () =>
      game.forceLockIn(camera.isReady() ? camera.captureSnapshot() : null)
    );
    el.btnStartTrick.addEventListener('click', () => game.startTrickPhase());

    // Referee Ruling & Private Peek
    el.btnConfirmTrick.addEventListener('click', () => game.confirmTrickValid());
    el.btnRejectTrick.addEventListener('click', () => game.rejectTrickAsSameSign());

    const showPeek = () => {
      el.judgeSecretImg.classList.remove('hidden');
      el.judgeSecretPlaceholder.classList.add('hidden');
    };
    const hidePeek = () => {
      el.judgeSecretImg.classList.add('hidden');
      el.judgeSecretPlaceholder.classList.remove('hidden');
    };
    el.btnPeekSecret.addEventListener('pointerdown', showPeek);
    window.addEventListener('pointerup', hidePeek);
    el.btnPeekSecret.addEventListener('pointerleave', hidePeek);

    // Camera & Synthetic Stimulus Controls
    el.cameraSelect.addEventListener('change', async () => {
      const val = el.cameraSelect.value;
      if (val === 'synthetic') {
        await camera.startSyntheticFeed('empty');
        el.synthBar.classList.remove('hidden');
      } else {
        const devId = val.startsWith('device:') ? val.slice(7) : null;
        try {
          await camera.startWebcam(devId);
          el.synthBar.classList.add('hidden');
        } catch (err) {
          console.error('[FTM] Webcam switch failed:', err);
          el.cameraSelect.value = 'synthetic';
          await camera.startSyntheticFeed('empty');
          el.synthBar.classList.remove('hidden');
        }
      }
    });

    document.querySelectorAll('.synth-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        camera.setSyntheticPattern(btn.dataset.pattern);
      });
    });

    el.btnMirror.addEventListener('click', () => {
      camera.setMirror(!camera.mirror);
      el.btnMirror.textContent = `Mirror: ${camera.mirror ? 'ON' : 'OFF'}`;
    });

    // ML / CV Hyperparameter Sliders
    el.ctrlK.addEventListener('input', () => {
      const k = parseInt(el.ctrlK.value, 10);
      el.valK.textContent = k;
      mlEngine.updateConfig({ k });
      refreshTrainingUI();
    });

    el.ctrlThreshold.addEventListener('input', () => {
      const threshold = parseFloat(el.ctrlThreshold.value);
      const pct = Math.round(threshold * 100);
      el.valThreshold.textContent = `${pct}%`;
      el.meterThresholdLine.style.left = `${pct}%`;
      mlEngine.updateConfig({ threshold });
    });

    el.ctrlHold.addEventListener('input', () => {
      const sec = parseFloat(el.ctrlHold.value);
      el.valHold.textContent = `${sec.toFixed(2).replace(/\.00$/, '.0')}s`;
      el.holdReqLabel.textContent = `${sec}s`;
      el.trickHoldSec.textContent = sec;
      game.updateSettings({ holdRequiredMs: Math.round(sec * 1000) });
    });

    el.ctrlStrictness.addEventListener('change', () => {
      const val = el.ctrlStrictness.value;
      if (val === 'off') {
        mlEngine.updateConfig({ useOpenSetGate: false });
      } else {
        mlEngine.updateConfig({ useOpenSetGate: true, strictness: val });
      }
      refreshTrainingUI();
    });

    el.ctrlRoi.addEventListener('change', () => {
      const mode = el.ctrlRoi.value;
      camera.setROIMode(mode);
      el.roiModePill.textContent =
        mode === 'square' ? 'Square Target Zone (224×224)' : 'Full Frame Squashed (224×224)';
    });

    el.ctrlMinshots.addEventListener('input', () => {
      const minShotsPerClass = parseInt(el.ctrlMinshots.value, 10);
      el.valMinshots.textContent = minShotsPerClass;
      mlEngine.updateConfig({ minShotsPerClass });
      refreshTrainingUI();
    });
  }

  // Bootstrap Application
  async function bootstrap() {
    bindEvents();
    syncPhasePanels();

    await initCameraWithFallback();

    try {
      const info = await mlEngine.init((msg) => {
        el.modelBadge.textContent = msg;
      });
      el.modelBadge.textContent = `${info.modelInfo} + KNN Ready`;
      el.modelBadge.classList.add('ready');
      el.btnStartRound.disabled = false;
      el.btnCaptureSecret.disabled = false;
      el.btnCaptureOther.disabled = false;
      syncPhasePanels();
    } catch (err) {
      console.error('[FTM] ML initialization failed:', err);
      el.modelBadge.textContent = `Model Load Error: ${err.message}`;
      el.phaseInstructions.textContent =
        'Failed to load MobileNet from CDN. Ensure internet connection is active on first page load so Chrome can cache the model weights.';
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
