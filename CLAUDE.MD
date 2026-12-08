# AGENTS.md — Fool the Machine Project Guidelines

This file defines the coding rules, architecture boundaries, and UX/ML guardrails for **Fool the Machine** — a two-team, ~3-minute AI transfer-learning booth game designed for beginners and non-technical visitors on a single laptop.

---

## 1. Tech Stack & Zero-Server Rules

- **Plain HTML, CSS, and Vanilla JavaScript only.** Do not introduce frontend frameworks (React, Vue, Svelte, Tailwind, etc.), bundlers (Vite, Webpack), TypeScript build steps, or npm runtime dependencies.
- **No backend server or paid AI services.** The entire app must run client-side in Google Chrome on one laptop without a dedicated GPU.
- **Classic `<script>` tags (no ES module `import`/`export`).** Keep scripts in UMD/IIFE format exposing `window.FTM*` globals (and `module.exports` for Node unit tests) so `index.html` works both via `file://` double-click and via any static HTTP server.
- **ML Stack:** Use TensorFlow.js (`@tensorflow/tfjs`), pretrained MobileNet (`@tensorflow-models/mobilenet`), and KNN Classifier (`@tensorflow-models/knn-classifier`) loaded from CDN.

---

## 2. Project Structure & Module Responsibilities

| File | Responsibility |
| --- | --- |
| `index.html` | Single-page minimalist booth UI shell and CDN script loading. |
| `css/prototype.css` | Minimalist blueprint styling, responsive grid, and Settings drawer styles. |
| `js/ml-engine.js` (`FTMMLEngine`) | MobileNet embedding extraction, KNN classification, automatic ambient/peripheral negative sampling, LOOCV calibration, and open-set similarity gating. |
| `js/camera.js` (`FTMCamera`) | Webcam device selection, centered `224×224` square ROI cropping, peripheral background patches, motion sensing, and Simulated Test Feed fallback. |
| `js/game-engine.js` (`FTMGameEngine`) | Round state machine (`TEACH` → `HANDOFF` → `TRICK` → `REFEREE_JUDGE` → `REVEAL`), timers, sustained-hold lock-in, and peer integration events. |
| `js/app.js` | DOM wiring, `requestAnimationFrame` loop, keyboard shortcuts, Settings drawer, and `window.FoolTheMachine` API. |
| `tests/` | Zero-dependency automated tests using Node's built-in `node:test` runner. |

---

## 3. Scope & Peer Integration Boundaries

- **Team Management and Leaderboard are owned by a separate peer.** Do not build multi-team registration flows, bracket managers, or leaderboard tables inside this UI unless explicitly requested.
- **Preserve the integration contract** in `window.FoolTheMachine` and `window` `CustomEvent`s:
  - `window.FoolTheMachine.startRound({ teamAName, teamBName, secretSignName })`
  - `window.FoolTheMachine.getState()` / `getDiagnostics()` / `on(event, handler)`
  - Window events: `ftm:round-start`, `ftm:phase-change`, `ftm:trick-triggered`, `ftm:trick-rejected`, and `ftm:round-complete` (containing `winner`, `winnerTeamName`, `secretSignName`, `reason`, `teamA`, `teamB`, and `snapshots`).

---

## 4. Minimalist Booth UI & UX Guardrails

- **Design for beginners and non-technical booth visitors.** Keep the main view clean, uncluttered, and readable at a glance on standard laptop screens (`1280×720` – `1440×900`) without vertical scrolling.
- **Avoid decorative bloat.** Stick to the clean blueprint layout: top header, team/sign context row, camera viewport with centered dashed square ROI, 3-step pipeline status bar, and at most **3 stacked cards** in the right sidebar (Timer, Primary Action/Meter, Bottom Transition Button).
- **Hide technical complexity in the Settings drawer.** Keep ML telemetry (backend, FPS, inference ms, tensor count, KNN vote %, cosine similarity), camera switching, difficulty/threshold sliders, manual decoy capture, and JSON payloads inside the slide-over `Settings` drawer — never on the main gameplay stage.
- **Enforce Blindfold Mode.** During `HANDOFF`, `TRICK`, and `REFEREE_JUDGE`, Team A's secret sign name and training thumbnails must remain hidden (`Sign: Hidden`), with only a private hold-to-peek option for the club host.
- **Keep keyboard shortcuts safe.** Never let global shortcuts (`Space`, `S`) hijack focused `<input>`, `<select>`, `<textarea>`, `<summary>`, or unrelated `<button>` elements.

---

## 5. Computer Vision & TensorFlow.js Guardrails

- **Zero Tensor Memory Leaks:** Always wrap intermediate tensor ops in `tf.tidy()` and explicitly `.dispose()` every tensor returned by `mobilenet.infer(...)` or `tf.tensor2d(...)` inside `finally` blocks. `tf.memory().numTensors` must remain flat across rounds.
- **Non-Blocking Live Inference:** Use async `await tensor.data()` during live `predict()` loops to avoid stalling the UI thread on integrated laptop GPUs, and guard the loop with an `isPredicting` flag so inference calls never overlap.
- **One-Button Training Ergonomics:** Team A should only need one capture button (`CAPTURE SAMPLE (+3)`, `≥ 20` shots). Automatic ambient + peripheral background sampling with contaminated-frame pruning populates `"everything else"` (`other`) under the hood.
- **Anti-Glitch Triggering:** Keep EMA smoothing and sustained hold-to-trigger (`1.5s` default) to prevent single-frame motion-blur false positives. Always clear both `smoothedScore` and `lastPrediction` inside `resetSmoothing()`.
- **Simulated Camera Fallback:** Keep the built-in procedural Synthetic Test Feed working so anyone can develop and test the full ML pipeline without a physical webcam.

---

## 6. Verification & Testing Rules

- Keep `js/ml-engine.js`, `js/camera.js`, and `js/game-engine.js` testable in plain Node.js without external packages.
- After modifying HTML, CSS, or JS, run syntax checks and the full test suite:
  ```bash
  node --check js/ml-engine.js
  node --check js/camera.js
  node --check js/game-engine.js
  node --check js/app.js
  node --test tests/ml-and-game.test.js tests/ui-dom-audit.test.js
  ```
- Every `document.getElementById(...)` in `js/app.js` must exist in `index.html`, and every CSS class referenced in `index.html` must be defined in `css/prototype.css` (automatically enforced by `tests/ui-dom-audit.test.js`).
