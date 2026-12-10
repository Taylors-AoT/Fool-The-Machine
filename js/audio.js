/**
 * Fool the Machine: Zero-asset Web Audio API synthesizer for booth sound effects.
 */
(function () {
  'use strict';

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let ctx = null;
  let masterOut = null;
  let muted = false;
  let chargeOsc = null;
  let chargeGain = null;
  let lastClickAt = 0;

  function ensureContext() {
    if (muted || !AudioCtx) return null;
    if (!ctx) {
      try {
        ctx = new AudioCtx();
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-14, ctx.currentTime);
        compressor.knee.setValueAtTime(12, ctx.currentTime);
        compressor.ratio.setValueAtTime(4, ctx.currentTime);
        compressor.attack.setValueAtTime(0.005, ctx.currentTime);
        compressor.release.setValueAtTime(0.12, ctx.currentTime);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(1.15, ctx.currentTime);

        compressor.connect(gain);
        gain.connect(ctx.destination);
        masterOut = compressor;
      } catch (_err) {
        return null;
      }
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function tone(freq, duration, type, volume, delay) {
    const ac = ensureContext();
    if (!ac || !masterOut) return;
    const start = ac.currentTime + (delay || 0);
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume || 0.3, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain);
    gain.connect(masterOut);
    osc.start(start);
    osc.stop(start + duration + 0.025);
  }

  function stopCharge() {
    if (chargeOsc) {
      try {
        chargeOsc.stop();
        chargeOsc.disconnect();
      } catch (_err) {}
      chargeOsc = null;
    }
    if (chargeGain) {
      try {
        chargeGain.disconnect();
      } catch (_err) {}
      chargeGain = null;
    }
  }

  window.FTMAudio = {
    unlock: ensureContext,

    isMuted() {
      return muted;
    },

    toggleMute() {
      muted = !muted;
      if (muted) stopCharge();
      return muted;
    },

    playClick() {
      const now = Date.now();
      if (now - lastClickAt < 40) return;
      lastClickAt = now;
      tone(680, 0.06, 'triangle', 0.28, 0);
      tone(1020, 0.05, 'sine', 0.2, 0.015);
    },

    playShutter(ratio) {
      const clamped = Math.max(0, Math.min(1, ratio || 0));
      const base = 500 + clamped * 340;
      tone(base, 0.075, 'sine', 0.34, 0);
      tone(base * 1.32, 0.085, 'triangle', 0.26, 0.038);
    },

    playTick(urgent) {
      tone(
        urgent ? 960 : 720,
        urgent ? 0.095 : 0.065,
        'triangle',
        urgent ? 0.32 : 0.22,
        0
      );
    },

    updateCharge(progress) {
      if (muted || !AudioCtx) return;
      const p = Math.max(0, Math.min(1, progress || 0));
      if (p <= 0.01) {
        stopCharge();
        return;
      }
      const ac = ensureContext();
      if (!ac || !masterOut) return;
      if (!chargeOsc) {
        chargeOsc = ac.createOscillator();
        chargeGain = ac.createGain();
        chargeOsc.type = 'sawtooth';
        chargeGain.gain.setValueAtTime(0.14, ac.currentTime);
        chargeOsc.connect(chargeGain);
        chargeGain.connect(masterOut);
        chargeOsc.start();
      }
      chargeOsc.frequency.setTargetAtTime(260 + p * 560, ac.currentTime, 0.04);
      chargeGain.gain.setTargetAtTime(0.16 + p * 0.2, ac.currentTime, 0.04);
    },

    stopCharge,

    playLockOn() {
      stopCharge();
      tone(587.33, 0.13, 'triangle', 0.36, 0);
      tone(880, 0.16, 'triangle', 0.4, 0.09);
      tone(1174.66, 0.24, 'triangle', 0.38, 0.19);
    },

    playWin() {
      stopCharge();
      [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
        tone(f, 0.28, 'triangle', 0.38, idx * 0.085);
      });
    },

    playLose() {
      stopCharge();
      tone(349.23, 0.22, 'sawtooth', 0.3, 0);
      tone(261.63, 0.38, 'sawtooth', 0.32, 0.18);
    },

    playReject() {
      stopCharge();
      tone(210, 0.18, 'square', 0.3, 0);
      tone(165, 0.24, 'square', 0.32, 0.15);
    },
  };

  /* Global click sound for every button & collapsible summary in the UI */
  const DEDICATED_SFX_IDS = new Set([
    'btn-capture-burst',
    'btn-confirm-trick',
    'btn-reject-trick',
    'btn-toggle-audio',
  ]);

  document.addEventListener(
    'click',
    (e) => {
      const target = e.target && e.target.closest('button, [role="button"], summary');
      if (!target || target.disabled) return;
      if (target.id && DEDICATED_SFX_IDS.has(target.id)) return;
      window.FTMAudio.playClick();
    },
    true
  );

  window.addEventListener('pointerdown', ensureContext, { passive: true });
  window.addEventListener('keydown', ensureContext, { passive: true });
})();