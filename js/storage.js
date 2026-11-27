// Persistent localStorage state for settings, stats, Daily 5 official records, Archive & local leaderboard

const KEYS = {
  SETTINGS: 'songpulse_settings_v1',
  STATS: 'songpulse_stats_v1',
  DAILY: 'songpulse_daily_v1',
  ARCHIVE: 'songpulse_archive_v1',
  LEADERBOARD: 'songpulse_leaderboard_v1',
};

export const DEFAULT_SETTINGS = {
  lang: 'id', // Default bilingual friendly; easily switched 1-click to 'en'
  theme: 'dark', // 'dark' | 'light'
  style: 'studio', // 'studio' | 'arcade'
  spotlight: 'real', // 'real' | 'simple'
  layout: 'wide', // 'wide' | 'tight'
  cueMode: 'smart', // 'smart' | 'start'
  volume: 0.82,
  sfx: true,
  easySearch: true,
  enabledStages: [true, true, true, true, true],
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
  stageWins: [0, 0, 0, 0, 0],
  diffWins: { easy: 0, medium: 0, hard: 0, expert: 0, impossible: 0 },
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
  } catch {
    // Ignore private-browsing quota issues cleanly
  }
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

export function loadStats() {
  const st = readJson(KEYS.STATS, DEFAULT_STATS);
  if (!Array.isArray(st.stageWins) || st.stageWins.length !== 5) st.stageWins = [0, 0, 0, 0, 0];
  st.diffWins = { ...DEFAULT_STATS.diffWins, ...(st.diffWins || {}) };
  return st;
}

export function saveStats(stats) {
  writeJson(KEYS.STATS, stats);
}

export function recordRoundStat({ won, stageIndex, difficulty }) {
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
  } else {
    stats.currentStreak = 0;
  }
  saveStats(stats);
  return stats;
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

// Daily 5 state keyed by UTC date string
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
