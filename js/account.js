// kmuzix Cloud Account, Cross-Device Sync & PvP Ranked Matchmaking Engine
// - Username + Password authentication (no email confirmation needed)
// - Full Supabase Cloud mode (Auth + PostgreSQL RLS + Realtime Presence Matchmaking)
// - Built-in Local Vault fallback (WebCrypto salted SHA-256) so all Account & Ranked PvP
//   features work immediately before Supabase keys are added!

import {
  getActiveSupabaseConfig,
  saveRuntimeSupabaseConfig,
  clearRuntimeSupabaseConfig,
} from './supabaseConfig.js';
import { DEFAULT_STATS, DEFAULT_SETTINGS } from './storage.js';

const SUPABASE_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js',
  'https://unpkg.com/@supabase/supabase-js@2/dist/umd/supabase.min.js',
];

const LOCAL_ACCOUNTS_KEY = 'kmuzix_local_accounts_v1';
const LOCAL_SESSION_KEY = 'kmuzix_local_session_v1';
const LOCAL_MATCHES_KEY = 'kmuzix_local_ranked_matches_v1';

let supabaseSdkPromise = null;

function loadSupabaseSdk() {
  if (window.supabase?.createClient) return Promise.resolve(window.supabase);
  if (supabaseSdkPromise) return supabaseSdkPromise;

  supabaseSdkPromise = new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= SUPABASE_CDN_URLS.length) {
        supabaseSdkPromise = null;
        reject(new Error('Failed to load Supabase SDK'));
        return;
      }
      const script = document.createElement('script');
      script.src = SUPABASE_CDN_URLS[idx++];
      script.async = true;
      script.onload = () => {
        if (window.supabase?.createClient) resolve(window.supabase);
        else tryNext();
      };
      script.onerror = () => tryNext();
      document.head.appendChild(script);
    };
    tryNext();
  });
  return supabaseSdkPromise;
}

export function validateUsername(raw) {
  const clean = String(raw || '').trim().replace(/^@+/, '');
  if (clean.length < 3 || clean.length > 18) return { ok: false, reason: 'length', clean };
  if (!/^[a-zA-Z0-9_.]+$/.test(clean)) return { ok: false, reason: 'chars', clean };
  return { ok: true, clean, lower: clean.toLowerCase() };
}

export function validatePassword(raw) {
  const pw = String(raw || '');
  if (pw.length < 6) return { ok: false, reason: 'short' };
  if (pw.length > 72) return { ok: false, reason: 'long' };
  return { ok: true, pw };
}

function usernameToSyntheticEmail(lower) {
  return `${lower}@accounts.kmuzix.app`;
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  if (crypto?.subtle?.digest) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Minimal fallback for non-HTTPS origins
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

// ============================================================================
// Unified Account & Cloud Sync Service
// ============================================================================

export class AccountService {
  constructor() {
    this.mode = 'local'; // 'cloud' | 'local'
    this.client = null;
    this.user = null; // { id, username, avatar, mode, rankedElo, ... }
    this.listeners = new Set();
    this.syncTimer = null;
    this.isSyncing = false;
    this.lastSyncedAt = null;
    this._initPromise = null;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) {
      try {
        fn(this.user, this.mode);
      } catch {}
    }
  }

  isCloudConfigured() {
    const cfg = getActiveSupabaseConfig();
    return Boolean(cfg.url && cfg.anonKey);
  }

  isLoggedIn() {
    return Boolean(this.user?.id);
  }

  async ensureRealtimeClient() {
    if (this.client) return this.client;
    if (this._initPromise) {
      try {
        await this._initPromise;
      } catch {}
      if (this.client) return this.client;
    }
    const cfg = getActiveSupabaseConfig();
    if (!cfg.url || !cfg.anonKey) return null;
    try {
      const sdk = await loadSupabaseSdk();
      if (!this.client) {
        this.client = sdk.createClient(cfg.url, cfg.anonKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: false,
          },
          realtime: {
            params: { eventsPerSecond: 20 },
          },
        });
        this.mode = 'cloud';
      }
      return this.client;
    } catch {
      return null;
    }
  }

  init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._doInit();
    return this._initPromise;
  }

  async _doInit() {
    const cfg = getActiveSupabaseConfig();
    if (cfg.url && cfg.anonKey) {
      try {
        const sdk = await loadSupabaseSdk();
        this.client = sdk.createClient(cfg.url, cfg.anonKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: false,
          },
          realtime: {
            params: { eventsPerSecond: 20 },
          },
        });
        this.mode = 'cloud';

        const { data } = await this.client.auth.getSession();
        if (data?.session?.user) {
          const restored = await this._loadCloudProfile(data.session.user.id);
          if (restored) {
            this.user = restored.user;
            this.lastSyncedAt = Date.now();
            this.emit();
            return restored;
          }
        }
        this.emit();
        return null;
      } catch {
        // Fall back gracefully to local vault if cloud unreachable
        this.client = null;
        this.mode = 'local';
      }
    } else {
      this.client = null;
      this.mode = 'local';
    }

    // Restore local session if present
    const localSessionId = localStorage.getItem(LOCAL_SESSION_KEY);
    if (localSessionId) {
      const accounts = readLocalJson(LOCAL_ACCOUNTS_KEY, {});
      const acc = Object.values(accounts).find((a) => a.id === localSessionId);
      if (acc) {
        this.user = this._toPublicUser(acc, 'local');
        this.emit();
        return {
          user: this.user,
          stats: acc.stats || null,
          settings: acc.settings || null,
          kmodePlaylists: Array.isArray(acc.kmodePlaylists) ? acc.kmodePlaylists : null,
        };
      }
    }

    this.emit();
    return null;
  }

  async configureSupabase(url, anonKey) {
    if (!url || !anonKey) {
      clearRuntimeSupabaseConfig();
      this.client = null;
      this.mode = 'local';
      this.user = null;
      this.emit();
      return { ok: true, mode: 'local' };
    }

    saveRuntimeSupabaseConfig(url, anonKey);
    const sdk = await loadSupabaseSdk();
    const client = sdk.createClient(url.trim().replace(/\/+$/, ''), anonKey.trim(), {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });

    // Quick live health check against public.profiles table
    const { error } = await client.from('profiles').select('id').limit(1);
    if (error) {
      clearRuntimeSupabaseConfig();
      throw new Error(error.message || 'Could not reach Supabase profiles table');
    }

    this.client = client;
    this.mode = 'cloud';
    this.user = null;
    localStorage.removeItem(LOCAL_SESSION_KEY);
    const { data } = await this.client.auth.getSession();
    let restored = null;
    if (data?.session?.user) {
      restored = await this._loadCloudProfile(data.session.user.id);
      if (restored) this.user = restored.user;
    }
    this.emit();
    return { ok: true, mode: 'cloud', restored };
  }

  _toPublicUser(row, mode) {
    return {
      id: row.id,
      username: row.username,
      avatar: row.avatar || '🎧',
      mode,
      rankedElo: Number(row.ranked_elo ?? row.stats?.rankedElo ?? 1000),
      peakElo: Number(row.peak_elo ?? row.stats?.rankedPeakElo ?? 1000),
      rankedWins: Number(row.ranked_wins ?? row.stats?.rankedWins ?? 0),
      rankedLosses: Number(row.ranked_losses ?? row.stats?.rankedLosses ?? 0),
      rankedDraws: Number(row.ranked_draws ?? row.stats?.rankedDraws ?? 0),
      rankedStreak: Number(row.ranked_streak ?? row.stats?.rankedStreak ?? 0),
      placementPlayed: Number(row.placement_played ?? row.stats?.placementPlayed ?? 0),
    };
  }

  async _loadCloudProfile(userId) {
    if (!this.client || !userId) return null;
    const { data, error } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (error || !data) return null;

    const mergedStats = {
      ...structuredClone(DEFAULT_STATS),
      ...(data.stats_json || {}),
      rankedElo: data.ranked_elo,
      vsElo: data.ranked_elo,
      rankedPeakElo: data.peak_elo,
      vsPeakElo: Math.max(data.peak_elo, data.stats_json?.vsPeakElo || 1000),
      rankedWins: data.ranked_wins,
      rankedLosses: data.ranked_losses,
      rankedDraws: data.ranked_draws,
      rankedStreak: data.ranked_streak,
      bestRankedStreak: data.best_ranked_streak,
      placementPlayed: data.placement_played,
    };

    return {
      user: this._toPublicUser(data, 'cloud'),
      stats: mergedStats,
      settings: data.settings_json && Object.keys(data.settings_json).length ? data.settings_json : null,
      kmodePlaylists: Array.isArray(data.kmode_playlists_json) ? data.kmode_playlists_json : null,
    };
  }

  // --------------------------------------------------------------------------
  // Sign Up (Username + Password — Zero Email Verification!)
  // --------------------------------------------------------------------------
  async signUp({ username, password, avatar = '🎧', stats = null, settings = null, kmodePlaylists = [] }) {
    const uCheck = validateUsername(username);
    if (!uCheck.ok) throw new Error(uCheck.reason === 'length' ? 'ERR_USER_LEN' : 'ERR_USER_CHARS');
    const pCheck = validatePassword(password);
    if (!pCheck.ok) throw new Error('ERR_PASS_LEN');

    const initStats = { ...structuredClone(DEFAULT_STATS), ...(stats || {}) };
    const initSettings = { ...structuredClone(DEFAULT_SETTINGS), ...(settings || {}) };

    if (this.mode === 'cloud' && this.client) {
      // Check username uniqueness first
      const { data: taken } = await this.client
        .from('profiles')
        .select('id')
        .eq('username_lower', uCheck.lower)
        .maybeSingle();
      if (taken) throw new Error('ERR_USER_TAKEN');

      const email = usernameToSyntheticEmail(uCheck.lower);
      const { data: authData, error: authErr } = await this.client.auth.signUp({
        email,
        password: pCheck.pw,
        options: { data: { username: uCheck.clean, avatar } },
      });

      if (authErr) {
        if (/already registered/i.test(authErr.message)) throw new Error('ERR_USER_TAKEN');
        throw new Error(authErr.message || 'Sign up failed');
      }
      if (!authData?.session || !authData?.user) {
        throw new Error('ERR_CONFIRM_EMAIL_ON');
      }

      const row = {
        id: authData.user.id,
        username: uCheck.clean,
        username_lower: uCheck.lower,
        avatar: avatar || '🎧',
        ranked_elo: initStats.rankedElo || 1000,
        peak_elo: initStats.rankedPeakElo || 1000,
        ranked_wins: initStats.rankedWins || 0,
        ranked_losses: initStats.rankedLosses || 0,
        ranked_draws: initStats.rankedDraws || 0,
        ranked_streak: initStats.rankedStreak || 0,
        best_ranked_streak: initStats.bestRankedStreak || 0,
        placement_played: initStats.placementPlayed || 0,
        stats_json: initStats,
        settings_json: initSettings,
        kmode_playlists_json: Array.isArray(kmodePlaylists) ? kmodePlaylists : [],
      };

      const { error: profErr } = await this.client.from('profiles').upsert(row);
      if (profErr) throw new Error(profErr.message || 'Could not create profile');

      this.user = this._toPublicUser(row, 'cloud');
      this.lastSyncedAt = Date.now();
      this.emit();
      return { user: this.user, stats: initStats, settings: initSettings, kmodePlaylists };
    }

    // Local Vault Fallback (WebCrypto salted SHA-256)
    const accounts = readLocalJson(LOCAL_ACCOUNTS_KEY, {});
    if (accounts[uCheck.lower]) throw new Error('ERR_USER_TAKEN');

    const salt = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const passHash = await sha256Hex(`${salt}:${pCheck.pw}`);
    const localAcc = {
      id: `loc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      username: uCheck.clean,
      username_lower: uCheck.lower,
      avatar: avatar || '🎧',
      salt,
      passHash,
      ranked_elo: initStats.rankedElo || 1000,
      peak_elo: initStats.rankedPeakElo || 1000,
      ranked_wins: initStats.rankedWins || 0,
      ranked_losses: initStats.rankedLosses || 0,
      ranked_draws: initStats.rankedDraws || 0,
      ranked_streak: initStats.rankedStreak || 0,
      best_ranked_streak: initStats.bestRankedStreak || 0,
      placement_played: initStats.placementPlayed || 0,
      stats: initStats,
      settings: initSettings,
      kmodePlaylists: Array.isArray(kmodePlaylists) ? kmodePlaylists : [],
      createdAt: Date.now(),
    };
    accounts[uCheck.lower] = localAcc;
    writeLocalJson(LOCAL_ACCOUNTS_KEY, accounts);
    localStorage.setItem(LOCAL_SESSION_KEY, localAcc.id);

    this.user = this._toPublicUser(localAcc, 'local');
    this.lastSyncedAt = Date.now();
    this.emit();
    return { user: this.user, stats: initStats, settings: initSettings, kmodePlaylists };
  }

  // --------------------------------------------------------------------------
  // Sign In (Username + Password -> Restores Account Across Any Device!)
  // --------------------------------------------------------------------------
  async signIn({ username, password }) {
    const uCheck = validateUsername(username);
    if (!uCheck.ok) throw new Error('ERR_BAD_CREDS');
    const pCheck = validatePassword(password);
    if (!pCheck.ok) throw new Error('ERR_BAD_CREDS');

    if (this.mode === 'cloud' && this.client) {
      const email = usernameToSyntheticEmail(uCheck.lower);
      let { data, error } = await this.client.auth.signInWithPassword({
        email,
        password: pCheck.pw,
      });

      // Backward-compatible fallback for accounts registered before the KMuzix rename
      if (error || !data?.user) {
        const legacyEmail = `${uCheck.lower}@accounts.songpulse.app`;
        const legacyRes = await this.client.auth.signInWithPassword({
          email: legacyEmail,
          password: pCheck.pw,
        });
        if (!legacyRes.error && legacyRes.data?.user) {
          data = legacyRes.data;
          error = null;
        }
      }

      if (error || !data?.user) throw new Error('ERR_BAD_CREDS');

      const restored = await this._loadCloudProfile(data.user.id);
      if (!restored) throw new Error('ERR_BAD_CREDS');

      this.user = restored.user;
      this.lastSyncedAt = Date.now();
      this.emit();
      return restored;
    }

    // Local Vault Fallback
    const accounts = readLocalJson(LOCAL_ACCOUNTS_KEY, {});
    const acc = accounts[uCheck.lower];
    if (!acc) throw new Error('ERR_BAD_CREDS');
    const hash = await sha256Hex(`${acc.salt}:${pCheck.pw}`);
    if (hash !== acc.passHash) throw new Error('ERR_BAD_CREDS');

    localStorage.setItem(LOCAL_SESSION_KEY, acc.id);
    this.user = this._toPublicUser(acc, 'local');
    this.lastSyncedAt = Date.now();
    this.emit();
    return {
      user: this.user,
      stats: acc.stats || structuredClone(DEFAULT_STATS),
      settings: acc.settings || null,
      kmodePlaylists: Array.isArray(acc.kmodePlaylists) ? acc.kmodePlaylists : null,
    };
  }

  async signOut() {
    clearTimeout(this.syncTimer);
    if (this.mode === 'cloud' && this.client) {
      try {
        await this.client.auth.signOut();
      } catch {}
    }
    localStorage.removeItem(LOCAL_SESSION_KEY);
    this.user = null;
    this.emit();
  }

  // --------------------------------------------------------------------------
  // Cross-Device Automatic Sync (Stats + Ranked ELO + Settings + KMode)
  // --------------------------------------------------------------------------
  scheduleSync(payloadGetter, delayMs = 1200) {
    if (!this.isLoggedIn()) return;
    clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      const payload = typeof payloadGetter === 'function' ? payloadGetter() : payloadGetter;
      if (payload) this.syncNow(payload).catch(() => {});
    }, delayMs);
  }

  async syncNow({ avatar = null, stats = null, settings = null, kmodePlaylists = null } = {}) {
    if (!this.isLoggedIn()) return false;
    this.isSyncing = true;

    try {
      const nextAvatar = avatar || this.user.avatar || '🎧';
      const st = stats || {};

      if (this.mode === 'cloud' && this.client) {
        const updateRow = {
          avatar: nextAvatar,
          ranked_elo: Number(st.rankedElo ?? this.user.rankedElo ?? 1000),
          peak_elo: Number(st.rankedPeakElo ?? this.user.peakElo ?? 1000),
          ranked_wins: Number(st.rankedWins ?? this.user.rankedWins ?? 0),
          ranked_losses: Number(st.rankedLosses ?? this.user.rankedLosses ?? 0),
          ranked_draws: Number(st.rankedDraws ?? this.user.rankedDraws ?? 0),
          ranked_streak: Number(st.rankedStreak ?? this.user.rankedStreak ?? 0),
          best_ranked_streak: Number(st.bestRankedStreak ?? 0),
          placement_played: Number(st.placementPlayed ?? this.user.placementPlayed ?? 0),
        };
        if (stats) updateRow.stats_json = stats;
        if (settings) updateRow.settings_json = settings;
        if (Array.isArray(kmodePlaylists)) updateRow.kmode_playlists_json = kmodePlaylists;

        const { error } = await this.client
          .from('profiles')
          .update(updateRow)
          .eq('id', this.user.id);
        if (error) return false;

        this.user = {
          ...this.user,
          avatar: nextAvatar,
          rankedElo: updateRow.ranked_elo,
          peakElo: updateRow.peak_elo,
          rankedWins: updateRow.ranked_wins,
          rankedLosses: updateRow.ranked_losses,
          rankedDraws: updateRow.ranked_draws,
          rankedStreak: updateRow.ranked_streak,
          placementPlayed: updateRow.placement_played,
        };
      } else {
        const accounts = readLocalJson(LOCAL_ACCOUNTS_KEY, {});
        const lower = this.user.username.toLowerCase();
        const acc = accounts[lower];
        if (acc) {
          acc.avatar = nextAvatar;
          if (stats) {
            acc.stats = stats;
            acc.ranked_elo = stats.rankedElo ?? acc.ranked_elo;
            acc.peak_elo = stats.rankedPeakElo ?? acc.peak_elo;
            acc.ranked_wins = stats.rankedWins ?? acc.ranked_wins;
            acc.ranked_losses = stats.rankedLosses ?? acc.ranked_losses;
            acc.ranked_draws = stats.rankedDraws ?? acc.ranked_draws;
            acc.ranked_streak = stats.rankedStreak ?? acc.ranked_streak;
            acc.best_ranked_streak = stats.bestRankedStreak ?? acc.best_ranked_streak;
            acc.placement_played = stats.placementPlayed ?? acc.placement_played;
          }
          if (settings) acc.settings = settings;
          if (Array.isArray(kmodePlaylists)) acc.kmodePlaylists = kmodePlaylists;
          writeLocalJson(LOCAL_ACCOUNTS_KEY, accounts);
          this.user = this._toPublicUser(acc, 'local');
        }
      }

      this.lastSyncedAt = Date.now();
      this.emit();
      return true;
    } finally {
      this.isSyncing = false;
    }
  }

  // --------------------------------------------------------------------------
  // Official PvP Ranked Match Recording, Global Leaderboard & Match History
  // --------------------------------------------------------------------------
  async recordRankedMatch({
    roomCode,
    region = 'all',
    myScore = 0,
    oppAccountId = null,
    oppName = 'Opponent',
    oppAvatar = '⚡',
    oppElo = 1000,
    oppEloDelta = null,
    oppScore = 0,
    outcome = 'win',
    eloBefore = 1000,
    eloDelta = 0,
    roundsCount = 7,
    forfeit = false,
    isHost = true,
  }) {
    const validOppUuid = oppAccountId && /^[0-9a-f-]{36}$/i.test(oppAccountId) ? oppAccountId : null;
    const computedOppDelta =
      typeof oppEloDelta === 'number'
        ? oppEloDelta
        : outcome === 'win'
        ? -Math.abs(eloDelta)
        : outcome === 'loss'
        ? Math.abs(eloDelta)
        : 0;

    const entry = {
      id: `rm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      room_code: roomCode || 'RANKED',
      region,
      player_a_id: this.user?.id || null,
      player_a_name: this.user?.username || 'You',
      player_a_avatar: this.user?.avatar || '🎧',
      player_a_score: myScore,
      player_a_elo_before: eloBefore,
      player_a_elo_delta: eloDelta,
      player_b_id: validOppUuid,
      player_b_name: oppName,
      player_b_avatar: oppAvatar,
      player_b_score: oppScore,
      player_b_elo_before: oppElo,
      player_b_elo_delta: computedOppDelta,
      winner_id: outcome === 'win' ? this.user?.id || 'me' : outcome === 'loss' ? validOppUuid || 'opp' : null,
      rounds_count: roundsCount,
      forfeit: Boolean(forfeit),
      outcome,
      created_at: new Date().toISOString(),
    };

    // Always store locally for instant offline viewing
    const localList = readLocalJson(LOCAL_MATCHES_KEY, []);
    localList.unshift(entry);
    writeLocalJson(LOCAL_MATCHES_KEY, localList.slice(0, 30));

    // In Supabase Cloud mode, let Host (or Forfeit survivor, or signed-in Guest when Host isn't logged in) write canonical row
    const shouldWriteCloud = isHost || forfeit || !validOppUuid;
    if (this.mode === 'cloud' && this.client && this.isLoggedIn() && shouldWriteCloud) {
      try {
        await this.client.from('ranked_matches').insert({
          room_code: entry.room_code,
          region: entry.region,
          player_a_id: this.user.id,
          player_a_name: entry.player_a_name,
          player_a_avatar: entry.player_a_avatar,
          player_a_score: entry.player_a_score,
          player_a_elo_before: entry.player_a_elo_before,
          player_a_elo_delta: entry.player_a_elo_delta,
          player_b_id: validOppUuid,
          player_b_name: entry.player_b_name,
          player_b_avatar: entry.player_b_avatar,
          player_b_score: entry.player_b_score,
          player_b_elo_before: entry.player_b_elo_before,
          player_b_elo_delta: entry.player_b_elo_delta,
          winner_id:
            outcome === 'win'
              ? this.user.id
              : outcome === 'loss' && validOppUuid
              ? validOppUuid
              : null,
          rounds_count: entry.rounds_count,
          forfeit: entry.forfeit,
        });
      } catch {}
    }

    return entry;
  }

  async fetchGlobalLeaderboard(limit = 50) {
    if (this.mode === 'cloud' && this.client) {
      try {
        const { data, error } = await this.client
          .from('profiles')
          .select('id, username, avatar, ranked_elo, peak_elo, ranked_wins, ranked_losses, ranked_draws, ranked_streak, placement_played')
          .order('ranked_elo', { ascending: false })
          .order('ranked_wins', { ascending: false })
          .limit(limit);
        if (!error && Array.isArray(data)) {
          return { source: 'cloud', rows: data };
        }
      } catch {}
    }

    // Local accounts leaderboard fallback
    const accounts = Object.values(readLocalJson(LOCAL_ACCOUNTS_KEY, {}))
      .map((a) => ({
        id: a.id,
        username: a.username,
        avatar: a.avatar || '🎧',
        ranked_elo: Number(a.ranked_elo ?? a.stats?.rankedElo ?? 1000),
        peak_elo: Number(a.peak_elo ?? a.stats?.rankedPeakElo ?? 1000),
        ranked_wins: Number(a.ranked_wins ?? a.stats?.rankedWins ?? 0),
        ranked_losses: Number(a.ranked_losses ?? a.stats?.rankedLosses ?? 0),
        ranked_draws: Number(a.ranked_draws ?? a.stats?.rankedDraws ?? 0),
        ranked_streak: Number(a.ranked_streak ?? a.stats?.rankedStreak ?? 0),
        placement_played: Number(a.placement_played ?? a.stats?.placementPlayed ?? 0),
      }))
      .sort((a, b) => b.ranked_elo - a.ranked_elo || b.ranked_wins - a.ranked_wins)
      .slice(0, limit);

    return { source: 'local', rows: accounts };
  }

  async fetchRecentMatches(limit = 12) {
    if (this.mode === 'cloud' && this.client && this.isLoggedIn()) {
      try {
        const uid = this.user.id;
        const { data, error } = await this.client
          .from('ranked_matches')
          .select('*')
          .or(`player_a_id.eq.${uid},player_b_id.eq.${uid}`)
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && Array.isArray(data)) {
          return data.map((m) => {
            const amA = m.player_a_id === uid;
            const myScore = amA ? m.player_a_score : m.player_b_score;
            const oppScore = amA ? m.player_b_score : m.player_a_score;
            const delta = amA ? m.player_a_elo_delta : m.player_b_elo_delta;
            const outcome =
              m.winner_id === uid ? 'win' : m.winner_id && m.winner_id !== uid ? 'loss' : myScore > oppScore ? 'win' : myScore < oppScore ? 'loss' : 'draw';
            return {
              id: m.id,
              roomCode: m.room_code,
              region: m.region,
              oppName: amA ? m.player_b_name : m.player_a_name,
              oppAvatar: amA ? m.player_b_avatar : m.player_a_avatar,
              myScore,
              oppScore,
              eloDelta: delta,
              outcome,
              forfeit: Boolean(m.forfeit),
              createdAt: m.created_at,
            };
          });
        }
      } catch {}
    }

    const local = readLocalJson(LOCAL_MATCHES_KEY, []);
    const uid = this.user?.id || null;
    return local
      .filter((m) => !uid || m.player_a_id === uid || m.player_a_id === null)
      .slice(0, limit)
      .map((m) => ({
        id: m.id,
        roomCode: m.room_code,
        region: m.region,
        oppName: m.player_b_name,
        oppAvatar: m.player_b_avatar,
        myScore: m.player_a_score,
        oppScore: m.player_b_score,
        eloDelta: m.player_a_elo_delta,
        outcome: m.outcome || (m.player_a_score > m.player_b_score ? 'win' : m.player_a_score < m.player_b_score ? 'loss' : 'draw'),
        forfeit: Boolean(m.forfeit),
        createdAt: m.created_at,
      }));
  }
}

// ============================================================================
// Supabase Realtime Presence PvP Ranked Auto-Matchmaker
// ============================================================================

export class RankedMatchmaker {
  constructor() {
    this.channel = null;
    this.searching = false;
    this.pairingLock = false;
    this.tickTimer = null;
    this.startedAt = 0;
    this.myTicket = null;
    this.onUpdate = () => {};
    this.onMatched = () => {};
    this.onError = () => {};
  }

  isSearching() {
    return this.searching;
  }

  async start({ region = 'all', userId, username, avatar, elo = 1000, createHostRoom }) {
    this.cancel();
    if (accountService.mode !== 'cloud' || !accountService.client) {
      throw new Error('CLOUD_REQUIRED');
    }

    this.searching = true;
    this.pairingLock = false;
    this.startedAt = Date.now();
    this.myTicket = {
      userId: String(userId || `anon_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
      username: username || 'Player',
      avatar: avatar || '🎧',
      elo: Number(elo || 1000),
      region,
      joinedAt: Date.now(),
    };

    const channelName = `kmuzix:ranked_queue:${region}`;
    const channel = accountService.client.channel(channelName, {
      config: { presence: { key: this.myTicket.userId } },
    });
    this.channel = channel;

    const getEloTolerance = () => {
      const sec = (Date.now() - this.startedAt) / 1000;
      if (sec < 8) return 180;
      if (sec < 18) return 400;
      return 9999;
    };

    const inspectQueue = async () => {
      if (!this.searching || this.pairingLock || !this.channel) return;
      const pres = this.channel.presenceState();
      const players = [];
      Object.values(pres).forEach((entries) => {
        if (Array.isArray(entries) && entries[0]) players.push(entries[0]);
      });

      const elapsedSec = Math.floor((Date.now() - this.startedAt) / 1000);
      const tol = getEloTolerance();
      this.onUpdate({
        queueCount: players.length,
        elapsedSec,
        eloRange: tol >= 9000 ? 'ANY' : `±${tol}`,
      });

      // Deterministic sorted queue prevents 3-player split-brain (pair adjacent compatible players)
      const sortedAll = [...players].sort((a, b) => String(a.userId).localeCompare(String(b.userId)));
      const candidates = sortedAll
        .filter((p) => p.userId !== this.myTicket.userId)
        .filter((p) => Math.abs((p.elo || 1000) - this.myTicket.elo) <= tol)
        .sort((a, b) => Math.abs(a.elo - this.myTicket.elo) - Math.abs(b.elo - this.myTicket.elo));

      if (!candidates.length) return;
      const opp = candidates[0];

      // Deterministic Host election: lexicographically smaller userId opens room & broadcasts match!
      if (String(this.myTicket.userId) < String(opp.userId)) {
        this.pairingLock = true;
        try {
          const roomCode = await createHostRoom(region);
          const payload = {
            hostUserId: this.myTicket.userId,
            hostName: this.myTicket.username,
            hostAvatar: this.myTicket.avatar,
            hostElo: this.myTicket.elo,
            guestUserId: opp.userId,
            guestName: opp.username,
            guestAvatar: opp.avatar,
            guestElo: opp.elo,
            roomCode,
            region,
          };
          // Send twice spaced 250ms apart to guarantee delivery before channel cleanup
          if (this.channel) {
            await this.channel.send({ type: 'broadcast', event: 'match_found', payload });
            setTimeout(() => {
              if (this.channel === channel) {
                channel.send({ type: 'broadcast', event: 'match_found', payload }).catch(() => {});
              }
            }, 250);
          }
          setTimeout(() => {
            if (this.channel === channel) this.cancel();
          }, 600);
          this.searching = false;
          clearInterval(this.tickTimer);
          this.tickTimer = null;
          this.onMatched({
            role: 'host',
            roomCode,
            region,
            opponent: { name: opp.username, avatar: opp.avatar, elo: opp.elo },
          });
        } catch (err) {
          this.pairingLock = false;
          this.onError(err);
        }
      }
    };

    channel
      .on('presence', { event: 'sync' }, () => {
        inspectQueue();
      })
      .on('broadcast', { event: 'match_found' }, ({ payload }) => {
        if (!this.searching || this.pairingLock || !payload) return;
        if (payload.guestUserId === this.myTicket.userId) {
          this.pairingLock = true;
          this.cancel();
          this.onMatched({
            role: 'guest',
            roomCode: payload.roomCode,
            region: payload.region,
            opponent: { name: payload.hostName, avatar: payload.hostAvatar, elo: payload.hostElo },
          });
        }
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await channel.track(this.myTicket);
          inspectQueue();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          if (this.searching) {
            this.cancel();
            this.onError(new Error('QUEUE_CONNECT_FAILED'));
          }
        }
      });

    this.tickTimer = setInterval(() => inspectQueue(), 1000);
  }

  cancel() {
    this.searching = false;
    this.pairingLock = false;
    clearInterval(this.tickTimer);
    this.tickTimer = null;
    if (this.channel && accountService.client) {
      try {
        accountService.client.removeChannel(this.channel);
      } catch {}
    }
    this.channel = null;
  }
}

export const accountService = new AccountService();
export const rankedMatchmaker = new RankedMatchmaker();
