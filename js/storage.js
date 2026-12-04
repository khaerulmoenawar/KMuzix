// Persistent localStorage state for settings, player profile, stats, ELO, Daily 5, Archive & Hall of Fame

const KEYS = {
  SETTINGS: 'kmuzix_settings_v1',
  PROFILE: 'kmuzix_profile_v1',
  STATS: 'kmuzix_stats_v1',
  DAILY: 'kmuzix_daily_v1',
  ARCHIVE: 'kmuzix_archive_v1',
  LEADERBOARD: 'kmuzix_leaderboard_v1',
};

export const AVATAR_OPTIONS = ['🎧', '🔥', '⚡', '🎸', '🎹', '🎤', '👑', '🦊', '🐉', '👾', '💿', '🌟'];

export const DEFAULT_SETTINGS = {
  lang: 'id',
  theme: 'dark',
  style: 'studio',
  spotlight: 'real',
  layout: 'wide',
  cueMode: 'smart',
  volume: 0.82,
  sfx: true,
  easySearch: true,
  showFps: false,
  perfMode: 'auto',
  enabledStages: [true, true, true, true, true],
};

export const DEFAULT_PROFILE = {
  name: '',
  avatar: '🎧',
};

export const DEFAULT_STATS = {
  played: 0,
  won: 0,
  currentStreak: 0,
  bestStreak: 0,
  dailyStreak: 0,
  bestDailyStreak: 0,
  lastDailyDate: null,
  bestSurvivalScore: 0,
  bestSurvivalCount: 0,
  vsElo: 1000,
  vsPeakElo: 1000,
  vsWins: 0,
  vsLosses: 0,
  vsDraws: 0,
  rankedElo: 1000,
  rankedPeakElo: 1000,
  rankedWins: 0,
  rankedLosses: 0,
  rankedDraws: 0,
  rankedStreak: 0,
  bestRankedStreak: 0,
  placementPlayed: 0,
  stageWins: [0, 0, 0, 0, 0],
  diffWins: { easy: 0, medium: 0, hard: 0, expert: 0, impossible: 0 },
  genreWins: { pop: 0, rock: 0, alternative: 0, hiphop: 0, rnb: 0, electronic: 0, kpop: 0 },
};

const LEGACY_KEYS = {
  [KEYS.SETTINGS]: 'songpulse_settings_v1',
  [KEYS.PROFILE]: 'songpulse_profile_v1',
  [KEYS.STATS]: 'songpulse_stats_v1',
  [KEYS.DAILY]: 'songpulse_daily_v1',
  [KEYS.ARCHIVE]: 'songpulse_archive_v1',
  [KEYS.LEADERBOARD]: 'songpulse_leaderboard_v1',
};

function readJson(key, fallback) {
  try {
    let raw = localStorage.getItem(key);
    if (!raw && LEGACY_KEYS[key]) {
      const legacyRaw = localStorage.getItem(LEGACY_KEYS[key]);
      if (legacyRaw) {
        localStorage.setItem(key, legacyRaw);
        raw = legacyRaw;
      }
    }
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    if (Array.isArray(fallback)) return Array.isArray(parsed) ? parsed : structuredClone(fallback);
    return { ...structuredClone(fallback), ...parsed };
  } catch {
    return structuredClone(fallback);
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function loadSettings() {
  const s = readJson(KEYS.SETTINGS, DEFAULT_SETTINGS);
  if (!Array.isArray(s.enabledStages) || s.enabledStages.length !== 5 || !s.enabledStages.some(Boolean)) {
    s.enabledStages = [true, true, true, true, true];
  }
  return s;
}

export function saveSettings(settings) {
  writeJson(KEYS.SETTINGS, settings);
}

export function loadProfile() {
  const p = readJson(KEYS.PROFILE, DEFAULT_PROFILE);
  if (!p.avatar) p.avatar = '🎧';
  return p;
}

export function saveProfile(profile) {
  writeJson(KEYS.PROFILE, {
    name: String(profile.name || '').trim().slice(0, 20),
    avatar: profile.avatar || '🎧',
  });
}

export function loadStats() {
  const st = readJson(KEYS.STATS, DEFAULT_STATS);
  if (!Array.isArray(st.stageWins) || st.stageWins.length !== 5) st.stageWins = [0, 0, 0, 0, 0];
  st.diffWins = { ...DEFAULT_STATS.diffWins, ...(st.diffWins || {}) };
  st.genreWins = { ...DEFAULT_STATS.genreWins, ...(st.genreWins || {}) };
  if (typeof st.vsElo !== 'number') st.vsElo = 1000;
  if (typeof st.vsPeakElo !== 'number') st.vsPeakElo = st.vsElo;
  if (typeof st.rankedElo !== 'number') st.rankedElo = st.vsElo || 1000;
  if (typeof st.rankedPeakElo !== 'number') st.rankedPeakElo = Math.max(st.rankedElo, st.vsPeakElo || 1000);
  if (typeof st.rankedWins !== 'number') st.rankedWins = 0;
  if (typeof st.rankedLosses !== 'number') st.rankedLosses = 0;
  if (typeof st.rankedDraws !== 'number') st.rankedDraws = 0;
  if (typeof st.rankedStreak !== 'number') st.rankedStreak = 0;
  if (typeof st.bestRankedStreak !== 'number') st.bestRankedStreak = 0;
  if (typeof st.placementPlayed !== 'number') st.placementPlayed = 0;
  return st;
}

export function saveStats(stats) {
  writeJson(KEYS.STATS, stats);
}

export function hydrateLocalFromCloud({ stats = null, settings = null, profile = null } = {}) {
  if (profile) {
    saveProfile({
      name: profile.username || profile.name || '',
      avatar: profile.avatar || '🎧',
    });
  }
  if (stats && typeof stats === 'object') {
    const merged = {
      ...structuredClone(DEFAULT_STATS),
      ...stats,
      diffWins: { ...DEFAULT_STATS.diffWins, ...(stats.diffWins || {}) },
      genreWins: { ...DEFAULT_STATS.genreWins, ...(stats.genreWins || {}) },
    };
    saveStats(merged);
  }
  if (settings && typeof settings === 'object') {
    const mergedSet = { ...structuredClone(DEFAULT_SETTINGS), ...settings };
    if (!Array.isArray(mergedSet.enabledStages) || mergedSet.enabledStages.length !== 5) {
      mergedSet.enabledStages = [true, true, true, true, true];
    }
    saveSettings(mergedSet);
  }
}

export function recordRoundStat({ won, stageIndex, difficulty, genre }) {
  const stats = loadStats();
  stats.played += 1;
  if (won) {
    stats.won += 1;
    stats.currentStreak += 1;
    if (stats.currentStreak > stats.bestStreak) stats.bestStreak = stats.currentStreak;
    if (typeof stageIndex === 'number' && stageIndex >= 0 && stageIndex < 5) {
      stats.stageWins[stageIndex] = (stats.stageWins[stageIndex] || 0) + 1;
    }
    if (difficulty && stats.diffWins[difficulty] !== undefined) {
      stats.diffWins[difficulty] += 1;
    }
    if (genre && stats.genreWins[genre] !== undefined) {
      stats.genreWins[genre] += 1;
    }
  } else {
    stats.currentStreak = 0;
  }
  saveStats(stats);
  return stats;
}

const RANK_TIERS = [
  { tier: 'bronze', name: 'Bronze', min: 400, max: 950, icon: '●', color: '#cd7f32', hasDiv: true },
  { tier: 'silver', name: 'Silver', min: 950, max: 1150, icon: '◆', color: '#cbd5e1', hasDiv: true },
  { tier: 'gold', name: 'Gold', min: 1150, max: 1350, icon: '★', color: '#facc15', hasDiv: true },
  { tier: 'platinum', name: 'Platinum', min: 1350, max: 1550, icon: '✦', color: '#38bdf8', hasDiv: true },
  { tier: 'diamond', name: 'Diamond', min: 1550, max: 1750, icon: '❖', color: '#a855f7', hasDiv: true },
  { tier: 'master', name: 'Master', min: 1750, max: 2000, icon: '▲', color: '#fa2d55', hasDiv: false },
  { tier: 'grandmaster', name: 'Grandmaster', min: 2000, max: 2600, icon: '♛', color: '#ff4d8d', hasDiv: false },
];

export function getRankEmblemSvg(tier) {
  const t = RANK_TIERS.find((r) => r.tier === tier) || RANK_TIERS[1];
  const c = t.color;
  switch (t.tier) {
    case 'bronze':
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><path d="M18 4L30 9.5V19C30 25.5 24.8 30.2 18 32.5C11.2 30.2 6 25.5 6 19V9.5L18 4Z" stroke="${c}" stroke-width="2" fill="${c}22"/><circle cx="18" cy="18" r="4.5" fill="${c}"/></svg>`;
    case 'silver':
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><path d="M18 3.5L30.5 9.5V19C30.5 25.8 25 30.6 18 33C11 30.6 5.5 25.8 5.5 19V9.5L18 3.5Z" stroke="${c}" stroke-width="2" fill="${c}1f"/><path d="M18 10L24.5 17.5L18 25L11.5 17.5L18 10Z" stroke="${c}" stroke-width="1.8" fill="${c}40"/></svg>`;
    case 'gold':
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><path d="M18 3L31 9.5V19C31 26 25.2 30.8 18 33.2C10.8 30.8 5 26 5 19V9.5L18 3Z" stroke="${c}" stroke-width="2" fill="${c}22"/><path d="M18 10.2L20.3 15L25.5 15.7L21.7 19.3L22.6 24.4L18 21.9L13.4 24.4L14.3 19.3L10.5 15.7L15.7 15L18 10.2Z" fill="${c}"/></svg>`;
    case 'platinum':
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><polygon points="18,3 31,11 31,25 18,33 5,25 5,11" stroke="${c}" stroke-width="2" fill="${c}20"/><polygon points="18,9.5 25.5,18 18,26.5 10.5,18" stroke="${c}" stroke-width="1.8" fill="${c}38"/><circle cx="18" cy="18" r="2.6" fill="${c}"/></svg>`;
    case 'diamond':
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><polygon points="18,3 31,15 18,33 5,15" stroke="${c}" stroke-width="2" fill="${c}24"/><path d="M5 15H31M18 3L12.5 15L18 33L23.5 15L18 3Z" stroke="${c}" stroke-width="1.5"/></svg>`;
    case 'master':
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><path d="M18 3L31 10V20.5C31 26.8 25.4 31.2 18 33.5C10.6 31.2 5 26.8 5 20.5V10L18 3Z" stroke="${c}" stroke-width="2.1" fill="${c}28"/><path d="M18 9.5L25.5 23.5H10.5L18 9.5Z" stroke="${c}" stroke-width="1.8" fill="${c}55"/><circle cx="18" cy="19.5" r="2.2" fill="#fff"/></svg>`;
    case 'grandmaster':
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><path d="M18 2.5L31.5 9.5V20.5C31.5 27.2 25.6 31.6 18 34C10.4 31.6 4.5 27.2 4.5 20.5V9.5L18 2.5Z" stroke="${c}" stroke-width="2.2" fill="${c}2d"/><path d="M10.5 23L12.5 13L18 17.5L23.5 13L25.5 23H10.5Z" stroke="#fff" stroke-width="1.6" fill="${c}"/></svg>`;
    default:
      return `<svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><circle cx="18" cy="18" r="12" stroke="${c}" stroke-width="2"/></svg>`;
  }
}

export function getRankBadge(eloInput) {
  const elo = Math.max(400, Math.round(Number(eloInput || 1000)));
  let idx = 0;
  for (let i = 0; i < RANK_TIERS.length; i++) {
    if (elo >= RANK_TIERS[i].min) idx = i;
  }
  const t = RANK_TIERS[idx];
  const nextTier = RANK_TIERS[idx + 1] || null;

  let division = '';
  let subMin = t.min;
  let subMax = t.max;

  if (t.hasDiv) {
    const span = t.max - t.min;
    const step = span / 3;
    const rel = Math.max(0, elo - t.min);
    if (rel < step) {
      division = 'III';
      subMin = Math.round(t.min);
      subMax = Math.round(t.min + step);
    } else if (rel < step * 2) {
      division = 'II';
      subMin = Math.round(t.min + step);
      subMax = Math.round(t.min + step * 2);
    } else {
      division = 'I';
      subMin = Math.round(t.min + step * 2);
      subMax = t.max;
    }
  }

  const label = division ? `${t.name} ${division}` : t.name;
  const progressPct = nextTier
    ? Math.max(4, Math.min(100, Math.round(((elo - subMin) / Math.max(1, subMax - subMin)) * 100)))
    : 100;

  let nextTierLabel = nextTier ? (nextTier.hasDiv ? `${nextTier.name} III` : nextTier.name) : 'MAX';
  if (t.hasDiv && division === 'III') nextTierLabel = `${t.name} II`;
  else if (t.hasDiv && division === 'II') nextTierLabel = `${t.name} I`;

  return {
    tier: t.tier,
    tierIndex: idx,
    division,
    label,
    color: t.color,
    icon: t.icon,
    elo,
    progressPct,
    eloToNext: nextTier || division !== '' ? Math.max(0, subMax - elo) : 0,
    nextTierLabel,
  };
}

export function previewRankedStakes(myElo = 1000, opponentElo = 1000, placementPlayed = 5, rankedStreak = 0) {
  const K = placementPlayed < 5 ? 48 : myElo >= 1800 ? 24 : 32;
  const expected = 1 / (1 + Math.pow(10, (opponentElo - myElo) / 400));
  const streakBonus = rankedStreak >= 2 ? 3 : 0; // 3rd win in a row earns +3 bonus
  const winDelta = Math.max(8, Math.round(K * (1 - expected)) + streakBonus);
  const lossDelta = Math.min(-6, Math.round(K * (0 - expected)));
  const drawDelta = Math.round(K * (0.5 - expected));
  return { winDelta, lossDelta, drawDelta };
}

export function recordRankedOutcome({ outcome, opponentElo = 1000 }) {
  const stats = loadStats();
  const oldElo = stats.rankedElo || 1000;
  const oldBadge = getRankBadge(oldElo);
  const stakes = previewRankedStakes(oldElo, opponentElo, stats.placementPlayed || 0, stats.rankedStreak || 0);
  const delta = outcome === 'win' ? stakes.winDelta : outcome === 'loss' ? stakes.lossDelta : stakes.drawDelta;

  const newElo = Math.max(400, oldElo + delta);
  stats.rankedElo = newElo;
  stats.vsElo = newElo;
  if (newElo > stats.rankedPeakElo) stats.rankedPeakElo = newElo;
  if (newElo > stats.vsPeakElo) stats.vsPeakElo = newElo;

  stats.placementPlayed = (stats.placementPlayed || 0) + 1;
  if (outcome === 'win') {
    stats.rankedWins += 1;
    stats.vsWins += 1;
    stats.rankedStreak = (stats.rankedStreak || 0) + 1;
    if (stats.rankedStreak > (stats.bestRankedStreak || 0)) {
      stats.bestRankedStreak = stats.rankedStreak;
    }
  } else if (outcome === 'loss') {
    stats.rankedLosses += 1;
    stats.vsLosses += 1;
    stats.rankedStreak = 0;
  } else {
    stats.rankedDraws += 1;
    stats.vsDraws += 1;
  }

  saveStats(stats);
  const newBadge = getRankBadge(newElo);
  const promoted = newBadge.label !== oldBadge.label && newElo > oldElo;
  const demoted = newBadge.label !== oldBadge.label && newElo < oldElo;
  return { stats, delta, oldElo, newElo, oldBadge, newBadge, promoted, demoted };
}

export function recordVersusOutcome({ outcome, opponentElo = 1000 }) {
  // Casual / AI Sparring outcome (updates casual W-L without corrupting official PvP Ranked ladder)
  const stats = loadStats();
  const K = 20;
  const expected = 1 / (1 + Math.pow(10, (opponentElo - stats.vsElo) / 400));
  const actual = outcome === 'win' ? 1 : outcome === 'draw' ? 0.5 : 0;
  const delta = Math.round(K * (actual - expected));
  stats.vsElo = Math.max(400, stats.vsElo + delta);
  if (stats.vsElo > stats.vsPeakElo) stats.vsPeakElo = stats.vsElo;
  if (outcome === 'win') stats.vsWins += 1;
  else if (outcome === 'loss') stats.vsLosses += 1;
  else stats.vsDraws += 1;
  saveStats(stats);
  return { stats, delta, newElo: stats.vsElo };
}

export function recordSurvivalBest(score, count) {
  const stats = loadStats();
  if (score > stats.bestSurvivalScore) stats.bestSurvivalScore = score;
  if (count > stats.bestSurvivalCount) stats.bestSurvivalCount = count;
  saveStats(stats);
  return stats;
}

export function resetAllStats() {
  saveStats(structuredClone(DEFAULT_STATS));
  writeJson(KEYS.DAILY, {});
  writeJson(KEYS.ARCHIVE, {});
  writeJson(KEYS.LEADERBOARD, []);
  return loadStats();
}

export function loadDailyRecord(dateKey) {
  const all = readJson(KEYS.DAILY, {});
  return all[dateKey] || null;
}

export function saveDailyRecord(dateKey, record) {
  const all = readJson(KEYS.DAILY, {});
  all[dateKey] = record;
  writeJson(KEYS.DAILY, all);
}

export function finalizeDailyStreak(dateKey) {
  const stats = loadStats();
  if (stats.lastDailyDate === dateKey) return stats;
  const prevDate = new Date(dateKey + 'T00:00:00Z');
  prevDate.setUTCDate(prevDate.getUTCDate() - 1);
  const yesterdayKey = prevDate.toISOString().slice(0, 10);

  if (stats.lastDailyDate === yesterdayKey) {
    stats.dailyStreak += 1;
  } else {
    stats.dailyStreak = 1;
  }
  if (stats.dailyStreak > stats.bestDailyStreak) {
    stats.bestDailyStreak = stats.dailyStreak;
  }
  stats.lastDailyDate = dateKey;
  saveStats(stats);
  return stats;
}

export function loadArchiveRecords() {
  return readJson(KEYS.ARCHIVE, {});
}

export function saveArchiveRecord(dateKey, score, wonCount) {
  const all = loadArchiveRecords();
  const prev = all[dateKey];
  all[dateKey] = {
    bestScore: Math.max(score, prev?.bestScore || 0),
    bestWon: Math.max(wonCount, prev?.bestWon || 0),
    plays: (prev?.plays || 0) + 1,
    lastPlayed: Date.now(),
  };
  writeJson(KEYS.ARCHIVE, all);
  return all;
}

export function loadLeaderboard() {
  return readJson(KEYS.LEADERBOARD, []);
}

export function saveLeaderboardEntry({ name, score, wonCount, dateKey }) {
  const list = loadLeaderboard();
  const cleanName = String(name || 'Listener').trim().slice(0, 22) || 'Listener';
  list.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    score,
    wonCount,
    dateKey,
    ts: Date.now(),
  });
  list.sort((a, b) => b.score - a.score || b.wonCount - a.wonCount || a.ts - b.ts);
  const trimmed = list.slice(0, 25);
  writeJson(KEYS.LEADERBOARD, trimmed);
  return trimmed;
}
