// Core KMuzix progression stages, scoring math, fuzzy matching & deterministic Daily 5 engine

export const STAGES = [
  { index: 0, seconds: 0.1, label: '0.1s', idLabel: '0,1d', pctWidth: 9.5,  basePoints: 1000, emoji: '⚡' },
  { index: 1, seconds: 0.5, label: '0.5s', idLabel: '0,5d', pctWidth: 11.5, basePoints: 800,  emoji: '🟩' },
  { index: 2, seconds: 2.0, label: '2s',   idLabel: '2d',   pctWidth: 19,   basePoints: 600,  emoji: '🟨' },
  { index: 3, seconds: 8.0, label: '8s',   idLabel: '8d',   pctWidth: 31,   basePoints: 400,  emoji: '🟧' },
  { index: 4, seconds: 15.0, label: '15s', idLabel: '15d',  pctWidth: 29,   basePoints: 200,  emoji: '🟥' },
];

export const DIFFICULTIES = ['easy', 'medium', 'hard', 'expert', 'impossible'];

export const DIFF_MULTIPLIERS = {
  easy: 1.0,
  medium: 1.1,
  hard: 1.2,
  expert: 1.3,
  impossible: 1.4,
};

// Daily 5 max total = 1000 + 1100 + 1200 + 1300 + 1400 = 6000 pts
export function calculateRoundScore({ stageIndex, difficulty = 'medium', streak = 0, mode = 'unlimited' }) {
  const stage = STAGES[stageIndex] || STAGES[STAGES.length - 1];
  const mult = DIFF_MULTIPLIERS[difficulty] || 1.0;
  const base = Math.round(stage.basePoints * mult);
  if (mode === 'daily' || mode === 'archive' || mode === 'party') {
    return { total: base, base, streakBonus: 0, mult };
  }
  const streakBonus = mode === 'survival'
    ? Math.min(streak, 10) * 100
    : Math.min(streak, 8) * 50;
  return { total: base + streakBonus, base, streakBonus, mult };
}

// Compute visual proportional X position (0..100%) for any playback time t in [0..15]
// Uses smooth piecewise mapping matching STAGES pctWidth so 0.1s is visible & crisp yet clearly a sliver vs 8s/15s
export function timeToProgressPct(seconds) {
  const s = Math.max(0, Math.min(15, seconds));
  let accPct = 0;
  let prevTime = 0;
  for (const st of STAGES) {
    if (s <= st.seconds) {
      const span = st.seconds - prevTime;
      const frac = span > 0 ? (s - prevTime) / span : 1;
      return accPct + frac * st.pctWidth;
    }
    accPct += st.pctWidth;
    prevTime = st.seconds;
  }
  return 100;
}

// Inverse piecewise mapping: convert waveform X percentage (0..100%) back to seconds [0..15]
export function progressPctToTime(pct) {
  const p = Math.max(0, Math.min(100, pct));
  let accPct = 0;
  let prevTime = 0;
  for (const st of STAGES) {
    if (p <= accPct + st.pctWidth) {
      const frac = st.pctWidth > 0 ? (p - accPct) / st.pctWidth : 0;
      return prevTime + frac * (st.seconds - prevTime);
    }
    accPct += st.pctWidth;
    prevTime = st.seconds;
  }
  return 15;
}

export function stageEndPct(stageIndex) {
  let pct = 0;
  for (let i = 0; i <= stageIndex && i < STAGES.length; i++) {
    pct += STAGES[i].pctWidth;
  }
  return Math.min(100, pct);
}

// Unicode-safe string normalization for ultra-accurate yet forgiving guess evaluation
export function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/['’`´]/g, '')
    // Strip parenthetical/bracketed edition tags like (Remastered), (feat. ...), [Radio Edit], (Clean)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    // Strip trailing hyphenated edition tags (never wiping standalone titles like "Clean")
    .replace(/\s+[-–—]\s*(?:\d{4}\s*)?(?:remaster(?:ed)?|radio edit|single version|album version|original mix|explicit|clean|deluxe|bonus track).*$/i, '')
    // Strip inline featuring credits only with clear word boundary
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, '')
    // Preserve Unicode letters & numbers (Latin, Japanese, Korean, Chinese, etc.)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function primaryArtistName(artist) {
  const raw = String(artist || '').trim();
  if (!raw) return '';
  // Require punctuation or whitespace-delimited connectors so words like "Daft Punk", "Taylor Swift", "EXO", "Tipe-X" stay intact
  const primary = raw.split(/\s*(?:,|&|\+|\/)\s*|\s+(?:feat\.?|ft\.?|featuring|x|with)\s+/i)[0];
  return normalizeText(primary);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const temp = dp[i];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[a.length];
}

function isStrongSubstringMatch(guess, target) {
  if (!guess || !target) return false;
  if (guess === target) return true;
  // Require meaningful length & coverage ratio so short snippets like "he"/"in"/"the" never win!
  const minLen = Math.max(4, Math.ceil(target.length * 0.65));
  if (guess.includes(target) && target.length >= 4) {
    // Guess has extra words (e.g. "bohemian rhapsody queen") — ensure target appears as a full phrase/boundary
    const wordsG = guess.split(' ');
    const wordsT = target.split(' ');
    if (wordsT.every((w) => wordsG.includes(w))) return true;
  }
  if (target.includes(guess) && guess.length >= minLen) {
    // Guess is a substantial prefix/phrase of a longer title
    const idx = target.indexOf(guess);
    const atWordStart = idx === 0 || target[idx - 1] === ' ';
    const atWordEnd = idx + guess.length === target.length || target[idx + guess.length] === ' ';
    if (atWordStart && atWordEnd) return true;
    if (idx === 0 && guess.length >= Math.ceil(target.length * 0.78)) return true;
  }
  return false;
}

export function evaluateGuess(guessTrack, targetTrack, easySearch = true) {
  if (!guessTrack || !targetTrack) return { status: 'wrong' };

  // 1. Exact Apple Music trackId match
  if (guessTrack.id && targetTrack.id && String(guessTrack.id) === String(targetTrack.id)) {
    return { status: 'correct' };
  }

  // Support raw "Title - Artist" or "Title — Artist" typed directly without dropdown selection
  let rawTitle = guessTrack.title || '';
  let rawArtist = guessTrack.artist || '';
  if (!rawArtist && /\s+[-–—]\s+/.test(rawTitle)) {
    const parts = rawTitle.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
      rawTitle = parts[0].trim();
      rawArtist = parts.slice(1).join(' ').trim();
    }
  }

  const gTitle = normalizeText(rawTitle);
  const tTitle = normalizeText(targetTrack.title);
  const gArtist = primaryArtistName(rawArtist);
  const tArtist = primaryArtistName(targetTrack.artist);

  const sameArtist =
    Boolean(gArtist && tArtist) &&
    (gArtist === tArtist ||
      (gArtist.length >= 3 && tArtist.length >= 3 && (gArtist.includes(tArtist) || tArtist.includes(gArtist))) ||
      (easySearch && Math.min(gArtist.length, tArtist.length) >= 4 && levenshtein(gArtist, tArtist) <= (tArtist.length >= 8 ? 2 : 1)));

  // 2. Same normalized title (handles deluxe/remaster/single duplicate IDs from iTunes!)
  if (gTitle && tTitle && gTitle === tTitle) {
    if (!gArtist || sameArtist) return { status: 'correct' };
  }

  // 3. Fuzzy title match when Easy Search is enabled
  if (easySearch && gTitle && tTitle) {
    const maxDist = tTitle.length >= 10 ? 2 : tTitle.length >= 5 ? 1 : 0;
    const lenRatioOk = gTitle.length >= Math.max(2, tTitle.length - maxDist);
    const closeTitle =
      (lenRatioOk && levenshtein(gTitle, tTitle) <= maxDist) ||
      isStrongSubstringMatch(gTitle, tTitle);
    if (closeTitle && (!gArtist || sameArtist)) {
      return { status: 'correct' };
    }
  }

  // 4. Warm match: right artist, wrong track!
  if (sameArtist) {
    return { status: 'warm-artist', artist: targetTrack.artist };
  }

  // Also detect if user typed ONLY the right artist name directly into the box
  if (!gArtist && gTitle && tArtist && gTitle.length >= 3 && (gTitle === tArtist || (easySearch && tArtist.length >= 5 && levenshtein(gTitle, tArtist) <= 1))) {
    return { status: 'warm-artist', artist: targetTrack.artist };
  }

  return { status: 'wrong' };
}

// Deterministic UTC Daily 5 selection using Mulberry32 PRNG
export function getUtcDateKey(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getPastUtcDates(count = 30) {
  const out = [];
  const now = new Date();
  for (let i = 1; i <= count; i++) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    out.push(getUtcDateKey(dt));
  }
  return out;
}

export function getDailyCountdown() {
  const now = new Date();
  const nextUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0);
  const diff = Math.max(0, Math.floor((nextUtc - now.getTime()) / 1000));
  const h = String(Math.floor(diff / 3600)).padStart(2, '0');
  const m = String(Math.floor((diff % 3600) / 60)).padStart(2, '0');
  const s = String(diff % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function hashDateString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getDaily5Tracks(catalog, dateKey) {
  const rng = mulberry32(hashDateString(`songpulse-daily5-${dateKey}`));
  const picked = [];
  const usedIds = new Set();
  const usedArtists = new Set();

  for (const diff of DIFFICULTIES) {
    let pool = catalog.filter(
      (s) => s.difficulty === diff && !usedIds.has(s.id) && !usedArtists.has(primaryArtistName(s.artist))
    );
    if (!pool.length) {
      pool = catalog.filter((s) => s.difficulty === diff && !usedIds.has(s.id));
    }
    if (!pool.length) {
      pool = catalog.filter((s) => !usedIds.has(s.id));
    }
    if (!pool.length) break;
    const choice = pool[Math.floor(rng() * pool.length)];
    picked.push(choice);
    usedIds.add(choice.id);
    usedArtists.add(primaryArtistName(choice.artist));
  }
  return picked;
}

// Opaque Challenge Link codec (hides title in URL so friends can't peek!)
export function encodeChallengePayload({ id, stageIndex = null, score = 0, won = false, cueMode = 'smart' }) {
  const payload = JSON.stringify({ i: id, s: stageIndex, p: score, w: won ? 1 : 0, c: cueMode === 'start' ? 1 : 0 });
  const encoded = btoa(unescape(encodeURIComponent(payload)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const url = new URL(window.location.href);
  url.hash = `c=${encoded}`;
  return url.toString();
}

export function decodeChallengeHash(hashStr) {
  try {
    const match = String(hashStr || '').match(/c=([A-Za-z0-9\-_]+)/);
    if (!match) return null;
    let b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const json = decodeURIComponent(escape(atob(b64)));
    const obj = JSON.parse(json);
    if (!obj || !obj.i) return null;
    return {
      id: obj.i,
      challengerStage: typeof obj.s === 'number' ? obj.s : null,
      challengerScore: Number(obj.p || 0),
      challengerWon: Boolean(obj.w),
      cueMode: obj.c ? 'start' : 'smart',
    };
  } catch {
    return null;
  }
}

export function formatStageResultGrid(attempts, wonStageIndex) {
  return STAGES.map((st, idx) => {
    if (wonStageIndex === idx) return st.emoji;
    const att = attempts.find((a) => a.stageIndex === idx);
    if (!att) return '⬜';
    if (att.type === 'warm-artist') return '🟧';
    if (att.type === 'wrong') return '🟥';
    return '⬛';
  }).join('');
}
