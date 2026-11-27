# SongPulse — Guess the Song from 0.1s & Real-Time Online Versus

A studio-grade progressive audio music quiz inspired by `songspot.net`, expanded with **real-time WebRTC P2P online multiplayer (1v1 Duels & 2–16 Player Party Rooms)**, AI Rival sparring, ELO rank tiers, and a 494-track verified Global + Indonesian + K-Pop catalog. Built with pure HTML5, Vanilla CSS, ES Modules, and Web Audio API — **zero backend, zero API keys, zero subscription required**.

## Highlights

- **Real-Time Online Multiplayer (WebRTC P2P via PeerJS)**:
  - **1v1 Head-to-Head Duels** & **Online Party Rooms (2–16 players)** with instant 6-character room codes & deep-link invites (`#room=XXXXXX`).
  - **3 Online Rulesets**:
    - **Speed Race**: Same song, own pace (`0.1s → 15s`), speed + first-solve bonus, and tense 8-second sudden countdown when the first player locks in.
    - **First-to-Buzz**: Synchronized clue progression for everyone — fastest correct ear steals the round immediately.
    - **Knockout Royale**: 2 lives each; miss a song and lose a heart until the last ear standing takes the trophy.
  - **Anti-Spoiler Host Authority**: Song titles & artwork are never transmitted to guests until the round finishes. Includes synchronized audio pre-buffering, `3-2-1` countdown, clock offset sync, live typing/stage telemetry, latency ping, floating emoji reactions (`🔥 ⚡ 😱 💀 👏`), 3-tier Podium, **ELO rating progression**, and 1-click Rematch.
  - **AI Rival 1v1 Sparring**: Practice real-time 1v1 Versus instantly against *DJ Santai* (920 ELO), *Vinyl Hunter* (1260 ELO), or *0.1s Cyborg* (1620 ELO).
- **0.1s Progressive Studio Audio Engine**:
  - Sample-accurate `0.1s → 0.5s → 2s → 8s → 15s` slicing via `AudioContext.decodeAudioData()` with anti-click micro-envelopes.
  - Real **Smart Cue** RMS onset detection (zero silent 0.1s openings), 72-bar decoded PCM waveform, 60fps radial FFT visualizer + sweeping circular progress arc, shockwave ripple, and audio-reactive overhead spotlight.
- **494 Verified Studio Tracks + Custom Any Artist Live Mode**:
  - Global Hits (`1960s–2020s`), **134+ Indonesian Classics & Indie Hits**, **K-Pop**, 1-click **Quick Mix Presets**, plus **Any Artist Mode** building live studio quizzes for any musician via Apple Music's public catalog.
- **Complete Solo & Social Suite**:
  - **Unlimited (Practice)**, **Daily 5** (deterministic UTC 5-tier ladder up to `6,000 pts` + local Hall of Fame), **Daily Archive**, **Endless Survival (3 lives)**, **Local Pass & Play (1 Screen)**, **Bilingual ID/EN 1-click switch**, **Tight TikTok/Shorts Layout**, **Studio vs Arcade** styles, **Dark & Daylight** themes, encrypted **Challenge a Friend** links (`#c=...`), and downloadable **1080×1350 PNG Share Cards**.

## Run Locally

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser (or deploy directly as a static site on GitHub Pages, Netlify, or Vercel).
