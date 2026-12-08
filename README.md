# Fool the Machine — Minimalist Booth Game (MobileNet + KNN)

A beginner-friendly, two-team transfer-learning booth game built with **JavaScript**, **TensorFlow.js**, a pretrained **MobileNet** feature extractor, and a **KNN Classifier** — running entirely in Chrome on a single laptop with **no server, no paid AI service, and no dedicated GPU**.

---

## Quick Start

1. **Direct launch (zero server):** Open `index.html` directly in Google Chrome (grant webcam access when prompted; if no webcam is connected, it automatically boots into the **Simulated Test Feed**).
2. **Optional local static server:**
   ```bash
   node -e "const http=require('http'),fs=require('fs'),p=require('path');http.createServer((q,r)=>{let f=p.join('.',q.url==='/'?'index.html':q.url.split('?')[0]);fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);return r.end();}r.writeHead(200,{'Content-Type':f.endsWith('.css')?'text/css':f.endsWith('.js')?'text/javascript':'text/html'});r.end(d);});}).listen(8080,()=>console.log('http://localhost:8080'))"
   ```

---

## 3-Minute Booth Gameplay Flow

1. **Minute 1 — Team A Builds (`TEACH`, 60s):**
   - Team A optionally names their sign (e.g., `Sign: Thumbs up`), places it inside the centered dashed target square, and clicks **`CAPTURE SAMPLE (+3)`** (or presses `Space` / `S`) until reaching **20+ shots**.
   - The 60-second Build Timer starts automatically on Team A's first capture.
   - Background/negative embeddings (`"everything else"`) are collected and pruned automatically from ambient frames and outer peripheral background regions so beginners never have to manually train a second class.
   - Once **20+ shots** are captured, the pipeline bar completes (`1. Training shots` → `2. Embeddings` → `3. Model ready`) and **`HAND OFF TO TEAM B →`** unlocks.
2. **Team Handoff (`HANDOFF`):**
   - Team A's sign name is automatically masked (`Sign: Hidden`) so Team B cannot peek while stepping up to the camera.
3. **Minute 2 — Team B Tricks (`TRICK`, 60s):**
   - Team B tries different gestures or props to reach the match goal (`72%` default) and **hold steady for `1.5s`**.
4. **Host Check & Reveal (`REFEREE_JUDGE` → `REVEAL`):**
   - When the AI triggers, the clock pauses so the club host can confirm Team B used **something else** (`YES — TEAM B FOOLED IT!`) or disallow if they copied Team A's exact sign (`NO — SAME SIGN`). Hosts can press and hold **`HOLD TO PEEK TEAM A'S SIGN`** to check privately.
   - The Reveal card shows Team A's sign vs. Team B's trick side-by-side along with an optional plain-English `"Why did the AI see this?"` breakdown.
5. **Host & AI Settings Drawer (`Settings`):**
   - Tucked away in the top-right `Settings` drawer: Team names, camera selector (including Simulated Test Feed), mirror toggle, AI difficulty/threshold/hold sliders, optional manual `+ Capture Background / Decoy (+3)`, and live ML diagnostics.

---

## Peer Integration API (Team Management & Leaderboard)

`window.FoolTheMachine` and `window` CustomEvents allow the Team Management / Leaderboard module to integrate cleanly:

```js
// Start a round with custom team names
window.FoolTheMachine.startRound({
  teamAName: 'Pixel Pals',
  teamBName: 'Tricksters',
  secretSignName: 'Thumbs up',
});

// Subscribe to completed round results for the Leaderboard
window.addEventListener('ftm:round-complete', (event) => {
  const result = event.detail;
  console.log(result.winner, result.winnerTeamName, result.secretSignName, result.reason);
});
```

---

## Automated Tests

```bash
node --test tests/ml-and-game.test.js tests/ui-dom-audit.test.js
```
