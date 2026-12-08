# Fool the Machine — Core ML / Computer Vision Prototype

A client-side transfer-learning booth game built with **JavaScript**, **TensorFlow.js**, a pretrained **MobileNet** feature extractor, and a **KNN Classifier** — running entirely in Chrome on a single laptop with **no server, no paid AI service, and no dedicated GPU**.

---

## Quick Start

1. **Direct launch (zero server):** Open `index.html` directly in Google Chrome (grant webcam access when prompted; if no webcam is attached, it automatically boots into the built-in **Simulated Test Feed**).
2. **Optional local static server:**
   ```bash
   node -e "const http=require('http'),fs=require('fs'),p=require('path');http.createServer((q,r)=>{let f=p.join('.',q.url==='/'?'index.html':q.url);fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);return r.end();}r.writeHead(200,{'Content-Type':f.endsWith('.css')?'text/css':f.endsWith('.js')?'text/javascript':'text/html'});r.end(d);});}).listen(8080,()=>console.log('http://localhost:8080'))"
   ```

---

## 3-Minute Booth Round Flow

1. **Minute 1 — Team A (Teachers) [`TEACH`, ~60s]:**
   - Team B looks away while Team A captures **≥20 shots** of `"Secret Sign"` (hold button or `S` key) and **≥20 shots** of `"Everything Else"` (hold button or `E` key: background, neutral pose, and decoy gestures).
   - Instant **Leave-One-Out Cross-Validation (LOOCV)** diagnoses class overlap and pose diversity in `< 3ms`.
2. **Sanity Gate & Blindfold Handoff [`VERIFY` → `HANDOFF`, ~20s]:**
   - Team A verifies the model stays quiet on neutral background (`1s`) and triggers on their Secret Sign (`1s`), saving a reference snapshot before automatically hiding all training thumbnails (**Blindfold Mode**).
3. **Minute 2 — Team B (Tricksters) [`TRICK`, ~60s]:**
   - Team B uses the live **Cold → Warm → Hot** match gauge to steer different gestures or props toward the decision boundary and must **hold steady above threshold for `1.5s`** to trigger a lock-in.
4. **Referee Ruling & Post-Round ML Reveal [`REFEREE_JUDGE` → `REVEAL`, ~20s]:**
   - When triggered, the club referee confirms Team B used **something else** (Team B wins!) or disallows if Team B actually guessed the exact Secret Sign (resuming Team B's timer).
   - Post-round reveal compares snapshots side-by-side with **nearest KNN training frames**, **cosine similarity**, and **MobileNet top-3 ImageNet visual features**.

---

## Core ML / CV Architecture

- **[`js/ml-engine.js`](./js/ml-engine.js) (`FTMMLEngine`)**:
  - Extracts L2-normalized penultimate embeddings (`1280-D` MobileNetV2, fallback `1024-D` MobileNetV1) with explicit `tf.Tensor` disposal (`0` memory leak across rounds).
  - Combines `@tensorflow-models/knn-classifier` vote ratio, temperature-scaled distance-weighted KNN probability, cosine similarity margin, and a **Calibrated Open-Set Similarity Gate** (so out-of-distribution objects don't win by default against an empty wall).
- **[`js/camera.js`](./js/camera.js) (`FTMCamera`)**:
  - Crops a centered **224×224 square ROI target zone** (preventing 16:9 aspect squashing and ignoring booth bystanders at frame edges), tracks `32×32` luminance motion stability, and includes a procedural synthetic camera stream for webcam-free testing.
- **[`js/game-engine.js`](./js/game-engine.js) (`FTMGameEngine`)**:
  - Deterministic round state machine, sustained-hold detector with micro-dip decay, referee ruling hooks, and peer leaderboard event emitter.

---

## Peer Integration API (Team Management & Leaderboard)

The prototype exposes `window.FoolTheMachine` and dispatches `window` CustomEvents so the Team Management / Leaderboard module can integrate without modifying ML internals:

```js
// 1. Start a round with custom team names from Team Management UI
window.FoolTheMachine.startRound({
  teamAName: 'Cyber Ducks',
  teamBName: 'Null Pointers',
});

// 2. Listen for completed round results for the Leaderboard
window.addEventListener('ftm:round-complete', (event) => {
  const result = event.detail;
  console.log(result.winner, result.winnerTeamName, result.reason);
  // result.teamA -> { name, role, secretShots, otherShots, teachTimeSec, loocvAccuracy }
  // result.teamB -> { name, role, trickTimeUsedSec, trickTimeRemainingSec, peakScore, disallowedTriggers }
});
```

---

## Running Automated ML & State-Machine Unit Tests

```bash
node --test tests/ml-and-game.test.js
```
