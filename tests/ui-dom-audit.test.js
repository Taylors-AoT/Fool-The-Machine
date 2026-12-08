const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const htmlSource = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'css', 'prototype.css'), 'utf8');
const appSource = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
const mlSource = fs.readFileSync(path.join(ROOT, 'js', 'ml-engine.js'), 'utf8');
const camSource = fs.readFileSync(path.join(ROOT, 'js', 'camera.js'), 'utf8');
const gameSource = fs.readFileSync(path.join(ROOT, 'js', 'game-engine.js'), 'utf8');

test('Static HTML/CSS/JS Integrity: every getElementById in app.js exists in index.html and all CSS classes are defined', () => {
  // 1. Collect all id="..." attributes in index.html
  const htmlIds = new Set();
  const idRegex = /\bid="([^"]+)"/g;
  let match;
  while ((match = idRegex.exec(htmlSource)) !== null) {
    assert.equal(htmlIds.has(match[1]), false, `Duplicate id="${match[1]}" in index.html`);
    htmlIds.add(match[1]);
  }

  // 2. Verify every document.getElementById('...') in app.js exists in index.html
  const jsIdRegex = /getElementById\(['"]([^'"]+)['"]\)/g;
  let checkedCount = 0;
  while ((match = jsIdRegex.exec(appSource)) !== null) {
    checkedCount++;
    assert.equal(
      htmlIds.has(match[1]),
      true,
      `app.js references missing DOM id "#${match[1]}"`
    );
  }
  assert.ok(checkedCount >= 50, `Expected >=50 bound DOM elements, checked ${checkedCount}`);

  // 3. Collect all defined CSS classes in prototype.css and verify HTML classes exist
  const cssClasses = new Set();
  const cssClassRegex = /\.([a-zA-Z0-9_-]+)/g;
  while ((match = cssClassRegex.exec(cssSource)) !== null) {
    cssClasses.add(match[1]);
  }

  const htmlClassAttrRegex = /\bclass="([^"]+)"/g;
  while ((match = htmlClassAttrRegex.exec(htmlSource)) !== null) {
    const tokens = match[1].trim().split(/\s+/);
    for (const cls of tokens) {
      assert.equal(
        cssClasses.has(cls),
        true,
        `index.html uses undefined CSS class ".${cls}"`
      );
    }
  }
});

// Minimal DOM implementation to run real app.js + game-engine.js + camera.js + ml-engine.js end-to-end
function createDomSandbox() {
  const elementsById = new Map();
  const synthButtons = [];

  class ClassList {
    constructor(initial = []) {
      this._set = new Set(initial.filter(Boolean));
    }
    add(...names) {
      names.forEach((n) => this._set.add(n));
    }
    remove(...names) {
      names.forEach((n) => this._set.delete(n));
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) {
          this._set.delete(name);
          return false;
        }
        this._set.add(name);
        return true;
      }
      if (force) this._set.add(name);
      else this._set.delete(name);
      return Boolean(force);
    }
    contains(name) {
      return this._set.has(name);
    }
    toString() {
      return Array.from(this._set).join(' ');
    }
  }

  function makeMockCanvasCtx() {
    return {
      fillStyle: '#000',
      strokeStyle: '#fff',
      lineWidth: 1,
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      roundRect() {},
      rect() {},
      fill() {},
      stroke() {},
      setLineDash() {},
      drawImage() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(120) }),
    };
  }

  class MockElement {
    constructor(tagName, id = '', classes = [], attrs = {}) {
      this.tagName = tagName.toUpperCase();
      this.id = id;
      this._classList = new ClassList(classes);
      this.dataset = { ...attrs.dataset };
      this.style = {};
      this._textContent = String(attrs.textContent ?? '');
      this.innerHTML = '';
      this.value = attrs.value !== undefined ? attrs.value : '';
      this.disabled = Boolean(attrs.disabled);
      this.src = '';
      this.width = Number(attrs.width || 640);
      this.height = Number(attrs.height || 480);
      this.videoWidth = 640;
      this.videoHeight = 480;
      this.readyState = 4;
      this.children = [];
      this._listeners = {};
    }
    get textContent() {
      return this._textContent;
    }
    set textContent(val) {
      this._textContent = val === null || val === undefined ? '' : String(val);
    }
    get classList() {
      return this._classList;
    }
    get className() {
      return this._classList.toString();
    }
    set className(val) {
      this._classList = new ClassList(String(val).split(/\s+/));
    }
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    }
    removeEventListener(type, fn) {
      if (!this._listeners[type]) return;
      this._listeners[type] = this._listeners[type].filter((f) => f !== fn);
    }
    dispatchEvent(ev) {
      const list = this._listeners[ev.type] || [];
      for (const fn of list) fn(ev);
    }
    blur() {
      if (documentObj.activeElement === this) {
        documentObj.activeElement = { tagName: 'BODY' };
      }
    }
    focus() {
      documentObj.activeElement = this;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', preventDefault() {} });
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    removeAttribute(attr) {
      if (attr === 'src') this.src = '';
    }
    getBoundingClientRect() {
      return { width: 640, height: 420 };
    }
    getContext() {
      return makeMockCanvasCtx();
    }
    toDataURL() {
      return 'data:image/jpeg;base64,mockframe';
    }
    captureStream() {
      return { getTracks: () => [{ stop() {} }], getVideoTracks: () => [{}] };
    }
    play() {
      return Promise.resolve();
    }
  }

  // Parse all elements with IDs and .synth-btn buttons from real index.html
  const tagRegex = /<([a-zA-Z0-9]+)\b([^>]*)>/g;
  let m;
  while ((m = tagRegex.exec(htmlSource)) !== null) {
    const tag = m[1];
    const attrStr = m[2];
    const idMatch = /\bid="([^"]+)"/.exec(attrStr);
    const classMatch = /\bclass="([^"]+)"/.exec(attrStr);
    const valMatch = /\bvalue="([^"]*)"/.exec(attrStr);
    const patMatch = /\bdata-pattern="([^"]+)"/.exec(attrStr);
    const disabled = /\bdisabled\b/.test(attrStr);

    const classes = classMatch ? classMatch[1].trim().split(/\s+/) : [];
    const el = new MockElement(tag, idMatch ? idMatch[1] : '', classes, {
      value: valMatch ? valMatch[1] : '',
      disabled,
      dataset: patMatch ? { pattern: patMatch[1] } : {},
    });
    if (idMatch) elementsById.set(idMatch[1], el);
    if (classes.includes('synth-btn')) synthButtons.push(el);
  }

  const winListeners = {};
  let patternVecScale = 0.2;

  const mockTf = {
    _tensors: 0,
    ready: async () => {},
    getBackend: () => 'webgl',
    setBackend: async () => {},
    memory: () => ({ numTensors: mockTf._tensors, numBytes: 0 }),
    scalar: (v) => v,
    zeros: () => {
      mockTf._tensors++;
      return { dispose: () => mockTf._tensors-- };
    },
    tensor2d: (arr) => {
      mockTf._tensors++;
      const copy = Float32Array.from(arr);
      return {
        dataSync: () => copy,
        data: async () => copy,
        dispose: () => mockTf._tensors--,
      };
    },
    tidy: (fn) => fn(),
  };

  const mockMobilenet = {
    load: async () => ({
      infer: () => {
        const vec = new Float32Array(32);
        for (let i = 0; i < 32; i++) {
          vec[i] = i < 16 ? patternVecScale : 1 - patternVecScale;
        }
        const obj = {
          reshape: () => obj,
          norm: () => ({ maximum: () => Math.hypot(...vec) }),
          div: (n) => {
            mockTf._tensors++;
            const out = Float32Array.from(vec, (x) => x / n);
            return {
              dataSync: () => out,
              data: async () => out,
              dispose: () => mockTf._tensors--,
            };
          },
          data: async () => vec,
          dispose: () => {},
        };
        return obj;
      },
      classify: async () => [{ className: 'thumbs up sign', probability: 0.77 }],
    }),
  };

  const mockKnn = {
    create: () => {
      const store = {};
      return {
        addExample(t, label) {
          if (!store[label]) store[label] = [];
          store[label].push(t.dataSync());
        },
        getNumClasses: () => Object.keys(store).length,
        getClassExampleCount: () =>
          Object.fromEntries(Object.entries(store).map(([k, v]) => [k, v.length])),
        async predictClass(t, k = 11) {
          const v = t.dataSync();
          const all = [];
          for (const [label, arr] of Object.entries(store)) {
            for (const ex of arr) {
              let dot = 0;
              for (let i = 0; i < v.length; i++) dot += v[i] * ex[i];
              all.push({ label, dot });
            }
          }
          all.sort((a, b) => b.dot - a.dot);
          const top = all.slice(0, Math.min(k, all.length));
          const s = top.filter((x) => x.label === 'secret').length;
          return {
            label: s > top.length / 2 ? 'secret' : 'other',
            confidences: { secret: s / top.length, other: 1 - s / top.length },
          };
        },
        clearClass(l) {
          delete store[l];
        },
        clearAllClasses() {
          for (const k of Object.keys(store)) delete store[k];
        },
        dispose() {},
      };
    },
  };

  const windowObj = {
    tf: mockTf,
    mobilenet: mockMobilenet,
    knnClassifier: mockKnn,
    navigator: { mediaDevices: {} }, // Triggers clean Synthetic Camera fallback
    performance: { now: () => Date.now() },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    addEventListener(type, fn) {
      if (!winListeners[type]) winListeners[type] = [];
      winListeners[type].push(fn);
    },
    dispatchEvent(ev) {
      const list = winListeners[ev.type] || [];
      for (const fn of list) fn(ev);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
  };

  const documentObj = {
    readyState: 'complete',
    activeElement: { tagName: 'BODY' },
    getElementById: (id) => {
      const found = elementsById.get(id);
      assert.ok(found, `Missing element #${id}`);
      return found;
    },
    querySelectorAll: (sel) => (sel === '.synth-btn' ? synthButtons : []),
    createElement: (tag) => new MockElement(tag),
    addEventListener: () => {},
  };

  windowObj.document = documentObj;
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;

  const ctx = vm.createContext({
    ...windowObj,
    window: windowObj,
    document: documentObj,
    globalThis: windowObj,
    navigator: windowObj.navigator,
    performance: windowObj.performance,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    cancelAnimationFrame: windowObj.cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    console,
    Float32Array,
    Uint8ClampedArray,
    Math,
    Date,
    JSON,
    Promise,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Error,
  });

  vm.runInContext(mlSource, ctx);
  vm.runInContext(camSource, ctx);
  vm.runInContext(gameSource, ctx);
  vm.runInContext(appSource, ctx);

  return {
    ctx,
    elementsById,
    setVisualStimulus(scale) {
      patternVecScale = scale;
    },
    windowObj,
  };
}

test('End-to-End Minimalist UI Controller Audit: full two-team round, settings drawer, reset, peek, and peer events', async () => {
  const { ctx, elementsById, setVisualStimulus, windowObj } = createDomSandbox();

  // Wait for async bootstrap() to complete
  await new Promise((r) => setTimeout(r, 80));

  const ftm = ctx.window.FoolTheMachine;
  assert.ok(ftm, 'window.FoolTheMachine must be exposed');
  assert.equal(ftm.mlEngine.isLoaded, true);

  // 1. Verify initial minimalist Team A Build UI state matches reference mockup
  assert.equal(elementsById.get('team-role-label').textContent, 'TEAM A · BUILDS');
  assert.equal(elementsById.get('team-name-label').textContent, 'Pixel Pals');
  assert.equal(elementsById.get('sign-name-input').value, 'Thumbs up');
  assert.equal(elementsById.get('status-pill').textContent, 'COLLECT 20 SHOTS');
  assert.equal(elementsById.get('timer-value').textContent, '60s');
  assert.equal(elementsById.get('shot-count-num').textContent, '0');
  assert.equal(elementsById.get('btn-capture-burst').textContent, 'CAPTURE SAMPLE (+3)');
  assert.equal(elementsById.get('btn-bottom-action').textContent, 'HAND OFF TO TEAM B →');
  assert.equal(elementsById.get('btn-bottom-action').disabled, true);
  assert.equal(elementsById.get('hand-guide').classList.contains('faded'), false);

  // 2. Edit sign name, verify Enter blurs input, & test Settings drawer open/close via Escape
  elementsById.get('sign-name-input').focus();
  elementsById.get('sign-name-input').value = 'Peace sign';
  elementsById.get('sign-name-input').dispatchEvent({ type: 'input' });
  elementsById.get('sign-name-input').dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    preventDefault() {},
  });
  assert.notEqual(ctx.document.activeElement, elementsById.get('sign-name-input'));

  elementsById.get('btn-open-settings').click();
  assert.equal(elementsById.get('settings-drawer').classList.contains('hidden'), false);
  windowObj.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(elementsById.get('settings-drawer').classList.contains('hidden'), true);

  // 3. Test capturing +3 then Reset shots
  setVisualStimulus(0.9); // Secret sign visual feature vector
  elementsById.get('btn-capture-burst').click();
  await new Promise((r) => setTimeout(r, 280));
  assert.equal(elementsById.get('shot-count-num').textContent, '3');
  assert.equal(elementsById.get('hand-guide').classList.contains('faded'), true);
  assert.equal(elementsById.get('btn-reset-shots').classList.contains('hidden'), false);

  elementsById.get('btn-reset-shots').click();
  assert.equal(elementsById.get('shot-count-num').textContent, '0');
  assert.equal(elementsById.get('hand-guide').classList.contains('faded'), false);
  assert.equal(ftm.game.waitingForFirstShot, true);

  // 4. Capture 7 bursts (+3 * 7 = 21 shots) -> verify 3-step pipeline & READY TO HAND OFF
  setVisualStimulus(0.15); // Record 2 ambient background candidates first
  ftm.mlEngine.recordAmbientCandidate(ftm.camera.captureFrameToROI());
  setVisualStimulus(0.92);
  for (let i = 0; i < 7; i++) {
    elementsById.get('btn-capture-burst').click();
    await new Promise((r) => setTimeout(r, 260));
  }
  assert.equal(elementsById.get('shot-count-num').textContent, '21');
  assert.equal(elementsById.get('status-pill').textContent, 'READY TO HAND OFF');
  assert.equal(elementsById.get('status-pill').classList.contains('ready'), true);
  assert.equal(elementsById.get('pipe-step-3').classList.contains('done'), true);
  assert.equal(elementsById.get('btn-bottom-action').disabled, false);

  // 5. Click HAND OFF TO TEAM B -> verify secret sign name is masked ("Hidden")!
  setVisualStimulus(0.12); // Peripheral background tone
  elementsById.get('btn-bottom-action').click();
  assert.equal(ftm.getState().phase, 'HANDOFF');
  assert.equal(elementsById.get('sign-name-input').classList.contains('hidden'), true);
  assert.equal(elementsById.get('sign-name-static').classList.contains('hidden'), false);
  assert.equal(elementsById.get('sign-name-static').textContent, 'Hidden');
  assert.equal(elementsById.get('view-handoff').classList.contains('hidden'), false);
  assert.equal(elementsById.get('view-teach').classList.contains('hidden'), true);

  // 6. Start Team B Trick Timer -> test live match -> trigger Host Check -> test Hold-to-Peek & Disallow -> Confirm Win!
  let roundCompleteDetail = null;
  windowObj.addEventListener('ftm:round-complete', (ev) => {
    roundCompleteDetail = ev.detail;
  });

  elementsById.get('btn-start-trick').click();
  assert.equal(ftm.getState().phase, 'TRICK');
  assert.equal(elementsById.get('btn-add-decoy').disabled, true, 'Add decoy disabled outside TEACH');
  assert.equal(elementsById.get('team-role-label').textContent, 'TEAM B · TRICKS');
  assert.equal(elementsById.get('match-pct-num').textContent, '0%');

  // Simulate Team B matching for 1.6s -> enters REFEREE_JUDGE
  setVisualStimulus(0.91);
  for (let step = 0; step < 7; step++) {
    const pred = await ftm.mlEngine.predict(ftm.camera.captureFrameToROI());
    ftm.game.processPrediction(pred, 260, () => ftm.camera.captureSnapshot());
  }
  assert.equal(ftm.getState().phase, 'REFEREE_JUDGE');
  assert.equal(elementsById.get('view-judge').classList.contains('hidden'), false);

  // Test Hold-to-Peek button reveals "Peace sign" while held and re-hides on release!
  elementsById.get('btn-bottom-action').dispatchEvent({ type: 'pointerdown' });
  assert.equal(elementsById.get('sign-name-static').textContent, 'Peace sign');
  windowObj.dispatchEvent({ type: 'pointerup' });
  assert.equal(elementsById.get('sign-name-static').textContent, 'Hidden');

  // Test "NO — SAME SIGN (KEEP TRYING)" resets Trick meter cleanly to 0%
  elementsById.get('btn-reject-trick').click();
  assert.equal(ftm.getState().phase, 'TRICK');
  assert.equal(elementsById.get('match-pct-num').textContent, '0%');

  // Trigger second time with valid lookalike and click "YES — TEAM B FOOLED IT!"
  for (let step = 0; step < 7; step++) {
    const pred = await ftm.mlEngine.predict(ftm.camera.captureFrameToROI());
    ftm.game.processPrediction(pred, 260, () => ftm.camera.captureSnapshot());
  }
  assert.equal(ftm.getState().phase, 'REFEREE_JUDGE');
  elementsById.get('btn-confirm-trick').click();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(ftm.getState().phase, 'REVEAL');
  assert.equal(elementsById.get('view-reveal').classList.contains('hidden'), false);
  assert.equal(elementsById.get('sign-name-static').textContent, 'Peace sign');
  assert.ok(roundCompleteDetail, 'ftm:round-complete event must fire');
  assert.equal(roundCompleteDetail.winner, 'teamB');
  assert.equal(roundCompleteDetail.secretSignName, 'Peace sign');

  // 7. Click PLAY NEXT ROUND -> resets cleanly to Team A Build standby
  elementsById.get('btn-bottom-action').click();
  assert.equal(ftm.getState().phase, 'TEACH');
  assert.equal(elementsById.get('shot-count-num').textContent, '0');
  assert.equal(elementsById.get('btn-bottom-action').disabled, true);
  assert.equal(windowObj.tf._tensors, 0, 'Zero leaked TF tensors after complete UI lifecycle');
});
