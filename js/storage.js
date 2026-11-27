// Persistent localStorage state for settings, player profile, stats, ELO, Daily 5, Archive & Hall of Fame

const KEYS = {
  SETTINGS: 'songpulse_settings_v1',
  PROFILE: 'songpulse_profile_v1',
  STATS: 'songpulse_stats_v1',
  DAILY: 'songpulse_daily_v1',
  ARCHIVE: 'songpulse_archive_v1',
  LEADERBOARD: 'songpulse_leaderboard_v1',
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
  stageWins: [0, 0, 0, 0, 0],
  diffWins: { easy: 0, medium: 0, hard: 0, expert: 0, impossible: 0 },
  genreWins: { pop: 0, rock: 0, alternative: 0, hiphop: 0, rnb: 0, electronic: 0, kpop: 0 },
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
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
  return st;
}

export function saveStats(stats) {
  writeJson(KEYS.STATS, stats);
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

export function recordVersusOutcome({ outcome, opponentElo = 1000 }) {
  // outcome: 'win' | 'loss' | 'draw'
  const stats = loadStats();
  const K = 32;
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

export function getRankBadge(elo) {
  if (elo >= 1700) return { tier: 'legend', label: '0.1s Legend', color: '#f5a623', icon: '👑' };
  if (elo >= 1450) return { tier: 'diamond', label: 'Diamond Ear', color: '#38bdf8', icon: '💎' };
  if (elo >= 1250) return { tier: 'platinum', label: 'Platinum', color: '#26cf84', icon: '✦' };
  if (elo >= 1100) return { tier: 'gold', label: 'Gold', color: '#eab308', icon: '★' };
  if (elo >= 950) return { tier: 'silver', label: 'Silver', color: '#cbd5e1', icon: '◈' };
  return { tier: 'bronze', label: 'Bronze', color: '#cd7f32', icon: '●' };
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
