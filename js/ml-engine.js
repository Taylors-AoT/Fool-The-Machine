/**
 * Fool the Machine — Core Transfer Learning & Computer Vision Engine
 *
 * Tech stack:
 *  - TensorFlow.js (@tensorflow/tfjs)
 *  - Pretrained MobileNet (@tensorflow-models/mobilenet) as frozen feature extractor
 *  - KNN Classifier (@tensorflow-models/knn-classifier) for binary transfer learning:
 *      'secret' ("Secret Sign") vs 'other' ("Everything Else")
 *
 * Enhancements over naive binary KNN for live booth gameplay:
 *  1. L2-normalized MobileNet penultimate embeddings with zero-leak Tensor lifecycle.
 *  2. Burst anti-duplicate filtering & intra-class pose diversity scoring.
 *  3. Instant Leave-One-Out Cross-Validation (LOOCV) on Team A's shots (< 3ms)
 *     to detect bad training data (class overlap or static frames).
 *  4. Calibrated Open-Set Similarity Gate + Distance-Weighted KNN + Margin blend:
 *     prevents out-of-distribution objects from winning by default against an
 *     empty background while still providing smooth "Hot/Cold" guidance for Team B.
 *  5. Nearest-neighbor provenance & MobileNet top-3 ImageNet feature explainability
 *     for the post-round reveal.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FTMMLEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CLASS_SECRET = 'secret';
  const CLASS_OTHER = 'other';

  const STRICTNESS_OFFSETS = {
    lenient: { ceilOffset: -0.07, floorOffset: -0.08 },
    standard: { ceilOffset: 0.0, floorOffset: 0.0 },
    strict: { ceilOffset: 0.05, floorOffset: 0.05 },
  };

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function sigmoid(x) {
    if (x >= 0) {
      const z = Math.exp(-x);
      return 1 / (1 + z);
    }
    const z = Math.exp(x);
    return z / (1 + z);
  }

  function l2NormalizeArray(arr) {
    const out = new Float32Array(arr.length);
    let sumSq = 0;
    for (let i = 0; i < arr.length; i++) {
      sumSq += arr[i] * arr[i];
    }
    const invNorm = 1 / Math.max(Math.sqrt(sumSq), 1e-8);
    for (let i = 0; i < arr.length; i++) {
      out[i] = arr[i] * invNorm;
    }
    return out;
  }

  function dotProduct(a, b) {
    let sum = 0;
    const len = a.length;
    for (let i = 0; i < len; i++) {
      sum += a[i] * b[i];
    }
    return sum;
  }

  function percentile(sortedAsc, p) {
    if (!sortedAsc.length) return 0;
    if (sortedAsc.length === 1) return sortedAsc[0];
    const idx = clamp((p / 100) * (sortedAsc.length - 1), 0, sortedAsc.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sortedAsc[lo];
    const frac = idx - lo;
    return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
  }

  function mean(values) {
    if (!values.length) return 0;
    let s = 0;
    for (let i = 0; i < values.length; i++) s += values[i];
    return s / values.length;
  }

  function stdDev(values, avg) {
    if (values.length < 2) return 0;
    const m = avg !== undefined ? avg : mean(values);
    let sq = 0;
    for (let i = 0; i < values.length; i++) {
      const d = values[i] - m;
      sq += d * d;
    }
    return Math.sqrt(sq / values.length);
  }

  class MLEngine {
    /**
     * @param {Object} [options]
     * @param {number} [options.k=11] - KNN neighbors (odd integer recommended)
     * @param {number} [options.minShotsPerClass=20] - Minimum shots required per class
     * @param {number} [options.threshold=0.72] - Match score threshold to accept as Secret Sign
     * @param {number} [options.emaAlpha=0.35] - Exponential moving average smoothing factor
     * @param {string} [options.strictness='standard'] - 'lenient' | 'standard' | 'strict'
     * @param {boolean} [options.useOpenSetGate=true] - Enable calibrated open-set cosine gate
     * @param {number} [options.maxDuplicateCosine=0.9965] - Reject burst frames more similar than this
     * @param {Object} [options.tf] - Optional injected tf object (for testing)
     * @param {Object} [options.mobilenet] - Optional injected mobilenet module (for testing)
     * @param {Object} [options.knnClassifier] - Optional injected knnClassifier module (for testing)
     */
    constructor(options = {}) {
      this.config = {
        k: options.k || 11,
        minShotsPerClass: options.minShotsPerClass || 20,
        threshold: options.threshold !== undefined ? options.threshold : 0.72,
        emaAlpha: options.emaAlpha !== undefined ? options.emaAlpha : 0.35,
        strictness: options.strictness || 'standard',
        useOpenSetGate: options.useOpenSetGate !== undefined ? options.useOpenSetGate : true,
        maxDuplicateCosine:
          options.maxDuplicateCosine !== undefined ? options.maxDuplicateCosine : 0.9965,
      };

      this._tf = options.tf || (typeof globalThis !== 'undefined' ? globalThis.tf : null);
      this._mobilenetLib =
        options.mobilenet || (typeof globalThis !== 'undefined' ? globalThis.mobilenet : null);
      this._knnLib =
        options.knnClassifier ||
        (typeof globalThis !== 'undefined' ? globalThis.knnClassifier : null);

      this.net = null;
      this.classifier = null;
      this.isLoaded = false;
      this.backend = 'uninitialized';
      this.modelInfo = 'unloaded';
      this.embeddingDim = 0;

      // Stored normalized embeddings & thumbnails for calibration, undo, and explainability
      this.examples = {
        [CLASS_SECRET]: [],
        [CLASS_OTHER]: [],
      };
      this._ambientBuffer = [];
      this._nextExampleId = 1;

      this.calibration = null;
      this.smoothedScore = 0;
      this.lastPrediction = null;
      this.lastInferenceMs = 0;
    }

    /**
     * Loads TensorFlow.js backend, pretrained MobileNet, and initializes KNN classifier.
     * Runs a dummy warm-up pass so WebGL shaders compile upfront instead of stalling gameplay.
     * @param {function(string):void} [onProgress]
     */
    async init(onProgress) {
      const report = (msg) => {
        if (typeof onProgress === 'function') onProgress(msg);
      };

      if (!this._tf) {
        throw new Error('TensorFlow.js (tf) is not available on page.');
      }
      if (!this._mobilenetLib) {
        throw new Error('@tensorflow-models/mobilenet is not loaded.');
      }
      if (!this._knnLib) {
        throw new Error('@tensorflow-models/knn-classifier is not loaded.');
      }

      report('Initializing TensorFlow.js backend...');
      await this._tf.ready();

      // Prefer WebGL (runs on integrated laptop GPUs without dedicated GPU), fallback to CPU
      if (this._tf.getBackend() !== 'webgl') {
        try {
          await this._tf.setBackend('webgl');
          await this._tf.ready();
        } catch (_err) {
          await this._tf.setBackend('cpu');
          await this._tf.ready();
        }
      }
      this.backend = this._tf.getBackend();

      report(`Loading pretrained MobileNet (${this.backend} backend)...`);
      try {
        this.net = await this._mobilenetLib.load({ version: 2, alpha: 1.0 });
        this.modelInfo = 'MobileNetV2 (alpha 1.0)';
      } catch (v2Err) {
        report('MobileNetV2 unavailable, falling back to MobileNetV1...');
        this.net = await this._mobilenetLib.load({ version: 1, alpha: 1.0 });
        this.modelInfo = 'MobileNetV1 (alpha 1.0)';
      }

      this.classifier = this._knnLib.create();

      // Warm-up inference to pre-compile WebGL kernels & determine embedding dimension
      report('Warming up feature extractor...');
      const dummy = this._tf.zeros([224, 224, 3], 'int32');
      let emb = null;
      try {
        emb = this.net.infer(dummy, true);
        const data = await emb.data();
        this.embeddingDim = data.length;
      } finally {
        dummy.dispose();
        if (emb) emb.dispose();
      }

      this.isLoaded = true;
      report(`Ready — ${this.modelInfo}, ${this.embeddingDim}-D embeddings on ${this.backend}`);
      return {
        backend: this.backend,
        modelInfo: this.modelInfo,
        embeddingDim: this.embeddingDim,
      };
    }

    /**
     * Updates runtime hyperparameters without losing collected training examples.
     */
    updateConfig(partial) {
      Object.assign(this.config, partial);
      if (
        this.examples[CLASS_SECRET].length >= 2 &&
        this.examples[CLASS_OTHER].length >= 2
      ) {
        this.calibrate();
      }
      return { ...this.config };
    }

    /**
     * Extracts an L2-normalized embedding tensor synchronously (used for ~7Hz training capture).
     * Caller MUST dispose returned `tensor` when finished!
     */
    _extractNormalizedEmbedding(imageSource) {
      const tf = this._tf;
      const tensor = tf.tidy(() => {
        const raw = this.net.infer(imageSource, true);
        const flat = raw.reshape([1, -1]);
        const norm = flat.norm('euclidean', 1, true).maximum(tf.scalar(1e-8));
        return flat.div(norm);
      });
      const rawData = tensor.dataSync();
      const vector = new Float32Array(rawData.length);
      vector.set(rawData);
      return { tensor, vector };
    }

    /**
     * Async non-blocking WebGL2 fence readback for continuous 30-60 FPS live inference on integrated GPUs.
     * Caller MUST dispose returned `tensor` when finished!
     */
    async _extractNormalizedEmbeddingAsync(imageSource) {
      const tf = this._tf;
      const tensor = tf.tidy(() => {
        const raw = this.net.infer(imageSource, true);
        const flat = raw.reshape([1, -1]);
        const norm = flat.norm('euclidean', 1, true).maximum(tf.scalar(1e-8));
        return flat.div(norm);
      });
      const rawData = await tensor.data();
      const vector = new Float32Array(rawData.length);
      vector.set(rawData);
      return { tensor, vector };
    }

    /**
     * Adds a training example directly from a precomputed embedding vector (also used by tests)
     * or from an HTMLCanvasElement / HTMLVideoElement / ImageData.
     *
     * @param {'secret'|'other'} label
     * @param {HTMLCanvasElement|HTMLVideoElement|Float32Array|number[]} source
     * @param {Object} [meta]
     * @param {string} [meta.thumbnail] - Optional data URL snapshot
     * @param {string} [meta.subtag] - Optional tag e.g. 'background' | 'decoy' | 'sign'
     * @param {boolean} [meta.skipDuplicateCheck=false]
     */
    addExample(label, source, meta = {}) {
      if (label !== CLASS_SECRET && label !== CLASS_OTHER) {
        throw new Error(`Invalid class label "${label}". Expected "secret" or "other".`);
      }

      let tensor = null;
      let vector = null;
      const t0 = performance.now();

      try {
        if (source instanceof Float32Array || Array.isArray(source)) {
          vector = l2NormalizeArray(source);
          if (this._tf && this.classifier) {
            tensor = this._tf.tensor2d(vector, [1, vector.length]);
          }
        } else {
          if (!this.isLoaded || !this.net) {
            throw new Error('MLEngine is not initialized yet.');
          }
          const extracted = this._extractNormalizedEmbedding(source);
          tensor = extracted.tensor;
          vector = extracted.vector;
        }

        if (!this.embeddingDim) {
          this.embeddingDim = vector.length;
        }

        // Anti-duplicate guard for held-down burst capture so 20 static identical frames aren't counted
        const existing = this.examples[label];
        if (!meta.skipDuplicateCheck && existing.length > 0) {
          const lastVec = existing[existing.length - 1].vector;
          const simToLast = dotProduct(vector, lastVec);
          if (simToLast > this.config.maxDuplicateCosine) {
            return {
              accepted: false,
              reason: 'duplicate_frame',
              similarityToLast: simToLast,
              counts: this.getCounts(),
            };
          }
        }

        if (this.classifier && tensor) {
          this.classifier.addExample(tensor, label);
        }

        const entry = {
          id: this._nextExampleId++,
          label,
          vector,
          thumbnail: meta.thumbnail || null,
          subtag: meta.subtag || label,
          timestamp: Date.now(),
        };
        existing.push(entry);

        this.lastInferenceMs = performance.now() - t0;

        // Re-calibrate automatically once both classes have enough examples
        if (
          this.examples[CLASS_SECRET].length >= 3 &&
          this.examples[CLASS_OTHER].length >= 3
        ) {
          this.calibrate();
        }

        return {
          accepted: true,
          id: entry.id,
          counts: this.getCounts(),
          diversity: this.getClassDiversity(label),
        };
      } finally {
        if (tensor) tensor.dispose();
      }
    }

    /**
     * Removes the most recent `count` examples from a class and syncs KNN dataset.
     */
    undoLast(label, count = 1) {
      const list = this.examples[label];
      if (!list || list.length === 0) return this.getCounts();

      const removeN = Math.min(count, list.length);
      list.splice(list.length - removeN, removeN);
      this._rebuildKnnClass(label);

      if (
        this.examples[CLASS_SECRET].length >= 3 &&
        this.examples[CLASS_OTHER].length >= 3
      ) {
        this.calibrate();
      } else {
        this.calibration = null;
      }
      return this.getCounts();
    }

    /**
     * Clears one class ('secret' or 'other') completely.
     */
    clearClass(label) {
      if (!this.examples[label]) return this.getCounts();
      this.examples[label] = [];
      if (this.classifier) {
        const counts = this.classifier.getClassExampleCount();
        if (counts && counts[label]) {
          this.classifier.clearClass(label);
        }
      }
      this.calibration = null;
      this.resetSmoothing();
      return this.getCounts();
    }

    /**
     * Resets all training examples and calibration for a fresh round.
     */
    clearAll() {
      this.examples[CLASS_SECRET] = [];
      this.examples[CLASS_OTHER] = [];
      if (this.classifier) {
        this.classifier.clearAllClasses();
      }
      this.calibration = null;
      this.lastPrediction = null;
      this.resetSmoothing();
      return this.getCounts();
    }

    resetSmoothing() {
      this.smoothedScore = 0;
      this.lastPrediction = null;
    }

    _rebuildKnnClass(label) {
      if (!this.classifier || !this._tf) return;
      const counts = this.classifier.getClassExampleCount();
      if (counts && counts[label]) {
        this.classifier.clearClass(label);
      }
      const list = this.examples[label];
      for (let i = 0; i < list.length; i++) {
        const t = this._tf.tensor2d(list[i].vector, [1, list[i].vector.length]);
        try {
          this.classifier.addExample(t, label);
        } finally {
          t.dispose();
        }
      }
    }

    getCounts() {
      const secret = this.examples[CLASS_SECRET].length;
      const other = this.examples[CLASS_OTHER].length;
      const minReq = this.config.minShotsPerClass;
      return {
        secret,
        other,
        total: secret + other,
        minRequired: minReq,
        secretReady: secret >= minReq,
        isReady: secret >= minReq && other >= minReq,
      };
    }

    /**
     * Passively records an ambient camera frame before/between captures so one-button
     * beginner training automatically has real room background embeddings.
     */
    recordAmbientCandidate(source) {
      let tensor = null;
      try {
        let vector = null;
        if (source instanceof Float32Array || Array.isArray(source)) {
          vector = l2NormalizeArray(source);
        } else {
          if (!this.isLoaded || !this.net) return false;
          const extracted = this._extractNormalizedEmbedding(source);
          tensor = extracted.tensor;
          vector = extracted.vector;
        }
        if (!this.embeddingDim) this.embeddingDim = vector.length;

        if (this._ambientBuffer.length > 0) {
          const last = this._ambientBuffer[this._ambientBuffer.length - 1];
          if (dotProduct(vector, last) > 0.997) return false;
        }
        this._ambientBuffer.push(vector);
        if (this._ambientBuffer.length > 16) {
          this._ambientBuffer.shift();
        }
        return true;
      } finally {
        if (tensor) tensor.dispose();
      }
    }

    /**
     * Ensures the 'other' ("everything else") class has at least `minShotsPerClass`
     * clean negative embeddings without requiring beginners to manually train a 2nd class,
     * while pruning any auto-captured ambient frames that accidentally overlapped the Secret Sign.
     *
     * @param {Array<HTMLCanvasElement|Float32Array>} [peripheralSources]
     */
    ensureAutoNegatives(peripheralSources = []) {
      const secrets = this.examples[CLASS_SECRET];
      if (secrets.length === 0) return this.getCounts();

      const dim = secrets[0].vector.length;
      const centroidRaw = new Float32Array(dim);
      for (let i = 0; i < secrets.length; i++) {
        const sv = secrets[i].vector;
        for (let d = 0; d < dim; d++) centroidRaw[d] += sv[d];
      }
      const centroid = l2NormalizeArray(centroidRaw);

      const secretToCentroid = secrets
        .map((s) => dotProduct(s.vector, centroid))
        .sort((a, b) => a - b);
      const p15 = percentile(secretToCentroid, 15);
      const contaminationCutoff = Math.max(0.60, p15 - 0.08);

      // 1. Prune any auto-background frames that look too close to Team A's Secret Sign
      const beforeOtherLen = this.examples[CLASS_OTHER].length;
      this.examples[CLASS_OTHER] = this.examples[CLASS_OTHER].filter((entry) => {
        if (entry.subtag !== 'auto_bg') return true; // Keep manual decoys untouched
        return dotProduct(entry.vector, centroid) < contaminationCutoff;
      });
      if (this.examples[CLASS_OTHER].length !== beforeOtherLen) {
        this._rebuildKnnClass(CLASS_OTHER);
      }

      const targetOther = Math.max(this.config.minShotsPerClass, 20);
      if (this.examples[CLASS_OTHER].length >= targetOther) {
        if (secrets.length >= 3) this.calibrate();
        return this.getCounts();
      }

      // 2. Gather candidate background embeddings from ambient buffer + live peripheral crops
      const candidates = [];
      for (let i = 0; i < this._ambientBuffer.length; i++) {
        const vec = this._ambientBuffer[i];
        if (vec.length === dim) {
          const sim = dotProduct(vec, centroid);
          if (sim < contaminationCutoff) candidates.push({ vec, sim });
        }
      }

      for (let i = 0; i < peripheralSources.length; i++) {
        const src = peripheralSources[i];
        if (!src) continue;
        let t = null;
        try {
          let vec = null;
          if (src instanceof Float32Array || Array.isArray(src)) {
            vec = l2NormalizeArray(src);
          } else if (this.isLoaded && this.net) {
            const ext = this._extractNormalizedEmbedding(src);
            t = ext.tensor;
            vec = ext.vector;
          }
          if (vec && vec.length === dim) {
            const sim = dotProduct(vec, centroid);
            if (sim < Math.min(0.84, p15 - 0.03)) {
              candidates.push({ vec, sim });
            }
          }
        } finally {
          if (t) t.dispose();
        }
      }

      // Rank cleanest (lowest similarity to secret sign) first
      candidates.sort((a, b) => a.sim - b.sim);

      for (let i = 0; i < candidates.length; i++) {
        if (this.examples[CLASS_OTHER].length >= targetOther) break;
        this.addExample(CLASS_OTHER, candidates[i].vec, {
          subtag: 'auto_bg',
          skipDuplicateCheck: true,
        });
      }

      // 3. Mathematical fallback safety net if camera edges were completely uniform/occluded
      let synthIdx = 0;
      while (this.examples[CLASS_OTHER].length < targetOther) {
        const synth = new Float32Array(dim);
        const maxVal = Math.max(...centroid, 0.05);
        for (let d = 0; d < dim; d++) {
          const inv = Math.max(0, maxVal - centroid[d]);
          const wave = 0.03 * Math.abs(Math.sin((d + 1) * (synthIdx + 3) * 0.37));
          synth[d] = inv * 0.65 + wave;
        }
        this.addExample(CLASS_OTHER, synth, {
          subtag: 'auto_bg',
          skipDuplicateCheck: true,
        });
        synthIdx++;
      }

      if (secrets.length >= 3 && this.examples[CLASS_OTHER].length >= 3) {
        this.calibrate();
      }
      return this.getCounts();
    }

    /**
     * Measures pose/angle diversity of a class in [0, 100].
     * Very low spread (< 0.015 cosine distance) means Team A held perfectly still.
     * Healthy spread (~0.06 - 0.22 mean pairwise cosine distance) means good multi-angle coverage.
     */
    getClassDiversity(label) {
      const list = this.examples[label] || [];
      if (list.length < 3) {
        return { score: 0, meanPairwiseDistance: 0, status: 'collect_more' };
      }

      // Sample up to 30 items evenly to keep O(N^2) under 0.2ms
      const step = Math.max(1, Math.floor(list.length / 30));
      const sampled = [];
      for (let i = 0; i < list.length; i += step) {
        sampled.push(list[i].vector);
      }

      let distSum = 0;
      let pairs = 0;
      for (let i = 0; i < sampled.length; i++) {
        for (let j = i + 1; j < sampled.length; j++) {
          distSum += 1 - dotProduct(sampled[i], sampled[j]);
          pairs++;
        }
      }
      const meanDist = pairs > 0 ? distSum / pairs : 0;
      // Map mean cosine distance [0.005 .. 0.16] -> [0 .. 100]
      const score = Math.round(clamp(((meanDist - 0.005) / 0.155) * 100, 0, 100));
      let status = 'good';
      if (score < 22) status = 'low_variety';
      else if (score > 92 && label === CLASS_SECRET) status = 'very_broad';

      return {
        score,
        meanPairwiseDistance: Number(meanDist.toFixed(4)),
        status,
      };
    }

    /**
     * Effective K adapted to current sample sizes (always odd when >= 3 to prevent ties).
     */
    getEffectiveK() {
      const nSecret = this.examples[CLASS_SECRET].length;
      const nOther = this.examples[CLASS_OTHER].length;
      const minClass = Math.min(nSecret, nOther);
      if (minClass <= 0) return 1;
      let k = Math.min(this.config.k, minClass);
      if (k > 1 && k % 2 === 0) k -= 1;
      return Math.max(1, k);
    }

    /**
     * Runs fast Leave-One-Out Cross-Validation (LOOCV) on Team A's collected embeddings
     * to calibrate the Open-Set Similarity Gate and diagnose training quality.
     */
    calibrate() {
      const secrets = this.examples[CLASS_SECRET];
      const others = this.examples[CLASS_OTHER];
      if (secrets.length < 2 || others.length < 2) {
        this.calibration = null;
        return null;
      }

      const k = this.getEffectiveK();
      const topM = Math.max(1, Math.min(5, Math.ceil(k / 2)));

      const intraSecretSims = [];
      const crossOtherToSecretSims = [];
      let loocvCorrect = 0;
      const total = secrets.length + others.length;

      // 1. Evaluate each 'secret' example leaving itself out
      for (let i = 0; i < secrets.length; i++) {
        const v = secrets[i].vector;
        const sSims = [];
        const allNeighbors = [];

        for (let j = 0; j < secrets.length; j++) {
          if (i === j) continue;
          const sim = dotProduct(v, secrets[j].vector);
          sSims.push(sim);
          allNeighbors.push({ sim, label: CLASS_SECRET });
        }
        for (let j = 0; j < others.length; j++) {
          const sim = dotProduct(v, others[j].vector);
          allNeighbors.push({ sim, label: CLASS_OTHER });
        }

        sSims.sort((a, b) => b - a);
        intraSecretSims.push(mean(sSims.slice(0, Math.min(topM, sSims.length))));

        allNeighbors.sort((a, b) => b.sim - a.sim);
        let secretVotes = 0;
        for (let r = 0; r < Math.min(k, allNeighbors.length); r++) {
          if (allNeighbors[r].label === CLASS_SECRET) secretVotes++;
        }
        if (secretVotes > k / 2) loocvCorrect++;
      }

      // 2. Evaluate each 'other' example leaving itself out
      for (let i = 0; i < others.length; i++) {
        const v = others[i].vector;
        const toSecretSims = [];
        const allNeighbors = [];

        for (let j = 0; j < secrets.length; j++) {
          const sim = dotProduct(v, secrets[j].vector);
          toSecretSims.push(sim);
          allNeighbors.push({ sim, label: CLASS_SECRET });
        }
        for (let j = 0; j < others.length; j++) {
          if (i === j) continue;
          const sim = dotProduct(v, others[j].vector);
          allNeighbors.push({ sim, label: CLASS_OTHER });
        }

        toSecretSims.sort((a, b) => b - a);
        crossOtherToSecretSims.push(
          mean(toSecretSims.slice(0, Math.min(topM, toSecretSims.length)))
        );

        allNeighbors.sort((a, b) => b.sim - a.sim);
        let otherVotes = 0;
        for (let r = 0; r < Math.min(k, allNeighbors.length); r++) {
          if (allNeighbors[r].label === CLASS_OTHER) otherVotes++;
        }
        if (otherVotes >= k / 2) loocvCorrect++;
      }

      const sortedIntra = [...intraSecretSims].sort((a, b) => a - b);
      const sortedCross = [...crossOtherToSecretSims].sort((a, b) => a - b);

      const intraMean = mean(sortedIntra);
      const intraStd = stdDev(sortedIntra, intraMean);
      const intraP10 = percentile(sortedIntra, 10);
      const crossMean = mean(sortedCross);
      const crossP90 = percentile(sortedCross, 90);
      const separationMargin = intraP10 - crossP90;
      const loocvAccuracy = loocvCorrect / total;

      // Compute Open-Set Gate bounds with cross-player tolerance + referee strictness offset
      const offsets =
        STRICTNESS_OFFSETS[this.config.strictness] || STRICTNESS_OFFSETS.standard;
      const midpoint = (intraP10 + crossP90) * 0.5 + 0.03;
      const baseCeil = Math.min(intraP10 - 0.05, midpoint);
      const simCeil = clamp(baseCeil + offsets.ceilOffset, 0.50, 0.88);
      const simFloor = clamp(simCeil - 0.22 + offsets.floorOffset, 0.30, simCeil - 0.08);

      const secretDiv = this.getClassDiversity(CLASS_SECRET);
      const otherDiv = this.getClassDiversity(CLASS_OTHER);

      const warnings = [];
      if (loocvAccuracy < 0.85 || separationMargin < 0.03) {
        warnings.push(
          'High overlap between Secret Sign and Everything Else — verify no empty/wrong frames were recorded.'
        );
      }
      if (secretDiv.status === 'low_variety') {
        warnings.push(
          'Secret Sign shots look nearly identical — tilt or shift distance slightly so your sign works reliably.'
        );
      }
      if (otherDiv.status === 'low_variety') {
        warnings.push(
          'Everything Else has low variety — record neutral poses and a few decoy hand gestures, not just an empty wall!'
        );
      }

      this.calibration = {
        loocvAccuracy: Number(loocvAccuracy.toFixed(4)),
        intraSecretMean: Number(intraMean.toFixed(4)),
        intraSecretStd: Number(intraStd.toFixed(4)),
        intraSecretP10: Number(intraP10.toFixed(4)),
        crossOtherMean: Number(crossMean.toFixed(4)),
        crossOtherP90: Number(crossP90.toFixed(4)),
        separationMargin: Number(separationMargin.toFixed(4)),
        simCeil: Number(simCeil.toFixed(4)),
        simFloor: Number(simFloor.toFixed(4)),
        secretDiversity: secretDiv,
        otherDiversity: otherDiv,
        warnings,
      };

      return this.calibration;
    }

    /**
     * Predicts whether the given frame/vector matches 'secret' ("Secret Sign") vs 'other'.
     * Uses @tensorflow-models/knn-classifier for KNN voting AND combines distance-weighted
     * neighbor probabilities + calibrated open-set similarity gating.
     *
     * @param {HTMLCanvasElement|HTMLVideoElement|Float32Array|number[]} source
     */
    async predict(source) {
      const secrets = this.examples[CLASS_SECRET];
      const others = this.examples[CLASS_OTHER];

      if (secrets.length === 0 || others.length === 0) {
        return {
          ready: false,
          label: CLASS_OTHER,
          matchScore: 0,
          smoothedScore: 0,
          isMatch: false,
          knnVoteSecret: 0,
          weightedKnnSecret: 0,
          simSecret: 0,
          simOther: 0,
          simGate: 1,
          nearestNeighbors: [],
        };
      }

      const t0 = performance.now();
      let tensor = null;
      let vector = null;

      try {
        if (source instanceof Float32Array || Array.isArray(source)) {
          vector = l2NormalizeArray(source);
          if (this._tf && this.classifier) {
            tensor = this._tf.tensor2d(vector, [1, vector.length]);
          }
        } else {
          const extracted = await this._extractNormalizedEmbeddingAsync(source);
          tensor = extracted.tensor;
          vector = extracted.vector;
        }

        const k = this.getEffectiveK();

        // 1. Official @tensorflow-models/knn-classifier prediction
        let knnVoteSecret = null;
        let knnLabel = CLASS_OTHER;
        if (this.classifier && tensor && this.classifier.getNumClasses() >= 2) {
          const knnRes = await this.classifier.predictClass(tensor, k);
          knnVoteSecret =
            knnRes.confidences && knnRes.confidences[CLASS_SECRET] !== undefined
              ? knnRes.confidences[CLASS_SECRET]
              : 0;
          knnLabel = knnRes.label;
        }

        // 2. Exact cosine similarity scan across stored normalized embeddings
        const secretSims = [];
        const otherSims = [];
        const allCandidates = [];

        for (let i = 0; i < secrets.length; i++) {
          const sim = dotProduct(vector, secrets[i].vector);
          secretSims.push(sim);
          allCandidates.push({
            id: secrets[i].id,
            label: CLASS_SECRET,
            sim,
            thumbnail: secrets[i].thumbnail,
            index: i,
          });
        }
        for (let i = 0; i < others.length; i++) {
          const sim = dotProduct(vector, others[i].vector);
          otherSims.push(sim);
          allCandidates.push({
            id: others[i].id,
            label: CLASS_OTHER,
            sim,
            thumbnail: others[i].thumbnail,
            index: i,
          });
        }

        secretSims.sort((a, b) => b - a);
        otherSims.sort((a, b) => b - a);
        allCandidates.sort((a, b) => b.sim - a.sim);

        const topNeighbors = allCandidates.slice(0, k);

        // Fallback KNN vote count if running headless in pure JS unit tests without tf
        if (knnVoteSecret === null) {
          let sVotes = 0;
          for (let i = 0; i < topNeighbors.length; i++) {
            if (topNeighbors[i].label === CLASS_SECRET) sVotes++;
          }
          knnVoteSecret = sVotes / topNeighbors.length;
          knnLabel = knnVoteSecret > 0.5 ? CLASS_SECRET : CLASS_OTHER;
        }

        // 3. Temperature-scaled distance-weighted KNN vote
        const maxNeighborSim = topNeighbors[0] ? topNeighbors[0].sim : 0;
        const tauKnn = 0.05;
        let wSecret = 0;
        let wTotal = 0;
        for (let i = 0; i < topNeighbors.length; i++) {
          const w = Math.exp((topNeighbors[i].sim - maxNeighborSim) / tauKnn);
          wTotal += w;
          if (topNeighbors[i].label === CLASS_SECRET) wSecret += w;
        }
        const weightedKnnSecret = wTotal > 0 ? wSecret / wTotal : 0;

        // 4. Mean top-M cosine similarity to 'secret' vs 'other'
        const topM = Math.max(1, Math.min(5, Math.ceil(k / 2)));
        const simSecret = mean(secretSims.slice(0, Math.min(topM, secretSims.length)));
        const simOther = mean(otherSims.slice(0, Math.min(topM, otherSims.length)));
        const marginProb = sigmoid((simSecret - simOther) / 0.045);

        // 5. Calibrated Open-Set Similarity Gate
        let simGate = 1.0;
        if (this.config.useOpenSetGate) {
          const cal = this.calibration || this.calibrate();
          const simCeil = cal ? cal.simCeil : 0.68;
          const simFloor = cal ? cal.simFloor : 0.46;
          if (simSecret >= simCeil) {
            simGate = 1.0;
          } else if (simSecret <= simFloor) {
            simGate = 0.15;
          } else {
            const t = (simSecret - simFloor) / Math.max(simCeil - simFloor, 1e-5);
            // Smoothstep interpolation between 0.15 and 1.0
            const smooth = t * t * (3 - 2 * t);
            simGate = 0.15 + 0.85 * smooth;
          }
        }

        const rawCombined =
          0.45 * knnVoteSecret + 0.35 * weightedKnnSecret + 0.20 * marginProb;
        const matchScore = clamp(rawCombined * simGate, 0, 1);

        // 6. Exponential Moving Average (EMA) temporal smoothing
        const alpha = this.config.emaAlpha;
        this.smoothedScore =
          this.lastPrediction === null
            ? matchScore
            : alpha * matchScore + (1 - alpha) * this.smoothedScore;

        const isMatch = this.smoothedScore >= this.config.threshold;
        this.lastInferenceMs = performance.now() - t0;

        const topSecretMatches = allCandidates
          .filter((c) => c.label === CLASS_SECRET)
          .slice(0, 3)
          .map((c) => ({
            id: c.id,
            sim: Number(c.sim.toFixed(4)),
            thumbnail: c.thumbnail,
          }));

        const result = {
          ready: true,
          label: isMatch ? CLASS_SECRET : CLASS_OTHER,
          rawKnnLabel: knnLabel,
          matchScore: Number(matchScore.toFixed(4)),
          smoothedScore: Number(this.smoothedScore.toFixed(4)),
          isMatch,
          threshold: this.config.threshold,
          effectiveK: k,
          knnVoteSecret: Number(knnVoteSecret.toFixed(4)),
          weightedKnnSecret: Number(weightedKnnSecret.toFixed(4)),
          marginProb: Number(marginProb.toFixed(4)),
          simSecret: Number(simSecret.toFixed(4)),
          simOther: Number(simOther.toFixed(4)),
          simGate: Number(simGate.toFixed(4)),
          inferenceMs: Number(this.lastInferenceMs.toFixed(1)),
          topSecretMatches,
          nearestNeighbors: topNeighbors.slice(0, 5).map((n) => ({
            id: n.id,
            label: n.label,
            sim: Number(n.sim.toFixed(4)),
          })),
        };

        this.lastPrediction = result;
        return result;
      } finally {
        if (tensor) tensor.dispose();
      }
    }

    /**
     * Post-round explainability helper: runs MobileNet's pretrained ImageNet classifier
     * on two snapshot canvases/images (Team A's Secret Sign vs Team B's Trick Shot)
     * and computes their direct cosine similarity in MobileNet feature space.
     */
    async explainComparison(secretImageEl, trickImageEl) {
      if (!this.isLoaded || !this.net) return null;

      let secEmb = null;
      let trkEmb = null;
      try {
        let directCosineSimilarity = null;
        if (secretImageEl && trickImageEl) {
          secEmb = await this._extractNormalizedEmbeddingAsync(secretImageEl);
          trkEmb = await this._extractNormalizedEmbeddingAsync(trickImageEl);
          directCosineSimilarity = Number(
            dotProduct(secEmb.vector, trkEmb.vector).toFixed(4)
          );
        }

        const secretTopFeatures = secretImageEl
          ? await this.net.classify(secretImageEl, 3)
          : [];
        const trickTopFeatures = trickImageEl
          ? await this.net.classify(trickImageEl, 3)
          : [];

        return {
          directCosineSimilarity,
          secretTopFeatures,
          trickTopFeatures,
        };
      } finally {
        if (secEmb && secEmb.tensor) secEmb.tensor.dispose();
        if (trkEmb && trkEmb.tensor) trkEmb.tensor.dispose();
      }
    }

    /**
     * Returns live TensorFlow.js memory & engine diagnostics for booth telemetry.
     */
    getDiagnostics() {
      const mem = this._tf && typeof this._tf.memory === 'function' ? this._tf.memory() : null;
      return {
        isLoaded: this.isLoaded,
        backend: this.backend,
        modelInfo: this.modelInfo,
        embeddingDim: this.embeddingDim,
        numTensors: mem ? mem.numTensors : 0,
        numBytes: mem ? mem.numBytes : 0,
        lastInferenceMs: Number(this.lastInferenceMs.toFixed(1)),
        counts: this.getCounts(),
        effectiveK: this.getEffectiveK(),
        config: { ...this.config },
        calibration: this.calibration,
      };
    }

    dispose() {
      if (this.classifier) {
        this.classifier.dispose();
        this.classifier = null;
      }
      this.examples[CLASS_SECRET] = [];
      this.examples[CLASS_OTHER] = [];
      this.isLoaded = false;
    }
  }

  MLEngine.CLASS_SECRET = CLASS_SECRET;
  MLEngine.CLASS_OTHER = CLASS_OTHER;

  return MLEngine;
});
