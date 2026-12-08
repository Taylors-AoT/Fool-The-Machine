/**
 * Fool the Machine — 3-Minute Booth Round State Machine & Peer Integration API
 *
 * Phases of a ~3-minute round:
 *  1. LOBBY         — Idle / Sandbox camera & model testing
 *  2. TEACH         — (~60s) Team A teaches 'secret' (>=20 shots) vs 'other' (>=20 shots)
 *  3. VERIFY        — (~15s) Sanity gate: prove AI stays quiet on neutral & triggers on Secret Sign
 *  4. HANDOFF       — (~10s) Thumbnails hidden ("Blindfold Mode"); Team B steps up
 *  5. TRICK         — (~60s) Team B tries to fool AI with something else (sustained hold to lock)
 *  6. REFEREE_JUDGE — Club referee confirms valid trick vs disallowed (actual secret sign)
 *  7. REVEAL        — Side-by-side comparison, KNN neighbor provenance & peer leaderboard event
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FTMGameEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PHASES = {
    LOBBY: 'LOBBY',
    TEACH: 'TEACH',
    VERIFY: 'VERIFY',
    HANDOFF: 'HANDOFF',
    TRICK: 'TRICK',
    REFEREE_JUDGE: 'REFEREE_JUDGE',
    REVEAL: 'REVEAL',
  };

  class GameEngine {
    /**
     * @param {Object} mlEngine - Instance of FTMMLEngine
     * @param {Object} [options]
     * @param {number} [options.teachDurationMs=60000]
     * @param {number} [options.trickDurationMs=60000]
     * @param {number} [options.holdRequiredMs=1500] - Sustained hold above threshold for Team B
     * @param {number} [options.verifyHoldMs=950] - Hold duration for Team A sanity checks
     */
    constructor(mlEngine, options = {}) {
      this.ml = mlEngine;
      this.settings = {
        teachDurationMs: options.teachDurationMs || 60000,
        trickDurationMs: options.trickDurationMs || 60000,
        holdRequiredMs: options.holdRequiredMs || 1500,
        verifyHoldMs: options.verifyHoldMs || 950,
      };

      this._listeners = {};
      this._roundCounter = 0;
      this.resetToLobby();
    }

    on(event, handler) {
      if (!this._listeners[event]) this._listeners[event] = [];
      this._listeners[event].push(handler);
      return () => {
        this._listeners[event] = this._listeners[event].filter((h) => h !== handler);
      };
    }

    _emit(event, payload) {
      const list = this._listeners[event] || [];
      for (let i = 0; i < list.length; i++) {
        try {
          list[i](payload);
        } catch (err) {
          console.error(`[FTMGameEngine] Listener error on ${event}:`, err);
        }
      }
      // Broadcast browser CustomEvent for peer's Team Management / Leaderboard module
      if (typeof window !== 'undefined' && typeof window.CustomEvent === 'function') {
        window.dispatchEvent(new window.CustomEvent(`ftm:${event}`, { detail: payload }));
      }
    }

    updateSettings(partial) {
      Object.assign(this.settings, partial);
      return { ...this.settings };
    }

    resetToLobby() {
      this.phase = PHASES.LOBBY;
      this.timerPaused = false;
      this.waitingForFirstShot = false;
      this.remainingMs = 0;
      this.overtime = false;
      this.blindfoldActive = false;

      this.round = {
        roundId: null,
        teamAName: 'Pixel Pals',
        teamBName: 'Tricksters',
        secretSignName: 'Thumbs up',
        startedAt: null,
        teachTimeUsedMs: 0,
        trickTimeUsedMs: 0,
        verifyState: {
          neutralHoldMs: 0,
          neutralPassed: false,
          secretHoldMs: 0,
          secretPassed: false,
        },
        trickState: {
          holdProgressMs: 0,
          holdProgressRatio: 0,
          warmthZone: 'COLD',
          disallowedTriggers: 0,
          peakScore: 0,
          bestAttempt: null,
          candidateTrigger: null,
        },
        secretReferenceSnapshot: null,
        result: null,
      };

      this._emit('phase-change', this.getState());
      return this.getState();
    }

    /**
     * Starts a fresh 3-minute round (Phase 1: Team A Teaching).
     * Peer's team manager can pass `{ teamAName, teamBName }`.
     */
    startRound(params = {}) {
      const prevA = this.round && this.round.teamAName ? this.round.teamAName : 'Pixel Pals';
      const prevB = this.round && this.round.teamBName ? this.round.teamBName : 'Tricksters';
      const prevSign =
        params.secretSignName !== undefined
          ? params.secretSignName
          : this.round && this.round.secretSignName !== undefined
          ? this.round.secretSignName
          : 'Thumbs up';

      this.ml.clearAll();
      this._roundCounter += 1;

      const autoStart = params.autoStartTimer !== false;
      this.phase = PHASES.TEACH;
      this.waitingForFirstShot = !autoStart;
      this.timerPaused = !autoStart;
      this.remainingMs = this.settings.teachDurationMs;
      this.overtime = false;
      this.blindfoldActive = false;

      this.round = {
        roundId: params.roundId || `round-${Date.now()}-${this._roundCounter}`,
        teamAName: params.teamAName || prevA,
        teamBName: params.teamBName || prevB,
        secretSignName: prevSign,
        startedAt: new Date().toISOString(),
        teachTimeUsedMs: 0,
        trickTimeUsedMs: 0,
        verifyState: {
          neutralHoldMs: 0,
          neutralPassed: false,
          secretHoldMs: 0,
          secretPassed: false,
        },
        trickState: {
          holdProgressMs: 0,
          holdProgressRatio: 0,
          warmthZone: 'COLD',
          disallowedTriggers: 0,
          peakScore: 0,
          bestAttempt: null,
          candidateTrigger: null,
        },
        secretReferenceSnapshot: null,
        result: null,
      };

      this._emit('round-start', this.getState());
      this._emit('phase-change', this.getState());
      return this.getState();
    }

    setSecretSignName(name) {
      if (this.round) {
        this.round.secretSignName = String(name || '').trim();
        this._emit('state-update', this.getState());
      }
    }

    setTeamNames({ teamAName, teamBName } = {}) {
      if (!this.round) return;
      if (teamAName !== undefined && String(teamAName).trim()) {
        this.round.teamAName = String(teamAName).trim();
      }
      if (teamBName !== undefined && String(teamBName).trim()) {
        this.round.teamBName = String(teamBName).trim();
      }
      this._emit('state-update', this.getState());
    }

    /**
     * Called when Team A captures a training shot: automatically starts the 60s Build Timer
     * if the round was waiting in standby on page load, and stores a clean reference snapshot.
     */
    notifyShotCaptured(snapshot = null) {
      if (this.phase === PHASES.TEACH && this.waitingForFirstShot) {
        this.waitingForFirstShot = false;
        this.timerPaused = false;
      }
      if (snapshot && this.round) {
        const secretCount = this.ml.getCounts().secret;
        if (!this.round.secretReferenceSnapshot || secretCount === 12) {
          this.round.secretReferenceSnapshot = snapshot;
        }
      }
    }

    /**
     * Direct beginner-friendly transition: TEACH -> HANDOFF ("HAND OFF TO TEAM B ->").
     * Automatically ensures clean negative background embeddings and calibrates KNN.
     */
    handOffToTeamB(options = {}) {
      if (this.phase !== PHASES.TEACH && this.phase !== PHASES.VERIFY) {
        return { ok: false, reason: 'wrong_phase' };
      }
      if (typeof this.ml.ensureAutoNegatives === 'function') {
        this.ml.ensureAutoNegatives(options.peripheralSources || []);
      }
      const counts = this.ml.getCounts();
      if (!options.force && !counts.secretReady) {
        return { ok: false, reason: 'insufficient_shots', counts };
      }
      if (counts.secret < 2 || counts.other < 2) {
        return { ok: false, reason: 'need_both_classes', counts };
      }
      if (options.snapshot && !this.round.secretReferenceSnapshot) {
        this.round.secretReferenceSnapshot = options.snapshot;
      }
      this.ml.calibrate();
      this.waitingForFirstShot = false;
      this.timerPaused = false;
      this.overtime = false;
      this._enterHandoff();
      return { ok: true, state: this.getState() };
    }

    endTrickEarly(fallbackSnapshot = null) {
      if (this.phase !== PHASES.TRICK) {
        return { ok: false, reason: 'wrong_phase' };
      }
      if (!this.round.trickState.bestAttempt && fallbackSnapshot) {
        this.round.trickState.bestAttempt = {
          peakScore: 0,
          prediction: this.ml.lastPrediction,
          snapshot: fallbackSnapshot,
          elapsedMs: this.round.trickTimeUsedMs,
        };
      }
      this._completeRound({
        winner: 'teamA',
        reason: 'time_expired',
      });
      return { ok: true, result: this.round.result };
    }

    pauseTimer() {
      this.timerPaused = true;
      this._emit('state-update', this.getState());
    }

    resumeTimer() {
      this.timerPaused = false;
      this._emit('state-update', this.getState());
    }

    togglePause() {
      this.timerPaused = !this.timerPaused;
      this._emit('state-update', this.getState());
      return this.timerPaused;
    }

    addTime(extraMs = 15000) {
      if (this.phase === PHASES.TEACH || this.phase === PHASES.TRICK) {
        this.remainingMs = Math.max(0, this.remainingMs) + extraMs;
        if (this.remainingMs > 0) this.overtime = false;
        this._emit('state-update', this.getState());
      }
    }

    /**
     * Advances from TEACH -> VERIFY once Team A has collected at least minShotsPerClass
     * (default 20) examples of 'secret' and 'other' (unless `force` is set by referee).
     */
    finishTeaching(options = {}) {
      if (this.phase !== PHASES.TEACH) return { ok: false, reason: 'wrong_phase' };

      const counts = this.ml.getCounts();
      if (!options.force && !counts.isReady) {
        return {
          ok: false,
          reason: 'insufficient_shots',
          counts,
        };
      }
      if (counts.secret < 2 || counts.other < 2) {
        return {
          ok: false,
          reason: 'need_both_classes',
          counts,
        };
      }

      this.ml.calibrate();
      this.ml.resetSmoothing();
      this.phase = PHASES.VERIFY;
      this.timerPaused = false;
      this.overtime = false;
      this.remainingMs = 0;

      this.round.verifyState = {
        neutralHoldMs: 0,
        neutralPassed: false,
        secretHoldMs: 0,
        secretPassed: false,
      };

      this._emit('phase-change', this.getState());
      return { ok: true, state: this.getState() };
    }

    /**
     * Referee shortcut during VERIFY to lock in Team A's model immediately.
     * @param {Object} [snapshot] - Optional `{ canvas, dataUrl }` reference snapshot
     */
    forceLockIn(snapshot = null) {
      if (this.phase !== PHASES.VERIFY && this.phase !== PHASES.TEACH) {
        return { ok: false, reason: 'wrong_phase' };
      }
      if (this.phase === PHASES.TEACH) {
        const res = this.finishTeaching({ force: true });
        if (!res.ok) return res;
      }
      if (snapshot && !this.round.secretReferenceSnapshot) {
        this.round.secretReferenceSnapshot = snapshot;
      }
      this._enterHandoff();
      return { ok: true, state: this.getState() };
    }

    _enterHandoff() {
      this.phase = PHASES.HANDOFF;
      this.blindfoldActive = true; // Hide all Team A training thumbnails before Team B looks
      this.ml.resetSmoothing();
      this._emit('phase-change', this.getState());
    }

    /**
     * Starts Team B's 60-second Trickster phase.
     */
    startTrickPhase() {
      if (this.phase !== PHASES.HANDOFF && this.phase !== PHASES.VERIFY) {
        return { ok: false, reason: 'wrong_phase' };
      }
      this.blindfoldActive = true;
      this.ml.resetSmoothing();
      this.phase = PHASES.TRICK;
      this.timerPaused = false;
      this.remainingMs = this.settings.trickDurationMs;
      this.overtime = false;

      this.round.trickState.holdProgressMs = 0;
      this.round.trickState.holdProgressRatio = 0;
      this.round.trickState.warmthZone = 'COLD';
      this.round.trickState.candidateTrigger = null;

      this._emit('phase-change', this.getState());
      return { ok: true, state: this.getState() };
    }

    /**
     * Advances timers by `dtMs`. Call from main loop (~16-50ms).
     */
    tickTimer(dtMs) {
      if (this.timerPaused || dtMs <= 0) return;

      if (this.phase === PHASES.TEACH) {
        this.round.teachTimeUsedMs += dtMs;
        this.remainingMs -= dtMs;
        if (this.remainingMs <= 0) {
          this.remainingMs = 0;
          const counts = this.ml.getCounts();
          if (counts.secretReady) {
            this.handOffToTeamB();
          } else {
            this.overtime = true;
          }
        }
      } else if (this.phase === PHASES.TRICK) {
        this.round.trickTimeUsedMs += dtMs;
        this.remainingMs -= dtMs;
        if (this.remainingMs <= 0) {
          this.remainingMs = 0;
          this._completeRound({
            winner: 'teamA',
            reason: 'time_expired',
          });
        }
      }
    }

    /**
     * Processes a live frame prediction + elapsed frame delta `dtMs`,
     * driving VERIFY sanity checks and TRICK sustained-hold detection.
     *
     * @param {Object} prediction - Result from `mlEngine.predict()`
     * @param {number} dtMs - Elapsed milliseconds since previous prediction frame
     * @param {function():Object} [captureSnapshotFn] - Lazy callback returning `{ canvas, dataUrl }`
     */
    processPrediction(prediction, dtMs, captureSnapshotFn) {
      if (!prediction || !prediction.ready) return;
      const threshold = this.ml.config.threshold;
      const score = prediction.smoothedScore;

      if (this.phase === PHASES.VERIFY) {
        const vs = this.round.verifyState;
        const reqMs = this.settings.verifyHoldMs;

        // Check 1: Neutral/background stays comfortably below threshold
        if (!vs.neutralPassed) {
          const neutralCeiling = Math.max(0.25, threshold - 0.12);
          if (score < neutralCeiling) {
            vs.neutralHoldMs = Math.min(reqMs, vs.neutralHoldMs + dtMs);
            if (vs.neutralHoldMs >= reqMs) {
              vs.neutralPassed = true;
            }
          } else {
            vs.neutralHoldMs = Math.max(0, vs.neutralHoldMs - dtMs * 1.5);
          }
        }

        // Check 2: Team A's actual Secret Sign triggers above threshold
        if (vs.neutralPassed && !vs.secretPassed) {
          if (score >= threshold) {
            vs.secretHoldMs = Math.min(reqMs, vs.secretHoldMs + dtMs);
            if (vs.secretHoldMs >= reqMs) {
              vs.secretPassed = true;
              if (typeof captureSnapshotFn === 'function') {
                this.round.secretReferenceSnapshot = captureSnapshotFn();
              }
              this._enterHandoff();
            }
          } else {
            vs.secretHoldMs = Math.max(0, vs.secretHoldMs - dtMs * 1.4);
          }
        }
      } else if (this.phase === PHASES.TRICK && !this.timerPaused) {
        const ts = this.round.trickState;
        const holdReq = this.settings.holdRequiredMs;

        // Classify Hot/Cold warmth zone for crowd & Team B feedback
        if (score >= threshold) {
          ts.warmthZone = 'FOOLING — HOLD STEADY!';
        } else if (score >= threshold * 0.72) {
          ts.warmthZone = 'HOT';
        } else if (score >= threshold * 0.42) {
          ts.warmthZone = 'WARM';
        } else {
          ts.warmthZone = 'COLD';
        }

        // Track Team B's highest-scoring attempt (and always capture at least 1 attempt frame)
        if (score > ts.peakScore || !ts.bestAttempt) {
          if (score > ts.peakScore) ts.peakScore = score;
          ts.bestAttempt = {
            peakScore: ts.peakScore,
            prediction,
            snapshot: typeof captureSnapshotFn === 'function' ? captureSnapshotFn() : null,
            elapsedMs: this.round.trickTimeUsedMs,
          };
        }

        // Sustained hold accumulator with forgiving decay on single-frame jitter
        if (score >= threshold) {
          ts.holdProgressMs = Math.min(holdReq, ts.holdProgressMs + dtMs);
        } else {
          ts.holdProgressMs = Math.max(0, ts.holdProgressMs - dtMs * 1.75);
        }
        ts.holdProgressRatio = Number((ts.holdProgressMs / holdReq).toFixed(4));

        // Sustained lock-in achieved -> Pause clock & ask Referee to verify it's "something else"
        if (ts.holdProgressMs >= holdReq) {
          const snap = typeof captureSnapshotFn === 'function' ? captureSnapshotFn() : null;
          ts.candidateTrigger = {
            prediction,
            snapshot: snap,
            remainingMsAtTrigger: this.remainingMs,
            elapsedMs: this.round.trickTimeUsedMs,
          };
          this.phase = PHASES.REFEREE_JUDGE;
          this.timerPaused = true;
          this._emit('trick-triggered', this.getState());
          this._emit('phase-change', this.getState());
        }
      }
    }

    /**
     * Referee confirms Team B fooled the machine with SOMETHING ELSE -> Team B wins!
     */
    confirmTrickValid() {
      if (this.phase !== PHASES.REFEREE_JUDGE) {
        return { ok: false, reason: 'wrong_phase' };
      }
      this._completeRound({
        winner: 'teamB',
        reason: 'machine_fooled',
      });
      return { ok: true, result: this.round.result };
    }

    /**
     * Referee rules Team B performed the actual Secret Sign (or foul) -> Disallow & resume timer!
     */
    rejectTrickAsSameSign() {
      if (this.phase !== PHASES.REFEREE_JUDGE) {
        return { ok: false, reason: 'wrong_phase' };
      }
      const ts = this.round.trickState;
      ts.disallowedTriggers += 1;
      ts.holdProgressMs = 0;
      ts.holdProgressRatio = 0;
      ts.candidateTrigger = null;

      this.ml.resetSmoothing();
      this.phase = PHASES.TRICK;
      this.timerPaused = false;
      this._emit('trick-rejected', this.getState());
      this._emit('phase-change', this.getState());
      return { ok: true, state: this.getState() };
    }

    _completeRound({ winner, reason }) {
      this.phase = PHASES.REVEAL;
      this.timerPaused = true;
      this.blindfoldActive = false;

      const counts = this.ml.getCounts();
      const cal = this.ml.calibration;
      const ts = this.round.trickState;
      const chosenAttempt =
        winner === 'teamB' && ts.candidateTrigger ? ts.candidateTrigger : ts.bestAttempt;

      // Fallback reference thumbnail if referee skipped verification snapshot
      let secretSnap = this.round.secretReferenceSnapshot;
      if (!secretSnap) {
        const secretExamples = this.ml.examples.secret;
        const midEx =
          secretExamples.length > 0
            ? secretExamples[Math.floor(secretExamples.length / 2)]
            : null;
        if (midEx && midEx.thumbnail) {
          secretSnap = { canvas: null, dataUrl: midEx.thumbnail };
        }
      }

      const result = {
        roundId: this.round.roundId,
        winner, // 'teamA' | 'teamB'
        winnerTeamName: winner === 'teamB' ? this.round.teamBName : this.round.teamAName,
        winnerRole: winner === 'teamB' ? 'Tricksters' : 'Teachers',
        reason, // 'machine_fooled' | 'time_expired'
        secretSignName: this.round.secretSignName || 'Secret Sign',
        teamA: {
          name: this.round.teamAName,
          role: 'Teachers',
          secretShots: counts.secret,
          otherShots: counts.other,
          teachTimeSec: Number((this.round.teachTimeUsedMs / 1000).toFixed(1)),
          loocvAccuracy: cal ? cal.loocvAccuracy : null,
          separationMargin: cal ? cal.separationMargin : null,
        },
        teamB: {
          name: this.round.teamBName,
          role: 'Tricksters',
          trickTimeUsedSec: Number((this.round.trickTimeUsedMs / 1000).toFixed(1)),
          trickTimeRemainingSec: Number((this.remainingMs / 1000).toFixed(1)),
          peakScore: Number(ts.peakScore.toFixed(4)),
          disallowedTriggers: ts.disallowedTriggers,
        },
        finalPrediction: chosenAttempt ? chosenAttempt.prediction : null,
        snapshots: {
          secretDataUrl: secretSnap ? secretSnap.dataUrl : null,
          secretCanvas: secretSnap ? secretSnap.canvas : null,
          trickDataUrl:
            chosenAttempt && chosenAttempt.snapshot ? chosenAttempt.snapshot.dataUrl : null,
          trickCanvas:
            chosenAttempt && chosenAttempt.snapshot ? chosenAttempt.snapshot.canvas : null,
          topMatchedSecretThumbnails:
            chosenAttempt && chosenAttempt.prediction
              ? chosenAttempt.prediction.topSecretMatches
              : [],
        },
        explainability: null,
        completedAt: new Date().toISOString(),
      };

      this.round.result = result;
      this._emit('phase-change', this.getState());
      this._emit('round-complete', result);
    }

    getState() {
      const rawSign = (this.round && this.round.secretSignName) || 'Secret Sign';
      return {
        phase: this.phase,
        timerPaused: this.timerPaused,
        waitingForFirstShot: Boolean(this.waitingForFirstShot),
        remainingMs: Math.max(0, Math.round(this.remainingMs)),
        remainingSec: Number((Math.max(0, this.remainingMs) / 1000).toFixed(1)),
        overtime: this.overtime,
        blindfoldActive: this.blindfoldActive,
        visibleSignName: this.blindfoldActive ? 'Hidden' : rawSign,
        counts: this.ml.getCounts(),
        calibration: this.ml.calibration,
        round: this.round,
        settings: { ...this.settings },
      };
    }
  }

  GameEngine.PHASES = PHASES;
  return GameEngine;
});
