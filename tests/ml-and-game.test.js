const test = require('node:test');
const assert = require('node:assert/strict');

const MLEngine = require('../js/ml-engine.js');
const GameEngine = require('../js/game-engine.js');

// Deterministic pseudo-random generator for reproducible 1280-D MobileNet-like vectors
function createRng(seed = 42) {
  let s = seed >>> 0;
  return function next() {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeClusterVector(base, noiseScale, rng) {
  const out = new Float32Array(base.length);
  for (let i = 0; i < base.length; i++) {
    // Non-negative ReLU6-style activations like MobileNetV2
    out[i] = Math.max(0, base[i] + (rng() - 0.5) * 2 * noiseScale);
  }
  return out;
}

function makeBasePrototype(dim, activeStart, activeEnd, rng, bgLevel = 0.08) {
  const v = new Float32Array(dim);
  for (let i = 0; i < dim; i++) {
    v[i] = rng() * bgLevel;
  }
  for (let i = activeStart; i < activeEnd; i++) {
    v[i] += 0.6 + rng() * 0.6;
  }
  return v;
}

test('MLEngine: 20+ shot training, anti-duplicate filter, LOOCV calibration, and Open-Set Gate', async () => {
  const rng = createRng(1337);
  const DIM = 1280;

  const engine = new MLEngine({
    k: 11,
    minShotsPerClass: 20,
    threshold: 0.72,
    emaAlpha: 1.0, // Instant score for deterministic single-shot assertions
    strictness: 'standard',
    useOpenSetGate: true,
  });

  const secretProto = makeBasePrototype(DIM, 0, 180, rng);
  const otherProto = makeBasePrototype(DIM, 300, 520, rng);
  const unrelatedMugProto = makeBasePrototype(DIM, 850, 1020, rng, 0.02);

  // 1. Add 22 Secret Sign shots with natural pose variation
  for (let i = 0; i < 22; i++) {
    const vec = makeClusterVector(secretProto, 0.16, rng);
    const res = engine.addExample('secret', vec);
    assert.equal(res.accepted, true);
  }

  // Exact duplicate frame during held burst should be rejected
  const lastVec = engine.examples.secret[engine.examples.secret.length - 1].vector;
  const dupRes = engine.addExample('secret', lastVec);
  assert.equal(dupRes.accepted, false);
  assert.equal(dupRes.reason, 'duplicate_frame');

  // 2. Add 22 Everything Else shots
  for (let i = 0; i < 22; i++) {
    const vec = makeClusterVector(otherProto, 0.20, rng);
    const res = engine.addExample('other', vec);
    assert.equal(res.accepted, true);
  }

  const counts = engine.getCounts();
  assert.equal(counts.secret, 22);
  assert.equal(counts.other, 22);
  assert.equal(counts.isReady, true);

  // 3. Verify LOOCV calibration accuracy is ~100% on well-separated clusters
  const cal = engine.calibrate();
  assert.ok(cal);
  assert.equal(cal.loocvAccuracy, 1);
  assert.ok(cal.separationMargin > 0.2, `Expected positive separation margin, got ${cal.separationMargin}`);

  // 4. Genuine Secret Sign test frame -> High score, accepted!
  const testSecret = makeClusterVector(secretProto, 0.15, rng);
  const predSecret = await engine.predict(testSecret);
  assert.equal(predSecret.isMatch, true);
  assert.ok(predSecret.matchScore >= 0.85, `Expected >= 0.85, got ${predSecret.matchScore}`);

  // 5. Everything Else test frame -> Near-zero score, rejected!
  const testOther = makeClusterVector(otherProto, 0.15, rng);
  const predOther = await engine.predict(testOther);
  assert.equal(predOther.isMatch, false);
  assert.ok(predOther.matchScore < 0.15, `Expected < 0.15, got ${predOther.matchScore}`);

  // 6. Out-of-distribution unrelated object (slightly nudged toward secret by 0.03 so raw KNN votes secret!)
  const oodVec = new Float32Array(unrelatedMugProto);
  for (let i = 0; i < 180; i++) {
    oodVec[i] += 0.05; // Tiny overlap with secret so simSecret > simOther, yet still far from secret cluster
  }
  const predOod = await engine.predict(oodVec);
  assert.ok(predOod.knnVoteSecret > 0.5, 'Raw KNN alone would have voted Secret');
  assert.ok(predOod.simGate < 0.45, `Open-Set Gate should suppress distant OOD frame (got ${predOod.simGate})`);
  assert.equal(predOod.isMatch, false, 'Open-Set Gate must block bogus out-of-distribution win');

  // 7. Clever visual lookalike (shares ~75% of MobileNet active features with secret sign) -> Can fool the AI!
  const lookalikeVec = new Float32Array(DIM);
  for (let i = 0; i < DIM; i++) {
    lookalikeVec[i] = 0.78 * secretProto[i] + 0.28 * unrelatedMugProto[i];
  }
  const predLookalike = await engine.predict(lookalikeVec);
  assert.equal(predLookalike.isMatch, true, `Clever visual lookalike should fool the machine (score=${predLookalike.matchScore})`);
});

test('MLEngine: zero Tensor memory leak across addExample, undoLast, predict, and clearAll', async () => {
  let activeTensors = 0;

  const mockTf = {
    memory: () => ({ numTensors: activeTensors, numBytes: activeTensors * 64 }),
    tensor2d: (arr, shape) => {
      activeTensors++;
      return {
        data: arr,
        shape,
         disposed: false,
        dispose() {
          if (!this.disposed) {
            this.disposed = true;
            activeTensors--;
          }
        },
      };
    },
  };

  // Minimal mock matching @tensorflow-models/knn-classifier tensor ownership contract
  const mockKnnLib = {
    create() {
      const store = {};
      return {
        addExample(tensor, label) {
          assert.equal(tensor.disposed, false, 'Input tensor must be alive during addExample');
          store[label] = (store[label] || 0) + 1;
        },
        getNumClasses() {
          return Object.keys(store).filter((k) => store[k] > 0).length;
        },
        getClassExampleCount() {
          return { ...store };
        },
        async predictClass(tensor, _k) {
          assert.equal(tensor.disposed, false, 'Input tensor must be alive during predictClass');
          return {
            label: 'secret',
            confidences: { secret: 0.9, other: 0.1 },
          };
        },
        clearClass(label) {
          if (!store[label]) throw new Error('Class not found');
          delete store[label];
        },
        clearAllClasses() {
          Object.keys(store).forEach((k) => delete store[k]);
        },
        dispose() {},
      };
    },
  };

  const engine = new MLEngine({ tf: mockTf, knnClassifier: mockKnnLib, minShotsPerClass: 5 });
  engine.classifier = mockKnnLib.create();

  const rng = createRng(99);
  for (let i = 0; i < 8; i++) {
    engine.addExample('secret', makeBasePrototype(64, 0, 16, rng));
    engine.addExample('other', makeBasePrototype(64, 32, 48, rng));
  }
  assert.equal(activeTensors, 0, 'All temporary tensors disposed after addExample');

  engine.undoLast('secret', 3);
  assert.equal(engine.getCounts().secret, 5);
  assert.equal(activeTensors, 0, 'All temporary tensors disposed after undoLast rebuild');

  for (let i = 0; i < 10; i++) {
    await engine.predict(makeBasePrototype(64, 0, 16, rng));
  }
  assert.equal(activeTensors, 0, 'Zero tensor leaks across repeated predict calls');

  engine.clearAll();
  assert.equal(activeTensors, 0);
});

test('GameEngine: full 3-minute round flow including Verify, Blindfold, Disallowed Sign & Valid Trick win', async () => {
  const rng = createRng(2026);
  const DIM = 128;
  const ml = new MLEngine({ minShotsPerClass: 20, threshold: 0.72, emaAlpha: 0.6 });
  const game = new GameEngine(ml, {
    teachDurationMs: 60000,
    trickDurationMs: 60000,
    holdRequiredMs: 1500,
    verifyHoldMs: 900,
  });

  let completedPayload = null;
  game.on('round-complete', (res) => {
    completedPayload = res;
  });

  // 1. Start Round (TEACH)
  game.startRound({ teamAName: 'Teachers Alpha', teamBName: 'Tricksters Beta' });
  assert.equal(game.phase, GameEngine.PHASES.TEACH);

  const secretBase = makeBasePrototype(DIM, 0, 30, rng);
  const otherBase = makeBasePrototype(DIM, 60, 95, rng);

  // Cannot finish teaching before 20 shots per class
  assert.equal(game.finishTeaching().ok, false);

  for (let i = 0; i < 20; i++) {
    ml.addExample('secret', makeClusterVector(secretBase, 0.12, rng), { thumbnail: 'data:image/jpeg;base64,sec' });
    ml.addExample('other', makeClusterVector(otherBase, 0.12, rng), { thumbnail: 'data:image/jpeg;base64,oth' });
  }
  game.tickTimer(42000); // 42s spent teaching

  const fin = game.finishTeaching();
  assert.equal(fin.ok, true);
  assert.equal(game.phase, GameEngine.PHASES.VERIFY);

  // 2. VERIFY Step 1: Neutral pose for 1000ms
  for (let step = 0; step < 5; step++) {
    const p = await ml.predict(makeClusterVector(otherBase, 0.1, rng));
    game.processPrediction(p, 250, () => ({ dataUrl: 'data:image/jpeg;base64,ref', canvas: null }));
  }
  assert.equal(game.round.verifyState.neutralPassed, true);
  assert.equal(game.phase, GameEngine.PHASES.VERIFY);

  // 3. VERIFY Step 2: Secret Sign held for 1000ms -> Auto transitions to HANDOFF with Blindfold ON
  for (let step = 0; step < 6; step++) {
    const p = await ml.predict(makeClusterVector(secretBase, 0.1, rng));
    game.processPrediction(p, 250, () => ({ dataUrl: 'data:image/jpeg;base64,secret_ref', canvas: null }));
  }
  assert.equal(game.phase, GameEngine.PHASES.HANDOFF);
  assert.equal(game.blindfoldActive, true);

  // 4. Start Team B Trickster phase (60s)
  game.startTrickPhase();
  assert.equal(game.phase, GameEngine.PHASES.TRICK);
  game.tickTimer(12000);

  // 5. Team B triggers lock-in (sustained 1.5s hold), Referee rules it WAS the actual secret sign -> Disallowed!
  for (let step = 0; step < 8; step++) {
    const p = await ml.predict(makeClusterVector(secretBase, 0.1, rng));
    game.processPrediction(p, 250, () => ({ dataUrl: 'data:image/jpeg;base64,same_sign', canvas: null }));
  }
  assert.equal(game.phase, GameEngine.PHASES.REFEREE_JUDGE);
  assert.equal(game.timerPaused, true);

  game.rejectTrickAsSameSign();
  assert.equal(game.phase, GameEngine.PHASES.TRICK);
  assert.equal(game.timerPaused, false);
  assert.equal(game.round.trickState.disallowedTriggers, 1);

  // 6. Team B tries a clever lookalike for 1.5s -> Referee confirms VALID TRICK -> Team B wins!
  game.tickTimer(15000);
  const lookalike = new Float32Array(DIM);
  for (let i = 0; i < DIM; i++) lookalike[i] = 0.85 * secretBase[i] + 0.15 * otherBase[i];
  for (let step = 0; step < 8; step++) {
    const p = await ml.predict(lookalike);
    game.processPrediction(p, 250, () => ({ dataUrl: 'data:image/jpeg;base64,valid_trick', canvas: null }));
  }
  assert.equal(game.phase, GameEngine.PHASES.REFEREE_JUDGE);

  game.confirmTrickValid();
  assert.equal(game.phase, GameEngine.PHASES.REVEAL);
  assert.ok(completedPayload);
  assert.equal(completedPayload.winner, 'teamB');
  assert.equal(completedPayload.reason, 'machine_fooled');
  assert.equal(completedPayload.teamA.name, 'Teachers Alpha');
  assert.equal(completedPayload.teamB.name, 'Tricksters Beta');
  assert.equal(completedPayload.teamB.disallowedTriggers, 1);
  assert.equal(completedPayload.snapshots.trickDataUrl, 'data:image/jpeg;base64,valid_trick');
});

test('GameEngine: Team A wins when Team B 60s clock expires without fooling the AI', async () => {
  const rng = createRng(777);
  const DIM = 64;
  const ml = new MLEngine({ minShotsPerClass: 5, threshold: 0.72 });
  const game = new GameEngine(ml, { trickDurationMs: 60000 });

  game.startRound({ teamAName: 'Fortress AI', teamBName: 'Stumped Challengers' });
  const sProto = makeBasePrototype(DIM, 0, 16, rng);
  const oProto = makeBasePrototype(DIM, 32, 48, rng);
  for (let i = 0; i < 6; i++) {
    ml.addExample('secret', makeClusterVector(sProto, 0.1, rng));
    ml.addExample('other', makeClusterVector(oProto, 0.1, rng));
  }

  game.forceLockIn({ dataUrl: 'data:image/jpeg;base64,ref', canvas: null });
  assert.equal(game.phase, GameEngine.PHASES.HANDOFF);

  game.startTrickPhase();
  assert.equal(game.phase, GameEngine.PHASES.TRICK);

  // Team B only manages cold/warm attempts while 60s elapses
  const p = await ml.predict(makeClusterVector(oProto, 0.1, rng));
  game.processPrediction(p, 500, () => ({ dataUrl: 'data:image/jpeg;base64,attempt', canvas: null }));
  game.tickTimer(60000);

  assert.equal(game.phase, GameEngine.PHASES.REVEAL);
  assert.equal(game.round.result.winner, 'teamA');
  assert.equal(game.round.result.reason, 'time_expired');
});

test('Minimalist One-Button Booth Flow: auto-negatives prune contaminated frames, start timer on 1st shot, and mask sign name', async () => {
  const rng = createRng(9001);
  const DIM = 128;
  const ml = new MLEngine({ minShotsPerClass: 20, threshold: 0.72, emaAlpha: 1.0 });
  const game = new GameEngine(ml, { teachDurationMs: 60000, trickDurationMs: 60000 });

  // Boot into standby TEACH mode (timer doesn't tick before first sample)
  game.startRound({
    teamAName: 'Pixel Pals',
    teamBName: 'Tricksters',
    secretSignName: 'Thumbs up',
    autoStartTimer: false,
  });
  assert.equal(game.phase, GameEngine.PHASES.TEACH);
  assert.equal(game.waitingForFirstShot, true);
  game.tickTimer(5000);
  assert.equal(game.remainingMs, 60000, 'Standby timer must not tick before first shot');

  const secretBase = makeBasePrototype(DIM, 0, 28, rng);
  const roomBgBase = makeBasePrototype(DIM, 64, 96, rng);

  // Record 6 clean room ambient candidates AND 2 contaminated frames (where player already held secret sign!)
  for (let i = 0; i < 6; i++) {
    ml.recordAmbientCandidate(makeClusterVector(roomBgBase, 0.14, rng));
  }
  ml.recordAmbientCandidate(makeClusterVector(secretBase, 0.08, rng));
  ml.recordAmbientCandidate(makeClusterVector(secretBase, 0.09, rng));

  // Team A clicks CAPTURE SAMPLE (+3) seven times = 21 secret shots ONLY (zero manual 'other' clicks!)
  for (let i = 0; i < 21; i++) {
    ml.addExample('secret', makeClusterVector(secretBase, 0.14, rng), { skipDuplicateCheck: true });
    if (i === 0) {
      game.notifyShotCaptured({ dataUrl: 'data:image/jpeg;base64,first', canvas: null });
    }
  }
  assert.equal(game.waitingForFirstShot, false);
  game.tickTimer(18000);
  assert.equal(game.remainingMs, 42000);
  assert.equal(game.getState().visibleSignName, 'Thumbs up');

  // Hand off directly to Team B -> auto-populates >=20 clean negatives and masks sign name!
  const peripheralPatches = [];
  for (let i = 0; i < 16; i++) {
    peripheralPatches.push(makeClusterVector(roomBgBase, 0.16, rng));
  }
  const ho = game.handOffToTeamB({ peripheralSources: peripheralPatches });
  assert.equal(ho.ok, true);
  assert.equal(game.phase, GameEngine.PHASES.HANDOFF);
  assert.equal(game.getState().visibleSignName, 'Hidden');
  assert.ok(ml.getCounts().other >= 20, `Expected >=20 auto-negatives, got ${ml.getCounts().other}`);

  // Verify classifier accurately rejects room background and accepts secret/lookalike
  const bgPred = await ml.predict(makeClusterVector(roomBgBase, 0.12, rng));
  assert.equal(bgPred.isMatch, false);
  assert.ok(bgPred.matchScore < 0.20, `Background score should be low, got ${bgPred.matchScore}`);

  const signPred = await ml.predict(makeClusterVector(secretBase, 0.12, rng));
  assert.equal(signPred.isMatch, true);
  assert.ok(signPred.matchScore >= 0.80, `Secret sign score should be high, got ${signPred.matchScore}`);

  // Start Team B trick timer and test early end -> reveals sign name in result
  game.startTrickPhase();
  assert.equal(game.phase, GameEngine.PHASES.TRICK);
  game.endTrickEarly();
  assert.equal(game.phase, GameEngine.PHASES.REVEAL);
  assert.equal(game.getState().visibleSignName, 'Thumbs up');
  assert.equal(game.round.result.secretSignName, 'Thumbs up');
});
