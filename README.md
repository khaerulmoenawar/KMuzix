# SongPulse — Guess the Song from 0.1 Seconds

A studio-grade progressive audio music quiz inspired by `songspot.net` — built with pure HTML5, Vanilla CSS, ES Modules, and a sample-accurate Web Audio API engine. No API keys, no Spotify/Apple Music subscription, and no build step required.

## Highlights

- **0.1s Progressive Clue Ladder**: `0.1s` (Instinct) → `0.5s` (Texture) → `2s` (Rhythm) → `8s` (Melody) → `15s` (Full Clue) with a true proportional timeline and live decoded PCM waveform.
- **Sample-Accurate Web Audio Engine**: Uses `AudioContext.decodeAudioData()` + micro-fade anti-click envelopes, real **Smart Cue** RMS onset detection (so 0.1s clips never play dead silence), real-time 60fps radial FFT visualizer, and audio-reactive overhead spotlight.
- **494 Verified Studio Tracks + Live Search**: Global Hits (`1960s–2020s`), **Indonesian Pop / Rock / Indie / Nostalgia**, **K-Pop**, Featured Artists, plus **Custom Any Artist Mode** that builds a live playable quiz for literally any artist via Apple Music's public catalog.
- **5 Complete Game Modes**:
  - **Unlimited (Practice)**: Difficulty tiers (`Easy` to `Impossible`), Region, Genre, Era, Featured Artist, Custom Any Artist, and customizable active clue stages ("Guess After").
  - **Daily 5**: Deterministic UTC 5-song ladder (`Easy → Impossible`, up to `6,000 pts`), reset countdown, streak tracking, and local Hall of Fame.
  - **Daily Archive**: Replay past UTC Daily 5 challenges freely without touching your official streak.
  - **Endless Survival**: 3 lives, escalating difficulty, combo multipliers, and personal-best tracking.
  - **Party Mode**: Local pass-and-play multiplayer for 2–8 players with turn handoff gate and 3-tier Podium celebration.
- **Creator & Studio Controls**: Real vs Simple Spotlight, Wide vs **Tight (TikTok/Reels/Shorts)** layout, Studio vs Arcade console styles, Dark & Daylight themes, Bilingual **Bahasa Indonesia & English** 1-click toggle, Friend Challenge links (`#c=...`), and downloadable 1080×1350 PNG Share Cards.

## Run Locally

Because the app uses native ES Modules (`<script type="module">`), serve the folder with any static HTTP server:

```bash
npx serve .
# or
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser.
