import { CATALOG, FEATURED_ARTISTS } from './catalog.js';
import { createTranslator } from './i18n.js';
import { audioEngine } from './audio.js';
import { lookupTrackById, searchLiveSongs, buildCustomArtistPool } from './itunes.js';
import {
  STAGES,
  DIFFICULTIES,
  calculateRoundScore,
  timeToProgressPct,
  stageEndPct,
  normalizeText,
  evaluateGuess,
  getUtcDateKey,
  getPastUtcDates,
  getDailyCountdown,
  getDaily5Tracks,
  encodeChallengePayload,
  decodeChallengeHash,
  formatStageResultGrid,
} from './scoring.js';
import {
  loadSettings,
  saveSettings,
  loadStats,
  recordRoundStat,
  recordSurvivalBest,
  resetAllStats,
  loadDailyRecord,
  saveDailyRecord,
  finalizeDailyStreak,
  loadArchiveRecords,
  saveArchiveRecord,
  loadLeaderboard,
  saveLeaderboardEntry,
} from './storage.js';
import { downloadShareCard } from './shareCard.js';

// ============================================================================
// Global State
// ============================================================================

const settings = loadSettings();
const t = createTranslator(() => settings.lang);

const PARTY_COLORS = [
  '#f5a623', '#26cf84', '#e5534b', '#38bdf8',
  '#f97316', '#ec4899', '#a3e635', '#eab308',
];

const state = {
  mode: 'unlimited', // 'unlimited' | 'daily' | 'archive' | 'survival' | 'party'

  // Unlimited filters
  filters: {
    difficulty: 'all',
    region: 'all',
    genre: 'all',
    era: 'all',
    artist: 'all',
  },
  customArtist: null, // { name, tracks: [] }
  recentIds: [],
  unlimitedStreak: 0,
  unlimitedScore: 0,

  // Active challenge link
  challenge: null, // { id, challengerStage, challengerScore, challengerWon, cueMode }

  // Current round state
  track: null,
  loadedAudio: null,
  stageIndex: 0,
  attempts: [], // { stageIndex, type: 'skip' | 'wrong' | 'warm-artist' | 'correct', text, artist }
  roundStatus: 'idle', // 'idle' | 'playing' | 'won' | 'lost'
  roundScore: 0,
  wonStageIndex: null,
  isAudioLoading: false,
  isFullPreviewPlaying: false,
  fullPreviewOffset: 0,

  // Search autocomplete
  selectedTrack: null,
  suggestions: [],
  highlightedIdx: -1,
  searchAbort: null,
  searchTimer: null,

  // Daily 5 / Archive session
  dailyDateKey: getUtcDateKey(),
  dailyTracks: [],
  dailyRoundIdx: 0,
  dailyResults: [], // [{ trackId, title, artist, artwork, diff, won, stageIndex, score }]
  isArchiveRun: false,

  // Survival session
  survivalActive: false,
  survivalLives: 3,
  survivalScore: 0,
  survivalStreak: 0,
  survivalHistory: [],
  survivalUsedIds: new Set(),

  // Party session
  partyPlayers: [
    { name: 'Player 1', color: PARTY_COLORS[0], score: 0, wins: 0 },
    { name: 'Player 2', color: PARTY_COLORS[1], score: 0, wins: 0 },
  ],
  partyRoundsPerPlayer: 3,
  partyRegion: 'all',
  partyTurnIndex: 0,
  partyTotalTurns: 0,
  partyUsedIds: new Set(),
  partyActive: false,

  // Upcoming preloaded track
  nextPreloadedTrack: null,
};

// ============================================================================
// DOM References
// ============================================================================

const $ = (id) => document.getElementById(id);

const dom = {
  html: document.documentElement,
  spotlightBeam: $('spotlightBeam'),
  artworkWash: $('artworkWash'),
  confettiCanvas: $('confettiCanvas'),

  // Header
  brandBtn: $('brandBtn'),
  modeTabs: document.querySelectorAll('.mode-tab'),
  dailyDot: $('dailyDot'),
  langToggleBtn: $('langToggleBtn'),
  langBadge: $('langBadge'),
  statsBtn: $('statsBtn'),
  settingsBtn: $('settingsBtn'),
  helpBtn: $('helpBtn'),

  // Banners
  challengeBanner: $('challengeBanner'),
  challengeBannerText: $('challengeBannerText'),
  exitChallengeBtn: $('exitChallengeBtn'),
  customArtistBanner: $('customArtistBanner'),
  customArtistBannerText: $('customArtistBannerText'),
  clearCustomArtistBtn: $('clearCustomArtistBtn'),

  // Views
  playView: $('playView'),
  dailyIntroView: $('dailyIntroView'),
  archiveView: $('archiveView'),
  survivalView: $('survivalView'),
  partyView: $('partyView'),

  // Filters
  filterSection: $('filterSection'),
  filterControlsRow: $('filterControlsRow'),
  toggleFiltersBtn: $('toggleFiltersBtn'),
  diffPills: document.querySelectorAll('.diff-pill'),
  regionFilter: $('regionFilter'),
  genreFilter: $('genreFilter'),
  eraFilter: $('eraFilter'),
  artistFilter: $('artistFilter'),
  openCustomArtistBtn: $('openCustomArtistBtn'),
  poolCountBadge: $('poolCountBadge'),
  clearFiltersBtn: $('clearFiltersBtn'),
  rerollBtn: $('rerollBtn'),
  emptyPoolCard: $('emptyPoolCard'),
  emptyClearBtn: $('emptyClearBtn'),
  emptyArtistBtn: $('emptyArtistBtn'),

  // Console Core
  gameConsole: $('gameConsole'),
  hudModePill: $('hudModePill'),
  hudTierPill: $('hudTierPill'),
  hudTierDot: $('hudTierDot'),
  hudTierText: $('hudTierText'),
  hudDailyDots: $('hudDailyDots'),
  hudLives: $('hudLives'),
  hudPartyPlayer: $('hudPartyPlayer'),
  hudPrimaryLabel: $('hudPrimaryLabel'),
  hudPrimaryVal: $('hudPrimaryVal'),
  hudScoreVal: $('hudScoreVal'),

  stageHeadline: $('stageHeadline'),
  radialCanvas: $('radialCanvas'),
  playDiscBtn: $('playDiscBtn'),
  playIconSvg: $('playIconSvg'),
  stopIconSvg: $('stopIconSvg'),
  discSpinner: $('discSpinner'),
  discDurationTag: $('discDurationTag'),
  revealArtworkWrap: $('revealArtworkWrap'),
  revealArtworkImg: $('revealArtworkImg'),
  statusReadout: $('statusReadout'),
  statusStageBadge: $('statusStageBadge'),
  statusTimer: $('statusTimer'),

  // Timeline
  timelineWrap: $('timelineWrap'),
  waveformTrack: $('waveformTrack'),
  unlockedMask: $('unlockedMask'),
  waveformBars: $('waveformBars'),
  lockedVeil: $('lockedVeil'),
  playheadCursor: $('playheadCursor'),
  stageTicks: $('stageTicks'),
  stageAxis: $('stageAxis'),

  // Playback Strip
  playbackStrip: $('playbackStrip'),
  replayBtn: $('replayBtn'),
  cueModeToggleBtn: $('cueModeToggleBtn'),
  cueModeLabel: $('cueModeLabel'),
  muteToggleBtn: $('muteToggleBtn'),
  volIconOn: $('volIconOn'),
  volIconOff: $('volIconOff'),
  quickVolumeSlider: $('quickVolumeSlider'),

  // Guess Area
  guessTrail: $('guessTrail'),
  guessArea: $('guessArea'),
  guessInput: $('guessInput'),
  clearSearchBtn: $('clearSearchBtn'),
  suggestionsList: $('suggestionsList'),
  skipBtn: $('skipBtn'),
  skipBtnText: $('skipBtnText'),
  submitGuessBtn: $('submitGuessBtn'),
  roundPromptHint: $('roundPromptHint'),

  // Reveal Area
  revealArea: $('revealArea'),
  revealVerdictBadge: $('revealVerdictBadge'),
  revealPointsPill: $('revealPointsPill'),
  revealAttemptsBar: $('revealAttemptsBar'),
  revealTitle: $('revealTitle'),
  revealArtist: $('revealArtist'),
  revealMetaTags: $('revealMetaTags'),
  fullPreviewPlayBtn: $('fullPreviewPlayBtn'),
  fpPlaySvg: $('fpPlaySvg'),
  fpPauseSvg: $('fpPauseSvg'),
  fullPreviewLabel: $('fullPreviewLabel'),
  fullPreviewScrub: $('fullPreviewScrub'),
  fpProgressFill: $('fpProgressFill'),
  fpTimeLabel: $('fpTimeLabel'),
  nextSongBtn: $('nextSongBtn'),
  nextSongBtnText: $('nextSongBtnText'),
  challengeFriendBtn: $('challengeFriendBtn'),
  shareResultBtn: $('shareResultBtn'),
  downloadCardBtn: $('downloadCardBtn'),
  appleMusicLink: $('appleMusicLink'),
  spotifyLink: $('spotifyLink'),
  youtubeLink: $('youtubeLink'),

  // Daily 5 Lobby
  dailyDateTag: $('dailyDateTag'),
  dailyCountdown: $('dailyCountdown'),
  dailyLobbySlots: $('dailyLobbySlots'),
  dailyLobbyScore: $('dailyLobbyScore'),
  dailyLobbyStreak: $('dailyLobbyStreak'),
  dailyCompleteBox: $('dailyCompleteBox'),
  dailyBreakdownList: $('dailyBreakdownList'),
  dailyNickRow: $('dailyNickRow'),
  dailyNickInput: $('dailyNickInput'),
  dailySaveNickBtn: $('dailySaveNickBtn'),
  dailyShareResultBtn: $('dailyShareResultBtn'),
  dailyDownloadCardBtn: $('dailyDownloadCardBtn'),
  dailyToArchiveBtn: $('dailyToArchiveBtn'),
  dailyStartActions: $('dailyStartActions'),
  startDailyBtn: $('startDailyBtn'),
  dailyQuickArchiveBtn: $('dailyQuickArchiveBtn'),
  dailyLeaderboardWrap: $('dailyLeaderboardWrap'),
  dailyLeaderboardList: $('dailyLeaderboardList'),

  // Archive
  archiveGrid: $('archiveGrid'),

  // Survival
  survivalHeading: $('survivalHeading'),
  survivalDesc: $('survivalDesc'),
  survivalBestScoreVal: $('survivalBestScoreVal'),
  survivalBestCountVal: $('survivalBestCountVal'),
  survivalResultBox: $('survivalResultBox'),
  survivalFinalScoreVal: $('survivalFinalScoreVal'),
  survivalFinalSummary: $('survivalFinalSummary'),
  survivalHistoryList: $('survivalHistoryList'),
  startSurvivalBtn: $('startSurvivalBtn'),

  // Party
  partyHeading: $('partyHeading'),
  partySubtitle: $('partySubtitle'),
  partySetupBox: $('partySetupBox'),
  partyPlayersInputs: $('partyPlayersInputs'),
  addPartyPlayerBtn: $('addPartyPlayerBtn'),
  partyRoundsSeg: $('partyRoundsSeg'),
  partyRegionSelect: $('partyRegionSelect'),
  startPartyBtn: $('startPartyBtn'),
  partyGateBox: $('partyGateBox'),
  partyGateAvatar: $('partyGateAvatar'),
  partyGateTitle: $('partyGateTitle'),
  partyGateScoreboard: $('partyGateScoreboard'),
  partyReadyBtn: $('partyReadyBtn'),
  partyPodiumBox: $('partyPodiumBox'),
  partyPodiumStage: $('partyPodiumStage'),
  partyFullStandings: $('partyFullStandings'),
  partyPlayAgainBtn: $('partyPlayAgainBtn'),

  // Settings & Modals
  settingsBackdrop: $('settingsBackdrop'),
  setCueSeg: $('setCueSeg'),
  settingsVolumeSlider: $('settingsVolumeSlider'),
  settingsVolumeVal: $('settingsVolumeVal'),
  sfxToggle: $('sfxToggle'),
  easySearchToggle: $('easySearchToggle'),
  stageTogglesRow: $('stageTogglesRow'),
  setSpotlightSeg: $('setSpotlightSeg'),
  setLayoutSeg: $('setLayoutSeg'),
  setStyleSeg: $('setStyleSeg'),
  setThemeSeg: $('setThemeSeg'),

  customArtistModal: $('customArtistModal'),
  customArtistForm: $('customArtistForm'),
  customArtistInput: $('customArtistInput'),
  customArtistSubmitBtn: $('customArtistSubmitBtn'),
  customArtistStatus: $('customArtistStatus'),
  quickArtistChips: $('quickArtistChips'),

  statsModal: $('statsModal'),
  stPlayed: $('stPlayed'),
  stWinRate: $('stWinRate'),
  stBestStreak: $('stBestStreak'),
  stDailyStreak: $('stDailyStreak'),
  stageDistBars: $('stageDistBars'),
  stBestSurvival: $('stBestSurvival'),
  resetStatsBtn: $('resetStatsBtn'),

  helpModal: $('helpModal'),
  toastStack: $('toastStack'),
};

// ============================================================================
// Utility & Visual Helpers
// ============================================================================

function showToast(msg, variant = 'default') {
  const el = document.createElement('div');
  el.className = `toast-item ${variant}`;
  el.textContent = msg;
  dom.toastStack.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity 0.25s, transform 0.25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    setTimeout(() => el.remove(), 260);
  }, 2700);
}

function getStageLabel(stageIndex) {
  const st = STAGES[stageIndex] || STAGES[0];
  return settings.lang === 'id' ? st.idLabel : st.label;
}

function getDiffLabel(diff) {
  const key = 'diff' + diff.charAt(0).toUpperCase() + diff.slice(1);
  return t(key);
}

function getActiveStageIndices() {
  // Daily 5 & Archive always enforce all 5 stages for fair official comparison
  if (state.mode === 'daily' || state.mode === 'archive') {
    return [0, 1, 2, 3, 4];
  }
  const active = [];
  settings.enabledStages.forEach((on, i) => {
    if (on) active.push(i);
  });
  return active.length ? active : [0, 1, 2, 3, 4];
}

function getNextStageIndex(currentIdx) {
  const list = getActiveStageIndices();
  const pos = list.indexOf(currentIdx);
  if (pos === -1) return list.find((i) => i > currentIdx) ?? null;
  return list[pos + 1] ?? null;
}

function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function setSpotlightTint(rgb) {
  dom.html.style.setProperty('--spot-rgb', rgb);
}

function setArtworkWash(rgb, opacity) {
  if (rgb) dom.html.style.setProperty('--wash-rgb', rgb);
  dom.html.style.setProperty('--wash-opacity', String(opacity));
}

function extractDominantColor(imgEl) {
  try {
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 16;
    const ctx = c.getContext('2d');
    ctx.drawImage(imgEl, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let r = 0, g = 0, b = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const sat = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
      if (lum > 35 && lum < 225 && sat > 22) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        count++;
      }
    }
    if (count > 3) {
      return `${Math.round(r / count)}, ${Math.round(g / count)}, ${Math.round(b / count)}`;
    }
  } catch {
    // Graceful fallback if artwork server blocks pixel read
  }
  return '245, 166, 35';
}

// ============================================================================
// Confetti Celebration Engine (Lightweight 60fps Canvas)
// ============================================================================

const confettiParticles = [];
let confettiRaf = null;

function launchConfetti(intense = false) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = dom.confettiCanvas;
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const count = intense ? 95 : 46;
  const palette = ['#f5a623', '#26cf84', '#f3efe9', '#f97316', '#fde047'];

  for (let i = 0; i < count; i++) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.45;
    const speed = (intense ? 9 : 6.5) + Math.random() * 8;
    confettiParticles.push({
      x: canvas.width * (0.35 + Math.random() * 0.3),
      y: canvas.height * 0.42,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2.5,
      size: 5 + Math.random() * 5,
      color: palette[Math.floor(Math.random() * palette.length)],
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.25,
      life: 1,
    });
  }
  if (!confettiRaf) animateConfetti();
}

function animateConfetti() {
  const canvas = dom.confettiCanvas;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  for (let i = confettiParticles.length - 1; i >= 0; i--) {
    const p = confettiParticles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.vy += 0.28;
    p.vx *= 0.99;
    p.rot += p.vrot;
    p.life -= 0.013;
    if (p.life <= 0 || p.y > canvas.height + 20) {
      confettiParticles.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = Math.max(0, p.life);
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.fillStyle = p.color;
    ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.62);
    ctx.restore();
  }

  if (confettiParticles.length > 0) {
    confettiRaf = requestAnimationFrame(animateConfetti);
  } else {
    confettiRaf = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

// ============================================================================
// Apply Settings & Localization
// ============================================================================

function applySettingsToDom() {
  dom.html.lang = settings.lang;
  dom.html.dataset.theme = settings.theme;
  dom.html.dataset.style = settings.style;
  dom.html.dataset.spotlight = settings.spotlight;
  dom.html.dataset.layout = settings.layout;

  audioEngine.setVolume(settings.volume);
  audioEngine.setSfxEnabled(settings.sfx);
  audioEngine.setStyle(settings.style);

  // Sync settings controls
  dom.quickVolumeSlider.value = settings.volume;
  dom.settingsVolumeSlider.value = settings.volume;
  dom.settingsVolumeVal.textContent = `${Math.round(settings.volume * 100)}%`;
  dom.volIconOn.classList.toggle('hidden', settings.volume <= 0.01);
  dom.volIconOff.classList.toggle('hidden', settings.volume > 0.01);

  dom.sfxToggle.checked = settings.sfx;
  dom.easySearchToggle.checked = settings.easySearch;

  dom.cueModeToggleBtn.classList.toggle('mode-start', settings.cueMode === 'start');
  dom.cueModeLabel.textContent = settings.cueMode === 'smart' ? t('smartCue') : t('fromStart');

  syncSegGroup(dom.setCueSeg, 'cue', settings.cueMode);
  syncSegGroup(dom.setSpotlightSeg, 'spotlight', settings.spotlight);
  syncSegGroup(dom.setLayoutSeg, 'layout', settings.layout);
  syncSegGroup(dom.setStyleSeg, 'style', settings.style);
  syncSegGroup(dom.setThemeSeg, 'theme', settings.theme);

  renderStageToggles();
  applyTranslations();
}

function syncSegGroup(container, dataAttr, activeVal) {
  container.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset[dataAttr] === activeVal);
  });
}

function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    el.textContent = t(key);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    el.placeholder = t(key);
  });
  dom.langBadge.textContent = t('langSwitch');

  updatePoolCountUI();
  renderTimelineAxis();
  updateStageReadout();
  updateSkipButtonLabel();
  if (state.mode === 'daily' && !dom.dailyIntroView.classList.contains('hidden')) {
    renderDailyLobby();
  }
  if (state.mode === 'archive' && !dom.archiveView.classList.contains('hidden')) {
    renderArchiveGrid();
  }
  if (state.customArtist) {
    dom.customArtistBannerText.textContent = t('artistCustomActive', { name: state.customArtist.name });
  }
}

// ============================================================================
// Timeline & Waveform Rendering
// ============================================================================

let waveformBarEls = [];

function initTimelineDOM() {
  // 72 waveform bars
  dom.waveformBars.innerHTML = '';
  waveformBarEls = [];
  for (let i = 0; i < 72; i++) {
    const bar = document.createElement('span');
    bar.className = 'wf-bar';
    bar.style.height = '26%';
    dom.waveformBars.appendChild(bar);
    waveformBarEls.push(bar);
  }

  // Stage milestone divider ticks
  dom.stageTicks.innerHTML = '';
  let acc = 0;
  for (let i = 0; i < STAGES.length - 1; i++) {
    acc += STAGES[i].pctWidth;
    const tick = document.createElement('span');
    tick.className = 'stage-tick';
    tick.style.left = `${acc}%`;
    dom.stageTicks.appendChild(tick);
  }

  renderTimelineAxis();
}

function renderTimelineAxis() {
  dom.stageAxis.innerHTML = '';
  const activeIndices = getActiveStageIndices();
  STAGES.forEach((st, idx) => {
    const cell = document.createElement('div');
    cell.className = 'stage-axis-cell';
    cell.style.width = `${st.pctWidth}%`;
    if (!activeIndices.includes(idx)) cell.classList.add('disabled');
    else if (idx === state.stageIndex && state.roundStatus === 'playing') cell.classList.add('active');
    else if (idx < state.stageIndex) cell.classList.add('passed');
    cell.textContent = getStageLabel(idx);
    dom.stageAxis.appendChild(cell);
  });
}

function applyWaveformPeaks(peaks) {
  const arr = peaks && peaks.length === 72 ? peaks : new Array(72).fill(0.32);
  waveformBarEls.forEach((el, i) => {
    const h = Math.round(16 + arr[i] * 82);
    el.style.height = `${h}%`;
  });
}

function updateTimelineMask(playheadPct = 0) {
  const unlockedPct =
    state.roundStatus === 'won' || state.roundStatus === 'lost'
      ? 100
      : stageEndPct(state.stageIndex);

  dom.unlockedMask.style.width = `${unlockedPct}%`;
  dom.lockedVeil.style.left = `${unlockedPct}%`;
  dom.waveformTrack.setAttribute('aria-valuenow', String(STAGES[state.stageIndex]?.seconds || 0.1));

  waveformBarEls.forEach((el, idx) => {
    const barPct = ((idx + 0.5) / waveformBarEls.length) * 100;
    const isUnlocked = barPct <= unlockedPct;
    const isPlayed = audioEngine.isPlaying && audioEngine.playMode === 'clue' && barPct <= playheadPct;
    el.classList.toggle('unlocked', isUnlocked);
    el.classList.toggle('played', isPlayed);
  });
}

// ============================================================================
// 60fps Live Audio Reactive Visualizer Loop (Radial Canvas + Spotlight + Playhead)
// ============================================================================

let smoothEnergy = 0;
let idlePhase = 0;

function startVisualLoop() {
  const canvas = dom.radialCanvas;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = 280 * dpr;
  canvas.height = 280 * dpr;
  ctx.scale(dpr, dpr);

  function frame() {
    idlePhase += 0.024;
    const metrics = audioEngine.getLiveAudioMetrics();
    const targetEnergy = audioEngine.isPlaying ? metrics.energy : 0;
    smoothEnergy += (targetEnergy - smoothEnergy) * 0.22;

    // Modulate overhead spotlight subtly to real bass/energy
    if (settings.spotlight === 'real') {
      dom.html.style.setProperty('--spot-energy', smoothEnergy.toFixed(3));
    }

    // Draw crisp radial frequency ring around Play Disc
    ctx.clearRect(0, 0, 280, 280);
    const cx = 140;
    const cy = 140;
    const baseR = 67;
    const barCount = 56;
    const isLight = settings.theme === 'light';
    const accentHex =
      state.roundStatus === 'won'
        ? state.wonStageIndex === 0
          ? '#f5a623'
          : '#26cf84'
        : state.roundStatus === 'lost'
        ? '#e5534b'
        : isLight
        ? '#d97706'
        : '#f5a623';

    for (let i = 0; i < barCount; i++) {
      const theta = (i / barCount) * Math.PI * 2 - Math.PI / 2;
      let mag = 0.08 + Math.sin(idlePhase + i * 0.35) * 0.04;
      if (audioEngine.isPlaying && metrics.bins) {
        const binIdx = Math.floor((i / barCount) * 44) + 2;
        const binVal = (metrics.bins[binIdx] || 0) / 255;
        mag = Math.max(0.1, Math.pow(binVal, 1.15));
      } else if (audioEngine.isPlaying) {
        mag = 0.28 + Math.abs(Math.sin(idlePhase * 4.5 + i * 0.7)) * 0.45;
      }

      const len = 6 + mag * (audioEngine.isPlaying ? 38 : 10);
      const x1 = cx + Math.cos(theta) * baseR;
      const y1 = cy + Math.sin(theta) * baseR;
      const x2 = cx + Math.cos(theta) * (baseR + len);
      const y2 = cy + Math.sin(theta) * (baseR + len);

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = accentHex;
      ctx.globalAlpha = audioEngine.isPlaying ? 0.35 + mag * 0.65 : 0.22;
      ctx.lineWidth = settings.style === 'arcade' ? 3.2 : 2.3;
      ctx.lineCap = settings.style === 'arcade' ? 'butt' : 'round';
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Update Playhead & Live Timer during Clue Playback
    if (audioEngine.isPlaying && audioEngine.playMode === 'clue') {
      const elapsed = audioEngine.getElapsedSec();
      const targetDur = STAGES[state.stageIndex]?.seconds || 0.1;
      const pct = timeToProgressPct(Math.min(elapsed, targetDur));
      dom.playheadCursor.classList.add('active');
      dom.playheadCursor.style.left = `${pct}%`;
      dom.statusTimer.textContent = `${elapsed.toFixed(2)}s / ${targetDur.toFixed(targetDur < 1 ? 2 : 1)}s`;
      updateTimelineMask(pct);
    } else if (audioEngine.isPlaying && audioEngine.playMode === 'preview') {
      const totalDur = state.loadedAudio?.duration || 30;
      const pos = Math.min(totalDur, audioEngine.playOffsetSec + audioEngine.getElapsedSec());
      const pct = (pos / totalDur) * 100;
      dom.fpProgressFill.style.width = `${pct}%`;
      dom.fpTimeLabel.textContent = `${formatClock(pos)} / ${formatClock(totalDur)}`;
    } else {
      dom.playheadCursor.classList.remove('active');
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

// ============================================================================
// Catalog Filtering & Smart Pool Selection
// ============================================================================

function getFilteredPool() {
  if (state.customArtist) {
    return state.customArtist.tracks;
  }
  return CATALOG.filter((s) => {
    if (state.filters.difficulty !== 'all' && s.difficulty !== state.filters.difficulty) return false;
    if (state.filters.region !== 'all' && s.region !== state.filters.region) return false;
    if (state.filters.genre !== 'all' && s.genre !== state.filters.genre) return false;
    if (state.filters.era !== 'all' && s.era !== state.filters.era) return false;
    if (state.filters.artist !== 'all') {
      if (s.featuredArtist !== state.filters.artist && !s.artist.toLowerCase().includes(state.filters.artist.toLowerCase())) {
        return false;
      }
    }
    return true;
  });
}

function updatePoolCountUI() {
  const pool = getFilteredPool();
  dom.poolCountBadge.textContent = t('songsInPool', { count: pool.length });
  const hasAnyFilter =
    state.filters.difficulty !== 'all' ||
    state.filters.region !== 'all' ||
    state.filters.genre !== 'all' ||
    state.filters.era !== 'all' ||
    state.filters.artist !== 'all';
  dom.clearFiltersBtn.classList.toggle('hidden', !hasAnyFilter && !state.customArtist);
}

function pickNextUnlimitedTrack() {
  const pool = getFilteredPool();
  if (!pool.length) return null;

  let candidates = pool.filter((s) => !state.recentIds.includes(s.id));
  if (!candidates.length) {
    state.recentIds = state.track ? [state.track.id] : [];
    candidates = pool.filter((s) => s.id !== state.track?.id);
    if (!candidates.length) candidates = pool;
  }
  const choice = candidates[Math.floor(Math.random() * candidates.length)];
  state.recentIds.push(choice.id);
  if (state.recentIds.length > Math.min(80, Math.floor(pool.length * 0.75))) {
    state.recentIds.shift();
  }
  return choice;
}

function pickSurvivalTrack() {
  const cleared = state.survivalHistory.filter((h) => h.won).length;
  const targetDiff =
    cleared < 2 ? 'easy' : cleared < 5 ? 'medium' : cleared < 8 ? 'hard' : cleared < 11 ? 'expert' : 'impossible';

  let pool = CATALOG.filter((s) => s.difficulty === targetDiff && !state.survivalUsedIds.has(s.id));
  if (!pool.length) pool = CATALOG.filter((s) => !state.survivalUsedIds.has(s.id));
  if (!pool.length) {
    state.survivalUsedIds.clear();
    pool = CATALOG;
  }
  const choice = pool[Math.floor(Math.random() * pool.length)];
  state.survivalUsedIds.add(choice.id);
  return choice;
}

function pickPartyTrack() {
  let pool = CATALOG.filter((s) => {
    if (state.partyRegion !== 'all' && s.region !== state.partyRegion) return false;
    // Keep party rounds energetic & fun (avoid extreme deep-cut impossible tracks)
    if (s.difficulty === 'impossible') return false;
    return !state.partyUsedIds.has(s.id);
  });
  if (!pool.length) {
    state.partyUsedIds.clear();
    pool = CATALOG.filter((s) => state.partyRegion === 'all' || s.region === state.partyRegion);
  }
  const choice = pool[Math.floor(Math.random() * pool.length)];
  state.partyUsedIds.add(choice.id);
  return choice;
}

// ============================================================================
// Core Round Lifecycle
// ============================================================================

function beginRound(track, { autoPlay = false } = {}) {
  audioEngine.stop();
  state.isFullPreviewPlaying = false;
  state.track = track;
  state.loadedAudio = null;
  state.attempts = [];
  state.roundStatus = 'playing';
  state.roundScore = 0;
  state.wonStageIndex = null;
  state.selectedTrack = null;
  state.suggestions = [];
  state.highlightedIdx = -1;

  const activeStages = getActiveStageIndices();
  state.stageIndex = activeStages[0] ?? 0;

  // Reset visual state cleanly
  setSpotlightTint('245, 166, 35');
  setArtworkWash('245, 166, 35', 0);
  dom.gameConsole.classList.remove('win-flash', 'instant-flash', 'shake');
  dom.stageHeadline.classList.remove('hidden');
  dom.statusReadout.classList.remove('hidden');
  dom.timelineWrap.classList.remove('hidden');
  dom.playDiscBtn.classList.remove('hidden', 'is-playing');
  dom.playheadCursor.classList.remove('active');
  dom.revealArtworkWrap.classList.add('hidden');
  dom.revealArtworkWrap.classList.remove('show-vinyl', 'spinning');
  dom.guessArea.classList.remove('hidden');
  dom.guessTrail.classList.remove('hidden');
  dom.revealArea.classList.add('hidden');
  dom.playbackStrip.classList.remove('hidden');
  dom.guessTrail.innerHTML = '';
  dom.revealAttemptsBar.innerHTML = '';
  dom.guessInput.value = '';
  dom.clearSearchBtn.classList.add('hidden');
  dom.submitGuessBtn.disabled = true;
  hideSuggestions();

  applyWaveformPeaks(audioEngine.syntheticPeaks(track.id || 1, 72));
  updateHud();
  renderTimelineAxis();
  updateTimelineMask(0);
  updateStageReadout();
  updateSkipButtonLabel();
  setPlayButtonVisual('idle');

  // Quietly start decoding current track immediately if AudioContext already unlocked
  audioEngine
    .loadTrack(track)
    .then((loaded) => {
      if (state.track?.id !== track.id) return;
      state.loadedAudio = loaded;
      const peaks = settings.cueMode === 'smart' ? loaded.peaks15Smart : loaded.peaks15Start;
      applyWaveformPeaks(peaks);
      updateTimelineMask(0);
    })
    .catch(() => {});

  // Background preload upcoming track for seamless zero-wait Next Song!
  queueNextPreload();

  if (autoPlay) {
    playCurrentClue();
  }
}

function queueNextPreload() {
  if (state.mode === 'daily' || state.mode === 'archive') {
    const nextT = state.dailyTracks[state.dailyRoundIdx + 1];
    if (nextT) audioEngine.preloadTrack(nextT);
  } else if (state.mode === 'unlimited' && !state.challenge) {
    const pool = getFilteredPool();
    if (pool.length > 1) {
      const candidate = pool.find((s) => s.id !== state.track?.id && !state.recentIds.includes(s.id));
      state.nextPreloadedTrack = candidate || null;
      if (candidate) audioEngine.preloadTrack(candidate);
    }
  }
}

function setPlayButtonVisual(mode) {
  // mode: 'idle' | 'loading' | 'playing'
  dom.playIconSvg.classList.toggle('hidden', mode !== 'idle');
  dom.stopIconSvg.classList.toggle('hidden', mode !== 'playing');
  dom.discSpinner.classList.toggle('hidden', mode !== 'loading');
  dom.playDiscBtn.classList.toggle('is-playing', mode === 'playing');
}

function updateStageReadout() {
  const st = STAGES[state.stageIndex] || STAGES[0];
  const label = getStageLabel(state.stageIndex);
  const desc = t(`stageLabel${state.stageIndex}`);
  dom.discDurationTag.textContent = label;
  dom.statusStageBadge.textContent = `${label} · ${desc}`;
  if (!audioEngine.isPlaying) {
    dom.statusTimer.textContent = `0.00s / ${st.seconds.toFixed(st.seconds < 1 ? 2 : 1)}s`;
  }
}

function updateSkipButtonLabel() {
  const nextIdx = getNextStageIndex(state.stageIndex);
  if (nextIdx !== null) {
    dom.skipBtnText.textContent = t('skipBtn', { next: getStageLabel(nextIdx) });
  } else {
    dom.skipBtnText.textContent = t('giveUpBtn');
  }
}

async function playCurrentClue() {
  if (!state.track || state.roundStatus !== 'playing') return;

  if (audioEngine.isPlaying && audioEngine.playMode === 'clue') {
    audioEngine.stop();
    setPlayButtonVisual('idle');
    updateStageReadout();
    updateTimelineMask(0);
    return;
  }

  const st = STAGES[state.stageIndex];
  const cueMode = state.challenge ? state.challenge.cueMode : settings.cueMode;

  state.isAudioLoading = true;
  setPlayButtonVisual('loading');
  dom.roundPromptHint.textContent = t('loadingAudio');

  try {
    const loaded = await audioEngine.playSlice(state.track, {
      durationSec: st.seconds,
      cueMode,
      mode: 'clue',
      onEnded: () => {
        if (state.roundStatus === 'playing') {
          setPlayButtonVisual('idle');
          dom.roundPromptHint.textContent = t('pressPlayPrompt');
          updateStageReadout();
          updateTimelineMask(0);
        }
      },
    });
    state.loadedAudio = loaded;
    const peaks = cueMode === 'smart' ? loaded.peaks15Smart : loaded.peaks15Start;
    applyWaveformPeaks(peaks);
    state.isAudioLoading = false;
    setPlayButtonVisual('playing');
    dom.roundPromptHint.textContent = t('listeningStatus');
  } catch {
    state.isAudioLoading = false;
    setPlayButtonVisual('idle');
    showToast(t('audioError'), 'warn');
    if (state.mode === 'unlimited' && !state.challenge) {
      setTimeout(() => startUnlimitedRound(false), 600);
    }
  }
}

async function toggleFullPreview(seekSec = null) {
  if (!state.track) return;
  if (seekSec === null && audioEngine.isPlaying && audioEngine.playMode === 'preview') {
    audioEngine.stop();
    state.isFullPreviewPlaying = false;
    updateFullPreviewUI(false);
    return;
  }

  try {
    const startAt = seekSec !== null ? seekSec : 0;
    const loaded = await audioEngine.playSlice(state.track, {
      durationSec: 30,
      mode: 'preview',
      startAtSec: startAt,
      onEnded: () => {
        state.isFullPreviewPlaying = false;
        updateFullPreviewUI(false);
        dom.fpProgressFill.style.width = '0%';
      },
    });
    state.loadedAudio = loaded;
    state.isFullPreviewPlaying = true;
    updateFullPreviewUI(true);
  } catch {
    showToast(t('audioError'), 'warn');
  }
}

function updateFullPreviewUI(playing) {
  dom.fpPlaySvg.classList.toggle('hidden', playing);
  dom.fpPauseSvg.classList.toggle('hidden', !playing);
  dom.fullPreviewLabel.textContent = playing ? t('pausePreview') : t('playFullPreview');
  dom.revealArtworkWrap.classList.toggle('spinning', playing);
}

// ============================================================================
// Guessing, Skipping & Reveal Flow
// ============================================================================

function handleSkip() {
  if (state.roundStatus !== 'playing') return;
  audioEngine.stop();
  setPlayButtonVisual('idle');

  const nextIdx = getNextStageIndex(state.stageIndex);
  appendAttemptRow({
    stageIndex: state.stageIndex,
    type: 'skipped',
    text: t('skippedTag'),
  });

  if (nextIdx === null) {
    audioEngine.playSfx('lose');
    finishRound(false);
    return;
  }

  audioEngine.playSfx('skip');
  state.stageIndex = nextIdx;
  renderTimelineAxis();
  updateTimelineMask(0);
  updateStageReadout();
  updateSkipButtonLabel();
  // Auto-play newly revealed longer clip seamlessly!
  playCurrentClue();
}

function handleSubmitGuess() {
  if (state.roundStatus !== 'playing' || !state.track) return;
  const rawInput = dom.guessInput.value.trim();
  if (!rawInput && !state.selectedTrack) return;

  const candidate = state.selectedTrack || {
    id: null,
    title: rawInput,
    artist: '',
  };

  const verdict = evaluateGuess(candidate, state.track, settings.easySearch);
  audioEngine.stop();
  setPlayButtonVisual('idle');

  if (verdict.status === 'correct') {
    appendAttemptRow({
      stageIndex: state.stageIndex,
      type: 'correct',
      text: state.track.title,
      artist: state.track.artist,
    });
    audioEngine.playSfx(state.stageIndex === 0 ? 'instant' : 'win');
    finishRound(true);
    return;
  }

  // Wrong or Warm Artist Match
  const isWarm = verdict.status === 'warm-artist';
  appendAttemptRow({
    stageIndex: state.stageIndex,
    type: isWarm ? 'warm-artist' : 'wrong',
    text: candidate.title,
    artist: candidate.artist,
  });

  dom.guessInput.value = '';
  dom.clearSearchBtn.classList.add('hidden');
  state.selectedTrack = null;
  dom.submitGuessBtn.disabled = true;
  hideSuggestions();

  // Tactile feedback
  dom.gameConsole.classList.remove('shake');
  void dom.gameConsole.offsetWidth;
  dom.gameConsole.classList.add('shake');

  if (isWarm) {
    audioEngine.playSfx('warm');
    showToast(t('warmArtistHint', { artist: verdict.artist }), 'warn');
  } else {
    audioEngine.playSfx('wrong');
  }

  const nextIdx = getNextStageIndex(state.stageIndex);
  if (nextIdx === null) {
    audioEngine.playSfx('lose');
    finishRound(false);
    return;
  }

  state.stageIndex = nextIdx;
  renderTimelineAxis();
  updateTimelineMask(0);
  updateStageReadout();
  updateSkipButtonLabel();
  playCurrentClue();
}

function appendAttemptRow({ stageIndex, type, text, artist = '' }) {
  state.attempts.push({ stageIndex, type, text, artist });
  const row = document.createElement('div');
  row.className = `guess-row ${type}`;

  const iconSymbol =
    type === 'correct' ? '✓' : type === 'warm-artist' ? '~' : type === 'wrong' ? '✕' : '→';

  const main = document.createElement('div');
  main.className = 'guess-row-main';

  const icon = document.createElement('span');
  icon.className = 'guess-status-icon';
  icon.textContent = iconSymbol;

  const textWrap = document.createElement('span');
  textWrap.className = 'guess-text';
  textWrap.textContent = text;
  if (artist) {
    const sub = document.createElement('span');
    sub.className = 'guess-sub';
    sub.textContent = `— ${artist}`;
    textWrap.appendChild(sub);
  }
  if (type === 'warm-artist') {
    const warm = document.createElement('span');
    warm.className = 'guess-sub';
    warm.textContent = ` · ${t('warmArtistTag')}`;
    textWrap.appendChild(warm);
  }

  main.append(icon, textWrap);

  const stageTag = document.createElement('span');
  stageTag.className = 'guess-stage-tag';
  stageTag.textContent = getStageLabel(stageIndex);

  row.append(main, stageTag);
  dom.guessTrail.appendChild(row);
}

function finishRound(won) {
  state.roundStatus = won ? 'won' : 'lost';
  state.wonStageIndex = won ? state.stageIndex : null;

  const currentStreakForScore =
    state.mode === 'survival' ? state.survivalStreak : state.unlimitedStreak;

  const scoreInfo = won
    ? calculateRoundScore({
        stageIndex: state.stageIndex,
        difficulty: state.track.difficulty || 'medium',
        streak: currentStreakForScore,
        mode: state.mode,
      })
    : { total: 0, base: 0, streakBonus: 0, mult: 1 };

  state.roundScore = scoreInfo.total;

  // Record global stats (skip archive replays & party rounds to keep personal stats pure)
  if (state.mode !== 'archive' && state.mode !== 'party') {
    recordRoundStat({
      won,
      stageIndex: state.wonStageIndex,
      difficulty: state.track.difficulty,
    });
  }

  // Update mode-specific progress
  if (state.mode === 'unlimited') {
    if (won) {
      state.unlimitedStreak += 1;
      state.unlimitedScore += state.roundScore;
    } else {
      state.unlimitedStreak = 0;
    }
  } else if (state.mode === 'daily' || state.mode === 'archive') {
    state.dailyResults.push({
      trackId: state.track.id,
      title: state.track.title,
      artist: state.track.artist,
      artwork: state.track.artwork,
      diff: state.track.difficulty,
      won,
      stageIndex: state.wonStageIndex,
      score: state.roundScore,
    });
    if (state.mode === 'daily') {
      const done = state.dailyResults.length >= state.dailyTracks.length;
      const total = state.dailyResults.reduce((a, b) => a + b.score, 0);
      saveDailyRecord(state.dailyDateKey, {
        dateKey: state.dailyDateKey,
        completed: done,
        results: state.dailyResults,
        totalScore: total,
        savedToBoard: false,
      });
      if (done) {
        finalizeDailyStreak(state.dailyDateKey);
        updateDailyNavDot();
      }
    } else if (state.mode === 'archive') {
      const done = state.dailyResults.length >= state.dailyTracks.length;
      if (done) {
        const total = state.dailyResults.reduce((a, b) => a + b.score, 0);
        const wonCount = state.dailyResults.filter((r) => r.won).length;
        saveArchiveRecord(state.dailyDateKey, total, wonCount);
      }
    }
  } else if (state.mode === 'survival') {
    state.survivalHistory.push({
      title: state.track.title,
      artist: state.track.artist,
      artwork: state.track.artwork,
      won,
      stageIndex: state.wonStageIndex,
      score: state.roundScore,
    });
    if (won) {
      state.survivalStreak += 1;
      state.survivalScore += state.roundScore;
    } else {
      state.survivalStreak = 0;
      state.survivalLives = Math.max(0, state.survivalLives - 1);
    }
    if (state.survivalLives <= 0) {
      const wonCount = state.survivalHistory.filter((h) => h.won).length;
      recordSurvivalBest(state.survivalScore, wonCount);
    }
  } else if (state.mode === 'party') {
    const activePlayer = state.partyPlayers[state.partyTurnIndex % state.partyPlayers.length];
    if (won) {
      activePlayer.score += state.roundScore;
      activePlayer.wins += 1;
    }
  }

  // Visual celebrations & spotlight tint
  if (won) {
    const isInstant = state.wonStageIndex === 0;
    setSpotlightTint(isInstant ? '245, 166, 35' : '38, 207, 132');
    dom.gameConsole.classList.add(isInstant ? 'instant-flash' : 'win-flash');
    launchConfetti(isInstant);
  } else {
    setSpotlightTint('229, 83, 75');
  }

  // Reveal Artwork + Spinning Vinyl + Ambient Color Wash
  dom.playDiscBtn.classList.add('hidden');
  dom.stageHeadline.classList.add('hidden');
  dom.statusReadout.classList.add('hidden');
  dom.timelineWrap.classList.add('hidden');
  dom.playheadCursor.classList.remove('active');
  dom.revealArtworkWrap.classList.remove('hidden');
  dom.revealArtworkImg.onload = () => {
    const rgb = extractDominantColor(dom.revealArtworkImg);
    setArtworkWash(rgb, 1);
  };
  dom.revealArtworkImg.src = state.track.artwork || '';
  requestAnimationFrame(() => {
    dom.revealArtworkWrap.classList.add('show-vinyl');
  });

  // Populate Reveal Card & compact inline attempt summary
  dom.guessArea.classList.add('hidden');
  dom.guessTrail.classList.add('hidden');
  dom.playbackStrip.classList.add('hidden');
  dom.revealArea.classList.remove('hidden');

  dom.revealAttemptsBar.innerHTML = '';
  state.attempts.forEach((att) => {
    const pill = document.createElement('span');
    pill.className = `attempt-pill ${att.type}`;
    const sym = att.type === 'correct' ? '✓' : att.type === 'warm-artist' ? '~' : att.type === 'wrong' ? '✕' : '→';
    pill.textContent = `${sym} ${getStageLabel(att.stageIndex)}`;
    dom.revealAttemptsBar.appendChild(pill);
  });

  if (won) {
    const verdictKey =
      state.wonStageIndex === 0
        ? 'winInstant'
        : state.wonStageIndex === 1
        ? 'winFast'
        : state.wonStageIndex <= 3
        ? 'winMid'
        : 'winLate';
    dom.revealVerdictBadge.textContent = t(verdictKey);
    dom.revealVerdictBadge.className = `verdict-badge ${state.wonStageIndex === 0 ? 'instant' : 'win'}`;
    dom.revealPointsPill.textContent = `+${state.roundScore.toLocaleString()} ${t('pts')}`;
  } else {
    dom.revealVerdictBadge.textContent = t('lostHeading');
    dom.revealVerdictBadge.className = 'verdict-badge lost';
    dom.revealPointsPill.textContent = `0 ${t('pts')}`;
  }

  dom.revealTitle.textContent = state.track.title;
  dom.revealArtist.textContent = state.track.artist;
  dom.revealMetaTags.innerHTML = '';
  const tags = [
    state.track.year ? String(state.track.year) : null,
    state.track.genre ? t('genre' + state.track.genre.charAt(0).toUpperCase() + state.track.genre.slice(1)) : null,
    getDiffLabel(state.track.difficulty || 'medium'),
  ].filter(Boolean);
  tags.forEach((tag) => {
    const span = document.createElement('span');
    span.className = 'meta-chip';
    span.textContent = tag;
    dom.revealMetaTags.appendChild(span);
  });

  // Streaming deep links
  const queryStr = encodeURIComponent(`${state.track.title} ${state.track.artist}`);
  dom.appleMusicLink.href = state.track.appleUrl || `https://music.apple.com/search?term=${queryStr}`;
  dom.spotifyLink.href = `https://open.spotify.com/search/${queryStr}`;
  dom.youtubeLink.href = `https://www.youtube.com/results?search_query=${queryStr}`;

  // Configure Next Song CTA label according to mode
  if (state.mode === 'daily' || state.mode === 'archive') {
    const isLast = state.dailyRoundIdx >= state.dailyTracks.length - 1;
    dom.nextSongBtnText.textContent = isLast ? t('dailyViewBreakdown') : `${t('nextSong')} (${state.dailyRoundIdx + 2}/5)`;
  } else if (state.mode === 'survival') {
    dom.nextSongBtnText.textContent = state.survivalLives <= 0 ? t('survivalGameOver') : t('nextSong');
  } else if (state.mode === 'party') {
    const isLastTurn = state.partyTurnIndex >= state.partyTotalTurns - 1;
    dom.nextSongBtnText.textContent = isLastTurn ? t('partyFinish') : t('partyNextTurn');
  } else {
    dom.nextSongBtnText.textContent = t('nextSong');
  }

  dom.fpProgressFill.style.width = '0%';
  dom.fpTimeLabel.textContent = `0:00 / 0:30`;
  updateFullPreviewUI(false);
  updateHud();

  // Auto-play full 30s celebration preview cleanly so player hears the hook!
  toggleFullPreview(0);
}

function handleNextAction() {
  audioEngine.stop();
  audioEngine.playSfx('tick');

  if (state.challenge) {
    clearChallengeMode();
    startUnlimitedRound(false);
    return;
  }

  if (state.mode === 'unlimited') {
    startUnlimitedRound(false);
  } else if (state.mode === 'daily' || state.mode === 'archive') {
    if (state.dailyRoundIdx < state.dailyTracks.length - 1) {
      state.dailyRoundIdx += 1;
      beginRound(state.dailyTracks[state.dailyRoundIdx], { autoPlay: false });
    } else if (state.mode === 'daily') {
      showView('daily');
      renderDailyLobby();
    } else {
      showView('archive');
      renderArchiveGrid();
      const total = state.dailyResults.reduce((a, b) => a + b.score, 0);
      showToast(`${t('archiveActiveTag', { date: state.dailyDateKey })} · ${total.toLocaleString()} / 6,000 ${t('pts')}`, 'success');
    }
  } else if (state.mode === 'survival') {
    if (state.survivalLives <= 0) {
      renderSurvivalScreen(true);
      showView('survival');
    } else {
      beginRound(pickSurvivalTrack(), { autoPlay: false });
    }
  } else if (state.mode === 'party') {
    state.partyTurnIndex += 1;
    if (state.partyTurnIndex >= state.partyTotalTurns) {
      renderPartyPodium();
      showView('party');
      launchConfetti(true);
    } else {
      renderPartyGate();
      showView('party');
    }
  }
}

// ============================================================================
// HUD & View Navigation
// ============================================================================

function showView(viewName) {
  dom.playView.classList.toggle('hidden', viewName !== 'play');
  dom.dailyIntroView.classList.toggle('hidden', viewName !== 'daily');
  dom.archiveView.classList.toggle('hidden', viewName !== 'archive');
  dom.survivalView.classList.toggle('hidden', viewName !== 'survival');
  dom.partyView.classList.toggle('hidden', viewName !== 'party');
}

function switchMode(newMode) {
  audioEngine.stop();
  audioEngine.playSfx('tick');
  state.mode = newMode;

  dom.modeTabs.forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.mode === newMode);
  });

  // Show/hide filter bar strictly for Unlimited mode
  dom.filterSection.classList.toggle('hidden', newMode !== 'unlimited');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');

  if (newMode === 'unlimited') {
    showView('play');
    if (state.challenge) {
      dom.challengeBanner.classList.remove('hidden');
    }
    startUnlimitedRound(false);
  } else if (newMode === 'daily') {
    clearChallengeMode(false);
    state.isArchiveRun = false;
    state.dailyDateKey = getUtcDateKey();
    renderDailyLobby();
    showView('daily');
  } else if (newMode === 'archive') {
    clearChallengeMode(false);
    renderArchiveGrid();
    showView('archive');
  } else if (newMode === 'survival') {
    clearChallengeMode(false);
    renderSurvivalScreen(false);
    showView('survival');
  } else if (newMode === 'party') {
    clearChallengeMode(false);
    renderPartySetup();
    showView('party');
  }
}

function updateHud() {
  const diff = state.track?.difficulty || 'medium';
  dom.hudTierDot.className = `tier-dot ${diff}`;
  dom.hudTierText.textContent = getDiffLabel(diff);

  dom.hudDailyDots.classList.add('hidden');
  dom.hudLives.classList.add('hidden');
  dom.hudPartyPlayer.classList.add('hidden');

  if (state.mode === 'unlimited') {
    dom.hudModePill.textContent = state.challenge
      ? 'CHALLENGE'
      : state.customArtist
      ? 'ARTIST'
      : t('navUnlimited').toUpperCase();
    dom.hudPrimaryLabel.textContent = t('streakLabel');
    dom.hudPrimaryVal.textContent = `${state.unlimitedStreak}`;
    dom.hudScoreVal.textContent = state.unlimitedScore.toLocaleString();
  } else if (state.mode === 'daily' || state.mode === 'archive') {
    dom.hudModePill.textContent =
      state.mode === 'daily'
        ? `DAILY ${state.dailyRoundIdx + 1}/5`
        : `${state.dailyDateKey}`;
    dom.hudDailyDots.classList.remove('hidden');
    dom.hudDailyDots.innerHTML = '';
    for (let i = 0; i < 5; i++) {
      const dot = document.createElement('span');
      dot.className = 'daily-dot-item';
      const res = state.dailyResults[i];
      if (res) {
        dot.classList.add(res.won ? (res.stageIndex === 0 ? 'instant' : 'won') : 'lost');
        dot.textContent = res.won ? '✓' : '×';
      } else {
        if (i === state.dailyRoundIdx) dot.classList.add('current');
        dot.textContent = String(i + 1);
      }
      dom.hudDailyDots.appendChild(dot);
    }
    const total = state.dailyResults.reduce((a, b) => a + b.score, 0);
    dom.hudPrimaryLabel.textContent = t('roundLabel');
    dom.hudPrimaryVal.textContent = `${state.dailyRoundIdx + 1}/5`;
    dom.hudScoreVal.textContent = total.toLocaleString();
  } else if (state.mode === 'survival') {
    dom.hudModePill.textContent = 'SURVIVAL';
    dom.hudLives.classList.remove('hidden');
    dom.hudLives.innerHTML = '';
    for (let i = 0; i < 3; i++) {
      const heart = document.createElement('span');
      heart.className = `life-heart ${i >= state.survivalLives ? 'lost' : ''}`;
      heart.textContent = '❤️';
      dom.hudLives.appendChild(heart);
    }
    dom.hudPrimaryLabel.textContent = t('comboLabel');
    dom.hudPrimaryVal.textContent = `${state.survivalStreak}×`;
    dom.hudScoreVal.textContent = state.survivalScore.toLocaleString();
  } else if (state.mode === 'party') {
    const player = state.partyPlayers[state.partyTurnIndex % state.partyPlayers.length];
    const roundNum = Math.floor(state.partyTurnIndex / state.partyPlayers.length) + 1;
    dom.hudModePill.textContent = `R${roundNum}/${state.partyRoundsPerPlayer}`;
    dom.hudPartyPlayer.classList.remove('hidden');
    dom.hudPartyPlayer.innerHTML = `<span class="party-color-dot" style="background:${player.color}"></span><span>${escapeHtml(player.name)}</span>`;
    dom.hudPrimaryLabel.textContent = t('roundLabel');
    dom.hudPrimaryVal.textContent = `${state.partyTurnIndex + 1}/${state.partyTotalTurns}`;
    dom.hudScoreVal.textContent = player.score.toLocaleString();
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// ============================================================================
// Unlimited Mode + Custom Any Artist
// ============================================================================

function startUnlimitedRound(autoPlay = false) {
  updatePoolCountUI();
  const pool = getFilteredPool();
  if (!pool.length) {
    dom.emptyPoolCard.classList.remove('hidden');
    dom.gameConsole.classList.add('hidden');
    return;
  }
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');

  let nextTrack = null;
  if (state.nextPreloadedTrack && pool.some((s) => s.id === state.nextPreloadedTrack.id)) {
    nextTrack = state.nextPreloadedTrack;
    state.nextPreloadedTrack = null;
    state.recentIds.push(nextTrack.id);
  } else {
    nextTrack = pickNextUnlimitedTrack();
  }
  beginRound(nextTrack, { autoPlay });
}

function resetAllFilters() {
  state.filters = { difficulty: 'all', region: 'all', genre: 'all', era: 'all', artist: 'all' };
  state.customArtist = null;
  dom.customArtistBanner.classList.add('hidden');
  dom.diffPills.forEach((p) => p.classList.toggle('active', p.dataset.diff === 'all'));
  dom.regionFilter.value = 'all';
  dom.genreFilter.value = 'all';
  dom.eraFilter.value = 'all';
  dom.artistFilter.value = 'all';
  state.nextPreloadedTrack = null;
  startUnlimitedRound(false);
}

async function activateCustomArtist(query) {
  const q = String(query || '').trim();
  if (!q) return;
  dom.customArtistStatus.textContent = t('artistCustomLoading');
  dom.customArtistSubmitBtn.disabled = true;

  try {
    const country = settings.lang === 'id' ? 'ID' : 'US';
    const { artistName, tracks } = await buildCustomArtistPool(q, country);
    if (!tracks.length) {
      dom.customArtistStatus.textContent = t('artistCustomEmpty');
      return;
    }
    state.customArtist = { name: artistName, tracks };
    state.recentIds = [];
    state.nextPreloadedTrack = null;
    dom.customArtistBannerText.textContent = t('artistCustomActive', { name: `${artistName} (${tracks.length})` });
    dom.customArtistBanner.classList.remove('hidden');
    closeModal('customArtistModal');
    showToast(t('artistCustomFound', { count: tracks.length }), 'success');

    if (state.mode !== 'unlimited') {
      state.mode = 'unlimited';
      dom.modeTabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.mode === 'unlimited'));
      dom.filterSection.classList.remove('hidden');
    }
    showView('play');
    startUnlimitedRound(false);
  } finally {
    dom.customArtistSubmitBtn.disabled = false;
  }
}

// ============================================================================
// Daily 5 & Archive Modes
// ============================================================================

function updateDailyNavDot() {
  const today = getUtcDateKey();
  const rec = loadDailyRecord(today);
  dom.dailyDot.classList.toggle('done', Boolean(rec?.completed));
}

function renderDailyLobby() {
  const today = getUtcDateKey();
  state.dailyDateKey = today;
  const rec = loadDailyRecord(today);
  const stats = loadStats();

  dom.dailyDateTag.textContent = `UTC · ${today}`;
  dom.dailyCountdown.textContent = getDailyCountdown();
  dom.dailyLobbyStreak.textContent = `${stats.dailyStreak}🔥`;

  // Render 5 tier slots
  dom.dailyLobbySlots.innerHTML = '';
  DIFFICULTIES.forEach((diff, idx) => {
    const slot = document.createElement('div');
    slot.className = 'daily-slot-card';
    const r = rec?.results?.[idx];
    if (r) {
      slot.classList.add(r.won ? (r.stageIndex === 0 ? 'instant' : 'won') : 'lost');
    }
    slot.innerHTML = `
      <span class="daily-slot-num">#${idx + 1}</span>
      <span class="daily-slot-tier">${escapeHtml(getDiffLabel(diff))}</span>
      <span class="daily-slot-res">${r ? (r.won ? getStageLabel(r.stageIndex) : '×') : '—'}</span>
    `;
    dom.dailyLobbySlots.appendChild(slot);
  });

  const totalScore = rec?.totalScore || 0;
  dom.dailyLobbyScore.textContent = `${totalScore.toLocaleString()} / 6,000`;

  if (rec?.completed) {
    dom.dailyStartActions.classList.add('hidden');
    dom.dailyCompleteBox.classList.remove('hidden');
    dom.dailyNickRow.classList.toggle('hidden', Boolean(rec.savedToBoard));

    dom.dailyBreakdownList.innerHTML = '';
    rec.results.forEach((r, idx) => {
      const item = document.createElement('div');
      item.className = 'breakdown-item';
      const cls = r.won ? (r.stageIndex === 0 ? 'instant' : 'won') : 'lost';
      item.innerHTML = `
        <div class="breakdown-left">
          <img class="breakdown-thumb" src="${escapeHtml(r.artwork)}" alt="">
          <div class="breakdown-song">
            <strong>#${idx + 1} · ${escapeHtml(r.title)}</strong>
            <span>${escapeHtml(r.artist)} · ${escapeHtml(getDiffLabel(r.diff))}</span>
          </div>
        </div>
        <span class="breakdown-score ${cls}">${r.won ? `${getStageLabel(r.stageIndex)} (+${r.score})` : '0'}</span>
      `;
      dom.dailyBreakdownList.appendChild(item);
    });
  } else {
    dom.dailyCompleteBox.classList.add('hidden');
    dom.dailyStartActions.classList.remove('hidden');
    dom.startDailyBtn.textContent = rec?.results?.length ? t('dailyResume') : t('dailyStart');
  }

  renderLeaderboard();
}

function renderLeaderboard() {
  const list = loadLeaderboard();
  dom.dailyLeaderboardWrap.classList.toggle('hidden', list.length === 0);
  dom.dailyLeaderboardList.innerHTML = '';
  list.slice(0, 8).forEach((entry, idx) => {
    const li = document.createElement('li');
    li.className = 'lb-row';
    li.innerHTML = `
      <div class="lb-left">
        <span class="lb-rank">#${idx + 1}</span>
        <strong>${escapeHtml(entry.name)}</strong>
        <span class="meta-chip">${escapeHtml(entry.dateKey)}</span>
      </div>
      <span class="lb-score">${entry.score.toLocaleString()} ${t('pts')}</span>
    `;
    dom.dailyLeaderboardList.appendChild(li);
  });
}

function launchDailySet(dateKey, isArchive = false) {
  state.isArchiveRun = isArchive;
  state.mode = isArchive ? 'archive' : 'daily';
  state.dailyDateKey = dateKey;
  state.dailyTracks = getDaily5Tracks(CATALOG, dateKey);

  if (!isArchive) {
    const existing = loadDailyRecord(dateKey);
    if (existing?.completed) {
      renderDailyLobby();
      showView('daily');
      return;
    }
    state.dailyResults = existing?.results ? [...existing.results] : [];
    state.dailyRoundIdx = state.dailyResults.length;
  } else {
    state.dailyResults = [];
    state.dailyRoundIdx = 0;
  }

  dom.filterSection.classList.add('hidden');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');
  showView('play');
  beginRound(state.dailyTracks[state.dailyRoundIdx], { autoPlay: false });
}

function renderArchiveGrid() {
  const dates = getPastUtcDates(24);
  const records = loadArchiveRecords();
  dom.archiveGrid.innerHTML = '';

  dates.forEach((d) => {
    const rec = records[d];
    const card = document.createElement('div');
    card.className = 'archive-card';
    card.innerHTML = `
      <div>
        <div class="archive-date">${d}</div>
        <div class="archive-status ${rec ? 'played' : ''}">
          ${rec ? t('archiveBest', { score: rec.bestScore.toLocaleString() }) : t('archiveUnplayed')}
        </div>
      </div>
      <button type="button" class="btn ${rec ? 'btn-secondary' : 'btn-primary'} btn-sm">
        ${rec ? t('archiveReplay') : t('archivePlay')}
      </button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      audioEngine.playSfx('tick');
      launchDailySet(d, true);
    });
    dom.archiveGrid.appendChild(card);
  });
}

// ============================================================================
// Survival Mode
// ============================================================================

function renderSurvivalScreen(showGameOver = false) {
  const stats = loadStats();
  dom.survivalBestScoreVal.textContent = stats.bestSurvivalScore.toLocaleString();
  dom.survivalBestCountVal.textContent = String(stats.bestSurvivalCount);

  if (showGameOver) {
    dom.survivalHeading.textContent = t('survivalGameOver');
    dom.survivalResultBox.classList.remove('hidden');
    dom.survivalFinalScoreVal.textContent = state.survivalScore.toLocaleString();
    const wonCount = state.survivalHistory.filter((h) => h.won).length;
    dom.survivalFinalSummary.textContent = `${t('survivalSongsCleared')}: ${wonCount} / ${state.survivalHistory.length}`;
    dom.survivalHistoryList.innerHTML = '';
    state.survivalHistory.forEach((h, i) => {
      const div = document.createElement('div');
      div.className = 'breakdown-item';
      const cls = h.won ? (h.stageIndex === 0 ? 'instant' : 'won') : 'lost';
      div.innerHTML = `
        <div class="breakdown-left">
          <img class="breakdown-thumb" src="${escapeHtml(h.artwork)}" alt="">
          <div class="breakdown-song">
            <strong>#${i + 1} · ${escapeHtml(h.title)}</strong>
            <span>${escapeHtml(h.artist)}</span>
          </div>
        </div>
        <span class="breakdown-score ${cls}">${h.won ? `${getStageLabel(h.stageIndex)} (+${h.score})` : '✕'}</span>
      `;
      dom.survivalHistoryList.appendChild(div);
    });
    dom.startSurvivalBtn.textContent = t('survivalPlayAgain');
  } else {
    dom.survivalHeading.textContent = t('survivalTitle');
    dom.survivalResultBox.classList.add('hidden');
    dom.startSurvivalBtn.textContent = t('survivalStart');
  }
}

function startSurvivalRun() {
  audioEngine.playSfx('tick');
  state.survivalActive = true;
  state.survivalLives = 3;
  state.survivalScore = 0;
  state.survivalStreak = 0;
  state.survivalHistory = [];
  state.survivalUsedIds.clear();

  dom.filterSection.classList.add('hidden');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');
  showView('play');
  beginRound(pickSurvivalTrack(), { autoPlay: false });
}

// ============================================================================
// Party Mode (Local 2–8 Players + Podium Celebration)
// ============================================================================

function renderPartySetup() {
  dom.partySetupBox.classList.remove('hidden');
  dom.partyGateBox.classList.add('hidden');
  dom.partyPodiumBox.classList.add('hidden');
  dom.partyHeading.textContent = t('partyTitle');
  dom.partySubtitle.textContent = t('partySubtitle');

  dom.partyPlayersInputs.innerHTML = '';
  state.partyPlayers.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = 'party-player-input-row';
    row.innerHTML = `
      <span class="party-color-dot" style="background:${p.color}"></span>
      <input type="text" maxlength="18" value="${escapeHtml(p.name)}" data-pidx="${idx}">
      ${
        state.partyPlayers.length > 2
          ? `<button type="button" class="icon-btn" data-remove="${idx}" aria-label="Remove">&times;</button>`
          : ''
      }
    `;
    row.querySelector('input').addEventListener('input', (e) => {
      state.partyPlayers[idx].name = e.target.value;
    });
    const rmBtn = row.querySelector('[data-remove]');
    if (rmBtn) {
      rmBtn.addEventListener('click', () => {
        state.partyPlayers.splice(idx, 1);
        renderPartySetup();
      });
    }
    dom.partyPlayersInputs.appendChild(row);
  });
  dom.addPartyPlayerBtn.classList.toggle('hidden', state.partyPlayers.length >= 8);
}

function startPartyGame() {
  audioEngine.playSfx('tick');
  state.partyPlayers.forEach((p, i) => {
    p.name = p.name.trim() || `Player ${i + 1}`;
    p.score = 0;
    p.wins = 0;
  });
  state.partyRegion = dom.partyRegionSelect.value;
  state.partyTurnIndex = 0;
  state.partyTotalTurns = state.partyPlayers.length * state.partyRoundsPerPlayer;
  state.partyUsedIds.clear();
  state.partyActive = true;

  renderPartyGate();
}

function renderPartyGate() {
  const player = state.partyPlayers[state.partyTurnIndex % state.partyPlayers.length];
  const roundNum = Math.floor(state.partyTurnIndex / state.partyPlayers.length) + 1;

  dom.partySetupBox.classList.add('hidden');
  dom.partyPodiumBox.classList.add('hidden');
  dom.partyGateBox.classList.remove('hidden');

  dom.partyHeading.textContent = `${t('roundLabel')} ${roundNum} / ${state.partyRoundsPerPlayer}`;
  dom.partySubtitle.textContent = t('partyTurnOf', { name: player.name });

  dom.partyGateAvatar.style.background = player.color;
  dom.partyGateAvatar.textContent = player.name.charAt(0).toUpperCase();
  dom.partyGateTitle.textContent = t('partyPassDevice', { name: player.name });

  dom.partyGateScoreboard.innerHTML = '';
  [...state.partyPlayers]
    .sort((a, b) => b.score - a.score)
    .forEach((p) => {
      const chip = document.createElement('span');
      chip.className = 'meta-chip';
      chip.innerHTML = `<i class="tier-dot" style="background:${p.color};margin-right:5px"></i>${escapeHtml(p.name)}: <strong>${p.score.toLocaleString()}</strong>`;
      dom.partyGateScoreboard.appendChild(chip);
    });
}

function renderPartyPodium() {
  const ranked = [...state.partyPlayers].sort((a, b) => b.score - a.score || b.wins - a.wins);
  dom.partySetupBox.classList.add('hidden');
  dom.partyGateBox.classList.add('hidden');
  dom.partyPodiumBox.classList.remove('hidden');

  dom.partyHeading.textContent = t('partyPodiumTitle');
  dom.partySubtitle.textContent = `${ranked[0].name} — ${ranked[0].score.toLocaleString()} ${t('pts')}`;

  dom.partyPodiumStage.innerHTML = '';
  const podiumOrder = ranked.length >= 3 ? [ranked[1], ranked[0], ranked[2]] : [ranked[1], ranked[0]];
  const podiumClasses = ranked.length >= 3 ? ['p2', 'p1', 'p3'] : ['p2', 'p1'];
  const podiumNums = ranked.length >= 3 ? ['2', '1', '3'] : ['2', '1'];

  podiumOrder.forEach((p, i) => {
    if (!p) return;
    const col = document.createElement('div');
    col.className = 'podium-col';
    col.innerHTML = `
      <div class="podium-name">${escapeHtml(p.name)}</div>
      <div class="podium-pts">${p.score.toLocaleString()} ${t('pts')}</div>
      <div class="podium-block ${podiumClasses[i]}">${podiumNums[i]}</div>
    `;
    dom.partyPodiumStage.appendChild(col);
  });

  dom.partyFullStandings.innerHTML = '';
  ranked.forEach((p, idx) => {
    const li = document.createElement('li');
    li.className = 'lb-row';
    li.innerHTML = `
      <div class="lb-left">
        <span class="lb-rank">#${idx + 1}</span>
        <span class="party-color-dot" style="background:${p.color}"></span>
        <strong>${escapeHtml(p.name)}</strong>
      </div>
      <span class="lb-score">${p.score.toLocaleString()} ${t('pts')}</span>
    `;
    dom.partyFullStandings.appendChild(li);
  });
}

// ============================================================================
// Instant Dual-Source Autocomplete (Curated 490 + Live Apple Music)
// ============================================================================

function searchLocalCatalog(query) {
  const nq = normalizeText(query);
  if (!nq) return [];
  const source = state.customArtist ? [...state.customArtist.tracks, ...CATALOG] : CATALOG;
  const scored = [];
  const seen = new Set();

  for (const s of source) {
    const sig = `${normalizeText(s.title)}::${normalizeText(s.artist)}`;
    if (seen.has(sig)) continue;
    const nt = normalizeText(s.title);
    const na = normalizeText(s.artist);
    const combined = `${nt} ${na}`;

    let rank = 0;
    if (nt === nq) rank = 120;
    else if (nt.startsWith(nq)) rank = 95;
    else if (na.startsWith(nq)) rank = 75;
    else if (nt.includes(nq)) rank = 65;
    else if (na.includes(nq)) rank = 50;
    else if (nq.split(' ').every((w) => combined.includes(w))) rank = 40;

    if (rank > 0) {
      seen.add(sig);
      scored.push({ track: s, rank });
    }
  }
  scored.sort((a, b) => b.rank - a.rank);
  return scored.slice(0, 8).map((x) => x.track);
}

function handleSearchInput() {
  const val = dom.guessInput.value;
  const trimmed = val.trim();
  dom.clearSearchBtn.classList.toggle('hidden', !val.length);
  state.selectedTrack = null;
  dom.submitGuessBtn.disabled = trimmed.length < 2;

  if (trimmed.length < 2) {
    hideSuggestions();
    return;
  }

  // 1. Instant local results (0ms lag!)
  const local = searchLocalCatalog(trimmed);
  state.suggestions = local;
  state.highlightedIdx = local.length ? 0 : -1;
  renderSuggestions(local, trimmed.length >= 2);

  // 2. Debounced live Apple Music search to cover literally ANY song in existence
  if (state.searchTimer) clearTimeout(state.searchTimer);
  if (state.searchAbort) state.searchAbort.abort();

  state.searchTimer = setTimeout(async () => {
    const controller = new AbortController();
    state.searchAbort = controller;
    const country = settings.lang === 'id' ? 'ID' : 'US';
    const live = await searchLiveSongs(trimmed, { country, limit: 10, signal: controller.signal });
    if (dom.guessInput.value.trim() !== trimmed) return;

    const merged = [...local];
    const seen = new Set(merged.map((m) => `${normalizeText(m.title)}::${normalizeText(m.artist)}`));
    for (const item of live) {
      const sig = `${normalizeText(item.title)}::${normalizeText(item.artist)}`;
      if (!seen.has(sig)) {
        seen.add(sig);
        merged.push(item);
      }
      if (merged.length >= 12) break;
    }
    state.suggestions = merged;
    if (state.highlightedIdx >= merged.length) state.highlightedIdx = merged.length ? 0 : -1;
    renderSuggestions(merged, false);
  }, 240);
}

function renderSuggestions(list, stillFetchingLive = false) {
  dom.suggestionsList.innerHTML = '';
  const rect = dom.guessInput.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  dom.suggestionsList.classList.toggle('open-up', spaceBelow < 270);

  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'suggestion-status';
    li.textContent = stillFetchingLive ? t('searchingLive') : t('noMatches');
    dom.suggestionsList.appendChild(li);
    dom.suggestionsList.classList.remove('hidden');
    return;
  }

  list.forEach((track, idx) => {
    const li = document.createElement('li');
    li.className = `suggestion-item ${idx === state.highlightedIdx ? 'highlighted' : ''}`;
    li.setAttribute('role', 'option');
    li.innerHTML = `
      <div class="sug-main">
        <span class="sug-title">${escapeHtml(track.title)}</span>
        <span class="sug-artist">${escapeHtml(track.artist)}</span>
      </div>
      ${track.year ? `<span class="sug-year">${track.year}</span>` : ''}
    `;
    li.addEventListener('mousedown', (e) => {
      e.preventDefault();
      selectSuggestion(track);
    });
    dom.suggestionsList.appendChild(li);
  });

  if (stillFetchingLive && list.length < 5) {
    const li = document.createElement('li');
    li.className = 'suggestion-status';
    li.textContent = t('searchingLive');
    dom.suggestionsList.appendChild(li);
  }
  dom.suggestionsList.classList.remove('hidden');
}

function selectSuggestion(track) {
  state.selectedTrack = track;
  dom.guessInput.value = `${track.title} — ${track.artist}`;
  dom.clearSearchBtn.classList.remove('hidden');
  dom.submitGuessBtn.disabled = false;
  hideSuggestions();
  dom.guessInput.focus();
}

function hideSuggestions() {
  dom.suggestionsList.classList.add('hidden');
  state.highlightedIdx = -1;
}

// ============================================================================
// Challenge Link & Sharing (Clipboard + PNG Download Card)
// ============================================================================

async function checkIncomingChallengeHash() {
  const payload = decodeChallengeHash(window.location.hash);
  if (!payload) return false;

  let track = CATALOG.find((s) => String(s.id) === String(payload.id));
  if (!track) {
    track = await lookupTrackById(payload.id);
  }
  if (!track) return false;

  state.challenge = payload;
  state.mode = 'unlimited';
  dom.modeTabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.mode === 'unlimited'));
  dom.filterSection.classList.add('hidden');
  dom.challengeBanner.classList.remove('hidden');

  if (payload.challengerWon && payload.challengerStage !== null) {
    dom.challengeBannerText.textContent = t('challengeBannerFrom', {
      stage: getStageLabel(payload.challengerStage),
      pts: payload.challengerScore.toLocaleString(),
    });
  } else if (payload.challengerStage === null && !payload.challengerWon && payload.challengerScore === 0) {
    dom.challengeBannerText.textContent = t('challengeBanner');
  } else {
    dom.challengeBannerText.textContent = t('challengeBannerMissed');
  }

  showView('play');
  beginRound(track, { autoPlay: false });
  return true;
}

function clearChallengeMode(clearHash = true) {
  state.challenge = null;
  dom.challengeBanner.classList.add('hidden');
  if (state.mode === 'unlimited') dom.filterSection.classList.remove('hidden');
  if (clearHash && window.location.hash.includes('c=')) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

async function copyText(str) {
  try {
    await navigator.clipboard.writeText(str);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = str;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return true;
  }
}

async function shareCurrentRoundResult() {
  const grid = formatStageResultGrid(state.attempts, state.wonStageIndex);
  const won = state.roundStatus === 'won';
  const stageStr = won ? getStageLabel(state.wonStageIndex) : 'X';
  const text = `🎧 SongPulse · ${getDiffLabel(state.track.difficulty || 'medium')}\n${grid}  ${stageStr} · +${state.roundScore.toLocaleString()} pts\n🔥 Streak: ${state.unlimitedStreak}`;
  await copyText(text);
  showToast(t('copiedResult'), 'success');
}

async function shareChallengeLink() {
  if (!state.track) return;
  const link = encodeChallengePayload({
    id: state.track.id,
    stageIndex: state.wonStageIndex,
    score: state.roundScore,
    won: state.roundStatus === 'won',
    cueMode: settings.cueMode,
  });
  await copyText(link);
  showToast(t('copiedChallenge'), 'success');
}

async function shareDaily5Result() {
  const rec = loadDailyRecord(state.dailyDateKey);
  if (!rec) return;
  const icons = rec.results
    .map((r) => (r.won ? STAGES[r.stageIndex].emoji : '❌'))
    .join('');
  const wonCount = rec.results.filter((r) => r.won).length;
  const text = `🎧 SongPulse Daily 5 (${rec.dateKey})\n${icons}  ${wonCount}/5 · ${rec.totalScore.toLocaleString()} / 6,000 pts`;
  await copyText(text);
  showToast(t('copiedResult'), 'success');
}

// ============================================================================
// Settings, Stage Toggles & Stats Modal
// ============================================================================

function renderStageToggles() {
  dom.stageTogglesRow.innerHTML = '';
  STAGES.forEach((st, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `stage-chip-toggle ${settings.enabledStages[idx] ? 'on' : ''}`;
    btn.textContent = getStageLabel(idx);
    btn.addEventListener('click', () => {
      const next = [...settings.enabledStages];
      const onCount = next.filter(Boolean).length;
      if (next[idx] && onCount <= 1) return; // Always keep at least 1 stage active
      next[idx] = !next[idx];
      settings.enabledStages = next;
      saveSettings(settings);
      audioEngine.playSfx('tick');
      renderStageToggles();
      renderTimelineAxis();
      if (state.mode === 'unlimited' && state.roundStatus === 'playing') {
        const active = getActiveStageIndices();
        if (!active.includes(state.stageIndex)) {
          state.stageIndex = active[0];
          updateStageReadout();
          updateTimelineMask(0);
          updateSkipButtonLabel();
        }
      }
    });
    dom.stageTogglesRow.appendChild(btn);
  });
}

function renderStatsModal() {
  const stats = loadStats();
  const winRate = stats.played ? Math.round((stats.won / stats.played) * 100) : 0;
  dom.stPlayed.textContent = String(stats.played);
  dom.stWinRate.textContent = `${winRate}%`;
  dom.stBestStreak.textContent = String(stats.bestStreak);
  dom.stDailyStreak.textContent = String(stats.bestDailyStreak);
  dom.stBestSurvival.textContent = stats.bestSurvivalScore.toLocaleString();

  const maxWin = Math.max(1, ...stats.stageWins);
  dom.stageDistBars.innerHTML = '';
  STAGES.forEach((st, idx) => {
    const count = stats.stageWins[idx] || 0;
    const pct = Math.round((count / maxWin) * 100);
    const row = document.createElement('div');
    row.className = 'dist-row';
    row.innerHTML = `
      <span>${getStageLabel(idx)}</span>
      <div class="dist-track"><div class="dist-fill" style="width:${count ? Math.max(5, pct) : 0}%"></div></div>
      <span>${count}</span>
    `;
    dom.stageDistBars.appendChild(row);
  });
}

function openModal(id) {
  audioEngine.playSfx('tick');
  const el = $(id);
  if (!el) return;
  el.classList.remove('hidden');
  el.setAttribute('aria-hidden', 'false');
}

function closeModal(id) {
  const el = $(id);
  if (!el) return;
  el.classList.add('hidden');
  el.setAttribute('aria-hidden', 'true');
}

// ============================================================================
// Event Listeners & Keyboard Fluidity
// ============================================================================

function bindEvents() {
  // Brand reset
  dom.brandBtn.addEventListener('click', () => switchMode('unlimited'));

  // Mode tabs
  dom.modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => switchMode(tab.dataset.mode));
  });

  // Language 1-click switch
  dom.langToggleBtn.addEventListener('click', () => {
    settings.lang = settings.lang === 'id' ? 'en' : 'id';
    saveSettings(settings);
    audioEngine.playSfx('tick');
    applySettingsToDom();
    if (state.track) updateHud();
  });

  // Modals open/close
  dom.settingsBtn.addEventListener('click', () => openModal('settingsBackdrop'));
  dom.helpBtn.addEventListener('click', () => openModal('helpModal'));
  dom.statsBtn.addEventListener('click', () => {
    renderStatsModal();
    openModal('statsModal');
  });

  document.querySelectorAll('.close-modal').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  // Filter controls
  dom.diffPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      audioEngine.playSfx('tick');
      state.filters.difficulty = pill.dataset.diff;
      state.customArtist = null;
      dom.customArtistBanner.classList.add('hidden');
      dom.diffPills.forEach((p) => p.classList.toggle('active', p === pill));
      state.nextPreloadedTrack = null;
      startUnlimitedRound(false);
    });
  });

  const onFilterChange = () => {
    audioEngine.playSfx('tick');
    state.filters.region = dom.regionFilter.value;
    state.filters.genre = dom.genreFilter.value;
    state.filters.era = dom.eraFilter.value;
    state.filters.artist = dom.artistFilter.value;
    state.customArtist = null;
    dom.customArtistBanner.classList.add('hidden');
    state.nextPreloadedTrack = null;
    startUnlimitedRound(false);
  };

  dom.regionFilter.addEventListener('change', onFilterChange);
  dom.genreFilter.addEventListener('change', onFilterChange);
  dom.eraFilter.addEventListener('change', onFilterChange);
  dom.artistFilter.addEventListener('change', onFilterChange);

  dom.clearFiltersBtn.addEventListener('click', resetAllFilters);
  dom.emptyClearBtn.addEventListener('click', resetAllFilters);
  dom.toggleFiltersBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    const isOpen = dom.filterControlsRow.classList.toggle('expanded');
    dom.toggleFiltersBtn.classList.toggle('active', isOpen);
    dom.toggleFiltersBtn.setAttribute('aria-expanded', String(isOpen));
  });
  dom.rerollBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    state.nextPreloadedTrack = null;
    startUnlimitedRound(false);
  });

  // Custom Any Artist modal
  const openArtistModal = () => {
    dom.customArtistStatus.textContent = '';
    dom.customArtistInput.value = '';
    openModal('customArtistModal');
    setTimeout(() => dom.customArtistInput.focus(), 60);
  };
  dom.openCustomArtistBtn.addEventListener('click', openArtistModal);
  dom.emptyArtistBtn.addEventListener('click', openArtistModal);
  dom.customArtistForm.addEventListener('submit', (e) => {
    e.preventDefault();
    activateCustomArtist(dom.customArtistInput.value);
  });
  dom.quickArtistChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip-btn');
    if (chip) {
      dom.customArtistInput.value = chip.dataset.artist;
      activateCustomArtist(chip.dataset.artist);
    }
  });
  dom.clearCustomArtistBtn.addEventListener('click', () => {
    state.customArtist = null;
    dom.customArtistBanner.classList.add('hidden');
    startUnlimitedRound(false);
  });

  dom.exitChallengeBtn.addEventListener('click', () => {
    clearChallengeMode(true);
    startUnlimitedRound(false);
  });

  // Play Disc & Waveform click
  dom.playDiscBtn.addEventListener('click', playCurrentClue);
  dom.waveformTrack.addEventListener('click', () => {
    if (state.roundStatus === 'playing') playCurrentClue();
  });
  dom.replayBtn.addEventListener('click', () => {
    if (state.roundStatus === 'playing') {
      audioEngine.stop();
      playCurrentClue();
    }
  });

  dom.cueModeToggleBtn.addEventListener('click', () => {
    settings.cueMode = settings.cueMode === 'smart' ? 'start' : 'smart';
    saveSettings(settings);
    audioEngine.playSfx('tick');
    applySettingsToDom();
    if (state.loadedAudio) {
      applyWaveformPeaks(settings.cueMode === 'smart' ? state.loadedAudio.peaks15Smart : state.loadedAudio.peaks15Start);
    }
    if (state.roundStatus === 'playing') {
      audioEngine.stop();
      playCurrentClue();
    }
  });

  // Volume sliders & mute
  let lastNonZeroVol = settings.volume || 0.82;
  const updateVol = (v) => {
    const val = Math.max(0, Math.min(1, Number(v)));
    if (val > 0.02) lastNonZeroVol = val;
    settings.volume = val;
    saveSettings(settings);
    applySettingsToDom();
  };
  dom.quickVolumeSlider.addEventListener('input', (e) => updateVol(e.target.value));
  dom.settingsVolumeSlider.addEventListener('input', (e) => updateVol(e.target.value));
  dom.muteToggleBtn.addEventListener('click', () => {
    updateVol(settings.volume > 0.01 ? 0 : lastNonZeroVol);
  });

  // Search Input & Autocomplete
  dom.guessInput.addEventListener('input', handleSearchInput);
  dom.guessInput.addEventListener('focus', () => {
    if (dom.guessInput.value.trim().length >= 2 && state.suggestions.length) {
      dom.suggestionsList.classList.remove('hidden');
    }
  });
  dom.clearSearchBtn.addEventListener('click', () => {
    dom.guessInput.value = '';
    state.selectedTrack = null;
    dom.clearSearchBtn.classList.add('hidden');
    dom.submitGuessBtn.disabled = true;
    hideSuggestions();
    dom.guessInput.focus();
  });

  dom.guessInput.addEventListener('keydown', (e) => {
    const open = !dom.suggestionsList.classList.contains('hidden') && state.suggestions.length > 0;
    if (e.key === 'ArrowDown' && open) {
      e.preventDefault();
      state.highlightedIdx = (state.highlightedIdx + 1) % state.suggestions.length;
      renderSuggestions(state.suggestions, false);
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      state.highlightedIdx = (state.highlightedIdx - 1 + state.suggestions.length) % state.suggestions.length;
      renderSuggestions(state.suggestions, false);
    } else if (e.key === 'Escape') {
      hideSuggestions();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && state.highlightedIdx >= 0 && !state.selectedTrack) {
        selectSuggestion(state.suggestions[state.highlightedIdx]);
      } else {
        handleSubmitGuess();
      }
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) hideSuggestions();
  });

  dom.skipBtn.addEventListener('click', handleSkip);
  dom.submitGuessBtn.addEventListener('click', handleSubmitGuess);

  // Reveal Controls
  dom.fullPreviewPlayBtn.addEventListener('click', () => toggleFullPreview(null));
  dom.fullPreviewScrub.addEventListener('click', (e) => {
    const rect = dom.fullPreviewScrub.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const total = state.loadedAudio?.duration || 30;
    toggleFullPreview(frac * total);
  });
  dom.nextSongBtn.addEventListener('click', handleNextAction);
  dom.challengeFriendBtn.addEventListener('click', shareChallengeLink);
  dom.shareResultBtn.addEventListener('click', shareCurrentRoundResult);
  dom.downloadCardBtn.addEventListener('click', () => {
    downloadShareCard({
      modeLabel: state.mode.toUpperCase(),
      won: state.roundStatus === 'won',
      stageIndex: state.wonStageIndex ?? 4,
      score: state.roundScore,
      streak: state.mode === 'survival' ? state.survivalStreak : state.unlimitedStreak,
      difficultyLabel: getDiffLabel(state.track?.difficulty || 'medium'),
      trackTitle: state.track?.title || '',
      trackArtist: state.track?.artist || '',
    });
    showToast(t('savedCard'), 'success');
  });

  // Daily 5 controls
  dom.startDailyBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    launchDailySet(getUtcDateKey(), false);
  });
  dom.dailyQuickArchiveBtn.addEventListener('click', () => switchMode('archive'));
  dom.dailyToArchiveBtn.addEventListener('click', () => switchMode('archive'));
  dom.dailyShareResultBtn.addEventListener('click', shareDaily5Result);
  dom.dailyDownloadCardBtn.addEventListener('click', () => {
    const rec = loadDailyRecord(state.dailyDateKey);
    if (!rec) return;
    downloadShareCard({
      modeLabel: 'DAILY 5',
      won: true,
      dailySummary: {
        dateKey: rec.dateKey,
        totalScore: rec.totalScore,
        results: rec.results,
      },
    });
    showToast(t('savedCard'), 'success');
  });
  dom.dailySaveNickBtn.addEventListener('click', () => {
    const rec = loadDailyRecord(state.dailyDateKey);
    if (!rec) return;
    const nick = dom.dailyNickInput.value.trim() || 'Listener';
    const wonCount = rec.results.filter((r) => r.won).length;
    saveLeaderboardEntry({
      name: nick,
      score: rec.totalScore,
      wonCount,
      dateKey: rec.dateKey,
    });
    rec.savedToBoard = true;
    saveDailyRecord(state.dailyDateKey, rec);
    dom.dailyNickRow.classList.add('hidden');
    renderLeaderboard();
    showToast(t('dailyNickSaved'), 'success');
  });

  // Survival
  dom.startSurvivalBtn.addEventListener('click', startSurvivalRun);

  // Party Mode
  dom.addPartyPlayerBtn.addEventListener('click', () => {
    if (state.partyPlayers.length >= 8) return;
    const idx = state.partyPlayers.length;
    state.partyPlayers.push({
      name: `Player ${idx + 1}`,
      color: PARTY_COLORS[idx % PARTY_COLORS.length],
      score: 0,
      wins: 0,
    });
    renderPartySetup();
  });
  dom.partyRoundsSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.partyRoundsPerPlayer = Number(btn.dataset.rounds);
    syncSegGroup(dom.partyRoundsSeg, 'rounds', btn.dataset.rounds);
  });
  dom.startPartyBtn.addEventListener('click', startPartyGame);
  dom.partyReadyBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    dom.filterSection.classList.add('hidden');
    showView('play');
    beginRound(pickPartyTrack(), { autoPlay: false });
  });
  dom.partyPlayAgainBtn.addEventListener('click', renderPartySetup);

  // Settings Drawer
  dom.setCueSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.cueMode = btn.dataset.cue;
    saveSettings(settings);
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setSpotlightSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.spotlight = btn.dataset.spotlight;
    saveSettings(settings);
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setLayoutSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.layout = btn.dataset.layout;
    saveSettings(settings);
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setStyleSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.style = btn.dataset.style;
    saveSettings(settings);
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setThemeSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.theme = btn.dataset.theme;
    saveSettings(settings);
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.sfxToggle.addEventListener('change', () => {
    settings.sfx = dom.sfxToggle.checked;
    saveSettings(settings);
    applySettingsToDom();
    if (settings.sfx) audioEngine.playSfx('tick');
  });
  dom.easySearchToggle.addEventListener('change', () => {
    settings.easySearch = dom.easySearchToggle.checked;
    saveSettings(settings);
  });

  // Stats Reset
  dom.resetStatsBtn.addEventListener('click', () => {
    if (window.confirm(t('statResetConfirm'))) {
      resetAllStats();
      updateDailyNavDot();
      renderStatsModal();
      showToast('✓', 'success');
    }
  });

  // Global Keyboard Shortcuts (Space = Play/Replay, R = Instant Replay, Enter = Next on reveal, Esc = Close modal)
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === 'Escape') {
      closeModal('settingsBackdrop');
      closeModal('customArtistModal');
      closeModal('statsModal');
      closeModal('helpModal');
      return;
    }

    const anyModalOpen = Array.from(document.querySelectorAll('.modal-backdrop')).some(
      (m) => !m.classList.contains('hidden')
    );
    if (anyModalOpen || isTyping) return;

    if (!dom.playView.classList.contains('hidden')) {
      if (e.code === 'Space') {
        e.preventDefault();
        if (state.roundStatus === 'playing') playCurrentClue();
        else if (state.roundStatus === 'won' || state.roundStatus === 'lost') toggleFullPreview(null);
      } else if (e.key === 'r' || e.key === 'R') {
        if (state.roundStatus === 'playing') {
          e.preventDefault();
          audioEngine.stop();
          playCurrentClue();
        }
      } else if (e.key === 'Enter' && (state.roundStatus === 'won' || state.roundStatus === 'lost')) {
        e.preventDefault();
        handleNextAction();
      }
    }
  });

  window.addEventListener('hashchange', () => {
    checkIncomingChallengeHash();
  });
}

// ============================================================================
// Bootstrap Application
// ============================================================================

async function init() {
  // Populate Featured Artists dropdown
  FEATURED_ARTISTS.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    dom.artistFilter.appendChild(opt);
  });

  initTimelineDOM();
  applySettingsToDom();
  updateDailyNavDot();
  bindEvents();
  startVisualLoop();

  // Live UTC countdown ticker for Daily 5
  setInterval(() => {
    if (!dom.dailyIntroView.classList.contains('hidden')) {
      dom.dailyCountdown.textContent = getDailyCountdown();
    }
  }, 1000);

  // Check if user opened a Friend Challenge URL (#c=...)
  const hadChallenge = await checkIncomingChallengeHash();
  if (!hadChallenge) {
    startUnlimitedRound(false);
  }
}

init();
