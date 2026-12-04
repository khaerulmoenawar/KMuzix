import { CATALOG, FEATURED_ARTISTS } from './catalog.js';
import { createTranslator } from './i18n.js';
import { audioEngine } from './audio.js';
import { lookupTrackById, lookupTracksByIds, searchLiveSongs, buildCustomArtistPool } from './itunes.js';
import {
  STAGES,
  DIFFICULTIES,
  DIFF_MULTIPLIERS,
  calculateRoundScore,
  timeToProgressPct,
  progressPctToTime,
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
  AVATAR_OPTIONS,
  loadSettings,
  saveSettings,
  loadProfile,
  saveProfile,
  loadStats,
  recordRoundStat,
  recordVersusOutcome,
  recordRankedOutcome,
  previewRankedStakes,
  hydrateLocalFromCloud,
  getRankBadge,
  getRankEmblemSvg,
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
import {
  onlineRoom,
  buildRoomInviteLink,
  buildRankedInviteLink,
  extractRoomCodeFromHash,
  extractRankedCodeFromHash,
  sanitizeRoomCode,
} from './multiplayer.js';
import { AI_RIVALS, aiRival } from './aiRival.js';
import { infinitePool } from './infinitePool.js';
import { accountService, rankedMatchmaker } from './account.js';
import { getActiveSupabaseConfig } from './supabaseConfig.js';
import {
  KMODE_EMOJIS,
  kmodeLibrary,
  dedupeTracks,
  makeTrackSignature,
  computeKModeGrade,
  encodeKModeShareLink,
  decodeKModeHash,
  exportPlaylistToJson,
  parsePlaylistJson,
  parseCsvTracks,
  parseM3uTracks,
  parsePlainTextLines,
  resolveEntriesToTracks,
  importFromSmartUrl,
} from './kmode.js';
import {
  detectPerformanceTier,
  SlidingPill,
  WaveformCanvasRenderer,
  SonicOrbRenderer,
  attachMagneticPull,
  attach3dTilt,
} from './motion.js';

// ============================================================================
// Global State
// ============================================================================

const settings = loadSettings();
const profile = loadProfile();
const t = createTranslator(() => settings.lang);

const PARTY_COLORS = [
  '#fa2d55', '#38bdf8', '#22c55e', '#facc15',
  '#f97316', '#ff6b9d', '#a3e635', '#2dd4bf',
];

const MODE_TAB_ORDER = ['unlimited', 'daily', 'archive', 'survival', 'kmode', 'versus'];

const QUICK_MIXES = {
  indo2000s: { region: 'indonesia', era: '2000s', genre: 'all', difficulty: 'all' },
  indoIndie: { region: 'indonesia', era: 'all', genre: 'alternative', difficulty: 'all' },
  iconic01: { region: 'all', era: 'all', genre: 'all', difficulty: 'easy' },
  kpop: { region: 'kpop', era: 'all', genre: 'kpop', difficulty: 'all' },
  jpop: { region: 'jpop', era: 'all', genre: 'all', difficulty: 'all' },
  classicRock: { region: 'global', era: 'all', genre: 'rock', difficulty: 'all' },
  viral2020s: { region: 'all', era: '2020s', genre: 'all', difficulty: 'all' },
};

const state = {
  // 'unlimited' | 'daily' | 'archive' | 'survival' | 'kmode' | 'party' | 'online_vs' | 'ai_vs'
  mode: 'unlimited',
  vsSubTab: 'ranked', // 'ranked' | 'online' | 'ai' | 'local'
  rankedBoardTab: 'leaderboard', // 'leaderboard' | 'history'
  accAuthTab: 'login', // 'login' | 'register'
  accRegisterAvatar: '🎧',

  // Unlimited filters & session preservation
  filters: { difficulty: 'all', region: 'all', genre: 'all', era: 'all', artist: 'all' },
  activeMix: null,
  customArtist: null,
  recentIds: [],
  recentArtists: [],
  unlimitedStreak: 0,
  unlimitedScore: 0,
  displayedScore: 0,
  scoreAnimRaf: 0,
  savedUnlimitedRound: null,

  // Active challenge link
  challenge: null,

  // Current round state
  roundToken: 0,
  track: null,
  loadedAudio: null,
  stageIndex: 0,
  attempts: [],
  roundStatus: 'idle', // 'idle' | 'playing' | 'waiting_others' | 'won' | 'lost'
  roundScore: 0,
  wonStageIndex: null,
  isAudioLoading: false,
  isFullPreviewPlaying: false,
  previewPausedAtSec: 0,
  audioErrorSkipTimer: null,
  sfxDelayTimer: null,

  // Search autocomplete
  selectedTrack: null,
  suggestions: [],
  highlightedIdx: -1,
  searchAbort: null,
  searchTimer: null,
  typingDebounce: null,

  // Daily 5 / Archive
  dailyDateKey: getUtcDateKey(),
  dailyTracks: [],
  dailyRoundIdx: 0,
  dailyResults: [],
  isArchiveRun: false,

  // Survival
  survivalActive: false,
  survivalLives: 3,
  survivalScore: 0,
  survivalStreak: 0,
  survivalHistory: [],
  survivalUsedIds: new Set(),
  survivalNextPreloadedTrack: null,

  // Local Pass & Play
  partyPlayers: [
    { name: '', color: PARTY_COLORS[0], score: 0, wins: 0 },
    { name: '', color: PARTY_COLORS[1], score: 0, wins: 0 },
  ],
  partyRoundsPerPlayer: 3,
  partyRegion: 'all',
  partyTurnIndex: 0,
  partyTotalTurns: 0,
  partyUsedIds: new Set(),
  partyNextPreloadedTrack: null,

  // Online VS Room Client Tracking
  vsSelectedFormat: 'duel',
  lastOnlinePhase: null,
  lastOnlineRoundIdx: -1,
  lastOnlineCountdown: null,
  lastOnlineBuzzStage: -1,
  lastSuddenAlertRound: -1,
  onlineEloAppliedForMatch: false,
  onlineActionPending: false,
  rankedAutoStarting: false,
  rankedAutoStartTimer: null,
  buzzCooldownEnd: 0,
  lastClockText: '',
  lastRoomClockText: '',
  lastBuzzHintText: '',

  // AI Rival 1v1 Duel State
  aiSelectedKey: 'pro',
  aiTracks: [],
  aiRoundIdx: 0,
  aiRoundEndsAt: 0,
  aiRoundStartedAt: 0,
  aiRoundDurationMs: 30000,
  aiTimerHandle: null,
  aiSuddenTriggered: false,
  aiMeScore: 0,
  aiOppScore: 0,
  aiMeStatus: 'playing', // 'playing' | 'solved' | 'failed'
  aiMeRoundPts: 0,
  aiMeSolvedStage: null,
  aiMeElapsedMs: null,
  aiOppStatus: 'playing', // 'playing' | 'typing' | 'solved' | 'failed'
  aiOppStage: 0,
  aiOppRoundPts: 0,
  aiOppSolvedStage: null,
  aiOppElapsedMs: null,
  aiHistory: [],

  // KMode Personal Playlist Arena State
  kmodeStyle: 'endless', // 'endless' | 'fullrun' | 'survival'
  kmodeActivePlaylist: null,
  kmodeQueue: [],
  kmodeIndex: 0,
  kmodeRecentIds: [],
  kmodeRecentArtists: [],
  kmodeNextPreloadedTrack: null,
  kmodeScore: 0,
  kmodeStreak: 0,
  kmodeLives: 3,
  kmodeHistory: [],
  kmodeStarterBusy: false,
  kmodeDraft: {
    id: null,
    name: '',
    emoji: '🎧',
    sourceTag: 'KMode',
    tracks: [],
    activeTab: 'search',
    importAbort: null,
    searchTimer: null,
    searchAbort: null,
    lastSearchQuery: '',
  },

  // UI & Modal Focus Tracking
  lastModalTrigger: null,
  prevTabIdx: 0,
  lastRenderedLang: null,
  nextPreloadedTrack: null,
};

// ============================================================================
// DOM References
// ============================================================================

const $ = (id) => document.getElementById(id);

const dom = {
  html: document.documentElement,
  spotlightBeam: $('spotlightBeam'),
  fpsBadge: $('fpsBadge'),
  confettiCanvas: $('confettiCanvas'),
  floatingReactions: $('floatingReactions'),

  brandBtn: $('brandBtn'),
  modeNav: $('modeNav'),
  modeTabs: document.querySelectorAll('.mode-tab'),
  dailyDot: $('dailyDot'),
  onlineLiveDot: $('onlineLiveDot'),
  langToggleBtn: $('langToggleBtn'),
  langBadge: $('langBadge'),
  statsBtn: $('statsBtn'),
  settingsBtn: $('settingsBtn'),
  helpBtn: $('helpBtn'),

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
  kmodeView: $('kmodeView'),
  versusView: $('versusView'),

  // Single-Row Toolbar & Filter Modal
  filterSection: $('filterSection'),
  openFilterModalBtn: $('openFilterModalBtn'),
  activeFilterSummary: $('activeFilterSummary'),
  filterModal: $('filterModal'),
  filterModalCount: $('filterModalCount'),
  infinitePoolDesc: $('infinitePoolDesc'),
  expandPoolBtn: $('expandPoolBtn'),
  modalResetFiltersBtn: $('modalResetFiltersBtn'),
  applyFilterModalBtn: $('applyFilterModalBtn'),
  quickMixRow: $('quickMixRow'),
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
  vsOverlay: $('vsOverlay'),
  vsOverlayTag: $('vsOverlayTag'),
  vsOverlayBig: $('vsOverlayBig'),
  vsOverlaySub: $('vsOverlaySub'),
  vsDuelBar: $('vsDuelBar'),
  duelMeAvatar: $('duelMeAvatar'),
  duelMeName: $('duelMeName'),
  duelMeStatus: $('duelMeStatus'),
  duelMeScore: $('duelMeScore'),
  duelOppAvatar: $('duelOppAvatar'),
  duelOppName: $('duelOppName'),
  duelOppStatus: $('duelOppStatus'),
  duelOppScore: $('duelOppScore'),
  vsClockPill: $('vsClockPill'),
  duelTugFill: $('duelTugFill'),
  vsRosterWrap: $('vsRosterWrap'),
  vsRoomTimerPill: $('vsRoomTimerPill'),
  vsRuleAlertBanner: $('vsRuleAlertBanner'),
  vsRosterStrip: $('vsRosterStrip'),
  vsAlertStrip: $('vsAlertStrip'),
  vsWaitingBanner: $('vsWaitingBanner'),
  vsReactionBar: $('vsReactionBar'),
  vsRoundStandings: $('vsRoundStandings'),

  hudModePill: $('hudModePill'),
  hudTierPill: $('hudTierPill'),
  hudTierDot: $('hudTierDot'),
  hudTierText: $('hudTierText'),
  hudDailyDots: $('hudDailyDots'),
  hudLives: $('hudLives'),
  hudPartyPlayer: $('hudPartyPlayer'),
  hudStreakStat: $('hudStreakStat'),
  hudPrimaryLabel: $('hudPrimaryLabel'),
  hudPrimaryVal: $('hudPrimaryVal'),
  hudScoreVal: $('hudScoreVal'),
  scoreDeltaPop: $('scoreDeltaPop'),
  hudLeaveVsBtn: $('hudLeaveVsBtn'),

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

  timelineWrap: $('timelineWrap'),
  waveformTrack: $('waveformTrack'),
  waveformCanvas: $('waveformCanvas'),
  stageAxis: $('stageAxis'),

  playbackStrip: $('playbackStrip'),
  replayBtn: $('replayBtn'),
  cueModeToggleBtn: $('cueModeToggleBtn'),
  cueModeLabel: $('cueModeLabel'),
  muteToggleBtn: $('muteToggleBtn'),
  volIconOn: $('volIconOn'),
  volIconOff: $('volIconOff'),
  quickVolumeSlider: $('quickVolumeSlider'),

  guessTrail: $('guessTrail'),
  guessArea: $('guessArea'),
  searchInputBox: $('searchInputBox'),
  searchKbdHint: $('searchKbdHint'),
  guessInput: $('guessInput'),
  clearSearchBtn: $('clearSearchBtn'),
  suggestionsList: $('suggestionsList'),
  skipBtn: $('skipBtn'),
  skipBtnText: $('skipBtnText'),
  submitGuessBtn: $('submitGuessBtn'),
  roundPromptHint: $('roundPromptHint'),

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
  revealSecondaryActions: $('revealSecondaryActions'),
  challengeFriendBtn: $('challengeFriendBtn'),
  shareResultBtn: $('shareResultBtn'),
  downloadCardBtn: $('downloadCardBtn'),
  appleMusicLink: $('appleMusicLink'),
  spotifyLink: $('spotifyLink'),
  youtubeLink: $('youtubeLink'),

  // Versus Hub
  vsSubTabsWrap: $('vsSubTabsWrap'),
  vsSubTabs: $('vsSubTabs'),
  vsRankPill: $('vsRankPill'),
  vsProfileStrip: $('vsProfileStrip'),
  avatarPicker: $('avatarPicker'),
  vsNicknameInput: $('vsNicknameInput'),
  onlineLandingBox: $('onlineLandingBox'),
  vsFormatSeg: $('vsFormatSeg'),
  createOnlineRoomBtn: $('createOnlineRoomBtn'),
  joinOnlineForm: $('joinOnlineForm'),
  joinCodeInput: $('joinCodeInput'),
  joinOnlineRoomBtn: $('joinOnlineRoomBtn'),
  onlineConnectStatus: $('onlineConnectStatus'),

  onlineLobbyBox: $('onlineLobbyBox'),
  lobbyCodeDisplay: $('lobbyCodeDisplay'),
  copyRoomLinkBtn: $('copyRoomLinkBtn'),
  copyRoomCodeBtn: $('copyRoomCodeBtn'),
  leaveOnlineRoomBtn: $('leaveOnlineRoomBtn'),
  lobbyPlayerCount: $('lobbyPlayerCount'),
  lobbyPlayersGrid: $('lobbyPlayersGrid'),
  lobbyRulesetGrid: $('lobbyRulesetGrid'),
  vsRoundsSelect: $('vsRoundsSelect'),
  vsTimerSelect: $('vsTimerSelect'),
  vsRegionSelect: $('vsRegionSelect'),
  vsDiffSelect: $('vsDiffSelect'),
  startOnlineMatchBtn: $('startOnlineMatchBtn'),
  guestReadyBtn: $('guestReadyBtn'),
  lobbyFooterHint: $('lobbyFooterHint'),

  vsFinishedBox: $('vsFinishedBox'),
  vsFinishedEyebrow: $('vsFinishedEyebrow'),
  vsEloDeltaBadge: $('vsEloDeltaBadge'),
  vsFinishedTitle: $('vsFinishedTitle'),
  vsFinishedSubtitle: $('vsFinishedSubtitle'),
  vsPodiumStage: $('vsPodiumStage'),
  vsFinalStandings: $('vsFinalStandings'),
  vsMatchHistoryList: $('vsMatchHistoryList'),
  vsRematchBtn: $('vsRematchBtn'),
  vsBackHubBtn: $('vsBackHubBtn'),

  // AI Rival
  aiRivalBox: $('aiRivalBox'),
  aiRivalGrid: $('aiRivalGrid'),
  aiRegionSelect: $('aiRegionSelect'),
  aiRoundsSelect: $('aiRoundsSelect'),
  startAiDuelBtn: $('startAiDuelBtn'),

  // Local Party
  localPartyBox: $('localPartyBox'),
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

  // Daily / Archive / Survival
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
  archiveGrid: $('archiveGrid'),
  survivalHeading: $('survivalHeading'),
  survivalBestScoreVal: $('survivalBestScoreVal'),
  survivalBestCountVal: $('survivalBestCountVal'),
  survivalResultBox: $('survivalResultBox'),
  survivalFinalScoreVal: $('survivalFinalScoreVal'),
  survivalFinalSummary: $('survivalFinalSummary'),
  survivalHistoryList: $('survivalHistoryList'),
  startSurvivalBtn: $('startSurvivalBtn'),

  // Settings & Modals
  settingsBackdrop: $('settingsBackdrop'),
  setCueSeg: $('setCueSeg'),
  settingsVolumeSlider: $('settingsVolumeSlider'),
  settingsVolumeVal: $('settingsVolumeVal'),
  sfxToggle: $('sfxToggle'),
  easySearchToggle: $('easySearchToggle'),
  fpsToggle: $('fpsToggle'),
  stageTogglesRow: $('stageTogglesRow'),
  setSpotlightSeg: $('setSpotlightSeg'),
  setLayoutSeg: $('setLayoutSeg'),
  setStyleSeg: $('setStyleSeg'),
  setThemeSeg: $('setThemeSeg'),
  setPerfSeg: $('setPerfSeg'),

  customArtistModal: $('customArtistModal'),
  customArtistForm: $('customArtistForm'),
  customArtistInput: $('customArtistInput'),
  customArtistSubmitBtn: $('customArtistSubmitBtn'),
  customArtistStatus: $('customArtistStatus'),
  quickArtistChips: $('quickArtistChips'),

  statsModal: $('statsModal'),
  stRankIcon: $('stRankIcon'),
  stRankName: $('stRankName'),
  stVsRecordText: $('stVsRecordText'),
  stVsElo: $('stVsElo'),
  stPlayed: $('stPlayed'),
  stWinRate: $('stWinRate'),
  stBestStreak: $('stBestStreak'),
  stInstantRate: $('stInstantRate'),
  stDailyStreak: $('stDailyStreak'),
  stageDistBars: $('stageDistBars'),
  genreMasteryBars: $('genreMasteryBars'),
  stBestSurvival: $('stBestSurvival'),
  resetStatsBtn: $('resetStatsBtn'),

  // KMode Hub, Active Bar & Mastery Summary
  kmodeHubBox: $('kmodeHubBox'),
  kmodeVaultCount: $('kmodeVaultCount'),
  kmodeStyleSeg: $('kmodeStyleSeg'),
  kmodeCreateBtn: $('kmodeCreateBtn'),
  kmodeEmptyState: $('kmodeEmptyState'),
  kmodeListSection: $('kmodeListSection'),
  kmodePlaylistGrid: $('kmodePlaylistGrid'),
  kmodeStartersGrid: $('kmodeStartersGrid'),
  kmodeSummaryBox: $('kmodeSummaryBox'),
  kmodeGradeBadge: $('kmodeGradeBadge'),
  kmodeSummaryTitle: $('kmodeSummaryTitle'),
  kmodeSummarySub: $('kmodeSummarySub'),
  kmodeSumScore: $('kmodeSumScore'),
  kmodeSumAccuracy: $('kmodeSumAccuracy'),
  kmodeSumInstinct: $('kmodeSumInstinct'),
  kmodeSummaryHistory: $('kmodeSummaryHistory'),
  kmodePlayAgainBtn: $('kmodePlayAgainBtn'),
  kmodeSummaryShareBtn: $('kmodeSummaryShareBtn'),
  kmodeSummaryBackBtn: $('kmodeSummaryBackBtn'),

  kmodeActiveBar: $('kmodeActiveBar'),
  kmodeActiveEmoji: $('kmodeActiveEmoji'),
  kmodeActiveName: $('kmodeActiveName'),
  kmodeActiveMeta: $('kmodeActiveMeta'),
  kmodeShareActiveBtn: $('kmodeShareActiveBtn'),
  kmodeRerollBtn: $('kmodeRerollBtn'),
  kmodeSwitchPlaylistBtn: $('kmodeSwitchPlaylistBtn'),

  // KMode Playlist Studio Modal
  kmodeEditorModal: $('kmodeEditorModal'),
  kmodeDraftCount: $('kmodeDraftCount'),
  kmodeEmojiPicker: $('kmodeEmojiPicker'),
  kmodeNameInput: $('kmodeNameInput'),
  kmodeStudioTabs: $('kmodeStudioTabs'),
  kmodeTabSearch: $('kmodeTabSearch'),
  kmodeTabLink: $('kmodeTabLink'),
  kmodeTabText: $('kmodeTabText'),
  kmodeSearchInput: $('kmodeSearchInput'),
  kmodeAddArtistTopBtn: $('kmodeAddArtistTopBtn'),
  kmodeSearchResults: $('kmodeSearchResults'),
  kmodeLinkForm: $('kmodeLinkForm'),
  kmodeLinkInput: $('kmodeLinkInput'),
  kmodeLinkSubmitBtn: $('kmodeLinkSubmitBtn'),
  kmodeLinkGuideCard: $('kmodeLinkGuideCard'),
  kmodeDropzone: $('kmodeDropzone'),
  kmodeFileInput: $('kmodeFileInput'),
  kmodePasteArea: $('kmodePasteArea'),
  kmodeImportTextBtn: $('kmodeImportTextBtn'),
  kmodeImportProgress: $('kmodeImportProgress'),
  kmodeProgressText: $('kmodeProgressText'),
  kmodeProgressFill: $('kmodeProgressFill'),
  kmodeCancelImportBtn: $('kmodeCancelImportBtn'),
  kmodeDraftInlineCount: $('kmodeDraftInlineCount'),
  kmodeClearTracksBtn: $('kmodeClearTracksBtn'),
  kmodeDraftList: $('kmodeDraftList'),
  kmodeSaveOnlyBtn: $('kmodeSaveOnlyBtn'),
  kmodeSaveAndPlayBtn: $('kmodeSaveAndPlayBtn'),

  // Account Header & Modal
  accountHeaderBtn: $('accountHeaderBtn'),
  accHeaderDot: $('accHeaderDot'),
  accHeaderAvatar: $('accHeaderAvatar'),
  accHeaderLabel: $('accHeaderLabel'),
  accountModal: $('accountModal'),
  accCloudModeBadge: $('accCloudModeBadge'),
  accModeSubtitle: $('accModeSubtitle'),
  accAuthView: $('accAuthView'),
  accAuthTabs: $('accAuthTabs'),
  accAuthForm: $('accAuthForm'),
  accUsernameInput: $('accUsernameInput'),
  accPasswordInput: $('accPasswordInput'),
  accRegisterAvatarRow: $('accRegisterAvatarRow'),
  accAvatarPicker: $('accAvatarPicker'),
  accAuthStatus: $('accAuthStatus'),
  accAuthSubmitBtn: $('accAuthSubmitBtn'),
  accProfileView: $('accProfileView'),
  accProfAvatar: $('accProfAvatar'),
  accProfUsername: $('accProfUsername'),
  accProfRankLine: $('accProfRankLine'),
  accProfAvatarPicker: $('accProfAvatarPicker'),
  accSyncNowBtn: $('accSyncNowBtn'),
  accLogoutBtn: $('accLogoutBtn'),
  accCloudDetails: $('accCloudDetails'),
  accCloudForm: $('accCloudForm'),
  accCloudUrlInput: $('accCloudUrlInput'),
  accCloudKeyInput: $('accCloudKeyInput'),
  accCloudStatus: $('accCloudStatus'),
  accCloudSaveBtn: $('accCloudSaveBtn'),
  accCloudDisconnectBtn: $('accCloudDisconnectBtn'),

  // PvP Ranked Arena, Matchmaking Radar, Leaderboard & Lobby Banners
  rankedArenaBox: $('rankedArenaBox'),
  rankedHeroCard: $('rankedHeroCard'),
  rankedLoginStrip: $('rankedLoginStrip'),
  rankedOpenAccountBtn: $('rankedOpenAccountBtn'),
  rankedTierEmblem: $('rankedTierEmblem'),
  rankedMetaChip: $('rankedMetaChip'),
  rankedTierName: $('rankedTierName'),
  rankedEloNum: $('rankedEloNum'),
  rankedProgressFill: $('rankedProgressFill'),
  rankedNextText: $('rankedNextText'),
  rankedPeakVal: $('rankedPeakVal'),
  rankedWinRateVal: $('rankedWinRateVal'),
  rankedRecordVal: $('rankedRecordVal'),
  rankedQueueRadar: $('rankedQueueRadar'),
  rankedQueueTitle: $('rankedQueueTitle'),
  rankedQueueSub: $('rankedQueueSub'),
  rankedCancelQueueBtn: $('rankedCancelQueueBtn'),
  rankedPlayGrid: $('rankedPlayGrid'),
  rankedRegionSelect: $('rankedRegionSelect'),
  rankedFindMatchBtn: $('rankedFindMatchBtn'),
  rankedQueueNotice: $('rankedQueueNotice'),
  rankedCreateDirectBtn: $('rankedCreateDirectBtn'),
  rankedJoinForm: $('rankedJoinForm'),
  rankedJoinInput: $('rankedJoinInput'),
  rankedJoinBtn: $('rankedJoinBtn'),
  rankedConnectStatus: $('rankedConnectStatus'),
  rankedBoardTabs: $('rankedBoardTabs'),
  rankedLeaderboardList: $('rankedLeaderboardList'),
  rankedHistoryList: $('rankedHistoryList'),
  rankedRefreshBtn: $('rankedRefreshBtn'),
  lobbyRankedBanner: $('lobbyRankedBanner'),
  lobbyRankedStakes: $('lobbyRankedStakes'),
  lobbyRulesSection: $('lobbyRulesSection'),
  vsPromotionBanner: $('vsPromotionBanner'),

  helpModal: $('helpModal'),
  toastStack: $('toastStack'),
};

// High-refresh-rate GPU & spring physics controllers
let navGlider = null;
let vsTabGlider = null;
let kmodeStyleGlider = null;
let kmodeTabGlider = null;
let waveformRenderer = null;
let sonicOrb = null;
let activePerfTier = detectPerformanceTier();

// ============================================================================
// Utility, Haptics & Visual Helpers
// ============================================================================

function haptic(pattern) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch {}
}

function showToast(msg, variant = 'default') {
  // Keep toast stack crisp (max 2 visible at once so toasts never crowd bottom controls)
  while (dom.toastStack.children.length >= 2) {
    dom.toastStack.firstElementChild?.remove();
  }
  const el = document.createElement('div');
  el.className = `toast-item ${variant}`;
  el.textContent = msg;
  dom.toastStack.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity 0.25s, transform 0.25s';
    el.style.opacity = '0';
    el.style.transform = 'translate3d(0, 8px, 0)';
    setTimeout(() => el.remove(), 260);
  }, 2400);
}

function escapeHtml(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function translateError(err, fallbackKey = 'vsJoinErr') {
  const code = String(err?.code || err?.message || '').trim();
  const map = {
    ROOM_FULL: 'vsRoomFullErr',
    ROOM_IN_PROGRESS: 'vsRoomInProgressErr',
    ROOM_NOT_FOUND: 'vsJoinErr',
    INVALID_CODE: 'vsJoinErr',
    ERR_ROOM_TIMEOUT: 'errRoomTimeout',
    ERR_ROOM_CONNECT: 'errRoomConnect',
    ERR_SIGNAL_TIMEOUT: 'errSignalTimeout',
    ERR_PEERJS_LOAD: 'errPeerjsLoad',
    ERR_DEEZER_TIMEOUT: 'errDeezerTimeout',
    ERR_DEEZER_UNREACHABLE: 'errDeezerUnreachable',
    QUEUE_CONNECT_FAILED: 'errQueueConnect',
  };
  if (map[code]) return t(map[code]);
  return code || t(fallbackKey);
}

function triggerPopAnim(el, cls) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

function updateStreakTierVisual(streakVal = 0, pop = false) {
  if (!dom.hudStreakStat) return;
  const n = Number(streakVal || 0);
  const tier = n >= 10 ? 'inferno' : n >= 5 ? 'hot' : n >= 3 ? 'warm' : 'none';
  dom.hudStreakStat.dataset.streakTier = tier;
  if (pop && n >= 1) triggerPopAnim(dom.hudStreakStat, 'streak-pop');
}

function getStageLabel(stageIndex) {
  const st = STAGES[stageIndex] || STAGES[0];
  return settings.lang === 'id' ? st.idLabel : st.label;
}

function getDiffLabel(diff) {
  const safe = typeof diff === 'string' && diff ? diff : 'medium';
  const key = 'diff' + safe.charAt(0).toUpperCase() + safe.slice(1);
  return t(key);
}

function getActiveStageIndices() {
  if (
    state.mode === 'daily' ||
    state.mode === 'archive' ||
    state.mode === 'survival' ||
    state.mode === 'online_vs' ||
    state.mode === 'ai_vs' ||
    (state.mode === 'kmode' && state.kmodeStyle !== 'endless')
  ) {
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

function getActiveAccentRgb() {
  if (state.roundStatus === 'won') {
    return state.wonStageIndex === 0 ? '250, 204, 21' : '34, 197, 94';
  }
  if (state.roundStatus === 'lost') return '239, 68, 68';
  return settings.theme === 'light' ? '250, 35, 59' : '250, 45, 85';
}

function setSpotlightTint(rgb) {
  dom.html.style.setProperty('--spot-rgb', rgb);
}

function setArtworkWash(rgb, opacity) {
  if (rgb) dom.html.style.setProperty('--wash-rgb', rgb);
  dom.html.style.setProperty('--wash-opacity', String(opacity));
}

function triggerShockwave() {
  sonicOrb?.triggerRipple(getActiveAccentRgb());
}

function popScoreDelta(delta, isInstant = false) {
  if (!delta || delta <= 0) return;
  dom.scoreDeltaPop.textContent = `+${delta.toLocaleString()}`;
  dom.scoreDeltaPop.className = `score-delta-pop mono ${isInstant ? 'instant' : ''}`;
  dom.scoreDeltaPop.classList.remove('hidden');
  void dom.scoreDeltaPop.offsetWidth;
  dom.scoreDeltaPop.classList.add('animate');
}

function animateScoreValue(targetVal, instant = false) {
  if (state.scoreAnimRaf) {
    cancelAnimationFrame(state.scoreAnimRaf);
    state.scoreAnimRaf = 0;
  }
  const end = Number(targetVal || 0);
  if (instant || state.displayedScore === end) {
    state.displayedScore = end;
    dom.hudScoreVal.textContent = end.toLocaleString();
    return;
  }
  const start = state.displayedScore;
  const t0 = performance.now();
  const dur = 420;
  function step(now) {
    const p = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    const val = Math.round(start + (end - start) * eased);
    dom.hudScoreVal.textContent = val.toLocaleString();
    if (p < 1) {
      state.scoreAnimRaf = requestAnimationFrame(step);
    } else {
      state.scoreAnimRaf = 0;
      state.displayedScore = end;
    }
  }
  state.scoreAnimRaf = requestAnimationFrame(step);
}

function spawnFloatingReaction({ emoji, fromName = '', fromAvatar = '' }) {
  audioEngine.playSfx('pop');
  const el = document.createElement('div');
  el.className = 'float-react-bubble';
  el.style.left = `${16 + Math.random() * 68}%`;
  el.innerHTML = `<span class="float-react-emoji">${escapeHtml(emoji)}</span>${
    fromName ? `<span>${escapeHtml(fromAvatar)} ${escapeHtml(fromName)}</span>` : ''
  }`;
  dom.floatingReactions.appendChild(el);
  setTimeout(() => el.remove(), 2500);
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
  } catch {}
  return '250, 45, 85';
}

// ============================================================================
// Frame-Independent High-Refresh-Rate Confetti Engine (60–360Hz+)
// ============================================================================

const confettiParticles = [];
let confettiRaf = null;
let confettiLastNow = 0;

function launchConfetti(intense = false) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = dom.confettiCanvas;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  const w = window.innerWidth;
  const h = window.innerHeight;
  const count = intense ? 96 : 48;
  const palette = ['#fa2d55', '#ff6b8b', '#ffffff', '#facc15', '#34d399'];

  for (let i = 0; i < count; i++) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.45;
    const speed = (intense ? 9.5 : 6.8) + Math.random() * 8.5;
    confettiParticles.push({
      x: w * (0.34 + Math.random() * 0.32),
      y: h * 0.42,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2.4,
      size: 5 + Math.random() * 5.5,
      color: palette[Math.floor(Math.random() * palette.length)],
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.24,
      life: 1,
    });
  }
  if (!confettiRaf) {
    confettiLastNow = performance.now();
    confettiRaf = requestAnimationFrame(animateConfetti);
  }
}

function animateConfetti(now) {
  const dtSec = Math.min(0.05, Math.max(0.001, (now - confettiLastNow) / 1000));
  confettiLastNow = now;
  const step = dtSec * 60;

  const canvas = dom.confettiCanvas;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const h = window.innerHeight;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, h);

  const drag = Math.pow(0.99, step);
  for (let i = confettiParticles.length - 1; i >= 0; i--) {
    const p = confettiParticles[i];
    p.x += p.vx * step;
    p.y += p.vy * step;
    p.vy += 0.28 * step;
    p.vx *= drag;
    p.rot += p.vrot * step;
    p.life -= 0.013 * step;
    if (p.life <= 0 || p.y > h + 24) {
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
  ctx.restore();

  if (confettiParticles.length > 0) confettiRaf = requestAnimationFrame(animateConfetti);
  else {
    confettiRaf = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

// ============================================================================
// Settings, Profile & Localization
// ============================================================================

function getPlayerProfile() {
  if (accountService.isLoggedIn()) {
    return {
      name: accountService.user.username,
      avatar: accountService.user.avatar || profile.avatar || '🎧',
      accountId: accountService.user.id,
    };
  }
  const typed = dom.vsNicknameInput?.value.trim();
  const name = typed || profile.name || (settings.lang === 'id' ? 'Pemain' : 'Listener');
  return { name: name.slice(0, 18), avatar: profile.avatar || '🎧', accountId: null };
}

function renderProfilePicker() {
  const loggedIn = accountService.isLoggedIn();
  const activeAvatar = loggedIn ? accountService.user.avatar || profile.avatar || '🎧' : profile.avatar || '🎧';
  dom.avatarPicker.innerHTML = '';
  AVATAR_OPTIONS.forEach((em) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `avatar-opt ${activeAvatar === em ? 'active' : ''}`;
    btn.textContent = em;
    btn.addEventListener('click', () => {
      profile.avatar = em;
      saveProfile(profile);
      if (accountService.isLoggedIn()) {
        accountService.user.avatar = em;
        updateAccountHeaderUI();
        triggerCloudSync(true);
      }
      audioEngine.playSfx('tick');
      renderProfilePicker();
    });
    dom.avatarPicker.appendChild(btn);
  });
  if (loggedIn) {
    dom.vsNicknameInput.value = `@${accountService.user.username}`;
    dom.vsNicknameInput.readOnly = true;
  } else {
    dom.vsNicknameInput.readOnly = false;
    dom.vsNicknameInput.value = profile.name || '';
  }
  updateRankPill();
}

function updateRankPill() {
  const stats = loadStats();
  const elo = stats.rankedElo ?? stats.vsElo ?? 1000;
  const rank = getRankBadge(elo);
  dom.vsRankPill.textContent = `${rank.icon} ${rank.label} · ${elo.toLocaleString()} ELO`;
}

function resolvePerfTier() {
  if (settings.perfMode === 'ultra' || settings.perfMode === 'lite') return settings.perfMode;
  return detectPerformanceTier();
}

function applyPerfTier(tier) {
  activePerfTier = tier;
  dom.html.dataset.perf = tier;
  waveformRenderer?.setQuality(tier);
  sonicOrb?.setQuality(tier);
}

function applyVolumeToDom() {
  audioEngine.setVolume(settings.volume);
  dom.quickVolumeSlider.value = settings.volume;
  dom.settingsVolumeSlider.value = settings.volume;
  dom.settingsVolumeVal.textContent = `${Math.round(settings.volume * 100)}%`;
  dom.volIconOn.classList.toggle('hidden', settings.volume <= 0.01);
  dom.volIconOff.classList.toggle('hidden', settings.volume > 0.01);
}

function applySettingsToDom(forceTranslate = false) {
  dom.html.lang = settings.lang;
  dom.html.dataset.theme = settings.theme;
  dom.html.dataset.style = settings.style;
  dom.html.dataset.spotlight = settings.spotlight;
  dom.html.dataset.layout = settings.layout;

  if (settings.spotlight !== 'real' && dom.spotlightBeam) {
    dom.spotlightBeam.style.opacity = '';
    dom.spotlightBeam.style.transform = '';
  }

  applyPerfTier(resolvePerfTier());

  applyVolumeToDom();
  audioEngine.setSfxEnabled(settings.sfx);
  audioEngine.setStyle(settings.style);

  dom.sfxToggle.checked = settings.sfx;
  dom.easySearchToggle.checked = settings.easySearch;
  dom.fpsToggle.checked = Boolean(settings.showFps);
  dom.fpsBadge.classList.toggle('hidden', !settings.showFps);

  const effectiveCue = state.challenge ? state.challenge.cueMode : settings.cueMode;
  dom.cueModeToggleBtn.classList.toggle('mode-start', effectiveCue === 'start');
  dom.cueModeLabel.textContent = effectiveCue === 'smart' ? t('smartCue') : t('fromStart');

  syncSegGroup(dom.setCueSeg, 'cue', settings.cueMode);
  syncSegGroup(dom.setSpotlightSeg, 'spotlight', settings.spotlight);
  syncSegGroup(dom.setLayoutSeg, 'layout', settings.layout);
  syncSegGroup(dom.setStyleSeg, 'style', settings.style);
  syncSegGroup(dom.setThemeSeg, 'theme', settings.theme);
  if (dom.setPerfSeg) syncSegGroup(dom.setPerfSeg, 'perf', settings.perfMode || 'auto');

  renderStageToggles();
  if (forceTranslate || state.lastRenderedLang !== settings.lang) {
    applyTranslations();
  }

  requestAnimationFrame(() => {
    waveformRenderer?.resize();
    navGlider?.measure();
    vsTabGlider?.measure();
    kmodeStyleGlider?.measure();
    kmodeTabGlider?.measure();
  });
}

function syncSegGroup(container, dataAttr, activeVal) {
  container.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset[dataAttr] === String(activeVal));
  });
}

function applyTranslations() {
  state.lastRenderedLang = settings.lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.getAttribute('data-i18n-placeholder'));
  });
  dom.langBadge.textContent = t('langSwitch');

  const effectiveCue = state.challenge ? state.challenge.cueMode : settings.cueMode;
  dom.cueModeLabel.textContent = effectiveCue === 'smart' ? t('smartCue') : t('fromStart');

  updatePoolCountUI();
  renderTimelineAxis();
  updateStageReadout();
  updateSkipButtonLabel();
  if (state.roundStatus === 'playing' && !audioEngine.isPlaying) {
    dom.roundPromptHint.textContent = t('pressPlayPrompt');
  } else if (audioEngine.isPlaying && audioEngine.playMode === 'clue') {
    dom.roundPromptHint.textContent = t('listeningStatus');
  }
  if (state.roundStatus === 'won' || state.roundStatus === 'lost') {
    updateFullPreviewUI(state.isFullPreviewPlaying);
  }
  if (state.mode === 'daily' && !dom.dailyIntroView.classList.contains('hidden')) renderDailyLobby();
  if (state.mode === 'archive' && !dom.archiveView.classList.contains('hidden')) renderArchiveGrid();
  if (!dom.kmodeView.classList.contains('hidden')) {
    const showingSummary = !dom.kmodeSummaryBox.classList.contains('hidden');
    renderKModeHub(showingSummary);
  }
  updateAccountHeaderUI();
  updateRankPill();
  if (!dom.versusView.classList.contains('hidden') && state.vsSubTab === 'ranked' && !dom.rankedArenaBox.classList.contains('hidden')) {
    renderRankedArena();
  }
  if (dom.accountModal?.classList.contains('is-open')) {
    renderAccountModal();
  }
  if (dom.statsModal?.classList.contains('is-open')) {
    renderStatsModal();
  }
  syncKModeRegionOptions();
  if (state.customArtist) {
    dom.customArtistBannerText.textContent = t('artistCustomActive', {
      name: `${state.customArtist.name} (${state.customArtist.tracks.length})`,
    });
  }
  requestAnimationFrame(() => {
    navGlider?.measure();
    vsTabGlider?.measure();
    kmodeStyleGlider?.measure();
    kmodeTabGlider?.measure();
  });
}

// ============================================================================
// High-Refresh-Rate (120Hz/144Hz/240Hz+) & Low-End Adaptive Motion Engine
// ============================================================================

function initMotionEngine() {
  activePerfTier = resolvePerfTier();
  dom.html.dataset.perf = activePerfTier;

  navGlider = new SlidingPill(dom.modeNav, '.mode-tab.active');
  dom.vsSubTabs.classList.add('has-glider');
  vsTabGlider = new SlidingPill(dom.vsSubTabs, '.seg-btn.active');
  if (dom.kmodeStyleSeg) {
    dom.kmodeStyleSeg.classList.add('has-glider');
    kmodeStyleGlider = new SlidingPill(dom.kmodeStyleSeg, '.seg-btn.active');
  }
  if (dom.kmodeStudioTabs) {
    dom.kmodeStudioTabs.classList.add('has-glider');
    kmodeTabGlider = new SlidingPill(dom.kmodeStudioTabs, '.seg-btn.active');
  }

  waveformRenderer = new WaveformCanvasRenderer(dom.waveformCanvas, activePerfTier);
  sonicOrb = new SonicOrbRenderer(dom.radialCanvas, activePerfTier);

  attachMagneticPull(dom.playDiscBtn, 8);
  attach3dTilt(dom.revealArtworkWrap, 11);

  dom.waveformTrack.addEventListener('pointermove', (e) => {
    const r = dom.waveformTrack.getBoundingClientRect();
    if (r.width > 0 && waveformRenderer) {
      waveformRenderer.hoverPct = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
    }
  });
  dom.waveformTrack.addEventListener('pointerleave', () => {
    if (waveformRenderer) waveformRenderer.hoverPct = -1;
  });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      waveformRenderer?.resize();
    });
    ro.observe(dom.waveformTrack);
  }

  window.addEventListener('resize', () => {
    if (settings.perfMode === 'auto') {
      applyPerfTier(detectPerformanceTier());
    }
    waveformRenderer?.resize();
    navGlider?.measure(true);
    vsTabGlider?.measure(true);
    kmodeStyleGlider?.measure(true);
    kmodeTabGlider?.measure(true);
  });

  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      navGlider?.measure(true);
      vsTabGlider?.measure(true);
      kmodeStyleGlider?.measure(true);
      kmodeTabGlider?.measure(true);
    });
  }

  initTimelineDOM();
}

function initTimelineDOM() {
  renderTimelineAxis();
  requestAnimationFrame(() => {
    waveformRenderer?.resize();
    navGlider?.measure(true);
  });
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
  const arr = peaks && peaks.length ? peaks : new Array(72).fill(0.32);
  waveformRenderer?.setPeaks(arr);
}

function updateTimelineMask() {
  const isRevealed = state.roundStatus === 'won' || state.roundStatus === 'lost';
  waveformRenderer?.setUnlockedStage(state.stageIndex, isRevealed);
  dom.waveformTrack.setAttribute('aria-valuenow', String(STAGES[state.stageIndex]?.seconds || 0.1));
}

let smoothEnergy = 0;

function startVisualLoop() {
  let lastNow = performance.now();
  let fpsFrameCount = 0;
  let fpsWindowStart = lastNow;
  let slowWindowStreak = 0;
  let lastTimerText = '';
  let lastPreviewLabel = '';
  let lastSpotEnergySent = -1;

  function frame(now) {
    if (document.hidden) {
      lastNow = now;
      fpsFrameCount = 0;
      fpsWindowStart = now;
      requestAnimationFrame(frame);
      return;
    }

    const dtSec = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;

    // Live Refresh-Rate Monitor + Auto-Adaptive Low-FPS Guard for Low-End Devices
    fpsFrameCount += 1;
    const elapsedFps = now - fpsWindowStart;
    if (elapsedFps >= 500) {
      const fps = Math.round((fpsFrameCount * 1000) / elapsedFps);
      if (settings.showFps) {
        dom.fpsBadge.textContent = `${fps} FPS`;
      }
      if (settings.perfMode === 'auto' && activePerfTier === 'ultra') {
        if (fps < 34) {
          slowWindowStreak += 1;
          if (slowWindowStreak >= 3) {
            applyPerfTier('lite');
            slowWindowStreak = 0;
          }
        } else {
          slowWindowStreak = 0;
        }
      }
      fpsFrameCount = 0;
      fpsWindowStart = now;
    }

    // Step spring-gliding pills (zero layout reads in rAF!)
    navGlider?.tick(dtSec);
    vsTabGlider?.tick(dtSec);
    kmodeStyleGlider?.tick(dtSec);
    kmodeTabGlider?.tick(dtSec);

    const modalOpen = document.body.classList.contains('modal-open');

    // Frame-independent exponential audio energy smoothing
    const metrics = audioEngine.getLiveAudioMetrics();
    const targetEnergy = audioEngine.isPlaying ? metrics.energy : 0;
    const smoothFactor = 1 - Math.exp(-14 * dtSec);
    smoothEnergy += (targetEnergy - smoothEnergy) * smoothFactor;

    // Direct GPU-only spotlight pulse on isolated layer (paused while modal covers screen)
    if (
      !modalOpen &&
      dom.spotlightBeam &&
      settings.spotlight === 'real' &&
      Math.abs(smoothEnergy - lastSpotEnergySent) > 0.008
    ) {
      lastSpotEnergySent = smoothEnergy;
      const sx = (1 + smoothEnergy * 0.05).toFixed(3);
      const sy = (1 + smoothEnergy * 0.1).toFixed(3);
      dom.spotlightBeam.style.opacity = (0.48 + smoothEnergy * 0.44).toFixed(3);
      dom.spotlightBeam.style.transform = `translate3d(-50%, 0, 0) scale3d(${sx}, ${sy}, 1)`;
    }

    const isCluePlaying = audioEngine.isPlaying && audioEngine.playMode === 'clue';
    const targetDur = STAGES[state.stageIndex]?.seconds || 0.1;
    const elapsedSec = isCluePlaying ? audioEngine.getElapsedSec() : 0;
    const cluePosSec = isCluePlaying ? Math.min(targetDur, (audioEngine.playOffsetSec || 0) + elapsedSec) : 0;
    const playheadPct = isCluePlaying ? timeToProgressPct(cluePosSec) : 0;
    const accentRgb = getActiveAccentRgb();

    const playActive = !modalOpen && activeViewName === 'play' && state.roundStatus !== 'won' && state.roundStatus !== 'lost';
    if (playActive) {
      sonicOrb?.render({
        dtSec,
        isPlaying: isCluePlaying,
        elapsedSec: cluePosSec,
        targetDur,
        bins: metrics.bins,
        energy: smoothEnergy,
        accentRgb,
        style: settings.style,
        theme: settings.theme,
      });

      waveformRenderer?.render({
        dtSec,
        playheadPct,
        isPlaying: isCluePlaying,
        theme: settings.theme,
        style: settings.style,
        accentRgb,
        energy: smoothEnergy,
      });
    }

    if (isCluePlaying) {
      const nextText = `${cluePosSec.toFixed(2)}s / ${targetDur.toFixed(targetDur < 1 ? 2 : 1)}s`;
      if (nextText !== lastTimerText) {
        lastTimerText = nextText;
        dom.statusTimer.textContent = nextText;
      }
    } else if (audioEngine.isPlaying && audioEngine.playMode === 'preview') {
      const totalDur = state.loadedAudio?.duration || 30;
      const pos = Math.min(totalDur, audioEngine.playOffsetSec + audioEngine.getElapsedSec());
      state.previewPausedAtSec = pos;
      const ratio = Math.max(0, Math.min(1, pos / totalDur));
      dom.fpProgressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      const pText = `${formatClock(pos)} / ${formatClock(totalDur)}`;
      if (pText !== lastPreviewLabel) {
        lastPreviewLabel = pText;
        dom.fpTimeLabel.textContent = pText;
        dom.fullPreviewScrub?.setAttribute('aria-valuenow', String(Math.round(pos)));
      }
    } else {
      lastTimerText = '';
    }

    // Live Online / AI Versus Round Countdown Clock & Buzz Cooldown
    updateLiveVersusClocks();

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

function updateLiveVersusClocks() {
  if (state.mode === 'online_vs' && onlineRoom.state) {
    const rs = onlineRoom.state;
    const now = onlineRoom.getNowSynced();
    if (rs.phase === 'playing' && rs.roundEndsAt) {
      const sec = Math.max(0, Math.ceil((rs.roundEndsAt - now) / 1000));
      const urgent = sec <= 8;
      const clockTxt = `${sec}s`;
      if (clockTxt !== state.lastClockText) {
        state.lastClockText = clockTxt;
        dom.vsClockPill.textContent = clockTxt;
        dom.vsClockPill.classList.toggle('urgent', urgent);
        dom.vsRoomTimerPill.textContent = clockTxt;
        dom.vsRoomTimerPill.classList.toggle('urgent', urgent);
        if (rs.suddenDeathTriggered) {
          dom.vsAlertStrip.textContent = t('vsSuddenCountdown', { sec });
          dom.vsAlertStrip.classList.remove('hidden');
          dom.vsAlertStrip.classList.add('urgent');
        }
      }
      if (state.buzzCooldownEnd > 0) {
        const remMs = state.buzzCooldownEnd - Date.now();
        if (remMs > 0) {
          const w = (remMs / 1000).toFixed(1);
          const buzzTxt = t('vsBuzzCooldown', { sec: w });
          if (buzzTxt !== state.lastBuzzHintText) {
            state.lastBuzzHintText = buzzTxt;
            dom.submitGuessBtn.disabled = true;
            dom.roundPromptHint.textContent = buzzTxt;
          }
        } else {
          state.buzzCooldownEnd = 0;
          state.lastBuzzHintText = '';
          const readyToGuess =
            Boolean(state.selectedTrack) || dom.guessInput.value.trim().length >= 2;
          dom.submitGuessBtn.disabled = !readyToGuess || state.onlineActionPending;
          dom.roundPromptHint.textContent = audioEngine.isPlaying
            ? t('listeningStatus')
            : t('pressPlayPrompt');
        }
      }
    } else if (rs.phase === 'round_result' && rs.nextRoundAt) {
      const sec = Math.max(0, Math.ceil((rs.nextRoundAt - now) / 1000));
      const nextPill = t('nextInSec', { sec });
      if (nextPill !== state.lastRoomClockText) {
        state.lastRoomClockText = nextPill;
        dom.vsClockPill.classList.remove('urgent');
        dom.vsClockPill.textContent = nextPill;
        dom.vsRoomTimerPill.classList.remove('urgent');
        dom.vsRoomTimerPill.textContent = nextPill;
        if (!onlineRoom.isHost) {
          dom.nextSongBtnText.textContent = t('vsNextRoundAuto', { sec });
        } else {
          dom.nextSongBtnText.textContent = `${t('vsNextRoundNow')} (${sec}s)`;
        }
      }
    }
  } else if (state.mode === 'ai_vs') {
    if (state.roundStatus === 'playing' && state.aiRoundEndsAt) {
      const sec = Math.max(0, Math.ceil((state.aiRoundEndsAt - Date.now()) / 1000));
      const clockTxt = `${sec}s`;
      if (clockTxt !== state.lastClockText) {
        state.lastClockText = clockTxt;
        dom.vsClockPill.textContent = clockTxt;
        dom.vsClockPill.classList.toggle('urgent', sec <= 8);
        if (state.aiSuddenTriggered) {
          dom.vsAlertStrip.textContent = t('vsSuddenCountdown', { sec });
          dom.vsAlertStrip.classList.remove('hidden');
          dom.vsAlertStrip.classList.add('urgent');
        }
      }
    } else if (state.roundStatus === 'won' || state.roundStatus === 'lost') {
      const rTxt = `R${state.aiRoundIdx + 1}`;
      if (rTxt !== state.lastClockText) {
        state.lastClockText = rTxt;
        dom.vsClockPill.classList.remove('urgent');
        dom.vsClockPill.textContent = rTxt;
      }
    }
  }
}

// ============================================================================
// Catalog Filtering, Quick Mixes & Pool Picking
// ============================================================================

let unlimitedRoundsPlayed = 0;

function getFilteredPool(customOverrides = null) {
  if (!customOverrides && state.customArtist) return state.customArtist.tracks;
  const f = customOverrides || state.filters;
  return infinitePool.getFiltered(f);
}

function fisherYatesShuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getArtistKey(track) {
  return normalizeText(track?.artist || '')
    .split(/\s*[,;&/]\s*|\s+(?:feat\.?|ft\.?|featuring|with|x)\s+/i)[0]
    .trim();
}

function smartShuffleTracks(arr) {
  const shuffled = fisherYatesShuffle(arr);
  const result = [];
  const remaining = [...shuffled];
  let lastArtist = '';
  while (remaining.length) {
    let pickIdx = remaining.findIndex((t) => getArtistKey(t) !== lastArtist);
    if (pickIdx === -1) pickIdx = 0;
    const [picked] = remaining.splice(pickIdx, 1);
    result.push(picked);
    lastArtist = getArtistKey(picked);
  }
  return result;
}

function pickSmartRandomFromPool(pool, recentIds = [], recentArtists = [], currentTrackId = null) {
  if (!pool.length) return null;
  let candidates = pool.filter((s) => s.id !== currentTrackId && !recentIds.includes(s.id));
  if (!candidates.length) {
    candidates = pool.filter((s) => s.id !== currentTrackId);
    if (!candidates.length) candidates = pool;
  }
  const freshArtist = candidates.filter((s) => !recentArtists.includes(getArtistKey(s)));
  if (freshArtist.length) {
    return freshArtist[Math.floor(Math.random() * freshArtist.length)];
  }
  const lastArtist = recentArtists[recentArtists.length - 1] || '';
  const diffLast = lastArtist ? candidates.filter((s) => getArtistKey(s) !== lastArtist) : [];
  const finalPool = diffLast.length ? diffLast : candidates;
  return finalPool[Math.floor(Math.random() * finalPool.length)];
}

function recordUnlimitedTrackHistory(track, poolSize) {
  if (!track) return;
  state.recentIds.push(track.id);
  const maxRecent = Math.min(250, Math.max(1, Math.floor(poolSize * 0.75)));
  if (state.recentIds.length > maxRecent) state.recentIds.shift();

  const ak = getArtistKey(track);
  if (ak) {
    state.recentArtists.push(ak);
    if (state.recentArtists.length > 10) state.recentArtists.shift();
  }

  // Seamless Infinite Auto-Expansion: keep growing the pool silently as you play!
  unlimitedRoundsPlayed += 1;
  if (!state.customArtist && unlimitedRoundsPlayed % 3 === 0) {
    infinitePool.expandBatches(2, state.filters);
  }
}

function pickRandomTrackList(count, filterObj = {}) {
  if (typeof filterObj?.region === 'string' && filterObj.region.startsWith('kmode:')) {
    const pid = filterObj.region.slice(6);
    const pl = kmodeLibrary.getById(pid);
    if (pl?.tracks?.length) {
      return smartShuffleTracks(pl.tracks).slice(0, Math.min(count, pl.tracks.length));
    }
  }
  let pool = getFilteredPool(filterObj);
  if (pool.length < count) pool = infinitePool.getAllTracks();
  return smartShuffleTracks(pool).slice(0, count);
}

function updatePoolCountUI() {
  const pool = getFilteredPool();
  const totalAll = infinitePool.getCount();
  const countStr = state.customArtist
    ? t('songsInPoolExact', { count: pool.length.toLocaleString() })
    : t('songsInPool', { count: pool.length.toLocaleString() });

  dom.poolCountBadge.textContent = countStr;
  if (dom.filterModalCount) dom.filterModalCount.textContent = countStr;
  if (dom.infinitePoolDesc) {
    dom.infinitePoolDesc.textContent = t('infinitePoolDesc', { total: totalAll.toLocaleString() });
  }
  if (dom.expandPoolBtn) {
    dom.expandPoolBtn.disabled = infinitePool.isFetching;
    dom.expandPoolBtn.textContent = infinitePool.isFetching ? t('expandPoolLoading') : t('expandPoolBtn');
  }

  const hasAny =
    state.filters.difficulty !== 'all' ||
    state.filters.region !== 'all' ||
    state.filters.genre !== 'all' ||
    state.filters.era !== 'all' ||
    state.filters.artist !== 'all' ||
    Boolean(state.customArtist);

  dom.clearFiltersBtn.classList.toggle('hidden', !hasAny);
  dom.openFilterModalBtn?.classList.toggle('has-filters', hasAny);

  if (dom.activeFilterSummary) {
    if (state.customArtist) {
      dom.activeFilterSummary.textContent = state.customArtist.name;
    } else if (state.activeMix) {
      const mixI18nKey = 'mix' + state.activeMix.charAt(0).toUpperCase() + state.activeMix.slice(1);
      dom.activeFilterSummary.textContent = t(mixI18nKey);
    } else if (hasAny) {
      const parts = [];
      if (state.filters.region !== 'all') {
        parts.push(t('reg' + state.filters.region.charAt(0).toUpperCase() + state.filters.region.slice(1)));
      }
      if (state.filters.difficulty !== 'all') parts.push(getDiffLabel(state.filters.difficulty));
      if (state.filters.genre !== 'all') {
        parts.push(t('genre' + state.filters.genre.charAt(0).toUpperCase() + state.filters.genre.slice(1)));
      }
      if (state.filters.era !== 'all') {
        parts.push(t('era' + state.filters.era.charAt(0).toUpperCase() + state.filters.era.slice(1)));
      }
      if (state.filters.artist !== 'all') parts.push(state.filters.artist);
      dom.activeFilterSummary.textContent =
        parts.length > 2 ? `${parts[0]} · ${parts[1]} +${parts.length - 2}` : parts.join(' · ');
    } else {
      dom.activeFilterSummary.textContent = t('filterModalTitle');
    }
  }
}

function applyQuickMix(mixKey) {
  audioEngine.playSfx('tick');
  if (state.activeMix === mixKey) {
    resetAllFilters();
    return;
  }
  const preset = QUICK_MIXES[mixKey];
  if (!preset) return;
  state.activeMix = mixKey;
  state.customArtist = null;
  dom.customArtistBanner.classList.add('hidden');
  state.filters = { ...preset, artist: 'all' };

  dom.diffPills.forEach((p) => p.classList.toggle('active', p.dataset.diff === state.filters.difficulty));
  dom.regionFilter.value = state.filters.region;
  dom.genreFilter.value = state.filters.genre;
  dom.eraFilter.value = state.filters.era;
  dom.artistFilter.value = 'all';
  dom.quickMixRow.querySelectorAll('.mix-chip').forEach((c) => c.classList.toggle('active', c.dataset.mix === mixKey));

  state.nextPreloadedTrack = null;
  state.savedUnlimitedRound = null;
  infinitePool.ensureForFilters(state.filters, 40).then((added) => {
    if (added > 0 && state.mode === 'unlimited' && !dom.emptyPoolCard.classList.contains('hidden')) {
      startUnlimitedRound(false);
    }
  });
  startUnlimitedRound(false);
}

function pickNextUnlimitedTrack() {
  const pool = getFilteredPool();
  if (!pool.length) {
    if (!state.customArtist) {
      infinitePool.ensureForFilters(state.filters, 25).then((added) => {
        if (added > 0 && state.mode === 'unlimited' && !dom.emptyPoolCard.classList.contains('hidden')) {
          startUnlimitedRound(false);
        }
      });
    }
    return null;
  }
  const unplayedCount = pool.filter((s) => !state.recentIds.includes(s.id)).length;
  if (unplayedCount === 0) {
    state.recentIds = state.track ? [state.track.id] : [];
  }
  const choice = pickSmartRandomFromPool(pool, state.recentIds, state.recentArtists, state.track?.id);
  recordUnlimitedTrackHistory(choice, pool.length);

  if (!state.customArtist && unplayedCount < 25) {
    infinitePool.expandBatches(2, state.filters);
  }
  return choice;
}

function pickSurvivalTrack(consumePreload = true) {
  if (consumePreload && state.survivalNextPreloadedTrack) {
    const pre = state.survivalNextPreloadedTrack;
    state.survivalNextPreloadedTrack = null;
    if (pre.id !== state.track?.id) {
      state.survivalUsedIds.add(pre.id);
      return pre;
    }
  }
  const all = infinitePool.getAllTracks();
  if (!all.length) return CATALOG[0] || null;
  const cleared = state.survivalHistory.filter((h) => h.won).length;
  const targetDiff =
    cleared < 2 ? 'easy' : cleared < 5 ? 'medium' : cleared < 8 ? 'hard' : cleared < 11 ? 'expert' : 'impossible';
  let pool = all.filter((s) => s.difficulty === targetDiff && !state.survivalUsedIds.has(s.id));
  if (!pool.length) pool = all.filter((s) => !state.survivalUsedIds.has(s.id));
  if (!pool.length) {
    state.survivalUsedIds.clear();
    pool = all;
  }
  if (pool.length < 30 || cleared % 4 === 3) {
    infinitePool.expandBatches(2, {});
  }
  const recentArt = state.survivalHistory.slice(-6).map((h) => getArtistKey(h)).filter(Boolean);
  const choice = pickSmartRandomFromPool(pool, [], recentArt, state.track?.id) || all[0];
  if (choice && consumePreload) state.survivalUsedIds.add(choice.id);
  return choice;
}

function pickPartyTrack(consumePreload = true) {
  if (consumePreload && state.partyNextPreloadedTrack) {
    const pre = state.partyNextPreloadedTrack;
    state.partyNextPreloadedTrack = null;
    if (pre.id !== state.track?.id) {
      state.partyUsedIds.add(pre.id);
      return pre;
    }
  }
  const prevArtist = state.track ? [getArtistKey(state.track)] : [];
  if (typeof state.partyRegion === 'string' && state.partyRegion.startsWith('kmode:')) {
    const pl = kmodeLibrary.getById(state.partyRegion.slice(6));
    if (pl?.tracks?.length) {
      let pool = pl.tracks.filter((s) => !state.partyUsedIds.has(s.id));
      if (!pool.length) {
        state.partyUsedIds.clear();
        pool = pl.tracks;
      }
      const choice = pickSmartRandomFromPool(pool, [], prevArtist, state.track?.id) || pl.tracks[0];
      if (choice && consumePreload) state.partyUsedIds.add(choice.id);
      return choice;
    }
  }
  const all = infinitePool.getAllTracks();
  let pool = all.filter((s) => {
    if (state.partyRegion !== 'all' && s.region !== state.partyRegion) return false;
    if (s.difficulty === 'impossible') return false;
    return !state.partyUsedIds.has(s.id);
  });
  if (!pool.length) {
    state.partyUsedIds.clear();
    pool = all.filter((s) => state.partyRegion === 'all' || s.region === state.partyRegion);
  }
  if (!pool.length) pool = all;
  if (pool.length < 25) {
    infinitePool.ensureForFilters({ region: state.partyRegion }, 40);
  }
  const choice = pickSmartRandomFromPool(pool, [], prevArtist, state.track?.id) || all[0] || CATALOG[0] || null;
  if (choice && consumePreload) state.partyUsedIds.add(choice.id);
  return choice;
}

// ============================================================================
// Core Round Lifecycle (Shared across Solo, Daily, Survival, Local & Online VS)
// ============================================================================

function saveDailyInProgress() {
  if (state.mode !== 'daily' || state.roundStatus !== 'playing') return;
  const existing = loadDailyRecord(state.dailyDateKey) || {
    dateKey: state.dailyDateKey,
    completed: false,
    results: state.dailyResults,
    totalScore: state.dailyResults.reduce((a, b) => a + b.score, 0),
    savedToBoard: false,
  };
  saveDailyRecord(state.dailyDateKey, {
    ...existing,
    results: state.dailyResults,
    inProgress: {
      roundIdx: state.dailyRoundIdx,
      stageIndex: state.stageIndex,
      attempts: state.attempts.slice(0, 6),
    },
  });
}

function renderAttemptRowDom({ stageIndex, type, text, artist = '' }) {
  const row = document.createElement('div');
  row.className = `guess-row ${type}`;
  const iconSymbol = type === 'correct' ? '✓' : type === 'warm-artist' ? '~' : type === 'wrong' ? '✕' : '→';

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
  dom.guessTrail.scrollTop = dom.guessTrail.scrollHeight;
}

function beginRound(track, { autoPlay = false, resetAttempts = true, restoreStageIndex = null } = {}) {
  if (!track) return;
  audioEngine.stop();
  clearTimeout(state.audioErrorSkipTimer);
  clearTimeout(state.sfxDelayTimer);
  clearTimeout(state.searchTimer);
  if (state.searchAbort) {
    state.searchAbort.abort();
    state.searchAbort = null;
  }

  state.roundToken += 1;
  const myToken = state.roundToken;
  state.isFullPreviewPlaying = false;
  state.previewPausedAtSec = 0;
  state.isAudioLoading = false;
  state.onlineActionPending = false;
  state.lastClockText = '';
  state.lastRoomClockText = '';
  state.lastBuzzHintText = '';
  state.track = track;
  state.loadedAudio = null;
  if (resetAttempts) state.attempts = [];
  state.roundStatus = 'playing';
  state.roundScore = 0;
  state.wonStageIndex = null;
  state.selectedTrack = null;
  state.suggestions = [];
  state.highlightedIdx = -1;
  state.buzzCooldownEnd = 0;

  const activeStages = getActiveStageIndices();
  state.stageIndex =
    typeof restoreStageIndex === 'number' && restoreStageIndex >= 0 && restoreStageIndex < STAGES.length
      ? restoreStageIndex
      : activeStages[0] ?? 0;

  const isVs = state.mode === 'online_vs' || state.mode === 'ai_vs';
  const effectiveCueMode = state.challenge ? state.challenge.cueMode : settings.cueMode;

  setSpotlightTint('250, 45, 85');
  setArtworkWash('250, 45, 85', 0);
  dom.gameConsole.classList.remove('win-flash', 'instant-flash', 'shake', 'has-artwork-tint');
  dom.searchInputBox?.classList.remove('has-value', 'shake-error');
  dom.submitGuessBtn.classList.remove('ready-pop');
  dom.stageHeadline.classList.toggle('hidden', isVs);
  dom.statusReadout.classList.remove('hidden');
  dom.timelineWrap.classList.remove('hidden');
  dom.playDiscBtn.classList.remove('hidden', 'is-playing');
  dom.radialCanvas.classList.remove('revealed-dim');
  dom.revealArtworkWrap.classList.add('hidden');
  dom.revealArtworkWrap.classList.remove('show-vinyl', 'spinning');
  dom.guessArea.classList.remove('hidden');
  dom.guessTrail.classList.remove('hidden');
  dom.revealArea.classList.add('hidden');
  dom.playbackStrip.classList.remove('hidden');
  dom.vsWaitingBanner.classList.add('hidden');
  dom.vsAlertStrip.classList.add('hidden');
  dom.vsRoundStandings.classList.add('hidden');
  dom.vsReactionBar.classList.toggle('hidden', !isVs);
  dom.hudLeaveVsBtn.classList.toggle('hidden', !isVs);
  dom.revealSecondaryActions.classList.toggle('hidden', isVs);

  // Sync cue toggle visual & lock during Friend Challenge
  dom.cueModeToggleBtn.disabled = Boolean(state.challenge);
  dom.cueModeToggleBtn.classList.toggle('mode-start', effectiveCueMode === 'start');
  dom.cueModeLabel.textContent = effectiveCueMode === 'smart' ? t('smartCue') : t('fromStart');

  dom.guessTrail.innerHTML = '';
  if (!resetAttempts && state.attempts.length) {
    state.attempts.forEach((att) => renderAttemptRowDom(att));
  }
  dom.revealAttemptsBar.innerHTML = '';
  dom.guessInput.value = '';
  dom.searchInputBox?.classList.remove('has-value');
  dom.clearSearchBtn.classList.add('hidden');
  dom.submitGuessBtn.disabled = true;
  if (state.searchTimer) clearTimeout(state.searchTimer);
  if (state.searchAbort) state.searchAbort.abort();
  state.suggestions = [];
  dom.roundPromptHint.textContent = t('pressPlayPrompt');
  dom.fpProgressFill.style.transform = 'scaleX(0)';
  hideSuggestions();

  applyWaveformPeaks(audioEngine.syntheticPeaks(track.id || 1, 72));
  updateHud();
  renderTimelineAxis();
  updateTimelineMask(0);
  updateStageReadout();
  updateSkipButtonLabel();
  setPlayButtonVisual('idle');

  audioEngine
    .loadTrack(track)
    .then((loaded) => {
      if (myToken !== state.roundToken || state.track?.id !== track.id) return;
      state.loadedAudio = loaded;
      const peaks = effectiveCueMode === 'smart' ? loaded.peaks15Smart : loaded.peaks15Start;
      applyWaveformPeaks(peaks);
      updateTimelineMask(0);
    })
    .catch(() => {});

  queueNextPreload();
  if (autoPlay) playCurrentClue({ forcePlay: true });
}

function queueNextPreload() {
  if (state.mode === 'daily' || state.mode === 'archive') {
    const nextT = state.dailyTracks[state.dailyRoundIdx + 1];
    if (nextT) audioEngine.preloadTrack(nextT);
  } else if (state.mode === 'ai_vs') {
    const nextT = state.aiTracks[state.aiRoundIdx + 1];
    if (nextT) audioEngine.preloadTrack(nextT);
  } else if (state.mode === 'survival') {
    const candidate = pickSurvivalTrack(false);
    state.survivalNextPreloadedTrack = candidate || null;
    if (candidate) audioEngine.preloadTrack(candidate);
  } else if (state.mode === 'party') {
    const candidate = pickPartyTrack(false);
    state.partyNextPreloadedTrack = candidate || null;
    if (candidate) audioEngine.preloadTrack(candidate);
  } else if (state.mode === 'kmode' && state.kmodeActivePlaylist) {
    if (state.kmodeStyle === 'fullrun') {
      const nextT = state.kmodeQueue[state.kmodeIndex + 1];
      if (nextT) audioEngine.preloadTrack(nextT);
    } else {
      const candidate = pickSmartRandomFromPool(
        state.kmodeActivePlaylist.tracks,
        state.kmodeRecentIds,
        state.kmodeRecentArtists,
        state.track?.id
      );
      state.kmodeNextPreloadedTrack = candidate || null;
      if (candidate) audioEngine.preloadTrack(candidate);
    }
  } else if (state.mode === 'unlimited' && !state.challenge) {
    const pool = getFilteredPool();
    if (pool.length > 1) {
      const candidate = pickSmartRandomFromPool(pool, state.recentIds, state.recentArtists, state.track?.id);
      state.nextPreloadedTrack = candidate || null;
      if (candidate) audioEngine.preloadTrack(candidate);
    }
  }
}

function setPlayButtonVisual(mode) {
  dom.playIconSvg.classList.toggle('hidden', mode !== 'idle');
  dom.stopIconSvg.classList.toggle('hidden', mode !== 'playing');
  dom.discSpinner.classList.toggle('hidden', mode !== 'loading');
  dom.playDiscBtn.classList.toggle('is-playing', mode === 'playing');
}

function updateStageReadout(pop = false) {
  const st = STAGES[state.stageIndex] || STAGES[0];
  const label = getStageLabel(state.stageIndex);
  dom.discDurationTag.textContent = label;
  dom.statusStageBadge.textContent = label;
  if (pop) {
    triggerPopAnim(dom.discDurationTag, 'stage-pop');
    triggerPopAnim(dom.statusStageBadge, 'stage-pop');
  }
  if (!audioEngine.isPlaying) {
    dom.statusTimer.textContent = `0.00s / ${st.seconds.toFixed(st.seconds < 1 ? 2 : 1)}s`;
  }
}

function updateSkipButtonLabel() {
  if (state.mode === 'online_vs' && onlineRoom.state?.config?.ruleset === 'buzz') {
    dom.skipBtn.disabled = true;
    dom.skipBtnText.textContent = t('vsBuzzSyncedHint', { stage: getStageLabel(state.stageIndex) });
    return;
  }
  dom.skipBtn.disabled = state.onlineActionPending;
  const nextIdx = getNextStageIndex(state.stageIndex);
  dom.skipBtnText.textContent = nextIdx !== null ? t('skipBtn', { next: getStageLabel(nextIdx) }) : t('giveUpBtn');
}

async function playCurrentClue({ forcePlay = false, relativeOffsetSec = 0 } = {}) {
  if (!state.track || state.roundStatus !== 'playing') return;

  if (!forcePlay && audioEngine.isPlaying && audioEngine.playMode === 'clue') {
    audioEngine.stop();
    setPlayButtonVisual('idle');
    dom.roundPromptHint.textContent = t('pressPlayPrompt');
    updateStageReadout();
    updateTimelineMask(0);
    return;
  }

  const st = STAGES[state.stageIndex] || STAGES[0];
  const cueMode = state.challenge ? state.challenge.cueMode : settings.cueMode;
  const myToken = state.roundToken;
  const alreadyCached = audioEngine.isTrackCached(state.track);

  triggerShockwave();
  haptic(12);
  state.isAudioLoading = !alreadyCached;
  if (!alreadyCached) {
    setPlayButtonVisual('loading');
    dom.roundPromptHint.textContent = t('loadingAudio');
  } else {
    setPlayButtonVisual('playing');
    dom.roundPromptHint.textContent = t('listeningStatus');
  }

  try {
    const loaded = await audioEngine.playSlice(state.track, {
      durationSec: st.seconds,
      cueMode,
      mode: 'clue',
      relativeOffsetSec,
      onEnded: () => {
        if (myToken === state.roundToken && state.roundStatus === 'playing') {
          setPlayButtonVisual('idle');
          dom.roundPromptHint.textContent = t('pressPlayPrompt');
          updateStageReadout();
          updateTimelineMask(0);
        }
      },
    });
    if (!loaded || myToken !== state.roundToken || state.roundStatus !== 'playing') return;
    state.loadedAudio = loaded;
    const peaks = cueMode === 'smart' ? loaded.peaks15Smart : loaded.peaks15Start;
    applyWaveformPeaks(peaks);
    state.isAudioLoading = false;
    setPlayButtonVisual('playing');
    dom.roundPromptHint.textContent = t('listeningStatus');
  } catch (err) {
    if (myToken !== state.roundToken) return;
    state.isAudioLoading = false;
    setPlayButtonVisual('idle');
    dom.roundPromptHint.textContent = t('pressPlayPrompt');
    if (err?.code === 'AUTOPLAY_BLOCKED') {
      return;
    }
    const canAutoSkip =
      (state.mode === 'unlimited' && !state.challenge) ||
      (state.mode === 'kmode' && state.kmodeStyle === 'endless');
    if (canAutoSkip) {
      showToast(t('audioError'), 'warn');
      clearTimeout(state.audioErrorSkipTimer);
      state.audioErrorSkipTimer = setTimeout(() => {
        if (myToken !== state.roundToken) return;
        if (state.mode === 'unlimited' && !state.challenge) startUnlimitedRound(false);
        else if (state.mode === 'kmode' && state.kmodeStyle === 'endless') advanceKModeTrack();
      }, 650);
    } else {
      showToast(t('audioErrorRetry'), 'warn');
    }
  }
}

async function toggleFullPreview(seekSec = null) {
  if (!state.track) return;
  const totalDur = state.loadedAudio?.duration || 30;
  if (seekSec === null && audioEngine.isPlaying && audioEngine.playMode === 'preview') {
    state.previewPausedAtSec = Math.min(totalDur, audioEngine.playOffsetSec + audioEngine.getElapsedSec());
    audioEngine.stop();
    state.isFullPreviewPlaying = false;
    updateFullPreviewUI(false);
    return;
  }

  const startSec =
    seekSec !== null
      ? Math.max(0, Math.min(totalDur - 0.1, seekSec))
      : state.previewPausedAtSec > 0 && state.previewPausedAtSec < totalDur - 0.35
      ? state.previewPausedAtSec
      : 0;
  const myToken = state.roundToken;

  try {
    const loaded = await audioEngine.playSlice(state.track, {
      durationSec: Math.max(0.2, totalDur - startSec),
      mode: 'preview',
      startAtSec: startSec,
      onEnded: () => {
        if (myToken !== state.roundToken) return;
        state.isFullPreviewPlaying = false;
        state.previewPausedAtSec = 0;
        updateFullPreviewUI(false);
        dom.fpProgressFill.style.transform = 'scaleX(0)';
        dom.fpTimeLabel.textContent = `0:00 / ${formatClock(totalDur)}`;
        dom.fullPreviewScrub?.setAttribute('aria-valuenow', '0');
      },
    });
    if (!loaded || myToken !== state.roundToken) return;
    state.loadedAudio = loaded;
    state.isFullPreviewPlaying = true;
    updateFullPreviewUI(true);
  } catch {}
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

  // Online Versus delegates skip to Host Authority
  if (state.mode === 'online_vs') {
    if (onlineRoom.state?.config?.ruleset === 'buzz' || state.onlineActionPending) return;
    state.onlineActionPending = true;
    dom.skipBtn.disabled = true;
    audioEngine.stop();
    setPlayButtonVisual('idle');
    onlineRoom.requestSkip();
    return;
  }

  audioEngine.stop();
  setPlayButtonVisual('idle');

  const nextIdx = getNextStageIndex(state.stageIndex);
  appendAttemptRow({ stageIndex: state.stageIndex, type: 'skipped', text: t('skippedTag') });

  if (nextIdx === null) {
    audioEngine.playSfx('lose');
    if (state.mode === 'ai_vs') handleAiPlayerFinished(false);
    else finishRound(false);
    return;
  }

  audioEngine.playSfx('skip');
  state.stageIndex = nextIdx;
  saveDailyInProgress();
  if (state.mode === 'ai_vs') renderAiDuelBar();
  renderTimelineAxis();
  updateTimelineMask(0);
  updateStageReadout(true);
  updateSkipButtonLabel();
  const myToken = state.roundToken;
  clearTimeout(state.sfxDelayTimer);
  state.sfxDelayTimer = setTimeout(() => {
    if (myToken === state.roundToken && state.roundStatus === 'playing') {
      playCurrentClue({ forcePlay: true });
    }
  }, 110);
}

function handleSubmitGuess() {
  if (state.roundStatus !== 'playing' || !state.track) return;
  const rawInput = dom.guessInput.value.trim();
  if (!rawInput && !state.selectedTrack) return;

  const candidate = state.selectedTrack || { id: null, title: rawInput, artist: '' };

  // Online Versus delegates guess validation to Host Authority (zero spoilers!)
  if (state.mode === 'online_vs') {
    if (state.buzzCooldownEnd > Date.now() || state.onlineActionPending) return;
    state.onlineActionPending = true;
    onlineRoom.notifyTyping(false);
    onlineRoom.submitGuess(candidate);
    dom.guessInput.value = '';
    dom.searchInputBox?.classList.remove('has-value');
    dom.clearSearchBtn.classList.add('hidden');
    state.selectedTrack = null;
    dom.submitGuessBtn.disabled = true;
    dom.skipBtn.disabled = true;
    hideSuggestions();
    return;
  }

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
    haptic([18, 45, 25]);
    const streakPitch =
      state.mode === 'survival'
        ? state.survivalStreak + 1
        : state.mode === 'kmode'
        ? state.kmodeStreak + 1
        : state.mode === 'unlimited'
        ? state.unlimitedStreak + 1
        : 0;
    audioEngine.playSfx(state.stageIndex === 0 ? 'instant' : 'win', streakPitch);
    if (state.mode === 'ai_vs') handleAiPlayerFinished(true);
    else finishRound(true);
    return;
  }

  const isWarm = verdict.status === 'warm-artist';
  appendAttemptRow({
    stageIndex: state.stageIndex,
    type: isWarm ? 'warm-artist' : 'wrong',
    text: candidate.title,
    artist: candidate.artist,
  });

  dom.guessInput.value = '';
  dom.searchInputBox?.classList.remove('has-value');
  dom.clearSearchBtn.classList.add('hidden');
  state.selectedTrack = null;
  dom.submitGuessBtn.disabled = true;
  hideSuggestions();

  haptic(35);
  triggerPopAnim(dom.gameConsole, 'shake');
  if (!isWarm) triggerPopAnim(dom.searchInputBox, 'shake-error');

  if (isWarm) {
    audioEngine.playSfx('warm');
    showToast(t('warmArtistHint', { artist: verdict.artist }), 'warn');
  } else {
    audioEngine.playSfx('wrong');
  }

  const nextIdx = getNextStageIndex(state.stageIndex);
  if (nextIdx === null) {
    audioEngine.playSfx('lose');
    if (state.mode === 'ai_vs') handleAiPlayerFinished(false);
    else finishRound(false);
    return;
  }

  state.stageIndex = nextIdx;
  saveDailyInProgress();
  if (state.mode === 'ai_vs') renderAiDuelBar();
  renderTimelineAxis();
  updateTimelineMask(0);
  updateStageReadout(true);
  updateSkipButtonLabel();
  const myToken = state.roundToken;
  clearTimeout(state.sfxDelayTimer);
  state.sfxDelayTimer = setTimeout(() => {
    if (myToken === state.roundToken && state.roundStatus === 'playing') {
      playCurrentClue({ forcePlay: true });
    }
  }, 115);
}

function appendAttemptRow({ stageIndex, type, text, artist = '' }) {
  const entry = { stageIndex, type, text, artist };
  state.attempts.push(entry);
  renderAttemptRowDom(entry);
}

function renderRevealShell({ won, stageIndex, roundScore, track, vsStandingsHtml = null, nextCtaText = null, nextDisabled = false }) {
  state.roundStatus = won ? 'won' : 'lost';
  state.wonStageIndex = won ? stageIndex : null;
  state.roundScore = roundScore;
  state.track = track;
  state.previewPausedAtSec = 0;

  if (won) {
    const isInstant = stageIndex === 0;
    setSpotlightTint(isInstant ? '250, 204, 21' : '34, 197, 94');
    dom.gameConsole.classList.add(isInstant ? 'instant-flash' : 'win-flash');
    launchConfetti(isInstant);
    popScoreDelta(roundScore, isInstant);
  } else {
    setSpotlightTint('239, 68, 68');
  }

  dom.playDiscBtn.classList.add('hidden');
  dom.radialCanvas.classList.add('revealed-dim');
  dom.stageHeadline.classList.add('hidden');
  dom.statusReadout.classList.add('hidden');
  dom.timelineWrap.classList.add('hidden');
  dom.vsWaitingBanner.classList.add('hidden');
  dom.vsAlertStrip.classList.add('hidden');

  dom.revealArtworkWrap.classList.remove('hidden');
  dom.revealArtworkImg.style.opacity = '0';
  dom.revealArtworkImg.onload = () => {
    dom.revealArtworkImg.style.opacity = '1';
    const rgb = extractDominantColor(dom.revealArtworkImg);
    setArtworkWash(rgb, 1);
    dom.gameConsole.classList.add('has-artwork-tint');
  };
  dom.revealArtworkImg.onerror = () => {
    dom.revealArtworkImg.style.opacity = '1';
  };
  dom.revealArtworkImg.src = track.artwork || '';
  if (dom.revealArtworkImg.complete && dom.revealArtworkImg.naturalWidth > 0) {
    dom.revealArtworkImg.style.opacity = '1';
  }
  requestAnimationFrame(() => dom.revealArtworkWrap.classList.add('show-vinyl'));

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

  if (vsStandingsHtml) {
    dom.vsRoundStandings.innerHTML = vsStandingsHtml;
    dom.vsRoundStandings.classList.remove('hidden');
  } else {
    dom.vsRoundStandings.classList.add('hidden');
  }

  if (won) {
    const verdictKey =
      stageIndex === 0 ? 'winInstant' : stageIndex === 1 ? 'winFast' : stageIndex <= 3 ? 'winMid' : 'winLate';
    dom.revealVerdictBadge.textContent = t(verdictKey);
    dom.revealVerdictBadge.className = `verdict-badge ${stageIndex === 0 ? 'instant' : 'win'}`;
    dom.revealPointsPill.textContent = `+${roundScore.toLocaleString()} ${t('pts')}`;
  } else {
    dom.revealVerdictBadge.textContent = t('lostHeading');
    dom.revealVerdictBadge.className = 'verdict-badge lost';
    dom.revealPointsPill.textContent = `0 ${t('pts')}`;
  }

  dom.revealTitle.textContent = track.title;
  dom.revealArtist.textContent = track.artist;
  dom.revealMetaTags.innerHTML = '';
  const tags = [
    track.year ? String(track.year) : null,
    track.genre ? t('genre' + track.genre.charAt(0).toUpperCase() + track.genre.slice(1)) : null,
    getDiffLabel(track.difficulty || 'medium'),
  ].filter(Boolean);
  tags.forEach((tag) => {
    const span = document.createElement('span');
    span.className = 'meta-chip';
    span.textContent = tag;
    dom.revealMetaTags.appendChild(span);
  });

  const qStr = encodeURIComponent(`${track.title} ${track.artist}`);
  dom.appleMusicLink.href = track.appleUrl || `https://music.apple.com/search?term=${qStr}`;
  dom.spotifyLink.href = `https://open.spotify.com/search/${qStr}`;
  dom.youtubeLink.href = `https://www.youtube.com/results?search_query=${qStr}`;

  dom.nextSongBtn.disabled = Boolean(nextDisabled);
  if (nextCtaText) dom.nextSongBtnText.textContent = nextCtaText;

  dom.fpProgressFill.style.transform = 'scaleX(0)';
  dom.fpTimeLabel.textContent = `0:00 / 0:30`;
  dom.fullPreviewScrub?.setAttribute('aria-valuenow', '0');
  updateFullPreviewUI(false);
  updateHud(false, won);
  toggleFullPreview(0);
}

function finishRound(won) {
  const streakBase =
    state.mode === 'party'
      ? 0
      : state.mode === 'survival'
      ? state.survivalStreak
      : state.mode === 'kmode'
      ? state.kmodeStreak
      : state.unlimitedStreak;
  const scoreMode =
    state.mode === 'kmode' && state.kmodeStyle === 'survival' ? 'survival' : state.mode;
  const scoreInfo = won
    ? calculateRoundScore({
        stageIndex: state.stageIndex,
        difficulty: state.track.difficulty || 'medium',
        streak: streakBase,
        mode: scoreMode,
      })
    : { total: 0 };

  if (state.mode !== 'archive' && state.mode !== 'party') {
    recordRoundStat({
      won,
      stageIndex: won ? state.stageIndex : null,
      difficulty: state.track.difficulty,
      genre: state.track.genre,
    });
  }

  if (state.mode === 'unlimited') {
    state.savedUnlimitedRound = null;
    if (won) {
      state.unlimitedStreak += 1;
      state.unlimitedScore += scoreInfo.total;
    } else {
      state.unlimitedStreak = 0;
    }
  } else if (state.mode === 'kmode') {
    state.kmodeHistory.push({
      title: state.track.title,
      artist: state.track.artist,
      artwork: state.track.artwork,
      won,
      stageIndex: won ? state.stageIndex : null,
      score: scoreInfo.total,
    });
    if (won) {
      state.kmodeStreak += 1;
      state.kmodeScore += scoreInfo.total;
    } else {
      state.kmodeStreak = 0;
      if (state.kmodeStyle === 'survival') {
        state.kmodeLives = Math.max(0, state.kmodeLives - 1);
      }
    }
  } else if (state.mode === 'daily' || state.mode === 'archive') {
    state.dailyResults.push({
      trackId: state.track.id,
      title: state.track.title,
      artist: state.track.artist,
      artwork: state.track.artwork,
      diff: state.track.difficulty,
      won,
      stageIndex: won ? state.stageIndex : null,
      score: scoreInfo.total,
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
        inProgress: null,
      });
      if (done) {
        finalizeDailyStreak(state.dailyDateKey);
        updateDailyNavDot();
      }
    } else if (state.mode === 'archive' && state.dailyResults.length >= state.dailyTracks.length) {
      const total = state.dailyResults.reduce((a, b) => a + b.score, 0);
      saveArchiveRecord(state.dailyDateKey, total, state.dailyResults.filter((r) => r.won).length);
    }
  } else if (state.mode === 'survival') {
    state.survivalHistory.push({
      title: state.track.title,
      artist: state.track.artist,
      artwork: state.track.artwork,
      won,
      stageIndex: won ? state.stageIndex : null,
      score: scoreInfo.total,
    });
    if (won) {
      state.survivalStreak += 1;
      state.survivalScore += scoreInfo.total;
      recordSurvivalBest(state.survivalScore, state.survivalHistory.filter((h) => h.won).length);
    } else {
      state.survivalStreak = 0;
      state.survivalLives = Math.max(0, state.survivalLives - 1);
      if (state.survivalLives <= 0) {
        recordSurvivalBest(state.survivalScore, state.survivalHistory.filter((h) => h.won).length);
      }
    }
  } else if (state.mode === 'party') {
    const activePlayer = state.partyPlayers[state.partyTurnIndex % state.partyPlayers.length];
    if (won) {
      activePlayer.score += scoreInfo.total;
      activePlayer.wins += 1;
    }
  }

  let nextText = t('nextSong');
  if (state.mode === 'daily' || state.mode === 'archive') {
    const isLast = state.dailyRoundIdx >= state.dailyTracks.length - 1;
    nextText = isLast ? t('dailyViewBreakdown') : `${t('nextSong')} (${state.dailyRoundIdx + 2}/5)`;
  } else if (state.mode === 'survival') {
    nextText = state.survivalLives <= 0 ? t('survivalGameOver') : t('nextSong');
  } else if (state.mode === 'kmode') {
    if (state.kmodeStyle === 'fullrun') {
      const isLast = state.kmodeIndex >= state.kmodeQueue.length - 1;
      nextText = isLast ? t('kmodeFinishRun') : `${t('nextSong')} (${state.kmodeIndex + 2}/${state.kmodeQueue.length})`;
    } else if (state.kmodeStyle === 'survival' && state.kmodeLives <= 0) {
      nextText = t('kmodeFinishRun');
    }
  } else if (state.mode === 'party') {
    nextText = state.partyTurnIndex >= state.partyTotalTurns - 1 ? t('partyFinish') : t('partyNextTurn');
  }

  renderRevealShell({
    won,
    stageIndex: state.stageIndex,
    roundScore: scoreInfo.total,
    track: state.track,
    nextCtaText: nextText,
  });
  triggerCloudSync();
}

function handleNextAction() {
  audioEngine.stop();
  audioEngine.playSfx('tick');

  if (state.mode === 'online_vs') {
    if (onlineRoom.isHost) onlineRoom.triggerNextRoundNow();
    return;
  }
  if (state.mode === 'ai_vs') {
    advanceAiMatch();
    return;
  }
  if (state.challenge) {
    clearChallengeMode();
    startUnlimitedRound(false);
    return;
  }

  if (state.mode === 'unlimited') {
    startUnlimitedRound(false);
  } else if (state.mode === 'kmode') {
    advanceKModeTrack();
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
      showView('versus');
      launchConfetti(true);
    } else {
      renderPartyGate();
      showView('versus');
    }
  }
}

// ============================================================================
// ONLINE MULTIPLAYER CONTROLLER (WebRTC P2P Room + 1v1 + Party 2-16)
// ============================================================================

function setupOnlineRoomCallbacks() {
  onlineRoom.onStateChange = (rs) => {
    dom.onlineLiveDot.classList.toggle('hidden', !rs);
    if (!rs) {
      clearTimeout(state.rankedAutoStartTimer);
      state.rankedAutoStartTimer = null;
      state.rankedAutoStarting = false;
      state.onlineActionPending = false;
      state.lastOnlinePhase = null;
      if (state.mode === 'online_vs') {
        state.mode = 'versus';
        renderVersusHub();
        showView('versus');
      }
      return;
    }

    if (rs.phase === 'lobby') {
      audioEngine.stop();
      state.mode = 'versus';
      state.vsSubTab = rs.config?.ranked ? 'ranked' : 'online';
      state.onlineEloAppliedForMatch = false;
      state.onlineActionPending = false;
      state.lastOnlinePhase = 'lobby';
      state.lastOnlineRoundIdx = -1;
      state.lastOnlineBuzzStage = -1;
      state.lastSuddenAlertRound = -1;
      renderOnlineLobby(rs);
      showView('versus');
      return;
    }

    if (rs.phase === 'finished') {
      clearTimeout(state.rankedAutoStartTimer);
      state.rankedAutoStartTimer = null;
      state.rankedAutoStarting = false;
      state.onlineActionPending = false;
      // Ignore subsequent 2.2s Host heartbeats once podium & ELO banner are rendered
      if (state.lastOnlinePhase === 'finished') return;
      audioEngine.stop();
      state.mode = 'versus';
      state.lastOnlinePhase = 'finished';
      renderOnlineFinishedPodium(rs);
      showView('versus');
      return;
    }

    // Active Match Phases: 'loading' | 'countdown' | 'playing' | 'round_result'
    state.mode = 'online_vs';
    dom.modeTabs.forEach((tab) => {
      const active = tab.dataset.mode === 'versus';
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-current', active ? 'page' : 'false');
    });
    dom.filterSection.classList.add('hidden');
    dom.emptyPoolCard.classList.add('hidden');
    dom.gameConsole.classList.remove('hidden');
    showView('play');

    renderOnlineLiveHud(rs);

    if (rs.phase === 'loading') {
      const isNewRound = state.lastOnlinePhase !== 'loading' || state.lastOnlineRoundIdx !== rs.roundIndex;
      state.lastOnlinePhase = 'loading';
      state.lastOnlineRoundIdx = rs.roundIndex;
      state.lastOnlineCountdown = null;
      state.lastOnlineBuzzStage = 0;

      dom.vsOverlay.classList.remove('hidden');
      dom.vsOverlayTag.textContent = `${t('roundLabel').toUpperCase()} ${rs.roundIndex + 1} / ${rs.totalRounds}`;
      dom.vsOverlayBig.textContent = '⋯';
      dom.vsOverlaySub.textContent = t('vsSyncingAudio');

      if (isNewRound && rs.currentTrackPublic) {
        audioEngine.stop();
        beginRound(rs.currentTrackPublic, { autoPlay: false, resetAttempts: true });
        audioEngine
          .loadTrack(rs.currentTrackPublic)
          .catch(() => null)
          .finally(() => {
            onlineRoom.notifyAudioReady(rs.roundIndex);
          });
      }
      return;
    }

    if (rs.phase === 'countdown') {
      if (state.lastOnlineRoundIdx !== rs.roundIndex && rs.currentTrackPublic) {
        state.lastOnlineRoundIdx = rs.roundIndex;
        state.lastOnlineBuzzStage = 0;
        beginRound(rs.currentTrackPublic, { autoPlay: false, resetAttempts: true });
      }
      state.lastOnlinePhase = 'countdown';
      dom.vsOverlay.classList.remove('hidden');
      dom.vsOverlayTag.textContent = `${t('roundLabel').toUpperCase()} ${rs.roundIndex + 1} / ${rs.totalRounds}`;
      if (state.lastOnlineCountdown !== rs.countdownValue) {
        state.lastOnlineCountdown = rs.countdownValue;
        dom.vsOverlayBig.textContent = String(rs.countdownValue);
        dom.vsOverlayBig.style.animation = 'none';
        void dom.vsOverlayBig.offsetWidth;
        dom.vsOverlayBig.style.animation = '';
        dom.vsOverlaySub.textContent = t('vsGetReady');
        audioEngine.playSfx('countdown');
      }
      return;
    }

    if (rs.phase === 'playing') {
      // Recover seamlessly if Guest missed the loading/countdown packets
      if (state.lastOnlineRoundIdx !== rs.roundIndex && rs.currentTrackPublic) {
        state.lastOnlineRoundIdx = rs.roundIndex;
        state.lastOnlineBuzzStage = rs.syncedBuzzStage || 0;
        beginRound(rs.currentTrackPublic, { autoPlay: false, resetAttempts: true });
      }
      const justStarted = state.lastOnlinePhase !== 'playing';
      state.lastOnlinePhase = 'playing';
      dom.vsOverlay.classList.add('hidden');

      const me = onlineRoom.getMe();
      const isBuzz = rs.config.ruleset === 'buzz';

      if (justStarted) {
        state.onlineActionPending = false;
        audioEngine.playSfx('go');
        if (me?.eliminated) {
          enterWaitingState(t('vsSpectating'), true);
        } else {
          playCurrentClue({ forcePlay: true });
        }
      }

      if (rs.suddenDeathTriggered && state.lastSuddenAlertRound !== rs.roundIndex) {
        state.lastSuddenAlertRound = rs.roundIndex;
        audioEngine.playSfx('alert');
      }

      // First-to-Buzz synced clue stage progression across all screens!
      if (isBuzz && rs.syncedBuzzStage !== state.lastOnlineBuzzStage) {
        state.lastOnlineBuzzStage = rs.syncedBuzzStage;
        state.stageIndex = rs.syncedBuzzStage;
        renderTimelineAxis();
        updateTimelineMask(0);
        updateStageReadout(true);
        updateSkipButtonLabel();
        if (!justStarted && state.roundStatus === 'playing') {
          audioEngine.playSfx('skip');
          const myToken = state.roundToken;
          clearTimeout(state.sfxDelayTimer);
          state.sfxDelayTimer = setTimeout(() => {
            if (myToken === state.roundToken && state.roundStatus === 'playing') {
              playCurrentClue({ forcePlay: true });
            }
          }, 110);
        }
      }
      return;
    }

    if (rs.phase === 'round_result') {
      const justRevealed = state.lastOnlinePhase !== 'round_result';
      state.lastOnlinePhase = 'round_result';
      state.onlineActionPending = false;
      dom.vsOverlay.classList.add('hidden');
      if (justRevealed && rs.currentTrackRevealed) {
        renderOnlineRoundReveal(rs);
      }
    }
  };

  onlineRoom.onGuessFeedback = (fb) => {
    if (!fb || state.mode !== 'online_vs') return;
    state.onlineActionPending = false;

    if (fb.result === 'correct') {
      audioEngine.stop();
      setPlayButtonVisual('idle');
      haptic([18, 45, 25]);
      audioEngine.playSfx(fb.stageIndex === 0 ? 'instant' : 'win');
      appendAttemptRow({
        stageIndex: fb.stageIndex,
        type: 'correct',
        text: `${t('correctTag')} (+${fb.points} ${t('pts')})`,
      });
      popScoreDelta(fb.points, fb.stageIndex === 0);
      enterWaitingState(t('vsSolvedWait'), false);
      return;
    }

    if (fb.result === 'skipped') {
      audioEngine.playSfx('skip');
      appendAttemptRow({ stageIndex: state.stageIndex, type: 'skipped', text: t('skippedTag') });
      state.stageIndex = fb.newStageIndex;
      renderTimelineAxis();
      updateTimelineMask(0);
      updateStageReadout(true);
      updateSkipButtonLabel();
      const myToken = state.roundToken;
      clearTimeout(state.sfxDelayTimer);
      state.sfxDelayTimer = setTimeout(() => {
        if (myToken === state.roundToken && state.roundStatus === 'playing') {
          playCurrentClue({ forcePlay: true });
        }
      }, 110);
      return;
    }

    if (fb.result === 'gave_up' || fb.result === 'out_of_tries') {
      audioEngine.stop();
      setPlayButtonVisual('idle');
      audioEngine.playSfx('lose');
      if (fb.candidate?.title) {
        appendAttemptRow({
          stageIndex: fb.stageIndex ?? state.stageIndex,
          type: 'wrong',
          text: fb.candidate.title,
          artist: fb.candidate.artist || '',
        });
      }
      enterWaitingState(t('vsFailedWait'), true);
      return;
    }

    if (fb.result === 'cooldown') {
      updateSkipButtonLabel();
      showToast(t('vsBuzzCooldown', { sec: (fb.waitMs / 1000).toFixed(1) }), 'warn');
      return;
    }

    // Wrong or Warm Artist
    const isWarm = fb.result === 'warm-artist';
    haptic(35);
    triggerPopAnim(dom.gameConsole, 'shake');
    if (!isWarm) triggerPopAnim(dom.searchInputBox, 'shake-error');

    appendAttemptRow({
      stageIndex: fb.stageIndex,
      type: isWarm ? 'warm-artist' : 'wrong',
      text: fb.candidate?.title || '?',
      artist: fb.candidate?.artist || '',
    });

    if (isWarm) {
      audioEngine.playSfx('warm');
      showToast(t('warmArtistHint', { artist: fb.artist }), 'warn');
    } else {
      audioEngine.playSfx('wrong');
    }

    if (fb.cooldownMs) {
      state.buzzCooldownEnd = Date.now() + fb.cooldownMs;
      updateSkipButtonLabel();
    } else if (typeof fb.newStageIndex === 'number') {
      state.stageIndex = fb.newStageIndex;
      renderTimelineAxis();
      updateTimelineMask(0);
      updateStageReadout(true);
      updateSkipButtonLabel();
      const myToken = state.roundToken;
      clearTimeout(state.sfxDelayTimer);
      state.sfxDelayTimer = setTimeout(() => {
        if (myToken === state.roundToken && state.roundStatus === 'playing') {
          playCurrentClue({ forcePlay: true });
        }
      }, 115);
    } else {
      updateSkipButtonLabel();
    }
  };

  onlineRoom.onReaction = (msg) => spawnFloatingReaction(msg);

  onlineRoom.onGuestJoined = (rs) => {
    if (!onlineRoom.isHost || !rs?.config?.ranked || !rs.config.autoStartOnPair) return;
    if (rs.phase !== 'lobby' || state.rankedAutoStarting) return;
    const connected = rs.players.filter((p) => p.connected);
    if (connected.length < 2) return;
    state.rankedAutoStarting = true;
    clearTimeout(state.rankedAutoStartTimer);
    state.rankedAutoStartTimer = setTimeout(() => {
      state.rankedAutoStartTimer = null;
      const cur = onlineRoom.state;
      const stillConnected = (cur?.players || []).filter((p) => p.connected);
      if (onlineRoom.isActive() && onlineRoom.isHost && cur?.phase === 'lobby' && stillConnected.length >= 2) {
        launchOfficialRankedMatch(cur);
      } else {
        state.rankedAutoStarting = false;
      }
    }, 1100);
  };

  onlineRoom.onDisconnect = (reason, snap, myPrevId) => {
    clearTimeout(state.rankedAutoStartTimer);
    state.rankedAutoStartTimer = null;
    state.rankedAutoStarting = false;
    state.onlineActionPending = false;

    if (reason === 'ranked_host_forfeit' && snap && !state.onlineEloAppliedForMatch) {
      state.onlineEloAppliedForMatch = true;
      const mePrev = snap.players?.find((p) => p.id === myPrevId);
      const oppPrev = snap.players?.find((p) => p.id !== myPrevId);
      const res = recordRankedOutcome({ outcome: 'win', opponentElo: oppPrev?.elo || 1000 });
      accountService.recordRankedMatch({
        roomCode: snap.code,
        region: snap.config?.region || 'all',
        myScore: mePrev?.score || 0,
        oppAccountId: oppPrev?.accountId || null,
        oppName: oppPrev?.name || t('opponentFallback'),
        oppAvatar: oppPrev?.avatar || '⚡',
        oppElo: oppPrev?.elo || 1000,
        oppScore: oppPrev?.score || 0,
        outcome: 'win',
        eloBefore: res.oldElo,
        eloDelta: res.delta,
        oppEloDelta: -res.delta,
        roundsCount: snap.totalRounds || 7,
        forfeit: true,
        isHost: false,
      });
      triggerCloudSync(true);
      updateRankPill();
      showToast(`${t('rankedForfeitWin')} (+${res.delta} ELO)`, 'success');
      state.mode = 'versus';
      state.vsSubTab = 'ranked';
      renderVersusHub();
      showView('versus');
      return;
    }

    showToast(t('vsHostLeft'), 'warn');
    state.mode = 'versus';
    renderVersusHub();
    showView('versus');
  };
}

function enterWaitingState(msg, isFailed) {
  state.roundStatus = 'waiting_others';
  dom.guessArea.classList.add('hidden');
  dom.vsWaitingBanner.textContent = msg;
  dom.vsWaitingBanner.classList.toggle('failed', Boolean(isFailed));
  dom.vsWaitingBanner.classList.remove('hidden');
}

function renderOnlineLobby(rs) {
  const isRanked = Boolean(rs.config?.ranked);
  dom.vsSubTabsWrap.classList.add('hidden');
  dom.rankedArenaBox.classList.add('hidden');
  dom.onlineLandingBox.classList.add('hidden');
  dom.aiRivalBox.classList.add('hidden');
  dom.localPartyBox.classList.add('hidden');
  dom.vsFinishedBox.classList.add('hidden');
  dom.onlineLobbyBox.classList.remove('hidden');

  dom.lobbyRankedBanner.classList.toggle('hidden', !isRanked);
  dom.lobbyRulesSection.classList.toggle('hidden', isRanked);

  dom.lobbyCodeDisplay.textContent = rs.code;
  const maxP = rs.config.format === 'duel' ? 2 : 16;
  const connected = rs.players.filter((p) => p.connected);
  dom.lobbyPlayerCount.textContent = `${connected.length} / ${maxP}`;

  if (isRanked) {
    const opp = connected.find((p) => p.id !== onlineRoom.myId);
    if (opp) {
      const stats = loadStats();
      const stakes = previewRankedStakes(
        stats.rankedElo || 1000,
        opp.elo || 1000,
        stats.placementPlayed || 0,
        stats.rankedStreak || 0
      );
      dom.lobbyRankedStakes.textContent = t('rankedStakesLine', {
        win: stakes.winDelta,
        loss: stakes.lossDelta,
      });
    } else {
      const regText =
        rs.config.region === 'all'
          ? t('regAll')
          : String(rs.config.region || 'all').toUpperCase();
      dom.lobbyRankedStakes.textContent = `${regText} · ${t('vsNeedMorePlayers')}`;
    }
  }

  dom.lobbyPlayersGrid.innerHTML = '';
  connected.forEach((p) => {
    const card = document.createElement('div');
    card.className = `lobby-player-card ${p.ready ? 'ready' : ''}`;
    const badgeCls = p.isHost ? 'host' : p.ready ? 'ready' : '';
    const badgeTxt = p.isHost ? t('hostTag') : p.ready ? t('readyTag') : t('waitTag');
    const rBadge = getRankBadge(p.elo || 1000);
    card.innerHTML = `
      <span class="lp-avatar">${escapeHtml(p.avatar)}</span>
      <div class="lp-meta">
        <strong>${escapeHtml(p.name)}${p.id === onlineRoom.myId ? escapeHtml(t('youTag')) : ''}</strong>
        <span class="lp-sub">${rBadge.icon} ${escapeHtml(rBadge.label)} · ${p.elo} ELO · ${p.pingMs}ms</span>
      </div>
      <span class="lp-badge ${badgeCls}">${escapeHtml(badgeTxt)}</span>
    `;
    dom.lobbyPlayersGrid.appendChild(card);
  });

  // Sync ruleset & config selectors
  dom.lobbyRulesetGrid.querySelectorAll('.ruleset-card').forEach((card) => {
    card.classList.toggle('active', card.dataset.ruleset === rs.config.ruleset);
    card.disabled = !onlineRoom.isHost || isRanked;
  });
  dom.vsRoundsSelect.value = String(rs.config.rounds);
  dom.vsTimerSelect.value = String(rs.config.roundSeconds);
  dom.vsRegionSelect.value = rs.config.region;
  dom.vsDiffSelect.value = rs.config.difficulty;

  [dom.vsRoundsSelect, dom.vsTimerSelect, dom.vsRegionSelect, dom.vsDiffSelect].forEach((sel) => {
    sel.disabled = !onlineRoom.isHost || isRanked;
  });

  if (onlineRoom.isHost) {
    dom.startOnlineMatchBtn.classList.remove('hidden');
    dom.guestReadyBtn.classList.add('hidden');
    // Ranked 1v1 strictly requires a human opponent (cannot farm ELO solo!)
    dom.startOnlineMatchBtn.disabled = isRanked && connected.length < 2;
    dom.lobbyFooterHint.textContent = connected.length < 2 ? t('vsNeedMorePlayers') : '';
  } else {
    dom.startOnlineMatchBtn.classList.add('hidden');
    dom.guestReadyBtn.classList.remove('hidden');
    const me = onlineRoom.getMe();
    dom.guestReadyBtn.textContent = me?.ready ? t('vsUnreadyBtn') : t('vsReadyBtn');
    dom.lobbyFooterHint.textContent = t('vsWaitingHost');
  }
}

function formatPlayerLiveStatus(p) {
  if (p.eliminated) return { text: t('outTag'), cls: 'failed' };
  if (p.status === 'solved') return { text: t('vsStatusSolved', { stage: getStageLabel(p.solvedStage ?? 0) }), cls: 'solved' };
  if (p.status === 'failed') return { text: t('vsStatusFailed'), cls: 'failed' };
  if (p.status === 'typing') return { text: t('vsStatusTyping'), cls: 'typing' };
  if (p.status === 'warm') return { text: t('vsStatusWarm'), cls: 'warm' };
  return { text: t('vsStatusListening', { stage: getStageLabel(p.stageIndex ?? 0) }), cls: '' };
}

function sortOnlineStandings(players, rs) {
  const isKnockout = rs?.config?.ruleset === 'knockout';
  return [...players].sort((a, b) => {
    if (rs?.forfeitWinnerId) {
      if (a.id === rs.forfeitWinnerId) return -1;
      if (b.id === rs.forfeitWinnerId) return 1;
    }
    if (isKnockout) {
      if (Boolean(a.eliminated) !== Boolean(b.eliminated)) return a.eliminated ? 1 : -1;
      if ((b.lives || 0) !== (a.lives || 0)) return (b.lives || 0) - (a.lives || 0);
    }
    return b.score - a.score || b.wins - a.wins;
  });
}

function renderOnlineLiveHud(rs) {
  const me = onlineRoom.getMe();
  const others = onlineRoom.getOpponents();
  const isKnockout = rs.config?.ruleset === 'knockout';

  // 1v1 Head-to-Head Duel Bar vs 3-16 Party Room Roster
  if (rs.players.length <= 2) {
    dom.vsDuelBar.classList.remove('hidden');
    dom.vsRosterWrap.classList.add('hidden');

    if (me) {
      const ms = formatPlayerLiveStatus(me);
      const hearts = isKnockout ? ` ${'❤️'.repeat(Math.max(0, me.lives || 0))}` : '';
      dom.duelMeAvatar.textContent = me.avatar;
      dom.duelMeName.textContent = `${me.name}${hearts}`;
      dom.duelMeScore.textContent = me.score.toLocaleString();
      dom.duelMeStatus.textContent = ms.text;
      dom.duelMeStatus.className = `duel-status ${ms.cls}`;
    }

    const opp = others[0];
    if (opp) {
      const os = formatPlayerLiveStatus(opp);
      const hearts = isKnockout ? ` ${'❤️'.repeat(Math.max(0, opp.lives || 0))}` : '';
      dom.duelOppAvatar.textContent = opp.avatar;
      dom.duelOppName.textContent = `${opp.name}${hearts}`;
      dom.duelOppScore.textContent = opp.score.toLocaleString();
      dom.duelOppStatus.textContent = os.text;
      dom.duelOppStatus.className = `duel-status ${os.cls}`;
    } else {
      dom.duelOppAvatar.textContent = '🎧';
      dom.duelOppName.textContent = t('soloTestTag');
      dom.duelOppScore.textContent = '0';
      dom.duelOppStatus.textContent = '—';
    }

    const totalScore = (me?.score || 0) + (opp?.score || 0);
    const ratio = totalScore > 0 ? Math.max(0.1, Math.min(0.9, (me?.score || 0) / totalScore)) : 0.5;
    dom.duelTugFill.style.transform = `scaleX(${ratio.toFixed(3)})`;
  } else {
    dom.vsDuelBar.classList.add('hidden');
    dom.vsRosterWrap.classList.remove('hidden');

    const sorted = sortOnlineStandings(rs.players, rs);
    dom.vsRosterStrip.innerHTML = '';
    sorted.forEach((p) => {
      const chip = document.createElement('span');
      const st = formatPlayerLiveStatus(p);
      chip.className = `roster-chip ${p.id === onlineRoom.myId ? 'me' : ''} ${p.status === 'solved' ? 'solved' : ''} ${p.eliminated ? 'eliminated' : ''}`;
      const hearts = isKnockout ? ` ${'❤️'.repeat(Math.max(0, p.lives))}` : '';
      chip.innerHTML = `<span>${escapeHtml(p.avatar)} ${escapeHtml(p.name)}${hearts}</span><strong>${p.score.toLocaleString()}</strong><span>${escapeHtml(st.text)}</span>`;
      dom.vsRosterStrip.appendChild(chip);
    });
  }

  updateHud();
}

function renderOnlineRoundReveal(rs) {
  const me = onlineRoom.getMe();
  const track = rs.currentTrackRevealed;
  const won = me?.status === 'solved';

  if (me && !me.eliminated) {
    recordRoundStat({
      won,
      stageIndex: won ? me.solvedStage : null,
      difficulty: track.difficulty,
      genre: track.genre,
    });
  }

  const winner = rs.players.find((p) => p.id === rs.roundWinnerId);
  const banner = winner
    ? `<div class="vs-round-winner-banner">${escapeHtml(
        t('vsRoundWinner', {
          name: winner.name,
          stage: getStageLabel(winner.solvedStage ?? 0),
          time: ((winner.solvedAtMs || 1000) / 1000).toFixed(1),
        })
      )}</div>`
    : `<div class="vs-round-winner-banner">${escapeHtml(t('vsNobodySolved'))}</div>`;

  const rows = [...rs.players]
    .sort((a, b) => b.roundPoints - a.roundPoints || b.score - a.score)
    .map((p) => {
      const right =
        p.status === 'solved'
          ? `${getStageLabel(p.solvedStage ?? 0)} · +${p.roundPoints}`
          : p.eliminated
          ? t('outTag')
          : '0';
      return `<div class="vs-round-row">
        <div class="vs-round-row-left"><span>${escapeHtml(p.avatar)}</span><strong>${escapeHtml(p.name)}</strong><span class="lp-sub">(${p.score.toLocaleString()})</span></div>
        <span class="vs-round-row-right ${p.status === 'solved' ? 'solved' : 'failed'}">${escapeHtml(right)}</span>
      </div>`;
    })
    .join('');

  renderRevealShell({
    won,
    stageIndex: won ? me.solvedStage : 4,
    roundScore: me?.roundPoints || 0,
    track,
    vsStandingsHtml: banner + rows,
    nextCtaText: onlineRoom.isHost ? t('vsNextRoundNow') : t('vsNextRoundAuto', { sec: 7 }),
    nextDisabled: !onlineRoom.isHost,
  });
}

function renderOnlineFinishedPodium(rs) {
  const isRanked = Boolean(rs.config?.ranked);
  dom.vsSubTabsWrap.classList.add('hidden');
  dom.rankedArenaBox.classList.add('hidden');
  dom.onlineLandingBox.classList.add('hidden');
  dom.onlineLobbyBox.classList.add('hidden');
  dom.aiRivalBox.classList.add('hidden');
  dom.localPartyBox.classList.add('hidden');
  dom.vsFinishedBox.classList.remove('hidden');

  const ranked = sortOnlineStandings(rs.players, rs);
  const me = onlineRoom.getMe();
  const topScore = ranked[0]?.score || 0;
  const isKnockout = rs.config?.ruleset === 'knockout';
  const isTie =
    !rs.forfeitWinnerId &&
    ranked.length > 1 &&
    ranked[1].score === topScore &&
    (!isKnockout || (Boolean(ranked[0].eliminated) === Boolean(ranked[1].eliminated) && (ranked[0].lives || 0) === (ranked[1].lives || 0)));

  // Apply ELO update once for multi-player online matches
  dom.vsEloDeltaBadge.classList.add('hidden');
  dom.vsPromotionBanner.classList.add('hidden');
  dom.vsPromotionBanner.classList.remove('demoted');

  if (!state.onlineEloAppliedForMatch && ranked.length >= 2 && me) {
    state.onlineEloAppliedForMatch = true;
    const opps = onlineRoom.getOpponents();
    const meTiedFirst =
      isTie &&
      me.score === topScore &&
      (!isKnockout || (!me.eliminated && (me.lives || 0) === (ranked[0]?.lives || 0)));
    const outcome = rs.forfeitWinnerId
      ? rs.forfeitWinnerId === me.id
        ? 'win'
        : 'loss'
      : meTiedFirst
      ? 'draw'
      : ranked[0].id === me.id
      ? 'win'
      : 'loss';

    if (isRanked) {
      const opp = opps[0];
      const res = recordRankedOutcome({ outcome, opponentElo: opp?.elo || 1000 });
      const sign = res.delta >= 0 ? '+' : '';
      dom.vsEloDeltaBadge.textContent = `${res.newBadge.icon} ${res.newBadge.label} · ${res.newElo.toLocaleString()} ELO (${sign}${res.delta})`;
      dom.vsEloDeltaBadge.classList.remove('hidden');

      onlineRoom.updateMyElo(res.newElo);

      if (res.promoted) {
        dom.vsPromotionBanner.textContent = t('rankedPromoted', { rank: res.newBadge.label });
        dom.vsPromotionBanner.classList.remove('hidden', 'demoted');
        launchConfetti(true);
      } else if (res.demoted) {
        dom.vsPromotionBanner.textContent = t('rankedDemoted', { rank: res.newBadge.label });
        dom.vsPromotionBanner.classList.add('demoted');
        dom.vsPromotionBanner.classList.remove('hidden');
      }

      const oppExpected = 1 / (1 + Math.pow(10, (res.oldElo - (opp?.elo || 1000)) / 400));
      const oppActual = outcome === 'win' ? 0 : outcome === 'loss' ? 1 : 0.5;
      const oppDeltaEst = Math.round(32 * (oppActual - oppExpected));

      accountService.recordRankedMatch({
        roomCode: rs.code,
        region: rs.config?.region || 'all',
        myScore: me.score || 0,
        oppAccountId: opp?.accountId || null,
        oppName: opp?.name || t('opponentFallback'),
        oppAvatar: opp?.avatar || '🎧',
        oppElo: opp?.elo || 1000,
        oppScore: opp?.score || 0,
        outcome,
        eloBefore: res.oldElo,
        eloDelta: res.delta,
        oppEloDelta: oppDeltaEst,
        roundsCount: rs.totalRounds || 7,
        forfeit: Boolean(rs.forfeitWinnerId),
        isHost: onlineRoom.isHost,
        hostHasAccount: Boolean(rs.players.find((p) => p.isHost)?.accountId),
      });
      triggerCloudSync(true);
      updateRankPill();
    } else {
      const avgOppElo = opps.reduce((s, o) => s + (o.elo || 1000), 0) / Math.max(1, opps.length);
      const res = recordVersusOutcome({ outcome, opponentElo: avgOppElo });
      const sign = res.delta >= 0 ? '+' : '';
      dom.vsEloDeltaBadge.textContent = t('practiceRatingChange', {
        elo: res.newElo.toLocaleString(),
        delta: `${sign}${res.delta}`,
      });
      dom.vsEloDeltaBadge.classList.remove('hidden');
      triggerCloudSync();
      updateRankPill();
    }
  }

  dom.vsFinishedEyebrow.textContent = isRanked
    ? `RANKED 1v1 · ${rs.code}${rs.forfeitWinnerId ? ' · WO' : ` · ${rs.totalRounds} ${t('roundsTag')}`}`
    : `${rs.code} · ${rs.totalRounds} ${t('roundsTag')}`;

  if (me && ((rs.forfeitWinnerId && rs.forfeitWinnerId === me.id) || (ranked[0]?.id === me.id && !isTie))) {
    dom.vsFinishedTitle.textContent = t('vsYouWonMatch');
    launchConfetti(true);
  } else if (isTie && me && me.score === topScore) {
    dom.vsFinishedTitle.textContent = t('vsDrawMatch');
  } else {
    dom.vsFinishedTitle.textContent = t('vsYouLostMatch');
  }

  dom.vsFinishedSubtitle.textContent =
    rs.forfeitWinnerId && me && rs.forfeitWinnerId === me.id
      ? t('rankedForfeitWin')
      : `${ranked[0]?.avatar || ''} ${ranked[0]?.name || ''} · ${topScore.toLocaleString()} ${t('pts')}`;

  renderPodiumColumns(dom.vsPodiumStage, ranked);
  renderFinalStandingsList(dom.vsFinalStandings, ranked);
  renderMatchHistoryRecap(dom.vsMatchHistoryList, rs.roundHistory);

  dom.vsRematchBtn.dataset.rematchType = 'online';
  dom.vsRematchBtn.classList.toggle('hidden', !onlineRoom.isHost || Boolean(rs.forfeitWinnerId));
  dom.vsRematchBtn.textContent = t('vsRematchBtn');
}

// ============================================================================
// AI RIVAL 1v1 REAL-TIME SPARRING DUEL (Same Versus Arena HUD & Practice Rating)
// ============================================================================

async function startAiDuel() {
  audioEngine.stop();
  audioEngine.playSfx('tick');
  const rounds = Number(dom.aiRoundsSelect.value || 5);
  const region = dom.aiRegionSelect.value || 'all';
  dom.startAiDuelBtn.disabled = true;
  try {
    if (!String(region).startsWith('kmode:')) {
      await infinitePool.ensureForFilters({ region }, rounds * 2);
    }
  } finally {
    dom.startAiDuelBtn.disabled = false;
  }
  state.aiTracks = pickRandomTrackList(rounds, { region });
  state.aiRoundIdx = 0;
  state.aiMeScore = 0;
  state.aiOppScore = 0;
  state.aiHistory = [];
  state.mode = 'ai_vs';

  dom.modeTabs.forEach((tab) => {
    const active = tab.dataset.mode === 'versus';
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-current', active ? 'page' : 'false');
  });
  dom.filterSection.classList.add('hidden');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');
  showView('play');

  beginAiRound(0);
}

function beginAiRound(idx) {
  aiRival.stop();
  clearTimeout(state.aiTimerHandle);

  const track = state.aiTracks[idx];
  if (!track) {
    finishAiMatch();
    return;
  }

  state.aiRoundIdx = idx;
  state.aiMeStatus = 'playing';
  state.aiMeRoundPts = 0;
  state.aiMeSolvedStage = null;
  state.aiMeElapsedMs = null;
  state.aiOppStatus = 'playing';
  state.aiOppStage = 0;
  state.aiOppRoundPts = 0;
  state.aiOppSolvedStage = null;
  state.aiOppElapsedMs = null;
  state.aiSuddenTriggered = false;

  dom.vsDuelBar.classList.remove('hidden');
  dom.vsRosterWrap.classList.add('hidden');
  renderAiDuelBar();

  beginRound(track, { autoPlay: false, resetAttempts: true });

  // Crisp 3-2-1 Countdown
  let count = 3;
  dom.vsOverlay.classList.remove('hidden');
  dom.vsOverlayTag.textContent = `${t('roundLabel').toUpperCase()} ${idx + 1} / ${state.aiTracks.length}`;
  dom.vsOverlaySub.textContent = t('vsGetReady');

  const tickCount = () => {
    if (state.mode !== 'ai_vs') return;
    if (count > 0) {
      dom.vsOverlayBig.textContent = String(count);
      dom.vsOverlayBig.style.animation = 'none';
      void dom.vsOverlayBig.offsetWidth;
      dom.vsOverlayBig.style.animation = '';
      audioEngine.playSfx('countdown');
      count -= 1;
      state.aiTimerHandle = setTimeout(tickCount, 650);
    } else {
      dom.vsOverlay.classList.add('hidden');
      audioEngine.playSfx('go');
      const roundSec = 30;
      state.aiRoundDurationMs = roundSec * 1000;
      state.aiRoundStartedAt = Date.now();
      state.aiRoundEndsAt = state.aiRoundStartedAt + state.aiRoundDurationMs;
      playCurrentClue({ forcePlay: true });

      state.aiTimerHandle = setTimeout(() => endAiRound(), state.aiRoundDurationMs + 60);

      aiRival.scheduleRound({
        rivalKey: state.aiSelectedKey,
        track,
        roundDurationSec: roundSec,
        onStage: (st) => {
          state.aiOppStage = st;
          renderAiDuelBar();
        },
        onTyping: (flag) => {
          if (state.aiOppStatus === 'playing' || state.aiOppStatus === 'typing') {
            state.aiOppStatus = flag ? 'typing' : 'playing';
            renderAiDuelBar();
          }
        },
        onSolved: ({ stageIndex, elapsedMs, points }) => {
          state.aiOppStatus = 'solved';
          state.aiOppStage = stageIndex;
          state.aiOppSolvedStage = stageIndex;
          state.aiOppElapsedMs = elapsedMs;
          state.aiOppRoundPts = points;
          state.aiOppScore += points;
          renderAiDuelBar();

          if (state.aiMeStatus !== 'playing') {
            endAiRound();
          } else if (!state.aiSuddenTriggered && state.aiRoundEndsAt - Date.now() > 8500) {
            state.aiSuddenTriggered = true;
            state.aiRoundEndsAt = Date.now() + 8000;
            audioEngine.playSfx('alert');
            clearTimeout(state.aiTimerHandle);
            state.aiTimerHandle = setTimeout(() => endAiRound(), 8060);
          }
        },
        onFailed: () => {
          state.aiOppStatus = 'failed';
          renderAiDuelBar();
          if (state.aiMeStatus !== 'playing') endAiRound();
        },
        onReaction: (msg) => spawnFloatingReaction(msg),
      });
    }
  };
  tickCount();
}

function renderAiDuelBar() {
  const me = getPlayerProfile();
  const opp = AI_RIVALS[state.aiSelectedKey] || AI_RIVALS.pro;

  dom.duelMeAvatar.textContent = me.avatar;
  dom.duelMeName.textContent = me.name;
  dom.duelMeScore.textContent = state.aiMeScore.toLocaleString();
  const ms = formatPlayerLiveStatus({
    status: state.aiMeStatus,
    stageIndex: state.stageIndex,
    solvedStage: state.aiMeSolvedStage,
  });
  dom.duelMeStatus.textContent = ms.text;
  dom.duelMeStatus.className = `duel-status ${ms.cls}`;

  dom.duelOppAvatar.textContent = opp.avatar;
  dom.duelOppName.textContent = opp.name;
  dom.duelOppScore.textContent = state.aiOppScore.toLocaleString();
  const os = formatPlayerLiveStatus({
    status: state.aiOppStatus,
    stageIndex: state.aiOppStage,
    solvedStage: state.aiOppSolvedStage,
  });
  dom.duelOppStatus.textContent = os.text;
  dom.duelOppStatus.className = `duel-status ${os.cls}`;

  const total = state.aiMeScore + state.aiOppScore;
  const ratio = total > 0 ? Math.max(0.1, Math.min(0.9, state.aiMeScore / total)) : 0.5;
  dom.duelTugFill.style.transform = `scaleX(${ratio.toFixed(3)})`;
}

function handleAiPlayerFinished(won) {
  const elapsedMs = Math.max(100, Date.now() - state.aiRoundStartedAt);
  const totalMs = Math.max(1000, state.aiRoundDurationMs || 30000);

  if (won) {
    const base = STAGES[state.stageIndex]?.basePoints || 200;
    const mult = DIFF_MULTIPLIERS[state.track.difficulty || 'medium'] || 1;
    const speedBonus = Math.round(Math.max(0, 1 - elapsedMs / totalMs) * 350);
    const firstBonus = state.aiOppStatus !== 'solved' ? 150 : 0;
    const pts = Math.round(base * mult) + speedBonus + firstBonus;
    state.aiMeStatus = 'solved';
    state.aiMeSolvedStage = state.stageIndex;
    state.aiMeElapsedMs = elapsedMs;
    state.aiMeRoundPts = pts;
    state.aiMeScore += pts;
    popScoreDelta(pts, state.stageIndex === 0);
  } else {
    state.aiMeStatus = 'failed';
  }
  renderAiDuelBar();

  if (state.aiOppStatus === 'solved' || state.aiOppStatus === 'failed') {
    endAiRound();
  } else {
    enterWaitingState(won ? t('vsSolvedWait') : t('vsFailedWait'), !won);
    if (won && !state.aiSuddenTriggered && state.aiRoundEndsAt - Date.now() > 8500) {
      state.aiSuddenTriggered = true;
      state.aiRoundEndsAt = Date.now() + 5500;
      clearTimeout(state.aiTimerHandle);
      state.aiTimerHandle = setTimeout(() => endAiRound(), 5550);
    }
  }
}

function endAiRound() {
  if (state.roundStatus === 'won' || state.roundStatus === 'lost') return;
  aiRival.stop();
  clearTimeout(state.aiTimerHandle);

  const me = getPlayerProfile();
  const opp = AI_RIVALS[state.aiSelectedKey] || AI_RIVALS.pro;
  const track = state.track;
  const meWon = state.aiMeStatus === 'solved';
  if (state.aiOppStatus !== 'solved') state.aiOppStatus = 'failed';
  renderAiDuelBar();

  recordRoundStat({
    won: meWon,
    stageIndex: meWon ? state.aiMeSolvedStage : null,
    difficulty: track.difficulty,
    genre: track.genre,
  });

  state.aiHistory.push({ title: track.title, artist: track.artist, artwork: track.artwork });

  const winnerRow =
    meWon && (state.aiOppStatus !== 'solved' || state.aiMeElapsedMs <= state.aiOppElapsedMs)
      ? { name: me.name, stage: state.aiMeSolvedStage, ms: state.aiMeElapsedMs }
      : state.aiOppStatus === 'solved'
      ? { name: opp.name, stage: state.aiOppSolvedStage, ms: state.aiOppElapsedMs }
      : null;

  const banner = winnerRow
    ? `<div class="vs-round-winner-banner">${escapeHtml(
        t('vsRoundWinner', { name: winnerRow.name, stage: getStageLabel(winnerRow.stage), time: (winnerRow.ms / 1000).toFixed(1) })
      )}</div>`
    : `<div class="vs-round-winner-banner">${escapeHtml(t('vsNobodySolved'))}</div>`;

  const rows = [
    { avatar: me.avatar, name: me.name, score: state.aiMeScore, pts: state.aiMeRoundPts, solved: meWon, st: state.aiMeSolvedStage },
    { avatar: opp.avatar, name: opp.name, score: state.aiOppScore, pts: state.aiOppRoundPts, solved: state.aiOppStatus === 'solved', st: state.aiOppSolvedStage },
  ]
    .map(
      (p) => `<div class="vs-round-row">
      <div class="vs-round-row-left"><span>${escapeHtml(p.avatar)}</span><strong>${escapeHtml(p.name)}</strong><span class="lp-sub">(${p.score.toLocaleString()})</span></div>
      <span class="vs-round-row-right ${p.solved ? 'solved' : 'failed'}">${p.solved ? `${getStageLabel(p.st)} · +${p.pts}` : '✕ 0'}</span>
    </div>`
    )
    .join('');

  const isLast = state.aiRoundIdx >= state.aiTracks.length - 1;
  renderRevealShell({
    won: meWon,
    stageIndex: meWon ? state.aiMeSolvedStage : 4,
    roundScore: state.aiMeRoundPts,
    track,
    vsStandingsHtml: banner + rows,
    nextCtaText: isLast ? t('partyFinish') : `${t('nextSong')} (${state.aiRoundIdx + 2}/${state.aiTracks.length})`,
  });
}

function advanceAiMatch() {
  if (state.aiRoundIdx < state.aiTracks.length - 1) {
    beginAiRound(state.aiRoundIdx + 1);
  } else {
    finishAiMatch();
  }
}

function finishAiMatch() {
  aiRival.stop();
  clearTimeout(state.aiTimerHandle);
  const me = getPlayerProfile();
  const opp = AI_RIVALS[state.aiSelectedKey] || AI_RIVALS.pro;

  const outcome =
    state.aiMeScore > state.aiOppScore ? 'win' : state.aiMeScore < state.aiOppScore ? 'loss' : 'draw';
  const eloRes = recordVersusOutcome({ outcome, opponentElo: opp.elo });
  triggerCloudSync();
  updateRankPill();

  const ranked = [
    { name: me.name, avatar: me.avatar, score: state.aiMeScore, color: '#26cf84' },
    { name: opp.name, avatar: opp.avatar, score: state.aiOppScore, color: opp.color },
  ].sort((a, b) => b.score - a.score);

  state.mode = 'versus';
  dom.vsSubTabsWrap.classList.add('hidden');
  dom.rankedArenaBox.classList.add('hidden');
  dom.onlineLandingBox.classList.add('hidden');
  dom.onlineLobbyBox.classList.add('hidden');
  dom.aiRivalBox.classList.add('hidden');
  dom.localPartyBox.classList.add('hidden');
  dom.vsPromotionBanner.classList.add('hidden');
  dom.vsFinishedBox.classList.remove('hidden');

  dom.vsFinishedEyebrow.textContent = `1v1 VS ${opp.name.toUpperCase()}`;
  const sign = eloRes.delta >= 0 ? '+' : '';
  dom.vsEloDeltaBadge.textContent = t('practiceRatingChange', {
    elo: eloRes.newElo.toLocaleString(),
    delta: `${sign}${eloRes.delta}`,
  });
  dom.vsEloDeltaBadge.classList.remove('hidden');

  dom.vsFinishedTitle.textContent =
    outcome === 'win' ? t('vsYouWonMatch') : outcome === 'draw' ? t('vsDrawMatch') : t('vsYouLostMatch');
  dom.vsFinishedSubtitle.textContent = `${me.avatar} ${state.aiMeScore.toLocaleString()} — ${state.aiOppScore.toLocaleString()} ${opp.avatar}`;

  renderPodiumColumns(dom.vsPodiumStage, ranked);
  renderFinalStandingsList(dom.vsFinalStandings, ranked);
  renderMatchHistoryRecap(dom.vsMatchHistoryList, state.aiHistory);

  dom.vsRematchBtn.classList.remove('hidden');
  dom.vsRematchBtn.textContent = t('aiStartBtn');
  dom.vsRematchBtn.dataset.rematchType = 'ai';
  showView('versus');
  if (outcome === 'win') launchConfetti(true);
}

// Shared Podium & Recap Helpers
function renderPodiumColumns(container, ranked) {
  container.innerHTML = '';
  const order = ranked.length >= 3 ? [ranked[1], ranked[0], ranked[2]] : [ranked[1], ranked[0]];
  const classes = ranked.length >= 3 ? ['p2', 'p1', 'p3'] : ['p2', 'p1'];
  const nums = ranked.length >= 3 ? ['2', '1', '3'] : ['2', '1'];
  order.forEach((p, i) => {
    if (!p) return;
    const col = document.createElement('div');
    col.className = 'podium-col';
    col.innerHTML = `
      <div class="podium-name">${escapeHtml(p.avatar || '')} ${escapeHtml(p.name)}</div>
      <div class="podium-pts">${p.score.toLocaleString()} ${t('pts')}</div>
      <div class="podium-block ${classes[i]}">${nums[i]}</div>
    `;
    container.appendChild(col);
  });
}

function renderFinalStandingsList(container, ranked) {
  container.innerHTML = '';
  ranked.forEach((p, idx) => {
    const li = document.createElement('li');
    li.className = 'lb-row';
    li.innerHTML = `
      <div class="lb-left">
        <span class="lb-rank">#${idx + 1}</span>
        <span>${escapeHtml(p.avatar || '')}</span>
        <strong>${escapeHtml(p.name)}</strong>
      </div>
      <span class="lb-score">${p.score.toLocaleString()} ${t('pts')}</span>
    `;
    container.appendChild(li);
  });
}

function renderMatchHistoryRecap(container, list) {
  container.innerHTML = '';
  (list || []).forEach((h, i) => {
    const div = document.createElement('div');
    div.className = 'breakdown-item';
    div.innerHTML = `
      <div class="breakdown-left">
        <img class="breakdown-thumb" src="${escapeHtml(h.artwork)}" alt="">
        <div class="breakdown-song">
          <strong>#${i + 1} · ${escapeHtml(h.title)}</strong>
          <span>${escapeHtml(h.artist)}</span>
        </div>
      </div>
    `;
    container.appendChild(div);
  });
}

// ============================================================================
// ACCOUNT, CROSS-DEVICE CLOUD SYNC & OFFICIAL PVP RANKED ARENA CONTROLLER
// ============================================================================

function buildSyncPayload() {
  return {
    avatar: accountService.user?.avatar || profile.avatar || '🎧',
    stats: loadStats(),
    settings: { ...settings },
    kmodePlaylists: kmodeLibrary.getAll(),
  };
}

function triggerCloudSync(immediate = false) {
  if (state.isHydratingAccount || !accountService.isLoggedIn()) return;
  if (immediate) {
    accountService.syncNow(buildSyncPayload()).catch(() => {});
  } else {
    accountService.scheduleSync(() => buildSyncPayload(), 1100);
  }
}

async function applyRestoredAccountState(restored) {
  if (!restored) return;
  state.isHydratingAccount = true;
  try {
    hydrateLocalFromCloud({
      stats: restored.stats,
      settings: restored.settings,
      profile: restored.user,
    });
    Object.assign(settings, loadSettings());
    Object.assign(profile, loadProfile());

    if (Array.isArray(restored.kmodePlaylists) && restored.kmodePlaylists.length) {
      await kmodeLibrary.mergeFromCloud(restored.kmodePlaylists);
    }
    applySettingsToDom();
    renderProfilePicker();
    updateRankPill();
    updateAccountHeaderUI();
    syncKModeRegionOptions();
    if (!dom.versusView.classList.contains('hidden') && state.vsSubTab === 'ranked') {
      renderRankedArena();
    }
  } finally {
    state.isHydratingAccount = false;
  }
}

const GUEST_USER_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;

function updateAccountHeaderUI() {
  if (!dom.accountHeaderBtn) return;
  const user = accountService.user;
  const isCloud = accountService.mode === 'cloud';
  dom.accountHeaderBtn.classList.toggle('logged-in', Boolean(user));
  dom.accHeaderDot.classList.toggle('hidden', !user);
  dom.accHeaderDot.classList.toggle('cloud', isCloud);
  if (user) {
    dom.accHeaderAvatar.textContent = user.avatar || '🎧';
  } else {
    dom.accHeaderAvatar.innerHTML = GUEST_USER_SVG;
  }
  dom.accHeaderLabel.textContent = user ? `@${user.username}` : t('accLoginBtn');
}

function mapAuthError(err) {
  const code = String(err?.message || '');
  if (code === 'ERR_USER_LEN') return t('accErrUserLen');
  if (code === 'ERR_USER_CHARS') return t('accErrUserChars');
  if (code === 'ERR_PASS_LEN') return t('accErrPassLen');
  if (code === 'ERR_USER_TAKEN') return t('accErrUserTaken');
  if (code === 'ERR_BAD_CREDS') return t('accErrBadCreds');
  if (code === 'ERR_CONFIRM_EMAIL_ON') return t('accErrConfirmEmail');
  return code || t('accErrBadCreds');
}

function openAccountModal(defaultTab = null) {
  if (defaultTab) state.accAuthTab = defaultTab;
  renderAccountModal();
  openModal('accountModal');
  if (!accountService.isLoggedIn()) {
    setTimeout(() => dom.accUsernameInput?.focus(), 60);
  }
}

function renderAccountAvatarPickers() {
  if (dom.accAvatarPicker) {
    dom.accAvatarPicker.innerHTML = '';
    AVATAR_OPTIONS.forEach((em) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `avatar-opt ${state.accRegisterAvatar === em ? 'active' : ''}`;
      btn.textContent = em;
      btn.addEventListener('click', () => {
        state.accRegisterAvatar = em;
        audioEngine.playSfx('tick');
        renderAccountAvatarPickers();
      });
      dom.accAvatarPicker.appendChild(btn);
    });
  }

  if (dom.accProfAvatarPicker && accountService.isLoggedIn()) {
    const activeAv = accountService.user.avatar || profile.avatar || '🎧';
    dom.accProfAvatarPicker.innerHTML = '';
    AVATAR_OPTIONS.forEach((em) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `avatar-opt ${activeAv === em ? 'active' : ''}`;
      btn.textContent = em;
      btn.addEventListener('click', () => {
        accountService.user.avatar = em;
        profile.avatar = em;
        saveProfile(profile);
        audioEngine.playSfx('tick');
        dom.accProfAvatar.textContent = em;
        updateAccountHeaderUI();
        renderProfilePicker();
        renderAccountAvatarPickers();
        triggerCloudSync(true);
      });
      dom.accProfAvatarPicker.appendChild(btn);
    });
  }
}

function renderAccountModal() {
  if (!dom.accountModal) return;
  const isCloud = accountService.mode === 'cloud';
  const loggedIn = accountService.isLoggedIn();

  dom.accCloudModeBadge.textContent = isCloud ? t('accCloudBadgeOn') : t('accCloudBadgeLocal');
  dom.accCloudModeBadge.classList.toggle('is-cloud', isCloud);
  dom.accModeSubtitle.textContent = isCloud ? t('accSubCloud') : t('accSubLocal');

  dom.accAuthView.classList.toggle('hidden', loggedIn);
  dom.accProfileView.classList.toggle('hidden', !loggedIn);

  if (!loggedIn) {
    syncSegGroup(dom.accAuthTabs, 'authtab', state.accAuthTab);
    const isReg = state.accAuthTab === 'register';
    dom.accRegisterAvatarRow.classList.toggle('hidden', !isReg);
    dom.accPasswordInput.autocomplete = isReg ? 'new-password' : 'current-password';
    dom.accAuthSubmitBtn.textContent = isReg ? t('accSubmitRegister') : t('accSubmitLogin');
    dom.accAuthStatus.textContent = '';
    dom.accAuthStatus.classList.remove('error');
  } else {
    const user = accountService.user;
    const stats = loadStats();
    const badge = getRankBadge(stats.rankedElo || 1000);
    dom.accProfAvatar.textContent = user.avatar || '🎧';
    dom.accProfUsername.textContent = `@${user.username}`;
    dom.accProfRankLine.textContent = `${badge.icon} ${badge.label} · ${(stats.rankedElo || 1000).toLocaleString()} ELO`;
  }

  renderAccountAvatarPickers();

  const cfg = getActiveSupabaseConfig();
  dom.accCloudDetails?.classList.toggle('hidden', cfg.source === 'file');
  dom.accCloudUrlInput.value = cfg.url || '';
  dom.accCloudKeyInput.value = cfg.anonKey || '';
  dom.accCloudDisconnectBtn.classList.toggle('hidden', !isCloud || cfg.source === 'file');
  dom.accCloudStatus.textContent = '';
  dom.accCloudStatus.classList.remove('error');
}

async function handleAccountAuthSubmit() {
  const username = dom.accUsernameInput.value.trim();
  const password = dom.accPasswordInput.value;
  dom.accAuthSubmitBtn.disabled = true;
  dom.accAuthStatus.classList.remove('error');
  dom.accAuthStatus.textContent = '';

  try {
    if (state.accAuthTab === 'register') {
      const res = await accountService.signUp({
        username,
        password,
        avatar: state.accRegisterAvatar || '🎧',
        stats: loadStats(),
        settings: { ...settings },
        kmodePlaylists: kmodeLibrary.getAll(),
      });
      profile.name = res.user.username;
      profile.avatar = res.user.avatar;
      saveProfile(profile);
      showToast(t('accCreatedToast', { user: res.user.username }), 'success');
    } else {
      const restored = await accountService.signIn({ username, password });
      await applyRestoredAccountState(restored);
      showToast(t('accWelcomeBack', { user: restored.user.username }), 'success');
    }

    dom.accPasswordInput.value = '';
    updateAccountHeaderUI();
    renderProfilePicker();
    updateRankPill();
    if (!dom.versusView.classList.contains('hidden') && state.vsSubTab === 'ranked') {
      renderRankedArena();
    }
    closeModal('accountModal');
  } catch (err) {
    dom.accAuthStatus.classList.add('error');
    dom.accAuthStatus.textContent = mapAuthError(err);
  } finally {
    dom.accAuthSubmitBtn.disabled = false;
  }
}

async function handleCloudConfigSubmit() {
  const url = dom.accCloudUrlInput.value.trim();
  const key = dom.accCloudKeyInput.value.trim();
  if (!url || !key) {
    dom.accCloudStatus.classList.add('error');
    dom.accCloudStatus.textContent = t('errCloudFields');
    return;
  }

  dom.accCloudSaveBtn.disabled = true;
  dom.accCloudStatus.classList.remove('error');
  dom.accCloudStatus.textContent = '...';
  try {
    const res = await accountService.configureSupabase(url, key);
    if (res.restored) {
      await applyRestoredAccountState(res.restored);
    }
    showToast(t('accCloudConnectedToast'), 'success');
    updateAccountHeaderUI();
    renderAccountModal();
    if (!dom.versusView.classList.contains('hidden') && state.vsSubTab === 'ranked') {
      renderRankedArena();
    }
  } catch (err) {
    dom.accCloudStatus.classList.add('error');
    dom.accCloudStatus.textContent = translateError(err, 'errCloudConnect');
  } finally {
    dom.accCloudSaveBtn.disabled = false;
  }
}

function setRankedQueueUI(active) {
  dom.rankedQueueRadar?.classList.toggle('hidden', !active);
  dom.rankedPlayGrid?.classList.toggle('hidden', active);
}

function renderRankedArena() {
  if (!dom.rankedArenaBox) return;
  const loggedIn = accountService.isLoggedIn();
  dom.rankedLoginStrip.classList.toggle('hidden', loggedIn);

  const stats = loadStats();
  const elo = stats.rankedElo || 1000;
  const badge = getRankBadge(elo);

  dom.rankedHeroCard?.setAttribute('data-tier', badge.tier);
  dom.rankedTierEmblem.innerHTML = getRankEmblemSvg(badge.tier);
  dom.rankedTierEmblem.style.borderColor = `${badge.color}66`;
  dom.rankedTierName.textContent = badge.label;
  dom.rankedEloNum.textContent = `${elo.toLocaleString()} ELO`;
  const progRatio = Math.max(0, Math.min(1, (badge.progressPct || 0) / 100));
  dom.rankedProgressFill.style.transform = `scaleX(${progRatio.toFixed(3)})`;
  dom.rankedNextText.textContent =
    badge.nextTierLabel === 'MAX'
      ? t('rankedMaxRank')
      : t('rankedNextDiv', { elo: badge.eloToNext, next: badge.nextTierLabel });

  const played = stats.placementPlayed || 0;
  if (played < 5) {
    dom.rankedMetaChip.textContent = t('rankedPlacementBadge', { done: played });
  } else if ((stats.rankedStreak || 0) >= 2) {
    dom.rankedMetaChip.textContent = t('rankedStreakBadge', { n: stats.rankedStreak });
  } else {
    dom.rankedMetaChip.textContent = `${badge.icon} ${badge.label}`;
  }

  const totalMatches = (stats.rankedWins || 0) + (stats.rankedLosses || 0) + (stats.rankedDraws || 0);
  const wr = totalMatches ? Math.round(((stats.rankedWins || 0) / totalMatches) * 100) : 0;
  dom.rankedPeakVal.textContent = (stats.rankedPeakElo || elo).toLocaleString();
  dom.rankedWinRateVal.textContent = `${wr}%`;
  dom.rankedRecordVal.textContent = `${stats.rankedWins || 0}W-${stats.rankedLosses || 0}L${
    stats.rankedDraws ? `-${stats.rankedDraws}D` : ''
  }`;

  setRankedQueueUI(rankedMatchmaker.isSearching());
  dom.rankedQueueNotice.textContent = '';
  dom.rankedQueueNotice.classList.remove('error');
  dom.rankedConnectStatus.textContent = '';
  dom.rankedConnectStatus.classList.remove('error');

  syncSegGroup(dom.rankedBoardTabs, 'rboard', state.rankedBoardTab);
  dom.rankedLeaderboardList.classList.toggle('hidden', state.rankedBoardTab !== 'leaderboard');
  dom.rankedHistoryList.classList.toggle('hidden', state.rankedBoardTab !== 'history');

  if (state.rankedBoardTab === 'leaderboard') {
    renderRankedLeaderboard();
  } else {
    renderRankedHistory();
  }
}

async function renderRankedLeaderboard() {
  if (!dom.rankedLeaderboardList) return;
  const { rows } = await accountService.fetchGlobalLeaderboard(50);
  dom.rankedLeaderboardList.innerHTML = '';

  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'lb-empty';
    li.textContent = t('rankedLbEmpty');
    dom.rankedLeaderboardList.appendChild(li);
    return;
  }

  rows.forEach((r, idx) => {
    const li = document.createElement('li');
    const isMe = Boolean(accountService.user && r.id === accountService.user.id);
    const badge = getRankBadge(r.ranked_elo || 1000);
    const rankDisplay = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`;
    li.className = `lb-row ranked-lb-row ${isMe ? 'me' : ''}`;
    li.innerHTML = `
      <div class="lb-left">
        <span class="lb-rank">${rankDisplay}</span>
        <span>${escapeHtml(r.avatar || '🎧')}</span>
        <strong>@${escapeHtml(r.username)}</strong>
        <span class="ranked-lb-tier" style="color:${badge.color}">${badge.icon} ${escapeHtml(badge.label)}</span>
      </div>
      <div class="lb-left">
        <span class="ranked-lb-wl">${r.ranked_wins || 0}W-${r.ranked_losses || 0}L</span>
        <span class="lb-score">${Number(r.ranked_elo || 1000).toLocaleString()} ELO</span>
      </div>
    `;
    dom.rankedLeaderboardList.appendChild(li);
  });
}

async function renderRankedHistory() {
  if (!dom.rankedHistoryList) return;
  const items = await accountService.fetchRecentMatches(15);
  dom.rankedHistoryList.innerHTML = '';

  if (!items.length) {
    const div = document.createElement('div');
    div.className = 'lb-empty';
    div.textContent = t('rankedHistoryEmpty');
    dom.rankedHistoryList.appendChild(div);
    return;
  }

  items.forEach((m) => {
    const div = document.createElement('div');
    div.className = 'breakdown-item';
    const outcomeCls = m.outcome === 'win' ? 'win' : m.outcome === 'loss' ? 'loss' : 'draw';
    const outcomeLabel = m.outcome === 'win' ? t('winShort') : m.outcome === 'loss' ? t('lossShort') : t('drawShort');
    const sign = m.eloDelta >= 0 ? '+' : '';
    const tag = `${outcomeLabel}${m.forfeit ? ' WO' : ''} ${sign}${m.eloDelta}`;
    div.innerHTML = `
      <div class="breakdown-left">
        <span class="lp-avatar">${escapeHtml(m.oppAvatar || '⚡')}</span>
        <div class="breakdown-song">
          <strong>vs ${escapeHtml(m.oppName || t('opponentFallback'))}</strong>
          <span>${m.myScore.toLocaleString()} — ${m.oppScore.toLocaleString()} ${t('pts')} · ${escapeHtml(m.roomCode || 'RANKED')}</span>
        </div>
      </div>
      <span class="ranked-hist-badge ${outcomeCls}">${escapeHtml(tag)}</span>
    `;
    dom.rankedHistoryList.appendChild(div);
  });
}

async function launchOfficialRankedMatch(rs) {
  if (!onlineRoom.isHost || !rs) return;
  const cfg = rs.config;
  dom.startOnlineMatchBtn.disabled = true;
  try {
    if (!String(cfg.region).startsWith('kmode:')) {
      await infinitePool.ensureForFilters({ region: cfg.region, difficulty: 'all' }, cfg.rounds * 2);
    }
    const tracks = pickRandomTrackList(cfg.rounds, { region: cfg.region, difficulty: 'all' });
    onlineRoom.startMatch(tracks);
  } finally {
    state.rankedAutoStarting = false;
    dom.startOnlineMatchBtn.disabled = false;
  }
}

async function startRankedQueue() {
  audioEngine.playSfx('tick');
  if (accountService.mode !== 'cloud' || !accountService.client) {
    dom.rankedQueueNotice.classList.remove('error');
    dom.rankedQueueNotice.textContent = t('rankedNeedCloudQueue');
    showToast(t('rankedNeedCloudQueue'), 'warn');
    return;
  }

  const me = getPlayerProfile();
  const stats = loadStats();
  const region = dom.rankedRegionSelect?.value || 'all';
  dom.rankedQueueNotice.textContent = '';
  dom.rankedQueueNotice.classList.remove('error');

  rankedMatchmaker.onUpdate = ({ queueCount, elapsedSec, eloRange }) => {
    dom.rankedQueueSub.textContent = t('rankedSearchingSub', {
      count: queueCount,
      range: eloRange,
      sec: elapsedSec,
    });
  };

  rankedMatchmaker.onMatched = async ({ role, roomCode, opponent }) => {
    setRankedQueueUI(false);
    showToast(t('rankedMatchFound', { name: opponent.name, elo: opponent.elo }), 'success');
    if (role === 'guest') {
      await joinDirectRankedRoom(roomCode);
    }
  };

  rankedMatchmaker.onError = (err) => {
    setRankedQueueUI(false);
    dom.rankedQueueNotice.classList.add('error');
    dom.rankedQueueNotice.textContent = translateError(err, 'errQueueConnect');
  };

  setRankedQueueUI(true);
  dom.rankedQueueSub.textContent = t('rankedSearchingSub', { count: 1, range: '±180', sec: 0 });

  try {
    await rankedMatchmaker.start({
      region,
      userId: me.accountId || `guest_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      username: me.name,
      avatar: me.avatar,
      elo: stats.rankedElo || 1000,
      createHostRoom: async (reg) => {
        const rs = await onlineRoom.createRoom({
          profile: me,
          elo: stats.rankedElo || 1000,
          accountId: me.accountId,
          config: {
            ranked: true,
            autoStartOnPair: true,
            format: 'duel',
            ruleset: 'race',
            rounds: 7,
            roundSeconds: 25,
            region: reg,
            difficulty: 'all',
            easySearch: settings.easySearch,
          },
        });
        return rs.code;
      },
    });
  } catch (err) {
    setRankedQueueUI(false);
    dom.rankedQueueNotice.classList.add('error');
    dom.rankedQueueNotice.textContent = translateError(err, 'errQueueConnect');
  }
}

function formatRoomError(err) {
  return translateError(err, 'vsJoinErr');
}

async function createDirectRankedRoom() {
  audioEngine.playSfx('tick');
  rankedMatchmaker.cancel();
  setRankedQueueUI(false);
  dom.rankedCreateDirectBtn.disabled = true;
  dom.rankedConnectStatus.classList.remove('error');
  dom.rankedConnectStatus.textContent = t('vsCreating');

  try {
    const me = getPlayerProfile();
    const stats = loadStats();
    const region = dom.rankedRegionSelect?.value || 'all';
    await onlineRoom.createRoom({
      profile: me,
      elo: stats.rankedElo || 1000,
      accountId: me.accountId,
      config: {
        ranked: true,
        autoStartOnPair: false,
        format: 'duel',
        ruleset: 'race',
        rounds: 7,
        roundSeconds: 25,
        region,
        difficulty: 'all',
        easySearch: settings.easySearch,
      },
    });
    dom.rankedConnectStatus.textContent = '';
  } catch (err) {
    dom.rankedConnectStatus.classList.add('error');
    dom.rankedConnectStatus.textContent = formatRoomError(err);
  } finally {
    dom.rankedCreateDirectBtn.disabled = false;
  }
}

async function joinDirectRankedRoom(rawCode) {
  const clean = sanitizeRoomCode(rawCode);
  if (clean.length < 4) {
    dom.rankedConnectStatus.classList.add('error');
    dom.rankedConnectStatus.textContent = t('vsJoinErr');
    return;
  }
  audioEngine.playSfx('tick');
  rankedMatchmaker.cancel();
  setRankedQueueUI(false);
  dom.rankedJoinBtn.disabled = true;
  dom.rankedConnectStatus.classList.remove('error');
  dom.rankedConnectStatus.textContent = t('vsJoining');

  try {
    const me = getPlayerProfile();
    const stats = loadStats();
    await onlineRoom.joinRoom({
      code: clean,
      profile: me,
      elo: stats.rankedElo || 1000,
      accountId: me.accountId,
    });
    dom.rankedConnectStatus.textContent = '';
    dom.rankedJoinInput.value = '';
  } catch (err) {
    dom.rankedConnectStatus.classList.add('error');
    dom.rankedConnectStatus.textContent = formatRoomError(err);
  } finally {
    dom.rankedJoinBtn.disabled = false;
  }
}

// ============================================================================
// Versus Hub Rendering & Navigation
// ============================================================================

function renderVersusHub() {
  if (onlineRoom.isActive() && onlineRoom.state?.phase === 'lobby') {
    renderOnlineLobby(onlineRoom.state);
    return;
  }

  if (state.vsSubTab !== 'ranked' && rankedMatchmaker.isSearching()) {
    rankedMatchmaker.cancel();
  }

  dom.vsSubTabsWrap.classList.remove('hidden');
  dom.onlineLobbyBox.classList.add('hidden');
  dom.vsFinishedBox.classList.add('hidden');
  dom.onlineConnectStatus.textContent = '';
  dom.onlineConnectStatus.classList.remove('error');

  syncSegGroup(dom.vsSubTabs, 'vstab', state.vsSubTab);
  dom.vsProfileStrip.classList.toggle(
    'hidden',
    state.vsSubTab === 'local' || (state.vsSubTab === 'ranked' && accountService.isLoggedIn())
  );
  dom.rankedArenaBox.classList.toggle('hidden', state.vsSubTab !== 'ranked');
  dom.onlineLandingBox.classList.toggle('hidden', state.vsSubTab !== 'online');
  dom.aiRivalBox.classList.toggle('hidden', state.vsSubTab !== 'ai');
  dom.localPartyBox.classList.toggle('hidden', state.vsSubTab !== 'local');

  renderProfilePicker();
  if (state.vsSubTab === 'ranked') renderRankedArena();
  if (state.vsSubTab === 'local') renderPartySetup();
  requestAnimationFrame(() => vsTabGlider?.measure());
}

let activeViewName = 'play';

function showView(viewName, dir = 0) {
  const views = {
    play: dom.playView,
    daily: dom.dailyIntroView,
    archive: dom.archiveView,
    survival: dom.survivalView,
    kmode: dom.kmodeView,
    versus: dom.versusView,
  };
  const changed = activeViewName !== viewName;
  activeViewName = viewName;

  if (dom.kmodeActiveBar) {
    dom.kmodeActiveBar.classList.toggle('hidden', !(viewName === 'play' && state.mode === 'kmode'));
  }

  Object.entries(views).forEach(([key, el]) => {
    const show = key === viewName;
    el.classList.toggle('hidden', !show);
    if (show && changed) {
      el.style.setProperty('--view-dir', String(dir));
      el.classList.remove('view-entering');
      void el.offsetWidth;
      el.classList.add('view-entering');
      el.addEventListener('animationend', () => el.classList.remove('view-entering'), { once: true });
    }
  });

  requestAnimationFrame(() => {
    navGlider?.measure();
    if (viewName === 'play') waveformRenderer?.resize();
    if (viewName === 'versus') vsTabGlider?.measure();
    if (viewName === 'kmode') kmodeStyleGlider?.measure();
  });
}

function switchMode(newMode, { forceReset = false } = {}) {
  const expectedView = newMode === 'unlimited' ? 'play' : newMode;
  if (!forceReset && state.mode === newMode && activeViewName === expectedView) {
    return;
  }

  // Snapshot active Free Play round before leaving so returning feels seamless!
  if (state.mode === 'unlimited' && newMode !== 'unlimited' && !state.challenge && state.track && state.roundStatus === 'playing') {
    state.savedUnlimitedRound = {
      track: state.track,
      stageIndex: state.stageIndex,
      attempts: state.attempts.map((a) => ({ ...a })),
    };
  }

  audioEngine.stop();
  aiRival.stop();
  clearTimeout(state.aiTimerHandle);
  clearTimeout(state.audioErrorSkipTimer);
  clearTimeout(state.sfxDelayTimer);
  clearTimeout(state.searchTimer);
  clearTimeout(state.rankedAutoStartTimer);
  state.rankedAutoStartTimer = null;
  if (state.searchAbort) {
    state.searchAbort.abort();
    state.searchAbort = null;
  }
  hideSuggestions();

  if (newMode !== 'versus' && rankedMatchmaker.isSearching()) {
    rankedMatchmaker.cancel();
  }
  audioEngine.playSfx('tick');

  // If leaving an active online match to another tab, leave cleanly
  if (newMode !== 'versus' && state.mode === 'online_vs') {
    onlineRoom.leave();
  }

  const nextIdx = MODE_TAB_ORDER.indexOf(newMode);
  const dir = nextIdx >= 0 ? Math.sign(nextIdx - state.prevTabIdx) : 0;
  if (nextIdx >= 0) state.prevTabIdx = nextIdx;

  state.mode = newMode;
  dom.modeTabs.forEach((tab) => {
    const isActive = tab.dataset.mode === newMode;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-current', isActive ? 'page' : 'false');
    if (isActive && typeof tab.scrollIntoView === 'function') {
      tab.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  });
  navGlider?.measure();
  dom.filterSection.classList.toggle('hidden', newMode !== 'unlimited');
  dom.customArtistBanner.classList.toggle('hidden', newMode !== 'unlimited' || !state.customArtist);
  dom.kmodeActiveBar?.classList.add('hidden');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');
  dom.vsDuelBar.classList.add('hidden');
  dom.vsRosterWrap.classList.add('hidden');
  dom.vsOverlay.classList.add('hidden');
  dom.vsReactionBar.classList.add('hidden');
  dom.hudLeaveVsBtn.classList.add('hidden');

  if (newMode === 'unlimited') {
    showView('play', dir);
    if (state.challenge) {
      dom.challengeBanner.classList.remove('hidden');
      dom.filterSection.classList.add('hidden');
    } else if (state.savedUnlimitedRound?.track && !forceReset) {
      const snap = state.savedUnlimitedRound;
      state.savedUnlimitedRound = null;
      updatePoolCountUI();
      state.attempts = snap.attempts;
      beginRound(snap.track, { autoPlay: false, resetAttempts: false, restoreStageIndex: snap.stageIndex });
      updateHud(true);
    } else {
      startUnlimitedRound(false);
      updateHud(true);
    }
  } else if (newMode === 'daily') {
    clearChallengeMode(false);
    state.isArchiveRun = false;
    state.dailyDateKey = getUtcDateKey();
    renderDailyLobby();
    showView('daily', dir);
  } else if (newMode === 'archive') {
    clearChallengeMode(false);
    renderArchiveGrid();
    showView('archive', dir);
  } else if (newMode === 'survival') {
    clearChallengeMode(false);
    renderSurvivalScreen(false);
    showView('survival', dir);
  } else if (newMode === 'kmode') {
    clearChallengeMode(false);
    renderKModeHub(false);
    showView('kmode', dir);
  } else if (newMode === 'versus') {
    clearChallengeMode(false);
    renderVersusHub();
    showView('versus', dir);
  }
}

function updateHud(instantScore = false, popStreak = false) {
  const diff = state.track?.difficulty || 'medium';
  dom.hudTierDot.className = `tier-dot ${diff}`;
  dom.hudTierText.textContent = getDiffLabel(diff);

  dom.hudDailyDots.classList.add('hidden');
  dom.hudLives.classList.add('hidden');
  dom.hudPartyPlayer.classList.add('hidden');

  if (state.mode === 'unlimited') {
    dom.hudModePill.textContent = state.challenge
      ? t('modeChallenge')
      : state.customArtist
      ? t('modeArtist')
      : t('navUnlimited').toUpperCase();
    dom.hudPrimaryLabel.textContent = t('streakLabel');
    dom.hudPrimaryVal.textContent = `${state.unlimitedStreak}`;
    updateStreakTierVisual(state.unlimitedStreak, popStreak);
    animateScoreValue(state.unlimitedScore, instantScore);
  } else if (state.mode === 'kmode') {
    dom.hudModePill.textContent = 'KMODE';
    if (state.kmodeStyle === 'survival') {
      dom.hudLives.classList.remove('hidden');
      dom.hudLives.innerHTML = '';
      for (let i = 0; i < 3; i++) {
        const heart = document.createElement('span');
        heart.className = `life-heart ${i >= state.kmodeLives ? 'lost' : ''}`;
        heart.textContent = '❤️';
        dom.hudLives.appendChild(heart);
      }
      dom.hudPrimaryLabel.textContent = t('comboLabel');
      dom.hudPrimaryVal.textContent = `${state.kmodeStreak}×`;
      updateStreakTierVisual(state.kmodeStreak, popStreak);
    } else if (state.kmodeStyle === 'fullrun') {
      dom.hudPrimaryLabel.textContent = t('roundLabel');
      dom.hudPrimaryVal.textContent = `${Math.min(state.kmodeIndex + 1, state.kmodeQueue.length)}/${state.kmodeQueue.length}`;
      updateStreakTierVisual(0, false);
    } else {
      dom.hudPrimaryLabel.textContent = t('streakLabel');
      dom.hudPrimaryVal.textContent = `${state.kmodeStreak}`;
      updateStreakTierVisual(state.kmodeStreak, popStreak);
    }
    animateScoreValue(state.kmodeScore, instantScore);
    updateKModeActiveBar();
  } else if (state.mode === 'daily' || state.mode === 'archive') {
    dom.hudModePill.textContent =
      state.mode === 'daily' ? t('modeDaily', { idx: state.dailyRoundIdx + 1 }) : state.dailyDateKey;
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
    updateStreakTierVisual(0, false);
    animateScoreValue(total, instantScore);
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
    updateStreakTierVisual(state.survivalStreak, popStreak);
    animateScoreValue(state.survivalScore, instantScore);
  } else if (state.mode === 'party') {
    const player = state.partyPlayers[state.partyTurnIndex % state.partyPlayers.length];
    const roundNum = Math.floor(state.partyTurnIndex / state.partyPlayers.length) + 1;
    dom.hudModePill.textContent = `R${roundNum}/${state.partyRoundsPerPlayer}`;
    dom.hudPartyPlayer.classList.remove('hidden');
    dom.hudPartyPlayer.innerHTML = `<span class="party-color-dot" style="background:${player.color}"></span><span>${escapeHtml(player.name)}</span>`;
    dom.hudPrimaryLabel.textContent = t('roundLabel');
    dom.hudPrimaryVal.textContent = `${state.partyTurnIndex + 1}/${state.partyTotalTurns}`;
    updateStreakTierVisual(0, false);
    animateScoreValue(player.score, instantScore);
  } else if (state.mode === 'online_vs' && onlineRoom.state) {
    const rs = onlineRoom.state;
    const me = onlineRoom.getMe();
    dom.hudModePill.textContent = rs.config?.ranked ? `RANKED · ${rs.code}` : `ROOM ${rs.code}`;
    dom.hudPrimaryLabel.textContent = t('roundLabel');
    dom.hudPrimaryVal.textContent = `${rs.roundIndex + 1}/${rs.totalRounds}`;
    updateStreakTierVisual(0, false);
    animateScoreValue(me?.score || 0, instantScore);
  } else if (state.mode === 'ai_vs') {
    dom.hudModePill.textContent = settings.lang === 'id' ? 'LATIHAN 1v1' : 'PRACTICE 1v1';
    dom.hudPrimaryLabel.textContent = t('roundLabel');
    dom.hudPrimaryVal.textContent = `${state.aiRoundIdx + 1}/${state.aiTracks.length}`;
    updateStreakTierVisual(0, false);
    animateScoreValue(state.aiMeScore, instantScore);
  }
}

// ============================================================================
// KMODE — PERSONAL PLAYLIST ARENA & MULTI-PLATFORM STUDIO CONTROLLER
// ============================================================================

function syncKModeRegionOptions() {
  const selects = [dom.vsRegionSelect, dom.aiRegionSelect, dom.partyRegionSelect].filter(Boolean);
  const playlists = kmodeLibrary.getAll().filter((p) => p.tracks.length >= 2);

  selects.forEach((sel) => {
    const prevVal = sel.value;
    const existingGroup = sel.querySelector('optgroup[data-kmode-group="1"]');
    if (existingGroup) existingGroup.remove();

    if (playlists.length) {
      const grp = document.createElement('optgroup');
      grp.dataset.kmodeGroup = '1';
      grp.label = t('kmodeOnlineOptgroup');
      playlists.forEach((pl) => {
        const opt = document.createElement('option');
        opt.value = `kmode:${pl.id}`;
        opt.textContent = `${pl.emoji || '🎧'} ${pl.name} (${pl.tracks.length})`;
        grp.appendChild(opt);
      });
      sel.appendChild(grp);
    }

    if ([...sel.options].some((o) => o.value === prevVal)) {
      sel.value = prevVal;
    } else {
      sel.value = 'all';
    }
  });
}

function renderCollageHtml(playlist) {
  const uniqueCovers = [...new Set((playlist.tracks || []).map((tr) => tr.artwork).filter(Boolean))].slice(0, 4);
  if (uniqueCovers.length >= 4) {
    return `<div class="kmode-collage">${uniqueCovers
      .map((src) => `<img src="${escapeHtml(src)}" alt="" loading="lazy">`)
      .join('')}</div>`;
  }
  if (uniqueCovers.length >= 1) {
    return `<div class="kmode-collage single"><img src="${escapeHtml(uniqueCovers[0])}" alt="" loading="lazy"></div>`;
  }
  return `<div class="kmode-collage single">${escapeHtml(playlist.emoji || '🎧')}</div>`;
}

function renderKModeHub(showSummary = false) {
  if (!dom.kmodeHubBox || !dom.kmodeSummaryBox) return;
  dom.kmodeHubBox.classList.toggle('hidden', showSummary);
  dom.kmodeSummaryBox.classList.toggle('hidden', !showSummary);

  syncSegGroup(dom.kmodeStyleSeg, 'kstyle', state.kmodeStyle);
  syncKModeRegionOptions();

  const playlists = kmodeLibrary.getAll();
  dom.kmodeVaultCount.textContent =
    playlists.length === 1
      ? t('playlistCountOne', { n: playlists.length })
      : t('playlistCountMany', { n: playlists.length });

  dom.kmodeEmptyState.classList.toggle('hidden', playlists.length > 0);
  dom.kmodeListSection.classList.toggle('hidden', playlists.length === 0);

  dom.kmodePlaylistGrid.innerHTML = '';
  playlists.forEach((pl) => {
    const card = document.createElement('article');
    card.className = 'kmode-card';
    const bestHtml = pl.bestGrade
      ? `<div class="kmode-best-line mono">${escapeHtml(
          t('kmodeBestBadge', { grade: pl.bestGrade, score: (pl.bestScore || 0).toLocaleString() })
        )}</div>`
      : '';
    card.innerHTML = `
      <div class="kmode-card-top">
        ${renderCollageHtml(pl)}
        <div class="kmode-card-meta">
          <h3 class="kmode-card-title">${escapeHtml(pl.emoji || '🎧')} ${escapeHtml(pl.name)}</h3>
          <div class="kmode-card-sub">
            <span class="mono">${escapeHtml(t('kmodeTrackCount', { count: pl.tracks.length }))}</span>
            <span class="kmode-source-pill">${escapeHtml(pl.sourceTag || 'KMode')}</span>
          </div>
          ${bestHtml}
        </div>
      </div>
      <div class="kmode-card-actions">
        <button type="button" class="btn btn-primary btn-sm" data-kact="play">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>
          <span>${escapeHtml(t('kmodePlayBtn'))}</span>
        </button>
        <button type="button" class="kmode-card-icon-btn" data-kact="edit" title="${escapeHtml(t('kmodeEditBtn'))}" aria-label="${escapeHtml(t('kmodeEditBtn'))}">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <button type="button" class="kmode-card-icon-btn" data-kact="share" title="${escapeHtml(t('kmodeShareBtn'))}" aria-label="${escapeHtml(t('kmodeShareBtn'))}">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
        </button>
        <button type="button" class="kmode-card-icon-btn" data-kact="export" title="${escapeHtml(t('kmodeExportBtn'))}" aria-label="${escapeHtml(t('kmodeExportBtn'))}">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        </button>
        <button type="button" class="kmode-card-icon-btn danger" data-kact="delete" title="${escapeHtml(t('kmodeDeleteBtn'))}" aria-label="${escapeHtml(t('kmodeDeleteBtn'))}">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    `;

    card.querySelector('[data-kact="play"]').addEventListener('click', () => startKModeSession(pl));
    card.querySelector('[data-kact="edit"]').addEventListener('click', () => openKModeStudio(pl));
    card.querySelector('[data-kact="share"]').addEventListener('click', () => shareKModePlaylist(pl));
    card.querySelector('[data-kact="export"]').addEventListener('click', () => downloadKModeJson(pl));
    card.querySelector('[data-kact="delete"]').addEventListener('click', async () => {
      if (window.confirm(t('kmodeDeleteConfirm', { name: pl.name }))) {
        await kmodeLibrary.deletePlaylist(pl.id);
        renderKModeHub(false);
        showToast(t('kmodeDeletedToast'), 'success');
      }
    });

    dom.kmodePlaylistGrid.appendChild(card);
  });

  requestAnimationFrame(() => kmodeStyleGlider?.measure());
}

async function createKModeStarter(kind) {
  if (state.kmodeStarterBusy) return;
  state.kmodeStarterBusy = true;
  try {
    audioEngine.playSfx('tick');
    const pool = infinitePool.getAllTracks();
    let tracks = [];
    let name = '';
    let emoji = '🎧';

    if (kind === 'indo') {
      name = t('kmodeStarterIndo');
      emoji = '🌙';
      tracks = pool.filter((s) => s.region === 'indonesia');
    } else if (kind === 'global') {
      name = t('kmodeStarterGlobal');
      emoji = '🔥';
      tracks = pool.filter((s) => s.region === 'global' && (s.difficulty === 'easy' || s.difficulty === 'medium'));
    } else {
      name = t('kmodeStarterKpopJpop');
      emoji = '⚡';
      tracks = pool.filter((s) => s.region === 'kpop' || s.region === 'jpop');
    }

    const picked = smartShuffleTracks(tracks).slice(0, 20);
    if (picked.length < 2) return;

    const saved = await kmodeLibrary.savePlaylist({
      name,
      emoji,
      sourceTag: 'Starter Pack',
      tracks: picked,
    });
    showToast(t('kmodeSavedToast', { name: saved.name, count: saved.tracks.length }), 'success');
    renderKModeHub(false);
  } finally {
    state.kmodeStarterBusy = false;
  }
}

function updateKModeActiveBar() {
  const pl = state.kmodeActivePlaylist;
  if (!pl || !dom.kmodeActiveBar) return;
  dom.kmodeActiveEmoji.textContent = pl.emoji || '🎧';
  dom.kmodeActiveName.textContent = pl.name;
  if (state.kmodeStyle === 'fullrun') {
    dom.kmodeActiveMeta.textContent = `${Math.min(state.kmodeIndex + 1, state.kmodeQueue.length)} / ${state.kmodeQueue.length}`;
  } else if (state.kmodeStyle === 'survival') {
    dom.kmodeActiveMeta.textContent = `❤️ ${state.kmodeLives} · ${t('kmodeTrackCount', { count: pl.tracks.length })}`;
  } else {
    dom.kmodeActiveMeta.textContent = `∞ · ${t('kmodeTrackCount', { count: pl.tracks.length })}`;
  }
  dom.kmodeRerollBtn.classList.toggle('hidden', state.kmodeStyle !== 'endless');
}

function pickNextKModeShuffleTrack() {
  const tracks = state.kmodeActivePlaylist?.tracks || [];
  if (!tracks.length) return null;

  let choice = null;
  if (
    state.kmodeNextPreloadedTrack &&
    state.kmodeNextPreloadedTrack.id !== state.track?.id &&
    tracks.some((s) => s.id === state.kmodeNextPreloadedTrack.id)
  ) {
    choice = state.kmodeNextPreloadedTrack;
    state.kmodeNextPreloadedTrack = null;
  } else {
    const unplayedCount = tracks.filter((s) => !state.kmodeRecentIds.includes(s.id)).length;
    if (unplayedCount === 0) {
      state.kmodeRecentIds = state.track ? [state.track.id] : [];
    }
    choice = pickSmartRandomFromPool(tracks, state.kmodeRecentIds, state.kmodeRecentArtists, state.track?.id);
  }

  if (choice) {
    state.kmodeRecentIds.push(choice.id);
    if (state.kmodeRecentIds.length > Math.max(1, tracks.length - 1)) state.kmodeRecentIds.shift();
    const ak = getArtistKey(choice);
    if (ak) {
      state.kmodeRecentArtists.push(ak);
      if (state.kmodeRecentArtists.length > 6) state.kmodeRecentArtists.shift();
    }
  }
  return choice;
}

function startKModeSession(playlist) {
  if (!playlist || (playlist.tracks || []).length < 2) {
    showToast(t('kmodeNeedSongs'), 'warn');
    if (playlist) openKModeStudio(playlist);
    return;
  }
  audioEngine.stop();
  audioEngine.playSfx('tick');

  state.mode = 'kmode';
  state.kmodeActivePlaylist = playlist;
  state.kmodeQueue = smartShuffleTracks(playlist.tracks);
  state.kmodeIndex = 0;
  state.kmodeRecentIds = [];
  state.kmodeRecentArtists = [];
  state.kmodeNextPreloadedTrack = null;
  state.kmodeScore = 0;
  state.kmodeStreak = 0;
  state.kmodeLives = 3;
  state.kmodeHistory = [];

  dom.modeTabs.forEach((tab) => {
    const active = tab.dataset.mode === 'kmode';
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-current', active ? 'page' : 'false');
  });
  dom.filterSection.classList.add('hidden');
  dom.customArtistBanner.classList.add('hidden');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');
  dom.vsDuelBar.classList.add('hidden');
  dom.vsRosterWrap.classList.add('hidden');
  dom.vsOverlay.classList.add('hidden');
  dom.vsReactionBar.classList.add('hidden');
  dom.hudLeaveVsBtn.classList.add('hidden');

  showView('play');
  updateKModeActiveBar();

  const firstTrack = state.kmodeStyle === 'fullrun' ? state.kmodeQueue[0] : pickNextKModeShuffleTrack();
  beginRound(firstTrack, { autoPlay: false });
  updateHud(true);
}

function advanceKModeTrack() {
  if (!state.kmodeActivePlaylist) {
    switchMode('kmode');
    return;
  }

  if (state.kmodeStyle === 'fullrun') {
    if (state.kmodeIndex < state.kmodeQueue.length - 1) {
      state.kmodeIndex += 1;
      updateKModeActiveBar();
      beginRound(state.kmodeQueue[state.kmodeIndex], { autoPlay: false });
    } else {
      finishKModeRun();
    }
  } else if (state.kmodeStyle === 'survival') {
    if (state.kmodeLives <= 0) {
      finishKModeRun();
    } else {
      updateKModeActiveBar();
      beginRound(pickNextKModeShuffleTrack(), { autoPlay: false });
    }
  } else {
    updateKModeActiveBar();
    beginRound(pickNextKModeShuffleTrack(), { autoPlay: false });
  }
}

async function finishKModeRun() {
  audioEngine.stop();
  const pl = state.kmodeActivePlaylist;
  const total = state.kmodeHistory.length;
  const wonCount = state.kmodeHistory.filter((h) => h.won).length;
  const instantCount = state.kmodeHistory.filter((h) => h.won && h.stageIndex === 0).length;
  const accuracyPct = total ? Math.round((wonCount / total) * 100) : 0;
  const instantRate = total ? Math.round((instantCount / total) * 100) : 0;
  const grade = computeKModeGrade(accuracyPct, instantRate);

  if (pl) {
    await kmodeLibrary.recordRunStats(pl.id, {
      score: state.kmodeScore,
      accuracyPct,
      grade,
    });
  }

  dom.kmodeGradeBadge.textContent = grade;
  dom.kmodeGradeBadge.classList.toggle('grade-gold', grade === 'S+' || grade === 'S');
  dom.kmodeSummaryTitle.textContent = `${pl?.emoji || '🎧'} ${pl?.name || 'KMode'}`;
  dom.kmodeSummarySub.textContent = `${wonCount} / ${total} ${settings.lang === 'id' ? 'lagu berhasil ditebak' : 'tracks nailed'} · ${
    state.kmodeStyle === 'survival' ? t('kmodeStyleSurvival') : t('kmodeStyleFullrun')
  }`;
  dom.kmodeSumScore.textContent = state.kmodeScore.toLocaleString();
  dom.kmodeSumAccuracy.textContent = `${accuracyPct}%`;
  dom.kmodeSumInstinct.textContent = `${instantCount}`;

  dom.kmodeSummaryHistory.innerHTML = '';
  state.kmodeHistory.forEach((h, i) => {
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
    dom.kmodeSummaryHistory.appendChild(div);
  });

  renderKModeHub(true);
  showView('kmode');
  if (accuracyPct >= 70) launchConfetti(grade === 'S+' || grade === 'S');
}

async function shareKModePlaylist(playlist) {
  const link = encodeKModeShareLink(playlist);
  if (!link) {
    showToast(t('kmodeNeedSongs'), 'warn');
    return;
  }
  await copyText(link);
  showToast(t('kmodeSharedCopied'), 'success');
}

function downloadKModeJson(playlist) {
  const json = exportPlaylistToJson(playlist);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(playlist.name || 'kmode-playlist').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.kmode.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// KMODE PLAYLIST STUDIO MODAL (SEARCH + LINK IMPORT + TEXT/FILE IMPORT)
// ============================================================================

function openKModeStudio(playlistToEdit = null) {
  const d = state.kmodeDraft;
  if (d.importAbort) {
    d.importAbort.abort();
    d.importAbort = null;
  }
  d.id = playlistToEdit?.id || null;
  d.name = playlistToEdit?.name || '';
  d.emoji = playlistToEdit?.emoji || '🎧';
  d.emojiTouched = Boolean(playlistToEdit?.emoji);
  d.sourceTag = playlistToEdit?.sourceTag || 'KMode';
  d.tracks = playlistToEdit ? dedupeTracks(playlistToEdit.tracks) : [];
  d.activeTab = 'search';
  d.lastSearchQuery = '';

  dom.kmodeNameInput.value = d.name;
  dom.kmodeSearchInput.value = '';
  dom.kmodeLinkInput.value = '';
  dom.kmodePasteArea.value = '';
  dom.kmodeAddArtistTopBtn.classList.add('hidden');
  dom.kmodeLinkGuideCard.classList.add('hidden');
  dom.kmodeImportProgress.classList.add('hidden');
  dom.kmodeSearchResults.innerHTML = `<div class="kmode-search-empty">${escapeHtml(t('kmodeSearchHint'))}</div>`;

  renderKModeEmojiPicker();
  setKModeStudioTab('search');
  renderKModeDraftList();
  openModal('kmodeEditorModal');
  requestAnimationFrame(() => {
    kmodeTabGlider?.measure(true);
    dom.kmodeNameInput.focus();
  });
}

function renderKModeEmojiPicker() {
  dom.kmodeEmojiPicker.innerHTML = '';
  KMODE_EMOJIS.forEach((em) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `kmode-emoji-opt ${state.kmodeDraft.emoji === em ? 'active' : ''}`;
    btn.textContent = em;
    btn.addEventListener('click', () => {
      state.kmodeDraft.emoji = em;
      state.kmodeDraft.emojiTouched = true;
      audioEngine.playSfx('tick');
      renderKModeEmojiPicker();
    });
    dom.kmodeEmojiPicker.appendChild(btn);
  });
}

function setKModeStudioTab(tabKey) {
  state.kmodeDraft.activeTab = tabKey;
  syncSegGroup(dom.kmodeStudioTabs, 'ktab', tabKey);
  dom.kmodeTabSearch.classList.toggle('hidden', tabKey !== 'search');
  dom.kmodeTabLink.classList.toggle('hidden', tabKey !== 'link');
  dom.kmodeTabText.classList.toggle('hidden', tabKey !== 'text');
  requestAnimationFrame(() => kmodeTabGlider?.measure());
}

function isTrackInDraft(track) {
  const sig = makeTrackSignature(track);
  return state.kmodeDraft.tracks.some((t) => String(t.id) === String(track.id) || makeTrackSignature(t) === sig);
}

function toggleTrackInDraft(track) {
  const sig = makeTrackSignature(track);
  const existsIdx = state.kmodeDraft.tracks.findIndex(
    (t) => String(t.id) === String(track.id) || makeTrackSignature(t) === sig
  );
  if (existsIdx >= 0) {
    state.kmodeDraft.tracks.splice(existsIdx, 1);
  } else {
    state.kmodeDraft.tracks.unshift(track);
    state.kmodeDraft.tracks = dedupeTracks(state.kmodeDraft.tracks);
  }
  audioEngine.playSfx('tick');
  renderKModeDraftList();
}

function appendTracksToDraft(newTracks = [], sourceTag = null) {
  const before = state.kmodeDraft.tracks.length;
  state.kmodeDraft.tracks = dedupeTracks([...state.kmodeDraft.tracks, ...newTracks]);
  const added = state.kmodeDraft.tracks.length - before;
  if (sourceTag && added > 0) state.kmodeDraft.sourceTag = sourceTag;
  renderKModeDraftList();
  return added;
}

function renderKModeDraftList() {
  const list = state.kmodeDraft.tracks;
  const countTxt = t('kmodeTrackCount', { count: list.length });
  dom.kmodeDraftCount.textContent = countTxt;
  dom.kmodeDraftInlineCount.textContent = String(list.length);
  dom.kmodeClearTracksBtn.classList.toggle('hidden', list.length === 0);

  dom.kmodeDraftList.innerHTML = '';
  if (!list.length) {
    dom.kmodeDraftList.innerHTML = `<div class="kmode-search-empty">${escapeHtml(t('kmodeNeedSongs'))}</div>`;
    return;
  }

  list.forEach((tr, idx) => {
    const row = document.createElement('div');
    row.className = 'kmode-track-row';
    row.innerHTML = `
      <div class="kmode-track-left">
        <img class="kmode-track-thumb" src="${escapeHtml(tr.artwork)}" alt="" loading="lazy">
        <div class="kmode-track-info">
          <strong>${escapeHtml(tr.title)}</strong>
          <span>${escapeHtml(tr.artist)}${tr.year ? ` · ${tr.year}` : ''}</span>
        </div>
      </div>
      <button type="button" class="icon-btn" data-rm="${idx}" aria-label="Remove">&times;</button>
    `;
    row.querySelector('[data-rm]').addEventListener('click', () => {
      state.kmodeDraft.tracks.splice(idx, 1);
      audioEngine.playSfx('tick');
      renderKModeDraftList();
    });
    dom.kmodeDraftList.appendChild(row);
  });
}

function renderKModeSearchResults(results = []) {
  dom.kmodeSearchResults.innerHTML = '';
  if (!results.length) {
    dom.kmodeSearchResults.innerHTML = `<div class="kmode-search-empty">${escapeHtml(t('noMatches'))}</div>`;
    return;
  }

  results.forEach((tr) => {
    const added = isTrackInDraft(tr);
    const row = document.createElement('div');
    row.className = 'kmode-track-row';
    row.innerHTML = `
      <div class="kmode-track-left">
        <img class="kmode-track-thumb" src="${escapeHtml(tr.artwork)}" alt="" loading="lazy">
        <div class="kmode-track-info">
          <strong>${escapeHtml(tr.title)}</strong>
          <span>${escapeHtml(tr.artist)}${tr.year ? ` · ${tr.year}` : ''}</span>
        </div>
      </div>
      <button type="button" class="btn ${added ? 'btn-secondary' : 'btn-primary'} btn-sm">${escapeHtml(
        added ? t('kmodeAdded') : t('kmodeAdd')
      )}</button>
    `;
    const btn = row.querySelector('button');
    btn.addEventListener('click', () => {
      toggleTrackInDraft(tr);
      const nowAdded = isTrackInDraft(tr);
      btn.className = `btn ${nowAdded ? 'btn-secondary' : 'btn-primary'} btn-sm`;
      btn.textContent = nowAdded ? t('kmodeAdded') : t('kmodeAdd');
    });
    dom.kmodeSearchResults.appendChild(row);
  });
}

function handleKModeStudioSearchInput() {
  const q = dom.kmodeSearchInput.value.trim();
  state.kmodeDraft.lastSearchQuery = q;

  clearTimeout(state.kmodeDraft.searchTimer);
  if (state.kmodeDraft.searchAbort) {
    state.kmodeDraft.searchAbort.abort();
    state.kmodeDraft.searchAbort = null;
  }

  if (q.length < 2) {
    dom.kmodeAddArtistTopBtn.classList.add('hidden');
    dom.kmodeSearchResults.innerHTML = `<div class="kmode-search-empty">${escapeHtml(t('kmodeSearchHint'))}</div>`;
    return;
  }

  dom.kmodeAddArtistTopBtn.textContent = t('kmodeAddArtistTop', { query: q.slice(0, 18) });
  dom.kmodeAddArtistTopBtn.classList.remove('hidden');

  // Instant 0ms local matches first
  const local = searchLocalCatalog(q);
  if (local.length) renderKModeSearchResults(local);
  else dom.kmodeSearchResults.innerHTML = `<div class="kmode-search-empty">${escapeHtml(t('searchingLive'))}</div>`;

  state.kmodeDraft.searchTimer = setTimeout(async () => {
    const controller = new AbortController();
    state.kmodeDraft.searchAbort = controller;
    const live = await searchLiveSongs(q, {
      country: settings.lang === 'id' ? 'ID' : 'US',
      limit: 18,
      signal: controller.signal,
    });
    if (controller.signal.aborted || dom.kmodeSearchInput.value.trim() !== q) return;
    const merged = dedupeTracks([...live, ...local]).slice(0, 20);
    renderKModeSearchResults(merged);
  }, 220);
}

function setKModeProgressUI(visible, { done = 0, total = 0, matched = 0 } = {}) {
  dom.kmodeImportProgress.classList.toggle('hidden', !visible);
  if (!visible) return;
  const ratio = total > 0 ? Math.min(1, Math.max(0.06, done / total)) : 0.12;
  dom.kmodeProgressFill.style.transform = `scaleX(${ratio.toFixed(3)})`;
  dom.kmodeProgressText.textContent = t('kmodeMatchingProgress', { done, total, matched });
}

function renderKModePlatformGuide(info) {
  dom.kmodeLinkGuideCard.classList.remove('hidden');
  if (info.platform === 'spotify_playlist') {
    if (info.playlistName && !dom.kmodeNameInput.value.trim()) {
      dom.kmodeNameInput.value = info.playlistName;
      state.kmodeDraft.name = info.playlistName;
    }
    dom.kmodeLinkGuideCard.innerHTML = `
      <div class="kmode-guide-head">
        ${info.thumbnail ? `<img class="kmode-guide-thumb" src="${escapeHtml(info.thumbnail)}" alt="">` : ''}
        <div>
          <strong>${escapeHtml(t('kmodeSpotifyGuideTitle', { name: info.playlistName || 'Spotify' }))}</strong>
          <div class="kmode-micro-hint">${escapeHtml(t('kmodeSpotifyGuideDesc'))}</div>
        </div>
      </div>
      <ul>
        <li>${escapeHtml(t('kmodeSpotifyStep1'))}</li>
        <li>${escapeHtml(t('kmodeSpotifyStep2'))}</li>
      </ul>
      <div>
        <button type="button" class="btn btn-primary btn-sm" id="kmodeGuideJumpBtn">${escapeHtml(t('kmodeGoTextTab'))}</button>
      </div>
    `;
  } else if (info.platform === 'youtube_playlist') {
    dom.kmodeLinkGuideCard.innerHTML = `
      <strong>${escapeHtml(t('kmodeYtGuideTitle'))}</strong>
      <div class="kmode-micro-hint">${escapeHtml(t('kmodeYtGuideDesc'))}</div>
      <div>
        <button type="button" class="btn btn-primary btn-sm" id="kmodeGuideJumpBtn">${escapeHtml(t('kmodeGoTextTab'))}</button>
      </div>
    `;
  } else {
    dom.kmodeLinkGuideCard.innerHTML = `
      <strong>${escapeHtml(t('kmodeAppleGuideTitle'))}</strong>
      <div class="kmode-micro-hint">${escapeHtml(t('kmodeAppleGuideDesc'))}</div>
      <div>
        <button type="button" class="btn btn-primary btn-sm" id="kmodeGuideJumpBtn">${escapeHtml(t('kmodeGoTextTab'))}</button>
      </div>
    `;
  }

  dom.kmodeLinkGuideCard.querySelector('#kmodeGuideJumpBtn')?.addEventListener('click', () => {
    setKModeStudioTab('text');
    dom.kmodePasteArea.focus();
  });
}

async function runKModeLinkImport() {
  const url = dom.kmodeLinkInput.value.trim();
  if (!url) return;

  dom.kmodeLinkGuideCard.classList.add('hidden');
  if (state.kmodeDraft.importAbort) state.kmodeDraft.importAbort.abort();
  const controller = new AbortController();
  state.kmodeDraft.importAbort = controller;

  dom.kmodeLinkSubmitBtn.disabled = true;
  setKModeProgressUI(true, { done: 0, total: 1, matched: 0 });

  try {
    const res = await importFromSmartUrl(url, {
      country: settings.lang === 'id' ? 'ID' : 'US',
      signal: controller.signal,
      onProgress: (p) => {
        if (state.kmodeDraft.importAbort === controller) setKModeProgressUI(true, p);
      },
    });
    if (controller.signal.aborted) return;

    if (res.type === 'guide') {
      renderKModePlatformGuide(res);
      return;
    }

    if (res.type === 'tracks' && res.tracks.length) {
      if (res.suggestedName && !dom.kmodeNameInput.value.trim()) {
        dom.kmodeNameInput.value = res.suggestedName;
        state.kmodeDraft.name = res.suggestedName;
      }
      if (res.suggestedEmoji && !state.kmodeDraft.emojiTouched) {
        state.kmodeDraft.emoji = res.suggestedEmoji;
        renderKModeEmojiPicker();
      }
      const added = appendTracksToDraft(res.tracks, res.sourceTag);
      dom.kmodeLinkInput.value = '';
      if (added > 0) showToast(t('kmodeImportSuccess', { count: added }), 'success');
      else showToast(t('alreadyInPlaylist'), 'default');
    } else if (res.type === 'error' && res.reason === 'unsupported_url') {
      showToast(t('kmodeUnsupportedUrl'), 'warn');
    } else {
      showToast(t('kmodeImportNone'), 'warn');
    }
  } catch (err) {
    if (err?.name !== 'AbortError' && !controller.signal.aborted) {
      showToast(translateError(err, 'kmodeImportNone'), 'warn');
    }
  } finally {
    if (state.kmodeDraft.importAbort === controller) {
      dom.kmodeLinkSubmitBtn.disabled = false;
      setKModeProgressUI(false);
      state.kmodeDraft.importAbort = null;
    }
  }
}

async function runKModeEntriesImport(entries, sourceTag = null) {
  const tag = sourceTag || t('kmodeCustomList');
  if (!entries.length) {
    showToast(t('kmodeImportNone'), 'warn');
    return;
  }
  if (state.kmodeDraft.importAbort) state.kmodeDraft.importAbort.abort();
  const controller = new AbortController();
  state.kmodeDraft.importAbort = controller;

  dom.kmodeImportTextBtn.disabled = true;
  setKModeProgressUI(true, { done: 0, total: entries.length, matched: 0 });

  try {
    const res = await resolveEntriesToTracks(entries, {
      country: settings.lang === 'id' ? 'ID' : 'US',
      signal: controller.signal,
      onProgress: (p) => {
        if (state.kmodeDraft.importAbort === controller) setKModeProgressUI(true, p);
      },
    });
    if (controller.signal.aborted) return;
    if (res.tracks.length) {
      const added = appendTracksToDraft(res.tracks, tag);
      if (added > 0) showToast(t('kmodeImportSuccess', { count: added }), 'success');
      else showToast(t('alreadyInPlaylist'), 'default');
    } else {
      showToast(t('kmodeImportNone'), 'warn');
    }
  } finally {
    if (state.kmodeDraft.importAbort === controller) {
      dom.kmodeImportTextBtn.disabled = false;
      setKModeProgressUI(false);
      state.kmodeDraft.importAbort = null;
    }
  }
}

async function handleKModeFileUpload(file) {
  if (!file) return;
  const text = await file.text();
  const lower = file.name.toLowerCase();
  const cleanFileName = file.name
    .replace(/\.(kmode\.)?(csv|txt|m3u8?|tsv|json)$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();

  // Parse JSON first so embedded playlist metadata takes priority over filename
  if (lower.endsWith('.json')) {
    const parsed = parsePlaylistJson(text);
    if (parsed) {
      if (!dom.kmodeNameInput.value.trim()) {
        const chosenName = (parsed.name || cleanFileName || '').slice(0, 48);
        if (chosenName) {
          dom.kmodeNameInput.value = chosenName;
          state.kmodeDraft.name = chosenName;
        }
      }
      if (parsed.emoji && !state.kmodeDraft.emojiTouched) {
        state.kmodeDraft.emoji = parsed.emoji;
        renderKModeEmojiPicker();
      }
      const added = appendTracksToDraft(parsed.tracks, 'KMode JSON');
      if (added > 0) showToast(t('kmodeImportSuccess', { count: added }), 'success');
      else showToast(t('alreadyInPlaylist'), 'default');
      return;
    }
  }

  // Suggest playlist name from filename if name input is blank
  if (!dom.kmodeNameInput.value.trim() && cleanFileName) {
    dom.kmodeNameInput.value = cleanFileName.slice(0, 48);
    state.kmodeDraft.name = dom.kmodeNameInput.value;
  }

  let entries = [];
  let sourceTag = 'File Import';
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    entries = parseCsvTracks(text);
    sourceTag = t('kmodeCsvImport');
  } else if (lower.endsWith('.m3u') || lower.endsWith('.m3u8')) {
    entries = parseM3uTracks(text);
    sourceTag = 'M3U Import';
  } else {
    entries = parsePlainTextLines(text);
    sourceTag = 'TXT Import';
  }

  await runKModeEntriesImport(entries, sourceTag);
}

async function saveKModeDraft(andPlay = false) {
  const tracks = dedupeTracks(state.kmodeDraft.tracks);
  if (andPlay && tracks.length < 2) {
    showToast(t('kmodeNeedSongs'), 'warn');
    return;
  }
  if (!tracks.length) {
    showToast(t('kmodeNeedSongs'), 'warn');
    return;
  }

  const name = dom.kmodeNameInput.value.trim() || t('kmodeMixNum', { n: kmodeLibrary.getAll().length + 1 });
  const saved = await kmodeLibrary.savePlaylist({
    id: state.kmodeDraft.id,
    name,
    emoji: state.kmodeDraft.emoji,
    sourceTag: state.kmodeDraft.sourceTag,
    tracks,
  });

  closeModal('kmodeEditorModal');
  renderKModeHub(false);
  showToast(t('kmodeSavedToast', { name: saved.name, count: saved.tracks.length }), 'success');

  if (andPlay) {
    startKModeSession(saved);
  }
}

// ============================================================================
// Unlimited, Daily 5, Archive, Survival & Local Party Helpers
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
  if (
    state.nextPreloadedTrack &&
    state.nextPreloadedTrack.id !== state.track?.id &&
    pool.some((s) => s.id === state.nextPreloadedTrack.id)
  ) {
    nextTrack = state.nextPreloadedTrack;
    state.nextPreloadedTrack = null;
    recordUnlimitedTrackHistory(nextTrack, pool.length);
  } else {
    state.nextPreloadedTrack = null;
    nextTrack = pickNextUnlimitedTrack();
  }
  beginRound(nextTrack, { autoPlay });
}

function resetAllFilters() {
  state.filters = { difficulty: 'all', region: 'all', genre: 'all', era: 'all', artist: 'all' };
  state.activeMix = null;
  state.customArtist = null;
  state.savedUnlimitedRound = null;
  dom.customArtistBanner.classList.add('hidden');
  dom.diffPills.forEach((p) => p.classList.toggle('active', p.dataset.diff === 'all'));
  dom.quickMixRow.querySelectorAll('.mix-chip').forEach((c) => c.classList.remove('active'));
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
    const { artistName, tracks } = await buildCustomArtistPool(q, settings.lang === 'id' ? 'ID' : 'US');
    if (!tracks.length) {
      dom.customArtistStatus.textContent = t('artistCustomEmpty');
      return;
    }
    state.customArtist = { name: artistName, tracks };
    state.activeMix = null;
    state.recentIds = [];
    state.nextPreloadedTrack = null;
    state.savedUnlimitedRound = null;
    dom.quickMixRow.querySelectorAll('.mix-chip').forEach((c) => c.classList.remove('active'));
    dom.customArtistBannerText.textContent = t('artistCustomActive', { name: `${artistName} (${tracks.length})` });
    dom.customArtistBanner.classList.remove('hidden');
    closeModal('customArtistModal');
    showToast(t('artistCustomFound', { count: tracks.length }), 'success');

    if (state.mode !== 'unlimited') {
      state.mode = 'unlimited';
      state.prevTabIdx = 0;
      dom.modeTabs.forEach((tab) => {
        const isActive = tab.dataset.mode === 'unlimited';
        tab.classList.toggle('active', isActive);
        tab.setAttribute('aria-current', isActive ? 'page' : 'false');
      });
      navGlider?.measure();
      dom.filterSection.classList.remove('hidden');
    }
    showView('play');
    startUnlimitedRound(false);
  } finally {
    dom.customArtistSubmitBtn.disabled = false;
  }
}

function updateDailyNavDot() {
  const rec = loadDailyRecord(getUtcDateKey());
  dom.dailyDot.classList.toggle('done', Boolean(rec?.completed));
}

function renderDailyLobby() {
  const today = getUtcDateKey();
  state.dailyDateKey = today;
  const rec = loadDailyRecord(today);
  const stats = loadStats();

  dom.dailyDateTag.textContent = `UTC · ${today}`;
  dom.dailyCountdown.textContent = getDailyCountdown();
  dom.dailyLobbyStreak.textContent = String(stats.dailyStreak);

  dom.dailyLobbySlots.innerHTML = '';
  DIFFICULTIES.forEach((diff, idx) => {
    const slot = document.createElement('div');
    slot.className = 'daily-slot-card';
    const r = rec?.results?.[idx];
    if (r) slot.classList.add(r.won ? (r.stageIndex === 0 ? 'instant' : 'won') : 'lost');
    slot.innerHTML = `
      <span class="daily-slot-num">#${idx + 1}</span>
      <span class="daily-slot-tier">${escapeHtml(getDiffLabel(diff))}</span>
      <span class="daily-slot-res">${r ? (r.won ? getStageLabel(r.stageIndex) : '×') : '—'}</span>
    `;
    dom.dailyLobbySlots.appendChild(slot);
  });

  dom.dailyLobbyScore.textContent = `${(rec?.totalScore || 0).toLocaleString()} / 6,000`;

  if (rec?.completed) {
    dom.dailyStartActions.classList.add('hidden');
    dom.dailyCompleteBox.classList.remove('hidden');
    dom.dailyNickRow.classList.toggle('hidden', Boolean(rec.savedToBoard));
    if (profile.name && !dom.dailyNickInput.value) dom.dailyNickInput.value = profile.name;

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
    dom.startDailyBtn.textContent = rec?.results?.length || rec?.inProgress ? t('dailyResume') : t('dailyStart');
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

  let savedInProgress = null;
  if (!isArchive) {
    const existing = loadDailyRecord(dateKey);
    if (existing?.completed) {
      renderDailyLobby();
      showView('daily');
      return;
    }
    state.dailyResults = existing?.results ? [...existing.results] : [];
    state.dailyRoundIdx = state.dailyResults.length;
    if (existing?.inProgress && existing.inProgress.roundIdx === state.dailyRoundIdx) {
      savedInProgress = existing.inProgress;
    }
  } else {
    state.dailyResults = [];
    state.dailyRoundIdx = 0;
  }

  dom.filterSection.classList.add('hidden');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');
  showView('play');
  updateHud(true);
  if (savedInProgress) {
    state.attempts = Array.isArray(savedInProgress.attempts) ? [...savedInProgress.attempts] : [];
    beginRound(state.dailyTracks[state.dailyRoundIdx], {
      autoPlay: false,
      resetAttempts: false,
      restoreStageIndex: Number.isInteger(savedInProgress.stageIndex) ? savedInProgress.stageIndex : 0,
    });
  } else {
    beginRound(state.dailyTracks[state.dailyRoundIdx], { autoPlay: false });
  }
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
          <div class="breakdown-song"><strong>#${i + 1} · ${escapeHtml(h.title)}</strong><span>${escapeHtml(h.artist)}</span></div>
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
  state.survivalNextPreloadedTrack = null;
  dom.filterSection.classList.add('hidden');
  dom.emptyPoolCard.classList.add('hidden');
  dom.gameConsole.classList.remove('hidden');
  showView('play');
  updateHud(true);
  const firstTrack = pickSurvivalTrack();
  if (firstTrack) beginRound(firstTrack, { autoPlay: false });
}

function renderPartySetup() {
  dom.partySetupBox.classList.remove('hidden');
  dom.partyGateBox.classList.add('hidden');
  dom.partyPodiumBox.classList.add('hidden');

  dom.partyPlayersInputs.innerHTML = '';
  state.partyPlayers.forEach((p, idx) => {
    const defaultLabel = t('playerN', { n: idx + 1 });
    const row = document.createElement('div');
    row.className = 'party-player-input-row';
    row.innerHTML = `
      <span class="party-color-dot" style="background:${p.color}"></span>
      <input type="text" maxlength="18" value="${escapeHtml(p.name)}" placeholder="${escapeHtml(defaultLabel)}" aria-label="${escapeHtml(defaultLabel)}" data-pidx="${idx}">
      ${state.partyPlayers.length > 2 ? `<button type="button" class="icon-btn" data-remove="${idx}" aria-label="Remove">&times;</button>` : ''}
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
  state.mode = 'party';
  state.partyPlayers.forEach((p, i) => {
    p.name = p.name.trim() || t('playerN', { n: i + 1 });
    p.score = 0;
    p.wins = 0;
  });
  state.partyRegion = dom.partyRegionSelect.value;
  state.partyTurnIndex = 0;
  state.partyTotalTurns = state.partyPlayers.length * state.partyRoundsPerPlayer;
  state.partyUsedIds.clear();
  state.partyNextPreloadedTrack = null;
  renderPartyGate();
}

function renderPartyGate() {
  const player = state.partyPlayers[state.partyTurnIndex % state.partyPlayers.length];
  dom.partySetupBox.classList.add('hidden');
  dom.partyPodiumBox.classList.add('hidden');
  dom.partyGateBox.classList.remove('hidden');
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
  renderPodiumColumns(dom.partyPodiumStage, ranked);
  renderFinalStandingsList(dom.partyFullStandings, ranked);
}

// ============================================================================
// Autocomplete Search (Dual Curated + Live Apple Music + Upward Flip)
// ============================================================================

function scoreSearchMatch(track, nq) {
  const nt = normalizeText(track.title);
  const na = normalizeText(track.artist);
  if (nt === nq) return 120;
  if (nt.startsWith(nq)) return 95;
  if (na.startsWith(nq)) return 75;
  if (nt.includes(nq)) return 65;
  if (na.includes(nq)) return 50;
  const combined = `${nt} ${na}`;
  const tokens = nq.split(' ').filter(Boolean);
  if (tokens.length && tokens.every((w) => combined.includes(w))) return 40;
  return 0;
}

function searchLocalCatalog(query) {
  const nq = normalizeText(query);
  if (!nq) return [];
  const base = infinitePool.getAllTracks();
  const extra =
    state.mode === 'kmode' && state.kmodeActivePlaylist?.tracks?.length
      ? state.kmodeActivePlaylist.tracks
      : state.customArtist
      ? state.customArtist.tracks
      : [];
  const source = extra.length ? [...extra, ...base] : base;
  const scored = [];
  const seen = new Set();
  for (const s of source) {
    const sig = `${normalizeText(s.title)}::${normalizeText(s.artist)}`;
    if (seen.has(sig)) continue;
    const rank = scoreSearchMatch(s, nq);
    if (rank > 0) {
      seen.add(sig);
      scored.push({ track: s, rank });
    }
  }
  scored.sort((a, b) => b.rank - a.rank);
  return scored.slice(0, 8).map((x) => x.track);
}

function positionSuggestionsDropdown() {
  if (!dom.guessInput || !dom.suggestionsList) return;
  const rect = dom.guessInput.getBoundingClientRect();
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const spaceBelow = Math.max(0, vh - rect.bottom - 14);
  const spaceAbove = Math.max(0, rect.top - 14);
  const openUp = spaceBelow < 250 && spaceAbove > spaceBelow;
  dom.suggestionsList.classList.toggle('open-up', openUp);
  const maxH = Math.max(120, Math.min(280, Math.floor(openUp ? spaceAbove : spaceBelow)));
  dom.suggestionsList.style.setProperty('--sug-max-h', `${maxH}px`);
}

function handleSearchInput() {
  const val = dom.guessInput.value;
  const trimmed = val.trim();
  dom.searchInputBox?.classList.toggle('has-value', val.length > 0);
  dom.clearSearchBtn.classList.toggle('hidden', !val.length);
  state.selectedTrack = null;
  dom.submitGuessBtn.disabled = trimmed.length < 2 || state.buzzCooldownEnd > Date.now();

  if (state.mode === 'online_vs' && state.roundStatus === 'playing') {
    onlineRoom.notifyTyping(trimmed.length > 0);
    clearTimeout(state.typingDebounce);
    state.typingDebounce = setTimeout(() => {
      if (state.mode === 'online_vs') onlineRoom.notifyTyping(false);
    }, 2400);
  }

  if (state.searchTimer) clearTimeout(state.searchTimer);
  if (state.searchAbort) state.searchAbort.abort();

  if (trimmed.length < 2) {
    state.suggestions = [];
    hideSuggestions();
    return;
  }

  const local = searchLocalCatalog(trimmed);
  state.suggestions = local;
  state.highlightedIdx = local.length ? 0 : -1;
  renderSuggestions(local, true);

  state.searchTimer = setTimeout(async () => {
    const controller = new AbortController();
    state.searchAbort = controller;
    const live = await searchLiveSongs(trimmed, {
      country: settings.lang === 'id' ? 'ID' : 'US',
      limit: 10,
      signal: controller.signal,
    });
    if (dom.guessInput.value.trim() !== trimmed) return;

    const nq = normalizeText(trimmed);
    const mergedScored = [];
    const seen = new Set();
    const pushItem = (item, localBoost = 0) => {
      const sig = `${normalizeText(item.title)}::${normalizeText(item.artist)}`;
      if (seen.has(sig)) return;
      seen.add(sig);
      const baseRank = scoreSearchMatch(item, nq);
      mergedScored.push({ track: item, rank: baseRank + localBoost });
    };
    local.forEach((item) => pushItem(item, 4));
    live.forEach((item) => pushItem(item, 0));
    mergedScored.sort((a, b) => b.rank - a.rank);

    const merged = mergedScored.slice(0, 12).map((x) => x.track);
    state.suggestions = merged;
    if (merged.length === 0) {
      state.highlightedIdx = -1;
    } else if (state.highlightedIdx < 0 || state.highlightedIdx >= merged.length) {
      state.highlightedIdx = 0;
    }
    renderSuggestions(merged, false);
  }, 240);
}

function updateHighlightedSuggestion() {
  const items = dom.suggestionsList.querySelectorAll('.suggestion-item');
  items.forEach((item, idx) => {
    const active = idx === state.highlightedIdx;
    item.classList.toggle('highlighted', active);
    item.setAttribute('aria-selected', active ? 'true' : 'false');
    if (active) {
      item.scrollIntoView({ block: 'nearest' });
    }
  });
  if (state.highlightedIdx >= 0 && state.highlightedIdx < items.length) {
    dom.guessInput.setAttribute('aria-activedescendant', `sug-opt-${state.highlightedIdx}`);
  } else {
    dom.guessInput.removeAttribute('aria-activedescendant');
  }
}

function renderSuggestions(list, stillFetchingLive = false) {
  dom.suggestionsList.innerHTML = '';
  positionSuggestionsDropdown();

  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'suggestion-status';
    li.textContent = stillFetchingLive ? t('searchingLive') : t('noMatches');
    dom.suggestionsList.appendChild(li);
    dom.suggestionsList.classList.remove('hidden');
    dom.guessInput.setAttribute('aria-expanded', 'true');
    dom.guessInput.removeAttribute('aria-activedescendant');
    return;
  }

  list.forEach((track, idx) => {
    const li = document.createElement('li');
    const isSel = idx === state.highlightedIdx;
    li.id = `sug-opt-${idx}`;
    li.className = `suggestion-item ${isSel ? 'highlighted' : ''}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', isSel ? 'true' : 'false');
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
  dom.guessInput.setAttribute('aria-expanded', 'true');
  if (state.highlightedIdx >= 0 && state.highlightedIdx < list.length) {
    dom.guessInput.setAttribute('aria-activedescendant', `sug-opt-${state.highlightedIdx}`);
  } else {
    dom.guessInput.removeAttribute('aria-activedescendant');
  }
}

function selectSuggestion(track) {
  state.selectedTrack = track;
  state.suggestions = [];
  dom.guessInput.value = `${track.title} — ${track.artist}`;
  dom.searchInputBox?.classList.add('has-value');
  dom.clearSearchBtn.classList.remove('hidden');
  dom.submitGuessBtn.disabled = state.buzzCooldownEnd > Date.now();
  if (!dom.submitGuessBtn.disabled) {
    triggerPopAnim(dom.submitGuessBtn, 'ready-pop');
  }
  hideSuggestions();
  dom.guessInput.focus();
}

function hideSuggestions() {
  dom.suggestionsList.classList.add('hidden');
  dom.guessInput?.setAttribute('aria-expanded', 'false');
  dom.guessInput?.removeAttribute('aria-activedescendant');
  state.highlightedIdx = -1;
}

// ============================================================================
// Deep Links (#room=, #kmode=, & #c=), Sharing & Stats Mastery Modal
// ============================================================================

async function checkIncomingHash() {
  const rankedCode = extractRankedCodeFromHash(window.location.hash);
  if (rankedCode) {
    state.vsSubTab = 'ranked';
    switchMode('versus');
    dom.rankedJoinInput.value = rankedCode;
    dom.rankedJoinInput.focus();
    showToast(`Ranked · ${rankedCode}`, 'success');
    return true;
  }

  const roomCode = extractRoomCodeFromHash(window.location.hash);
  if (roomCode) {
    state.vsSubTab = 'online';
    switchMode('versus');
    dom.joinCodeInput.value = roomCode;
    dom.joinCodeInput.focus();
    showToast(`Room ${roomCode}`, 'success');
    return true;
  }

  const kmodeShared = decodeKModeHash(window.location.hash);
  if (kmodeShared) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    const tracks = await lookupTracksByIds(kmodeShared.ids);
    if (tracks.length >= 2) {
      const saved = await kmodeLibrary.savePlaylist({
        name: kmodeShared.name,
        emoji: kmodeShared.emoji,
        sourceTag: 'KMode Share',
        tracks,
      });
      showToast(t('kmodeSharedImported', { name: saved.name, count: saved.tracks.length }), 'success');
      startKModeSession(saved);
      return true;
    }
    showToast(t('kmodeShareFailed'), 'warn');
    return false;
  }

  const payload = decodeChallengeHash(window.location.hash);
  if (!payload) return false;
  let track = infinitePool.getAllTracks().find((s) => String(s.id) === String(payload.id));
  if (!track) track = await lookupTrackById(payload.id);
  if (!track) return false;

  state.challenge = payload;
  state.savedUnlimitedRound = null;
  state.mode = 'unlimited';
  state.prevTabIdx = 0;
  dom.modeTabs.forEach((tab) => {
    const isActive = tab.dataset.mode === 'unlimited';
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-current', isActive ? 'page' : 'false');
  });
  navGlider?.measure();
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
  } catch {
    const ta = document.createElement('textarea');
    ta.value = str;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

function renderStageToggles() {
  dom.stageTogglesRow.innerHTML = '';
  STAGES.forEach((st, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `stage-chip-toggle ${settings.enabledStages[idx] ? 'on' : ''}`;
    btn.textContent = getStageLabel(idx);
    btn.addEventListener('click', () => {
      const next = [...settings.enabledStages];
      if (next[idx] && next.filter(Boolean).length <= 1) return;
      next[idx] = !next[idx];
      settings.enabledStages = next;
      saveSettings(settings);
      triggerCloudSync();
      audioEngine.playSfx('tick');
      renderStageToggles();
      renderTimelineAxis();
      if (state.mode === 'unlimited' && state.roundStatus === 'playing') {
        const active = getActiveStageIndices();
        if (!active.includes(state.stageIndex)) {
          // Advance forward only (never jump backward to a shorter stage mid-round)
          state.stageIndex = active.find((i) => i > state.stageIndex) ?? active[active.length - 1];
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
  const elo = stats.rankedElo ?? stats.vsElo ?? 1000;
  const rank = getRankBadge(elo);
  const winRate = stats.played ? Math.round((stats.won / stats.played) * 100) : 0;
  const instantRate = stats.won ? Math.round(((stats.stageWins[0] || 0) / stats.won) * 100) : 0;

  dom.stRankIcon.innerHTML = getRankEmblemSvg(rank.tier);
  dom.stRankName.textContent = rank.label;
  dom.stVsRecordText.textContent = `Ranked: ${stats.rankedWins || 0}W - ${stats.rankedLosses || 0}L${
    stats.rankedDraws ? ` - ${stats.rankedDraws}D` : ''
  }`;
  dom.stVsElo.textContent = elo.toLocaleString();

  dom.stPlayed.textContent = String(stats.played);
  dom.stWinRate.textContent = `${winRate}%`;
  dom.stBestStreak.textContent = String(stats.bestStreak);
  dom.stInstantRate.textContent = `${instantRate}%`;
  dom.stDailyStreak.textContent = String(stats.bestDailyStreak);
  dom.stBestSurvival.textContent = stats.bestSurvivalScore.toLocaleString();

  const maxWin = Math.max(1, ...stats.stageWins);
  dom.stageDistBars.innerHTML = '';
  STAGES.forEach((st, idx) => {
    const count = stats.stageWins[idx] || 0;
    const ratio = count ? Math.max(0.05, count / maxWin) : 0;
    const row = document.createElement('div');
    row.className = 'dist-row';
    row.innerHTML = `
      <span>${getStageLabel(idx)}</span>
      <div class="dist-track"><div class="dist-fill" style="transform:scaleX(${ratio.toFixed(3)})"></div></div>
      <span>${count}</span>
    `;
    dom.stageDistBars.appendChild(row);
  });

  // Top Genre Mastery Chips
  dom.genreMasteryBars.innerHTML = '';
  const genreEntries = Object.entries(stats.genreWins || {}).sort((a, b) => b[1] - a[1]);
  genreEntries.forEach(([g, count]) => {
    const chip = document.createElement('span');
    chip.className = 'genre-mastery-chip';
    const label = t('genre' + g.charAt(0).toUpperCase() + g.slice(1));
    chip.innerHTML = `<span>${escapeHtml(label)}</span><strong>${count}</strong>`;
    dom.genreMasteryBars.appendChild(chip);
  });
}

function getModalFocusables(modalEl) {
  const dialog = modalEl?.querySelector('[role="dialog"]') || modalEl;
  if (!dialog) return [];
  return Array.from(
    dialog.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.getClientRects().length > 0 && !el.closest('.hidden'));
}

function openModal(id, focusEl = null) {
  const el = $(id);
  if (!el) return;
  const alreadyAnyOpen = document.querySelector('.modal-backdrop.is-open') !== null;
  if (!alreadyAnyOpen && document.activeElement instanceof HTMLElement) {
    state.lastModalTrigger = document.activeElement;
  }
  audioEngine.playSfx('tick');
  el.removeAttribute('inert');
  el.setAttribute('aria-hidden', 'false');
  el.classList.add('is-open');
  document.body.classList.add('modal-open');

  requestAnimationFrame(() => {
    if (!el.classList.contains('is-open')) return;
    if (focusEl && typeof focusEl.focus === 'function') {
      focusEl.focus();
      return;
    }
    const focusables = getModalFocusables(el);
    if (focusables.length) focusables[0].focus();
  });
}

function closeModal(id) {
  const el = $(id);
  if (!el) return;
  const wasOpen = el.classList.contains('is-open');
  if (id === 'kmodeEditorModal') {
    if (state.kmodeDraft.importAbort) {
      state.kmodeDraft.importAbort.abort();
      state.kmodeDraft.importAbort = null;
    }
    if (state.kmodeDraft.searchAbort) {
      state.kmodeDraft.searchAbort.abort();
      state.kmodeDraft.searchAbort = null;
    }
    if (state.kmodeDraft.searchTimer) {
      clearTimeout(state.kmodeDraft.searchTimer);
      state.kmodeDraft.searchTimer = null;
    }
    setKModeProgressUI(false);
  }
  el.classList.remove('is-open');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('inert', '');

  const stillOpen = document.querySelector('.modal-backdrop.is-open') !== null;
  document.body.classList.toggle('modal-open', stillOpen);
  if (wasOpen && !stillOpen && state.lastModalTrigger) {
    const trigger = state.lastModalTrigger;
    state.lastModalTrigger = null;
    if (trigger.isConnected && typeof trigger.focus === 'function') {
      requestAnimationFrame(() => trigger.focus());
    }
  }
}

// ============================================================================
// Event Binding & Fluid Keyboard Shortcuts
// ============================================================================

function bindEvents() {
  dom.brandBtn.addEventListener('click', () => {
    if (state.challenge) {
      clearChallengeMode(true);
      switchMode('unlimited', { forceReset: true });
    } else {
      switchMode('unlimited');
    }
  });
  dom.modeTabs.forEach((tab) => tab.addEventListener('click', () => switchMode(tab.dataset.mode)));

  dom.langToggleBtn.addEventListener('click', () => {
    settings.lang = settings.lang === 'id' ? 'en' : 'id';
    saveSettings(settings);
    triggerCloudSync();
    audioEngine.playSfx('tick');
    applySettingsToDom(true);
    if (state.track) updateHud();
  });

  dom.settingsBtn.addEventListener('click', () => openModal('settingsBackdrop'));
  dom.helpBtn.addEventListener('click', () => openModal('helpModal'));
  dom.statsBtn.addEventListener('click', () => {
    renderStatsModal();
    openModal('statsModal');
  });

  document.querySelectorAll('.close-modal').forEach((btn) =>
    btn.addEventListener('click', () => closeModal(btn.dataset.close))
  );
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) =>
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    })
  );

  // Quick Mixes
  dom.quickMixRow.addEventListener('click', (e) => {
    const chip = e.target.closest('.mix-chip');
    if (chip) applyQuickMix(chip.dataset.mix);
  });

  // Unlimited Filters
  dom.diffPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      audioEngine.playSfx('tick');
      state.activeMix = null;
      dom.quickMixRow.querySelectorAll('.mix-chip').forEach((c) => c.classList.remove('active'));
      state.filters.difficulty = pill.dataset.diff;
      state.customArtist = null;
      state.savedUnlimitedRound = null;
      dom.customArtistBanner.classList.add('hidden');
      dom.diffPills.forEach((p) => p.classList.toggle('active', p === pill));
      state.nextPreloadedTrack = null;
      startUnlimitedRound(false);
    });
  });

  const onFilterChange = () => {
    audioEngine.playSfx('tick');
    state.activeMix = null;
    dom.quickMixRow.querySelectorAll('.mix-chip').forEach((c) => c.classList.remove('active'));
    state.filters.region = dom.regionFilter.value;
    state.filters.genre = dom.genreFilter.value;
    state.filters.era = dom.eraFilter.value;
    state.filters.artist = dom.artistFilter.value;
    state.customArtist = null;
    state.savedUnlimitedRound = null;
    dom.customArtistBanner.classList.add('hidden');
    state.nextPreloadedTrack = null;
    infinitePool.ensureForFilters(state.filters, 35).then((added) => {
      if (added > 0 && state.mode === 'unlimited' && !dom.emptyPoolCard.classList.contains('hidden')) {
        startUnlimitedRound(false);
      }
    });
    startUnlimitedRound(false);
  };
  dom.regionFilter.addEventListener('change', onFilterChange);
  dom.genreFilter.addEventListener('change', onFilterChange);
  dom.eraFilter.addEventListener('change', onFilterChange);
  dom.artistFilter.addEventListener('change', onFilterChange);

  dom.expandPoolBtn?.addEventListener('click', async () => {
    audioEngine.playSfx('tick');
    const added = await infinitePool.expandBatches(5, state.filters);
    if (added > 0) {
      showToast(t('expandPoolAdded', { count: added.toLocaleString() }), 'success');
      if (state.mode === 'unlimited' && !dom.emptyPoolCard.classList.contains('hidden')) {
        startUnlimitedRound(false);
      }
    }
  });

  dom.clearFiltersBtn.addEventListener('click', resetAllFilters);
  dom.emptyClearBtn.addEventListener('click', resetAllFilters);
  dom.openFilterModalBtn.addEventListener('click', () => openModal('filterModal'));
  dom.applyFilterModalBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    closeModal('filterModal');
  });
  dom.modalResetFiltersBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    resetAllFilters();
  });
  dom.rerollBtn.addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    audioEngine.playSfx('tick');
    state.savedUnlimitedRound = null;
    startUnlimitedRound(false);
  });

  // Custom Any Artist
  const openArtistModal = () => {
    dom.customArtistStatus.textContent = '';
    dom.customArtistInput.value = '';
    openModal('customArtistModal', dom.customArtistInput);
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
    state.savedUnlimitedRound = null;
    dom.customArtistBanner.classList.add('hidden');
    if (state.mode === 'unlimited') startUnlimitedRound(false);
  });
  dom.exitChallengeBtn.addEventListener('click', () => {
    clearChallengeMode(true);
    state.savedUnlimitedRound = null;
    if (state.mode === 'unlimited') startUnlimitedRound(false);
  });

  // Play & Playback Strip
  const setCueMode = (nextCue) => {
    if (state.challenge) return;
    if (nextCue !== 'smart' && nextCue !== 'start') return;
    if (settings.cueMode === nextCue) return;
    settings.cueMode = nextCue;
    saveSettings(settings);
    triggerCloudSync();
    audioEngine.playSfx('tick');
    applySettingsToDom();
    if (state.loadedAudio) {
      applyWaveformPeaks(settings.cueMode === 'smart' ? state.loadedAudio.peaks15Smart : state.loadedAudio.peaks15Start);
    }
    if (state.roundStatus === 'playing' && audioEngine.isPlaying && audioEngine.playMode === 'clue') {
      playCurrentClue({ forcePlay: true });
    }
  };
  state.setCueMode = setCueMode;

  dom.playDiscBtn.addEventListener('click', () => playCurrentClue());
  dom.waveformTrack.addEventListener('click', (e) => {
    if (state.roundStatus !== 'playing') return;
    const rect = dom.waveformTrack.getBoundingClientRect();
    const pct = rect.width > 0 ? Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)) : 0;
    const unlockedPct = stageEndPct(state.stageIndex);
    if (pct <= unlockedPct && pct > 0.8) {
      const seekSec = Math.max(0, progressPctToTime(pct));
      playCurrentClue({ forcePlay: true, relativeOffsetSec: seekSec });
    } else {
      playCurrentClue({ forcePlay: true });
    }
  });
  dom.waveformTrack.addEventListener('keydown', (e) => {
    if (state.roundStatus !== 'playing') return;
    if (e.key === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      playCurrentClue();
    }
  });
  dom.replayBtn.addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    if (state.roundStatus === 'playing') {
      playCurrentClue({ forcePlay: true });
    }
  });
  dom.cueModeToggleBtn.addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    setCueMode(settings.cueMode === 'smart' ? 'start' : 'smart');
  });

  let lastNonZeroVol = settings.volume || 0.82;
  let volSaveTimer = null;
  const updateVol = (v, immediateSave = false) => {
    const val = Math.max(0, Math.min(1, Number(v)));
    if (val > 0.02) lastNonZeroVol = val;
    settings.volume = val;
    applyVolumeToDom();
    clearTimeout(volSaveTimer);
    if (immediateSave) {
      saveSettings(settings);
      triggerCloudSync();
    } else {
      volSaveTimer = setTimeout(() => {
        saveSettings(settings);
        triggerCloudSync();
      }, 160);
    }
  };
  dom.quickVolumeSlider.addEventListener('input', (e) => updateVol(e.target.value, false));
  dom.settingsVolumeSlider.addEventListener('input', (e) => updateVol(e.target.value, false));
  dom.muteToggleBtn.addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    updateVol(settings.volume > 0.01 ? 0 : lastNonZeroVol, true);
  });

  // Search Input
  dom.guessInput.addEventListener('input', handleSearchInput);
  dom.guessInput.addEventListener('focus', () => {
    if (dom.guessInput.value.trim().length >= 2 && state.suggestions.length) {
      positionSuggestionsDropdown();
      dom.suggestionsList.classList.remove('hidden');
      dom.guessInput.setAttribute('aria-expanded', 'true');
    }
  });
  dom.clearSearchBtn.addEventListener('click', () => {
    if (state.searchTimer) clearTimeout(state.searchTimer);
    if (state.searchAbort) state.searchAbort.abort();
    dom.guessInput.value = '';
    dom.searchInputBox?.classList.remove('has-value');
    state.selectedTrack = null;
    state.suggestions = [];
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
      updateHighlightedSuggestion();
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      state.highlightedIdx = (state.highlightedIdx - 1 + state.suggestions.length) % state.suggestions.length;
      updateHighlightedSuggestion();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      if (!dom.suggestionsList.classList.contains('hidden')) {
        hideSuggestions();
      } else {
        dom.guessInput.blur();
      }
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
  const repositionSuggestionsIfOpen = () => {
    if (!dom.suggestionsList.classList.contains('hidden')) positionSuggestionsDropdown();
  };
  window.addEventListener('resize', repositionSuggestionsIfOpen, { passive: true });
  window.visualViewport?.addEventListener('resize', repositionSuggestionsIfOpen, { passive: true });

  dom.skipBtn.addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    handleSkip();
  });
  dom.submitGuessBtn.addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    handleSubmitGuess();
  });

  // Live Online Reactions
  dom.vsReactionBar.addEventListener('click', (e) => {
    const btn = e.target.closest('.react-btn');
    if (!btn) return;
    const emoji = btn.dataset.react;
    if (state.mode === 'online_vs') {
      onlineRoom.sendReaction(emoji);
    } else if (state.mode === 'ai_vs') {
      const me = getPlayerProfile();
      spawnFloatingReaction({ emoji, fromName: me.name, fromAvatar: me.avatar });
    }
  });

  dom.hudLeaveVsBtn.addEventListener('click', () => {
    audioEngine.stop();
    aiRival.stop();
    clearTimeout(state.aiTimerHandle);
    if (state.mode === 'online_vs') onlineRoom.leave();
    state.mode = 'versus';
    renderVersusHub();
    showView('versus');
  });

  // Reveal Actions (including pointer-drag & keyboard preview scrubber)
  dom.fullPreviewPlayBtn.addEventListener('click', () => toggleFullPreview(null));
  let isPreviewScrubbing = false;
  let previewScrubSec = 0;
  const updatePreviewScrubVisual = (clientX) => {
    const rect = dom.fullPreviewScrub.getBoundingClientRect();
    const frac = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
    const totalDur = state.loadedAudio?.duration || 30;
    previewScrubSec = frac * totalDur;
    state.previewPausedAtSec = previewScrubSec;
    dom.fpProgressFill.style.transform = `scaleX(${frac.toFixed(4)})`;
    dom.fpTimeLabel.textContent = `${formatClock(previewScrubSec)} / ${formatClock(totalDur)}`;
    dom.fullPreviewScrub.setAttribute('aria-valuenow', String(Math.round(previewScrubSec)));
  };
  dom.fullPreviewScrub.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    isPreviewScrubbing = true;
    if (audioEngine.isPlaying && audioEngine.playMode === 'preview') {
      audioEngine.stop();
      state.isFullPreviewPlaying = false;
    }
    dom.fullPreviewScrub.setPointerCapture?.(e.pointerId);
    updatePreviewScrubVisual(e.clientX);
  });
  dom.fullPreviewScrub.addEventListener('pointermove', (e) => {
    if (!isPreviewScrubbing) return;
    updatePreviewScrubVisual(e.clientX);
  });
  const finishPreviewScrub = (e) => {
    if (!isPreviewScrubbing) return;
    isPreviewScrubbing = false;
    dom.fullPreviewScrub.releasePointerCapture?.(e.pointerId);
    toggleFullPreview(previewScrubSec);
  };
  dom.fullPreviewScrub.addEventListener('pointerup', finishPreviewScrub);
  dom.fullPreviewScrub.addEventListener('pointercancel', finishPreviewScrub);
  dom.fullPreviewScrub.addEventListener('keydown', (e) => {
    const totalDur = state.loadedAudio?.duration || 30;
    const currentSec =
      state.isFullPreviewPlaying && audioEngine.isPlaying
        ? audioEngine.playOffsetSec + audioEngine.getElapsedSec()
        : state.previewPausedAtSec || 0;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      toggleFullPreview(Math.min(totalDur - 0.5, currentSec + 3));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      toggleFullPreview(Math.max(0, currentSec - 3));
    } else if (e.key === 'Home') {
      e.preventDefault();
      toggleFullPreview(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      toggleFullPreview(Math.max(0, totalDur - 1));
    } else if (e.code === 'Space' || e.key === 'Enter') {
      e.preventDefault();
      toggleFullPreview(null);
    }
  });

  dom.nextSongBtn.addEventListener('click', handleNextAction);
  dom.challengeFriendBtn.addEventListener('click', async () => {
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
  });
  dom.shareResultBtn.addEventListener('click', async () => {
    const grid = formatStageResultGrid(state.attempts, state.wonStageIndex);
    const stageStr = state.roundStatus === 'won' ? getStageLabel(state.wonStageIndex) : 'X';
    const activeStreak =
      state.mode === 'survival'
        ? state.survivalStreak
        : state.mode === 'kmode'
        ? state.kmodeStreak
        : state.unlimitedStreak;
    const modeTag =
      state.mode === 'kmode' && state.kmodeActivePlaylist
        ? `KMode (${state.kmodeActivePlaylist.name})`
        : getDiffLabel(state.track.difficulty || 'medium');
    await copyText(
      `KMuzix · ${modeTag}\n${grid}  ${stageStr} · +${state.roundScore.toLocaleString()} ${t('pts')}\nStreak: ${activeStreak}`
    );
    showToast(t('copiedResult'), 'success');
  });
  dom.downloadCardBtn.addEventListener('click', () => {
    downloadShareCard({
      modeLabel:
        state.mode === 'kmode' && state.kmodeActivePlaylist
          ? `KMODE · ${state.kmodeActivePlaylist.name.slice(0, 18).toUpperCase()}`
          : state.mode.toUpperCase(),
      won: state.roundStatus === 'won',
      stageIndex: state.wonStageIndex ?? 4,
      score: state.roundScore,
      streak:
        state.mode === 'survival'
          ? state.survivalStreak
          : state.mode === 'kmode'
          ? state.kmodeStreak
          : state.unlimitedStreak,
      difficultyLabel: getDiffLabel(state.track?.difficulty || 'medium'),
      trackTitle: state.track?.title || '',
      trackArtist: state.track?.artist || '',
      lang: settings.lang,
    });
    showToast(t('savedCard'), 'success');
  });

  // Online Versus Hub Events
  dom.vsSubTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    audioEngine.playSfx('tick');
    state.vsSubTab = btn.dataset.vstab;
    renderVersusHub();
  });

  dom.vsNicknameInput.addEventListener('input', () => {
    profile.name = dom.vsNicknameInput.value.trim().slice(0, 18);
    saveProfile(profile);
  });

  dom.vsFormatSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.vsSelectedFormat = btn.dataset.format;
    syncSegGroup(dom.vsFormatSeg, 'format', state.vsSelectedFormat);
  });

  dom.createOnlineRoomBtn.addEventListener('click', async () => {
    audioEngine.playSfx('tick');
    dom.createOnlineRoomBtn.disabled = true;
    dom.onlineConnectStatus.classList.remove('error');
    dom.onlineConnectStatus.textContent = t('vsCreating');
    try {
      const p = getPlayerProfile();
      const stats = loadStats();
      await onlineRoom.createRoom({
        profile: p,
        elo: stats.rankedElo ?? stats.vsElo ?? 1000,
        accountId: p.accountId,
        config: {
          ranked: false,
          format: state.vsSelectedFormat,
          ruleset: 'race',
          rounds: 5,
          roundSeconds: 30,
          region: 'all',
          difficulty: 'all',
          easySearch: settings.easySearch,
        },
      });
      dom.onlineConnectStatus.textContent = '';
    } catch (err) {
      dom.onlineConnectStatus.classList.add('error');
      dom.onlineConnectStatus.textContent = formatRoomError(err);
    } finally {
      dom.createOnlineRoomBtn.disabled = false;
    }
  });

  dom.joinOnlineForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const clean = sanitizeRoomCode(dom.joinCodeInput.value);
    if (clean.length < 4) {
      dom.onlineConnectStatus.classList.add('error');
      dom.onlineConnectStatus.textContent = t('vsJoinErr');
      return;
    }
    audioEngine.playSfx('tick');
    dom.joinOnlineRoomBtn.disabled = true;
    dom.onlineConnectStatus.classList.remove('error');
    dom.onlineConnectStatus.textContent = t('vsJoining');
    try {
      const p = getPlayerProfile();
      const stats = loadStats();
      await onlineRoom.joinRoom({
        code: clean,
        profile: p,
        elo: stats.rankedElo ?? stats.vsElo ?? 1000,
        accountId: p.accountId,
      });
      dom.onlineConnectStatus.textContent = '';
    } catch (err) {
      dom.onlineConnectStatus.classList.add('error');
      dom.onlineConnectStatus.textContent = formatRoomError(err);
    } finally {
      dom.joinOnlineRoomBtn.disabled = false;
    }
  });

  // Online Lobby Controls
  dom.copyRoomLinkBtn.addEventListener('click', async () => {
    if (!onlineRoom.roomCode) return;
    const url = onlineRoom.state?.config?.ranked
      ? buildRankedInviteLink(onlineRoom.roomCode)
      : buildRoomInviteLink(onlineRoom.roomCode);
    await copyText(url);
    showToast(t('vsCopiedInvite'), 'success');
  });
  const copyCodeNow = async () => {
    if (!onlineRoom.roomCode) return;
    audioEngine.playSfx('tick');
    await copyText(onlineRoom.roomCode);
    showToast(t('vsCopiedCode'), 'success');
  };
  dom.copyRoomCodeBtn.addEventListener('click', copyCodeNow);
  dom.lobbyCodeDisplay.addEventListener('click', copyCodeNow);
  dom.leaveOnlineRoomBtn.addEventListener('click', () => {
    onlineRoom.leave();
    renderVersusHub();
  });

  dom.lobbyRulesetGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.ruleset-card');
    if (!card || !onlineRoom.isHost || onlineRoom.state?.config?.ranked) return;
    audioEngine.playSfx('tick');
    onlineRoom.updateConfig({ ruleset: card.dataset.ruleset });
  });

  const syncHostConfig = () => {
    if (!onlineRoom.isHost || onlineRoom.state?.config?.ranked) return;
    onlineRoom.updateConfig({
      rounds: Number(dom.vsRoundsSelect.value || 5),
      roundSeconds: Number(dom.vsTimerSelect.value || 30),
      region: dom.vsRegionSelect.value,
      difficulty: dom.vsDiffSelect.value,
    });
  };
  dom.vsRoundsSelect.addEventListener('change', syncHostConfig);
  dom.vsTimerSelect.addEventListener('change', syncHostConfig);
  dom.vsRegionSelect.addEventListener('change', syncHostConfig);
  dom.vsDiffSelect.addEventListener('change', syncHostConfig);

  dom.startOnlineMatchBtn.addEventListener('click', async () => {
    if (!onlineRoom.isHost || !onlineRoom.state) return;
    const cfg = onlineRoom.state.config;
    const connectedCount = onlineRoom.state.players.filter((p) => p.connected).length;
    if (cfg.ranked && connectedCount < 2) {
      showToast(t('vsNeedMorePlayers'), 'warn');
      return;
    }
    audioEngine.playSfx('tick');
    dom.startOnlineMatchBtn.disabled = true;
    try {
      if (!String(cfg.region).startsWith('kmode:')) {
        await infinitePool.ensureForFilters({ region: cfg.region, difficulty: cfg.difficulty }, cfg.rounds * 2);
      }
      const tracks = pickRandomTrackList(cfg.rounds, { region: cfg.region, difficulty: cfg.difficulty });
      onlineRoom.startMatch(tracks);
    } finally {
      dom.startOnlineMatchBtn.disabled = false;
    }
  });

  dom.guestReadyBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    onlineRoom.toggleReady();
  });

  dom.vsRematchBtn.addEventListener('click', () => {
    if (onlineRoom.isActive() && onlineRoom.isHost) {
      onlineRoom.rematchToLobby();
    } else if (dom.vsRematchBtn.dataset.rematchType === 'ai') {
      startAiDuel();
    }
  });
  dom.vsBackHubBtn.addEventListener('click', () => {
    if (onlineRoom.isActive()) onlineRoom.leave();
    renderVersusHub();
  });

  // AI Rival Setup
  dom.aiRivalGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.ai-rival-card');
    if (!card) return;
    audioEngine.playSfx('tick');
    state.aiSelectedKey = card.dataset.ai;
    dom.aiRivalGrid.querySelectorAll('.ai-rival-card').forEach((c) => c.classList.toggle('active', c === card));
  });
  dom.startAiDuelBtn.addEventListener('click', startAiDuel);

  // Daily 5, Survival & Local Party
  dom.startDailyBtn.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    launchDailySet(getUtcDateKey(), false);
  });
  dom.dailyQuickArchiveBtn.addEventListener('click', () => switchMode('archive'));
  dom.dailyToArchiveBtn.addEventListener('click', () => switchMode('archive'));
  dom.dailyShareResultBtn.addEventListener('click', async () => {
    const rec = loadDailyRecord(state.dailyDateKey);
    if (!rec) return;
    const icons = rec.results.map((r) => (r.won ? STAGES[r.stageIndex]?.emoji || '✅' : '❌')).join('');
    await copyText(
      `KMuzix Daily 5 (${rec.dateKey})\n${icons}  ${rec.results.filter((r) => r.won).length}/5 · ${rec.totalScore.toLocaleString()} / 6,000 ${t('pts')}`
    );
    showToast(t('copiedResult'), 'success');
  });
  dom.dailyDownloadCardBtn.addEventListener('click', () => {
    const rec = loadDailyRecord(state.dailyDateKey);
    if (!rec) return;
    downloadShareCard({
      modeLabel: 'DAILY 5',
      won: true,
      dailySummary: { dateKey: rec.dateKey, totalScore: rec.totalScore, results: rec.results },
      lang: settings.lang,
    });
    showToast(t('savedCard'), 'success');
  });
  dom.dailySaveNickBtn.addEventListener('click', () => {
    const rec = loadDailyRecord(state.dailyDateKey);
    if (!rec) return;
    const nick = dom.dailyNickInput.value.trim() || 'Listener';
    saveLeaderboardEntry({
      name: nick,
      score: rec.totalScore,
      wonCount: rec.results.filter((r) => r.won).length,
      dateKey: rec.dateKey,
    });
    rec.savedToBoard = true;
    saveDailyRecord(state.dailyDateKey, rec);
    dom.dailyNickRow.classList.add('hidden');
    renderLeaderboard();
    showToast(t('dailyNickSaved'), 'success');
  });

  dom.startSurvivalBtn.addEventListener('click', startSurvivalRun);

  dom.addPartyPlayerBtn.addEventListener('click', () => {
    if (state.partyPlayers.length >= 8) return;
    const idx = state.partyPlayers.length;
    state.partyPlayers.push({
      name: '',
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
    const nextTrack = pickPartyTrack();
    if (nextTrack) beginRound(nextTrack, { autoPlay: false });
  });
  dom.partyPlayAgainBtn.addEventListener('click', renderPartySetup);

  // Settings Drawer
  dom.setCueSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.setCueMode?.(btn.dataset.cue);
  });
  dom.setSpotlightSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.spotlight = btn.dataset.spotlight;
    saveSettings(settings);
    triggerCloudSync();
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setLayoutSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.layout = btn.dataset.layout;
    saveSettings(settings);
    triggerCloudSync();
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setStyleSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.style = btn.dataset.style;
    saveSettings(settings);
    triggerCloudSync();
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setThemeSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.theme = btn.dataset.theme;
    saveSettings(settings);
    triggerCloudSync();
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.setPerfSeg?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.perfMode = btn.dataset.perf;
    saveSettings(settings);
    triggerCloudSync();
    audioEngine.playSfx('tick');
    applySettingsToDom();
  });
  dom.sfxToggle.addEventListener('change', () => {
    settings.sfx = dom.sfxToggle.checked;
    saveSettings(settings);
    triggerCloudSync();
    applySettingsToDom();
    if (settings.sfx) audioEngine.playSfx('tick');
  });
  dom.easySearchToggle.addEventListener('change', () => {
    settings.easySearch = dom.easySearchToggle.checked;
    saveSettings(settings);
    triggerCloudSync();
  });
  dom.fpsToggle.addEventListener('change', () => {
    settings.showFps = dom.fpsToggle.checked;
    saveSettings(settings);
    triggerCloudSync();
    applySettingsToDom();
  });

  dom.resetStatsBtn.addEventListener('click', () => {
    if (window.confirm(t('statResetConfirm'))) {
      resetAllStats();
      updateDailyNavDot();
      updateRankPill();
      renderStatsModal();
      triggerCloudSync(true);
      showToast(t('statsResetDone'), 'success');
    }
  });

  // ==========================================================================
  // KMode Hub, Active Stage Bar, Summary & Multi-Platform Studio Modal Events
  // ==========================================================================

  dom.kmodeStyleSeg?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    audioEngine.playSfx('tick');
    state.kmodeStyle = btn.dataset.kstyle;
    syncSegGroup(dom.kmodeStyleSeg, 'kstyle', state.kmodeStyle);
    kmodeStyleGlider?.measure();
  });

  dom.kmodeCreateBtn?.addEventListener('click', () => openKModeStudio(null));

  dom.kmodeStartersGrid?.addEventListener('click', (e) => {
    const chip = e.target.closest('.kmode-starter-chip');
    if (chip) createKModeStarter(chip.dataset.starter);
  });

  dom.kmodePlayAgainBtn?.addEventListener('click', () => {
    if (state.kmodeActivePlaylist) startKModeSession(state.kmodeActivePlaylist);
    else renderKModeHub(false);
  });

  dom.kmodeSummaryShareBtn?.addEventListener('click', async () => {
    const pl = state.kmodeActivePlaylist;
    const total = state.kmodeHistory.length;
    const won = state.kmodeHistory.filter((h) => h.won).length;
    const acc = total ? Math.round((won / total) * 100) : 0;
    const grade = dom.kmodeGradeBadge.textContent || 'A';
    await copyText(
      `KMuzix KMode · ${pl?.name || 'Playlist'}\nGrade ${grade} · ${won}/${total} (${acc}%) · ${state.kmodeScore.toLocaleString()} ${t('pts')}`
    );
    showToast(t('copiedResult'), 'success');
  });

  dom.kmodeSummaryBackBtn?.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    renderKModeHub(false);
  });

  // Active KMode Stage Toolbar
  dom.kmodeShareActiveBtn?.addEventListener('click', () => {
    if (state.kmodeActivePlaylist) shareKModePlaylist(state.kmodeActivePlaylist);
  });
  dom.kmodeRerollBtn?.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    if (state.mode === 'kmode' && state.kmodeStyle === 'endless') {
      advanceKModeTrack();
    }
  });
  dom.kmodeSwitchPlaylistBtn?.addEventListener('click', () => switchMode('kmode'));

  // Studio Modal Controls
  dom.kmodeNameInput?.addEventListener('input', () => {
    state.kmodeDraft.name = dom.kmodeNameInput.value;
  });

  dom.kmodeStudioTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    audioEngine.playSfx('tick');
    setKModeStudioTab(btn.dataset.ktab);
  });

  dom.kmodeSearchInput?.addEventListener('input', handleKModeStudioSearchInput);

  dom.kmodeAddArtistTopBtn?.addEventListener('click', async () => {
    const q = dom.kmodeSearchInput.value.trim();
    if (q.length < 2) return;
    audioEngine.playSfx('tick');
    dom.kmodeAddArtistTopBtn.disabled = true;
    try {
      const { artistName, tracks } = await buildCustomArtistPool(q, settings.lang === 'id' ? 'ID' : 'US');
      const top15 = tracks.slice(0, 15);
      if (top15.length) {
        if (!dom.kmodeNameInput.value.trim() && artistName) {
          dom.kmodeNameInput.value = t('kmodeEssentials', { name: artistName });
          state.kmodeDraft.name = dom.kmodeNameInput.value;
        }
        const added = appendTracksToDraft(top15, 'KMode');
        if (added > 0) {
          showToast(t('kmodeImportSuccess', { count: added }), 'success');
        } else {
          showToast(t('alreadyInPlaylist'), 'default');
        }
        handleKModeStudioSearchInput();
      } else {
        showToast(t('kmodeImportNone'), 'warn');
      }
    } finally {
      dom.kmodeAddArtistTopBtn.disabled = false;
    }
  });

  dom.kmodeLinkForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    runKModeLinkImport();
  });

  // File Upload & Drag-and-Drop (.csv / .txt / .m3u / .m3u8 / .json)
  dom.kmodeFileInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleKModeFileUpload(file);
    e.target.value = '';
  });

  if (dom.kmodeDropzone) {
    ['dragenter', 'dragover'].forEach((evt) => {
      dom.kmodeDropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dom.kmodeDropzone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dom.kmodeDropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dom.kmodeDropzone.classList.remove('drag-over');
      });
    });
    dom.kmodeDropzone.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) handleKModeFileUpload(file);
    });
    dom.kmodeDropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        dom.kmodeFileInput?.click();
      }
    });
  }

  dom.kmodeImportTextBtn?.addEventListener('click', async () => {
    const raw = dom.kmodePasteArea.value.trim();
    if (!raw) return;
    audioEngine.playSfx('tick');
    // Check if user pasted a KMode JSON directly
    const maybeJson = parsePlaylistJson(raw);
    if (maybeJson) {
      if (!dom.kmodeNameInput.value.trim() && maybeJson.name) {
        dom.kmodeNameInput.value = maybeJson.name;
        state.kmodeDraft.name = maybeJson.name;
      }
      if (maybeJson.emoji) {
        state.kmodeDraft.emoji = maybeJson.emoji;
        renderKModeEmojiPicker();
      }
      const added = appendTracksToDraft(maybeJson.tracks, 'KMode JSON');
      dom.kmodePasteArea.value = '';
      if (added > 0) {
        showToast(t('kmodeImportSuccess', { count: added }), 'success');
      } else {
        showToast(t('alreadyInPlaylist'), 'default');
      }
      return;
    }
    const entries = parsePlainTextLines(raw);
    const hasSpotify = entries.some((en) => en.type === 'spotify_track');
    const hasYoutube = entries.some((en) => en.type === 'youtube_video');
    const sourceTag = hasSpotify ? 'Spotify' : hasYoutube ? 'YouTube' : t('kmodeCustomList');
    await runKModeEntriesImport(entries, sourceTag);
    dom.kmodePasteArea.value = '';
  });

  dom.kmodeCancelImportBtn?.addEventListener('click', () => {
    if (state.kmodeDraft.importAbort) {
      state.kmodeDraft.importAbort.abort();
      state.kmodeDraft.importAbort = null;
    }
    setKModeProgressUI(false);
  });

  dom.kmodeClearTracksBtn?.addEventListener('click', () => {
    state.kmodeDraft.tracks = [];
    audioEngine.playSfx('tick');
    renderKModeDraftList();
  });

  dom.kmodeSaveOnlyBtn?.addEventListener('click', () => saveKModeDraft(false));
  dom.kmodeSaveAndPlayBtn?.addEventListener('click', () => saveKModeDraft(true));

  // ==========================================================================
  // Account Modal & Official PvP Ranked Arena Events
  // ==========================================================================

  dom.accountHeaderBtn?.addEventListener('click', () => openAccountModal());
  dom.rankedOpenAccountBtn?.addEventListener('click', () => openAccountModal('register'));

  dom.accAuthTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    audioEngine.playSfx('tick');
    state.accAuthTab = btn.dataset.authtab;
    renderAccountModal();
  });

  dom.accAuthForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    handleAccountAuthSubmit();
  });

  dom.accSyncNowBtn?.addEventListener('click', async () => {
    audioEngine.playSfx('tick');
    dom.accSyncNowBtn.disabled = true;
    try {
      await accountService.syncNow(buildSyncPayload());
      showToast(t('accSyncedToast'), 'success');
      if (!dom.versusView.classList.contains('hidden') && state.vsSubTab === 'ranked') {
        renderRankedArena();
      }
    } finally {
      dom.accSyncNowBtn.disabled = false;
    }
  });

  dom.accLogoutBtn?.addEventListener('click', async () => {
    audioEngine.playSfx('tick');
    rankedMatchmaker.cancel();
    await accountService.signOut();
    updateAccountHeaderUI();
    renderProfilePicker();
    renderAccountModal();
    if (!dom.versusView.classList.contains('hidden') && state.vsSubTab === 'ranked') {
      renderRankedArena();
    }
    showToast(t('accLoggedOutToast'), 'default');
  });

  dom.accCloudForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    handleCloudConfigSubmit();
  });

  dom.accCloudDisconnectBtn?.addEventListener('click', async () => {
    audioEngine.playSfx('tick');
    rankedMatchmaker.cancel();
    await accountService.configureSupabase('', '');
    updateAccountHeaderUI();
    renderAccountModal();
    if (!dom.versusView.classList.contains('hidden') && state.vsSubTab === 'ranked') {
      renderRankedArena();
    }
    showToast(t('accCloudBadgeLocal'), 'default');
  });

  // Official PvP Ranked Matchmaking & Direct Ranked 1v1
  dom.rankedFindMatchBtn?.addEventListener('click', () => startRankedQueue());
  dom.rankedCancelQueueBtn?.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    rankedMatchmaker.cancel();
    setRankedQueueUI(false);
  });

  dom.rankedCreateDirectBtn?.addEventListener('click', () => createDirectRankedRoom());
  dom.rankedJoinForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    joinDirectRankedRoom(dom.rankedJoinInput.value);
  });

  dom.rankedBoardTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    audioEngine.playSfx('tick');
    state.rankedBoardTab = btn.dataset.rboard;
    syncSegGroup(dom.rankedBoardTabs, 'rboard', state.rankedBoardTab);
    dom.rankedLeaderboardList.classList.toggle('hidden', state.rankedBoardTab !== 'leaderboard');
    dom.rankedHistoryList.classList.toggle('hidden', state.rankedBoardTab !== 'history');
    if (state.rankedBoardTab === 'leaderboard') renderRankedLeaderboard();
    else renderRankedHistory();
  });

  dom.rankedRefreshBtn?.addEventListener('click', () => {
    audioEngine.playSfx('tick');
    if (state.rankedBoardTab === 'leaderboard') renderRankedLeaderboard();
    else renderRankedHistory();
  });

  // Global Keyboard Flow: Modal Escape & Focus Trap, Space = Play, R = Replay, S = Skip, / = Focus Search
  document.addEventListener('keydown', (e) => {
    const openModals = Array.from(document.querySelectorAll('.modal-backdrop.is-open'));

    if (e.key === 'Escape' && openModals.length > 0) {
      e.preventDefault();
      openModals.forEach((m) => closeModal(m.id));
      return;
    }

    if (e.key === 'Tab' && openModals.length > 0) {
      const topModal = openModals[openModals.length - 1];
      const focusables = getModalFocusables(topModal);
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !topModal.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !topModal.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
      return;
    }

    const activeEl = document.activeElement;
    const tag = activeEl?.tagName;
    const isTyping =
      tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(activeEl?.isContentEditable);

    if (openModals.length > 0 || isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

    const inPlayConsole =
      !dom.playView.classList.contains('hidden') &&
      dom.vsOverlay.classList.contains('hidden') &&
      !dom.gameConsole.classList.contains('hidden');
    if (!inPlayConsole) return;

    const onOtherInteractive =
      ['BUTTON', 'A', 'SUMMARY'].includes(tag) &&
      activeEl !== dom.playDiscBtn &&
      activeEl !== dom.nextSongBtn &&
      activeEl !== dom.waveformTrack;

    if (e.code === 'Space') {
      if (onOtherInteractive) return;
      e.preventDefault();
      if (state.roundStatus === 'playing') playCurrentClue();
      else if (state.roundStatus === 'won' || state.roundStatus === 'lost') toggleFullPreview(null);
    } else if ((e.key === 'r' || e.key === 'R') && state.roundStatus === 'playing') {
      e.preventDefault();
      playCurrentClue({ forcePlay: true });
    } else if ((e.key === 's' || e.key === 'S') && state.roundStatus === 'playing') {
      e.preventDefault();
      handleSkip();
    } else if (e.key === 'Enter' && (state.roundStatus === 'won' || state.roundStatus === 'lost')) {
      if (onOtherInteractive) return;
      if (!dom.nextSongBtn.disabled) {
        e.preventDefault();
        handleNextAction();
      }
    } else if (e.key === '/' && state.roundStatus === 'playing' && !dom.guessArea.classList.contains('hidden')) {
      e.preventDefault();
      dom.guessInput.focus();
    }
  });

  window.addEventListener('hashchange', () => checkIncomingHash());
}

// ============================================================================
// Bootstrap
// ============================================================================

async function init() {
  FEATURED_ARTISTS.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    dom.artistFilter.appendChild(opt);
  });

  initMotionEngine();
  renderProfilePicker();
  applySettingsToDom(true);
  updateDailyNavDot();
  setupOnlineRoomCallbacks();
  bindEvents();
  startVisualLoop();

  let lastDailyKey = getUtcDateKey();
  setInterval(() => {
    const curKey = getUtcDateKey();
    if (curKey !== lastDailyKey) {
      lastDailyKey = curKey;
      updateDailyNavDot();
      if (!dom.dailyIntroView.classList.contains('hidden')) {
        renderDailyLobby();
      }
    } else if (!dom.dailyIntroView.classList.contains('hidden')) {
      dom.dailyCountdown.textContent = getDailyCountdown();
    }
  }, 1000);

  infinitePool.subscribe(() => {
    updatePoolCountUI();
  });
  infinitePool.init();

  kmodeLibrary.subscribe(() => {
    syncKModeRegionOptions();
    if (!dom.kmodeView.classList.contains('hidden') && !dom.kmodeHubBox.classList.contains('hidden')) {
      renderKModeHub(false);
    }
    triggerCloudSync();
  });
  await kmodeLibrary.init();
  syncKModeRegionOptions();

  accountService.subscribe(() => {
    updateAccountHeaderUI();
    updateRankPill();
  });
  const restoredAccount = await accountService.init();
  if (restoredAccount) {
    await applyRestoredAccountState(restoredAccount);
  } else {
    updateAccountHeaderUI();
    updateRankPill();
  }

  const handledHash = await checkIncomingHash();
  if (!handledHash) startUnlimitedRound(false);
}

init();
