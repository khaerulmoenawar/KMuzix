# KMusic — Guess the Song from 0.1s

Progressive 0.1-second audio music quiz with an expandable Apple Music catalog, **KMode** personal playlists, **Cross-Device Cloud Accounts**, **Official PvP Ranked 1v1**, and **Real-Time Online Multiplayer** (1v1 Duels & 2–16 Player Party Rooms).

## Highlights

- **Real-Time Online Multiplayer (Supabase Realtime + WebRTC fallback)**:
  - **Official PvP Ranked 1v1** with ELO rating, 7 divisions (`Bronze` to `Grandmaster`), Realtime Auto-Matchmaking, Global Top 50 Leaderboard, and direct 6-character challenge codes (`#ranked=XXXXXX`).
  - **Custom Rooms (1v1 & 2–16 Player Party)** with 3 rulesets: **Speed Race**, **First-to-Buzz**, and **Knockout Royale**.
  - **Anti-Spoiler Host Authority**: Song titles & artwork are never sent until the round finishes. Includes synchronized audio pre-buffering, `3-2-1` countdown, live typing telemetry, floating reactions, and instant Rematch.
  - **Practice 1v1**: Play offline against *Raka* (920 ELO), *Nadia* (1260 ELO), or *Reza* (1620 ELO).
- **KMode — Personal Playlist Arena**:
  - Build custom quizzes from Apple Music search, albums, Spotify/YouTube/Deezer links, or CSV/TXT/M3U/JSON imports, plus shareable `#kmode=` playlist links.
- **0.1s Progressive Audio Engine**:
  - Sample-accurate `0.1s → 0.5s → 2s → 8s → 15s` slicing via Web Audio API with **Smart Cue** onset detection, PCM waveform, radial visualizer, and adaptive performance (`Auto` / `High` / `Smooth`) for 60–240Hz displays and mobile devices.
- **Solo & Social Modes**:
  - **Free Play** (expandable catalog + Quick Mixes + Any Artist mode), **Daily 5**, **Archive**, **Survival (3 lives)**, **Pass & Play**, bilingual **ID / EN** switch, **Dark & Light** themes, and downloadable **1080×1350 PNG Share Cards**.

## Run Locally

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser (or deploy directly as a static site on Vercel, Netlify, or GitHub Pages).
