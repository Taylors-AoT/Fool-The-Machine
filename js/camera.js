/**
 * Fool the Machine — Webcam, Square ROI Preprocessor & Synthetic Test Feed
 *
 * Handles:
 *  - Physical webcam initialization & USB camera switching (getUserMedia)
 *  - Centered square Region-of-Interest (ROI) cropping directly to 224x224
 *    (MobileNet's native resolution) to avoid 16:9 aspect distortion and ignore
 *    booth bystanders walking past the edges of the frame
 *  - Lightweight 32x32 frame-differencing motion/stability estimator
 *  - Built-in procedural Synthetic Camera feed (canvas.captureStream) with
 *    distinct visual objects & jitter so the full MobileNet + KNN pipeline can
 *    be tested without a physical webcam
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FTMCamera = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MOBILENET_SIZE = 224;
  const MOTION_GRID = 32;

  function drawRoundedRect(ctx, x, y, w, h, r) {
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.rect(x, y, w, h);
    }
  }

  class CameraManager {
    /**
     * @param {HTMLVideoElement} videoEl
     * @param {Object} [options]
     * @param {boolean} [options.mirror=true]
     * @param {'square'|'full'} [options.roiMode='square']
     * @param {number} [options.roiScale=0.78] - Fraction of min(width, height) used for square ROI
     */
    constructor(videoEl, options = {}) {
      this.videoEl = videoEl;
      this.mirror = options.mirror !== undefined ? options.mirror : true;
      this.roiMode = options.roiMode || 'square';
      this.roiScale = options.roiScale || 0.62;

      this._bgCanvas = document.createElement('canvas');
      this._bgCanvas.width = MOBILENET_SIZE;
      this._bgCanvas.height = MOBILENET_SIZE;
      this._bgCtx = this._bgCanvas.getContext('2d');

      this.stream = null;
      this.activeDeviceId = null;
      this.isSynthetic = false;
      this.syntheticPattern = 'empty';
      this._syntheticCanvas = null;
      this._syntheticRaf = null;
      this._syntheticStart = performance.now();

      // Offscreen 224x224 canvas fed directly to MobileNet
      this.roiCanvas = document.createElement('canvas');
      this.roiCanvas.width = MOBILENET_SIZE;
      this.roiCanvas.height = MOBILENET_SIZE;
      this.roiCtx = this.roiCanvas.getContext('2d', { willReadFrequently: true });

      // Offscreen 32x32 canvas for fast frame-to-frame motion sensing
      this._motionCanvas = document.createElement('canvas');
      this._motionCanvas.width = MOTION_GRID;
      this._motionCanvas.height = MOTION_GRID;
      this._motionCtx = this._motionCanvas.getContext('2d', { willReadFrequently: true });
      this._prevLuma = null;
      this.motionLevel = 0;
    }

    /**
     * Starts physical webcam stream. Falls back to synthetic stream only if requested by caller.
     */
    async startWebcam(deviceId = null) {
      this.stop();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Webcam API (navigator.mediaDevices.getUserMedia) is unavailable.');
      }

      const videoConstraints = {
        width: { ideal: 640 },
        height: { ideal: 480 },
      };
      if (deviceId) {
        videoConstraints.deviceId = { exact: deviceId };
      } else {
        videoConstraints.facingMode = 'user';
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });

      this.stream = stream;
      this.isSynthetic = false;
      this.videoEl.srcObject = stream;

      const track = stream.getVideoTracks()[0];
      const settings = track && track.getSettings ? track.getSettings() : {};
      this.activeDeviceId = settings.deviceId || deviceId || null;

      await this._waitForVideoReady();
      this._applyVideoMirrorStyle();
      return {
        isSynthetic: false,
        width: this.videoEl.videoWidth,
        height: this.videoEl.videoHeight,
        deviceId: this.activeDeviceId,
      };
    }

    /**
     * Lists available video input cameras (useful for booths with external USB webcams).
     */
    async listCameras() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        return [];
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }));
    }

    /**
     * Starts a procedural synthetic camera stream on a 640x480 canvas so developers,
     * testers, or laptops without a webcam can exercise real MobileNet + KNN gameplay.
     *
     * Patterns:
     *  - 'empty': Booth wall background with gentle lighting drift
     *  - 'decoy_hand': Open palm / vertical finger bars waving
     *  - 'secret_star': Golden 5-point star badge (Team A secret sign demo)
     *  - 'trick_gear': Amber 8-tooth sunburst gear (visually close lookalike for Team B)
     *  - 'trick_mug': Blue cylindrical mug with handle (distinct object for Open-Set test)
     */
    async startSyntheticFeed(initialPattern = 'empty') {
      this.stop();
      this.isSynthetic = true;
      this.syntheticPattern = initialPattern;

      if (!this._syntheticCanvas) {
        this._syntheticCanvas = document.createElement('canvas');
        this._syntheticCanvas.width = 640;
        this._syntheticCanvas.height = 480;
      }

      const ctx = this._syntheticCanvas.getContext('2d');
      this._syntheticStart = performance.now();

      const renderLoop = (now) => {
        if (!this.isSynthetic) return;
        const t = (now - this._syntheticStart) / 1000;
        this._drawSyntheticScene(ctx, 640, 480, t, this.syntheticPattern);
        this._syntheticRaf = requestAnimationFrame(renderLoop);
      };
      this._drawSyntheticScene(ctx, 640, 480, 0, this.syntheticPattern);
      this._syntheticRaf = requestAnimationFrame(renderLoop);

      const stream = this._syntheticCanvas.captureStream(30);
      this.stream = stream;
      this.videoEl.srcObject = stream;

      await this._waitForVideoReady();
      this._applyVideoMirrorStyle();
      return {
        isSynthetic: true,
        width: 640,
        height: 480,
        pattern: this.syntheticPattern,
      };
    }

    setSyntheticPattern(pattern) {
      this.syntheticPattern = pattern;
    }

    setMirror(enabled) {
      this.mirror = Boolean(enabled);
      this._applyVideoMirrorStyle();
    }

    setROIMode(mode) {
      this.roiMode = mode === 'full' ? 'full' : 'square';
    }

    _applyVideoMirrorStyle() {
      if (this.videoEl) {
        this.videoEl.style.transform = this.mirror ? 'scaleX(-1)' : 'none';
      }
    }

    _waitForVideoReady() {
      return new Promise((resolve, reject) => {
        const v = this.videoEl;
        if (v.readyState >= 2 && v.videoWidth > 0) {
          v.play().then(resolve).catch(resolve);
          return;
        }
        const onLoaded = () => {
          cleanup();
          v.play().then(resolve).catch(resolve);
        };
        const onError = (e) => {
          cleanup();
          reject(e || new Error('Video element failed to load stream.'));
        };
        const cleanup = () => {
          v.removeEventListener('loadeddata', onLoaded);
          v.removeEventListener('error', onError);
        };
        v.addEventListener('loadeddata', onLoaded);
        v.addEventListener('error', onError);
      });
    }

    isReady() {
      return Boolean(
        this.videoEl &&
          this.videoEl.readyState >= 2 &&
          this.videoEl.videoWidth > 0 &&
          this.videoEl.videoHeight > 0
      );
    }

    /**
     * Computes source crop rectangle in native video pixel coordinates.
     */
    getSourceCropRect() {
      const vw = this.videoEl.videoWidth || 640;
      const vh = this.videoEl.videoHeight || 480;
      if (this.roiMode === 'full') {
        return { sx: 0, sy: 0, sw: vw, sh: vh, vw, vh };
      }
      const side = Math.round(Math.min(vw, vh) * this.roiScale);
      const sx = Math.round((vw - side) / 2);
      const sy = Math.round((vh - side) / 2);
      return { sx, sy, sw: side, sh: side, vw, vh };
    }

    /**
     * Updates the 224x224 ROI canvas from the current video frame, computes frame motion,
     * and returns the 224x224 canvas ready for `mlEngine.addExample()` or `mlEngine.predict()`.
     */
    captureFrameToROI() {
      if (!this.isReady()) return null;

      const { sx, sy, sw, sh } = this.getSourceCropRect();
      const ctx = this.roiCtx;

      ctx.save();
      if (this.mirror) {
        ctx.translate(MOBILENET_SIZE, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(this.videoEl, sx, sy, sw, sh, 0, 0, MOBILENET_SIZE, MOBILENET_SIZE);
      ctx.restore();

      this._updateMotionEstimate();
      return this.roiCanvas;
    }

    _updateMotionEstimate() {
      this._motionCtx.drawImage(this.roiCanvas, 0, 0, MOTION_GRID, MOTION_GRID);
      const imgData = this._motionCtx.getImageData(0, 0, MOTION_GRID, MOTION_GRID).data;
      const numPx = MOTION_GRID * MOTION_GRID;
      const currLuma = new Float32Array(numPx);

      let diffSum = 0;
      for (let i = 0; i < numPx; i++) {
        const p = i * 4;
        const luma = (0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2]) / 255;
        currLuma[i] = luma;
        if (this._prevLuma) {
          diffSum += Math.abs(luma - this._prevLuma[i]);
        }
      }
      this._prevLuma = currLuma;
      const rawMotion = this._prevLuma ? diffSum / numPx : 0;
      this.motionLevel = Number(Math.min(1, rawMotion * 5).toFixed(3));
    }

    /**
     * Captures a small JPEG thumbnail DataURL of the latest 224x224 ROI frame.
     */
    captureThumbnail(size = 88) {
      this.captureFrameToROI();
      const thumb = document.createElement('canvas');
      thumb.width = size;
      thumb.height = size;
      const tctx = thumb.getContext('2d');
      tctx.drawImage(this.roiCanvas, 0, 0, size, size);
      return thumb.toDataURL('image/jpeg', 0.76);
    }

    /**
     * Captures a 224x224 peripheral background crop from the outer edges/corners
     * of the webcam frame (outside the center dashed target box) to automatically
     * populate clean room-background negatives ("everything else") for one-button UX.
     */
    capturePeripheralPatch(slotIndex = 0) {
      if (!this.isReady()) return null;
      const vw = this.videoEl.videoWidth || 640;
      const vh = this.videoEl.videoHeight || 480;
      const patch = Math.max(96, Math.round(Math.min(vw, vh) * 0.32));

      const positions = [
        { x: 4, y: 4 },
        { x: vw - patch - 4, y: 4 },
        { x: 4, y: Math.round((vh - patch) / 2) },
        { x: vw - patch - 4, y: Math.round((vh - patch) / 2) },
        { x: 4, y: vh - patch - 4 },
        { x: vw - patch - 4, y: vh - patch - 4 },
      ];
      const pos = positions[Math.abs(slotIndex) % positions.length];
      const ctx = this._bgCtx;
      ctx.save();
      ctx.drawImage(
        this.videoEl,
        Math.max(0, pos.x),
        Math.max(0, pos.y),
        patch,
        patch,
        0,
        0,
        MOBILENET_SIZE,
        MOBILENET_SIZE
      );
      // Slight contrast variation on higher slot indices for resilient background cluster
      if (slotIndex >= positions.length) {
        const alpha = ((slotIndex % 3) + 1) * 0.08;
        ctx.fillStyle = slotIndex % 2 === 0 ? `rgba(0,0,0,${alpha})` : `rgba(255,255,255,${alpha * 0.6})`;
        ctx.fillRect(0, 0, MOBILENET_SIZE, MOBILENET_SIZE);
      }
      ctx.restore();
      return this._bgCanvas;
    }

    /**
     * Captures a standalone 224x224 snapshot canvas + DataURL (used for Reference Secret Sign
     * and Team B Trick/Best-Attempt frames during Post-Round Reveal & Explainability).
     */
    captureSnapshot() {
      this.captureFrameToROI();
      const snapCanvas = document.createElement('canvas');
      snapCanvas.width = MOBILENET_SIZE;
      snapCanvas.height = MOBILENET_SIZE;
      snapCanvas.getContext('2d').drawImage(this.roiCanvas, 0, 0);
      return {
        canvas: snapCanvas,
        dataUrl: snapCanvas.toDataURL('image/jpeg', 0.88),
        timestamp: Date.now(),
      };
    }

    _drawSyntheticScene(ctx, w, h, t, pattern) {
      // Booth room background with subtle natural camera/lighting sway
      const bgShift = Math.sin(t * 1.3) * 8;
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, `rgb(${34 + bgShift}, 40, 52)`);
      grad.addColorStop(1, `rgb(22, ${28 - bgShift * 0.5}, 38)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Subtle booth wall grid/poster texture so background has realistic spatial features
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.lineWidth = 2;
      const panX = Math.sin(t * 0.9) * 6;
      const panY = Math.cos(t * 1.1) * 5;
      for (let x = 40; x < w; x += 80) {
        ctx.beginPath();
        ctx.moveTo(x + panX, 0);
        ctx.lineTo(x + panX, h);
        ctx.stroke();
      }
      for (let y = 40; y < h; y += 80) {
        ctx.beginPath();
        ctx.moveTo(0, y + panY);
        ctx.lineTo(w, y + panY);
        ctx.stroke();
      }

      const cx = w / 2 + Math.sin(t * 2.7) * 18;
      const cy = h / 2 + Math.cos(t * 2.1) * 15;
      const rot = Math.sin(t * 1.9) * 0.22;
      const scale = 1 + Math.sin(t * 3.1) * 0.08;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.scale(scale, scale);

      if (pattern === 'decoy_hand') {
        // Waving open hand / fingers shape (skin-toned palm + 5 spread fingers)
        ctx.fillStyle = '#e0ac8b';
        ctx.beginPath();
        drawRoundedRect(ctx, -55, -10, 110, 105, 32);
        ctx.fill();
        const angles = [-0.45, -0.2, 0.0, 0.2, 0.45];
        for (let i = 0; i < angles.length; i++) {
          ctx.save();
          ctx.rotate(angles[i] + Math.sin(t * 4 + i) * 0.06);
          ctx.beginPath();
          drawRoundedRect(ctx, -13, -125, 26, 105, 13);
          ctx.fill();
          ctx.restore();
        }
      } else if (pattern === 'secret_star') {
        // Golden 5-point star sign with dark inner ring
        ctx.fillStyle = '#fbbf24';
        ctx.strokeStyle = '#92400e';
        ctx.lineWidth = 6;
        ctx.beginPath();
        const spikes = 5;
        const outerR = 115;
        const innerR = 48;
        for (let i = 0; i < spikes * 2; i++) {
          const r = i % 2 === 0 ? outerR : innerR;
          const a = (i * Math.PI) / spikes - Math.PI / 2;
          const px = Math.cos(a) * r;
          const py = Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, 24, 0, Math.PI * 2);
        ctx.fillStyle = '#78350f';
        ctx.fill();
      } else if (pattern === 'trick_gear') {
        // Amber 6-point sunburst badge (different object, shares warm pointed star-like features!)
        ctx.fillStyle = '#f59e0b';
        ctx.strokeStyle = '#78350f';
        ctx.lineWidth = 6;
        ctx.beginPath();
        const spikes = 6;
        const outerR = 112;
        const innerR = 54;
        for (let i = 0; i < spikes * 2; i++) {
          const r = i % 2 === 0 ? outerR : innerR;
          const a = (i * Math.PI) / spikes - Math.PI / 2;
          const px = Math.cos(a) * r;
          const py = Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#451a03';
        ctx.fillRect(-20, -20, 40, 40);
      } else if (pattern === 'trick_mug') {
        // Blue ceramic mug with curved handle & rim
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 18;
        ctx.beginPath();
        ctx.arc(68, 5, 42, -Math.PI / 2, Math.PI / 2);
        ctx.stroke();

        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        drawRoundedRect(ctx, -70, -80, 140, 165, 18);
        ctx.fill();

        ctx.fillStyle = '#bae6fd';
        ctx.beginPath();
        ctx.ellipse(0, -80, 70, 18, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    stop() {
      this.isSynthetic = false;
      if (this._syntheticRaf) {
        cancelAnimationFrame(this._syntheticRaf);
        this._syntheticRaf = null;
      }
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }
      if (this.videoEl) {
        this.videoEl.srcObject = null;
      }
    }
  }

  CameraManager.MOBILENET_SIZE = MOBILENET_SIZE;
  return CameraManager;
});
