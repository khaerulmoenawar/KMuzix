// Real-Time Online Multiplayer Engine (Host-Authoritative WebRTC P2P via PeerJS)
// Supports:
//  - Online 1v1 Head-to-Head Duel & 2–16 Player Online Party Rooms
//  - 3 Rulesets: Speed Race, First-to-Buzz, Knockout Royale
//  - Zero-spoiler host-authoritative answer validation (titles/art never sent until round end!)
//  - Synchronized audio pre-buffering barrier + 3-2-1 countdown + clock offset compensation
//  - Live telemetry (typing, stage progression, warm artist, latency ping, floating reactions)
//  - Deep-link room invites (#room=XXXXXX) + instant Rematch

import { STAGES, DIFF_MULTIPLIERS, evaluateGuess } from './scoring.js';

const PEERJS_URLS = [
  'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js',
  'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js',
];

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:global.stun.twilio.com:3478' },
  ],
};

const ROOM_PREFIX = 'songpulse-v2-rm-';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PLAYER_COLORS = [
  '#f5a623', '#26cf84', '#38bdf8', '#e5534b',
  '#f97316', '#ec4899', '#a3e635', '#eab308',
  '#14b8a6', '#fb7185', '#60a5fa', '#facc15',
];

let peerLoaderPromise = null;

function loadPeerJS() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (peerLoaderPromise) return peerLoaderPromise;

  peerLoaderPromise = new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= PEERJS_URLS.length) {
        peerLoaderPromise = null;
        reject(new Error('Failed to load WebRTC P2P library'));
        return;
      }
      const script = document.createElement('script');
      script.src = PEERJS_URLS[idx++];
      script.async = true;
      script.onload = () => {
        if (window.Peer) resolve(window.Peer);
        else tryNext();
      };
      script.onerror = () => tryNext();
      document.head.appendChild(script);
    };
    tryNext();
  });
  return peerLoaderPromise;
}

export function generateRoomCode() {
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

export function sanitizeRoomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/^.*#(?:ROOM|RANKED)=/i, '')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function buildRoomInviteLink(code) {
  const url = new URL(window.location.href);
  url.hash = `room=${code}`;
  return url.toString();
}

export function buildRankedInviteLink(code) {
  const url = new URL(window.location.href);
  url.hash = `ranked=${code}`;
  return url.toString();
}

export function extractRoomCodeFromHash(hashStr) {
  const m = String(hashStr || '').match(/room=([A-Za-z0-9]{4,8})/i);
  return m ? sanitizeRoomCode(m[1]) : null;
}

export function extractRankedCodeFromHash(hashStr) {
  const m = String(hashStr || '').match(/ranked=([A-Za-z0-9]{4,8})/i);
  return m ? sanitizeRoomCode(m[1]) : null;
}

export class OnlineRoomManager {
  constructor() {
    this.peer = null;
    this.isHost = false;
    this.myId = null;
    this.roomCode = null;
    this.clockOffsetMs = 0; // hostTime - localTime

    // Host-side peer connections map: peerId -> DataConnection
    this.guestConns = new Map();
    // Guest-side connection to host
    this.hostConn = null;

    // Shared synced state
    this.state = null;

    // Host-only secret queue of full track objects (never exposed early!)
    this.secretTracks = [];
    this.roundTimerHandle = null;
    this.buzzIntervalHandle = null;
    this.countdownHandle = null;
    this.audioBarrierHandle = null;
    this.autoNextHandle = null;
    this.pingIntervalHandle = null;
    this.buzzLockoutUntil = new Map();

    // Event hooks assigned by app controller
    this.onStateChange = () => {};
    this.onReaction = () => {};
    this.onGuessFeedback = () => {};
    this.onSystemNotice = () => {};
    this.onDisconnect = () => {};
    this.onGuestJoined = () => {};

    if (typeof window !== 'undefined') {
      const onUnload = () => this._notifyAbruptExit();
      window.addEventListener('pagehide', onUnload);
      window.addEventListener('beforeunload', onUnload);
    }
  }

  _notifyAbruptExit() {
    if (!this.state) return;
    if (this.isHost) {
      this.guestConns.forEach((c) => {
        try {
          if (c.open) c.send({ type: 'HOST_LEAVE' });
          c.close();
        } catch {}
      });
    } else if (this.hostConn) {
      try {
        if (this.hostConn.open) this.hostConn.send({ type: 'PLAYER_LEAVE' });
        this.hostConn.close();
      } catch {}
    }
  }

  isActive() {
    return Boolean(this.peer && this.state);
  }

  getNowSynced() {
    return Date.now() + (this.isHost ? 0 : this.clockOffsetMs);
  }

  getMe() {
    return this.state?.players?.find((p) => p.id === this.myId) || null;
  }

  getOpponents() {
    return (this.state?.players || []).filter((p) => p.id !== this.myId);
  }

  // --------------------------------------------------------------------------
  // Host: Create Online Room (Casual or Official PvP Ranked)
  // --------------------------------------------------------------------------
  async createRoom({ profile, elo = 1000, accountId = null, config = {} }) {
    this.leave();
    const Peer = await loadPeerJS();
    const code = generateRoomCode();
    const peerId = `${ROOM_PREFIX}${code}`;

    return new Promise((resolve, reject) => {
      let settled = false;
      const peer = new Peer(peerId, { config: ICE_CONFIG, debug: 0 });
      this.peer = peer;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.leave();
          reject(new Error('Connection to signaling server timed out'));
        }
      }, 12000);

      peer.on('open', (id) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.isHost = true;
        this.myId = id;
        this.roomCode = code;

        const isRanked = Boolean(config.ranked);
        const mergedConfig = {
          ranked: isRanked,
          autoStartOnPair: Boolean(config.autoStartOnPair),
          format: isRanked ? 'duel' : config.format || 'duel',
          ruleset: isRanked ? 'race' : config.ruleset || 'race',
          rounds: isRanked ? Number(config.rounds || 7) : Number(config.rounds || 5),
          roundSeconds: isRanked ? Number(config.roundSeconds || 25) : Number(config.roundSeconds || 30),
          region: config.region || 'all',
          genre: config.genre || 'all',
          difficulty: isRanked ? 'all' : config.difficulty || 'all',
          customArtistName: config.customArtistName || null,
          easySearch: config.easySearch !== false,
        };

        this.state = {
          code,
          hostId: id,
          phase: 'lobby',
          config: mergedConfig,
          roundIndex: 0,
          totalRounds: mergedConfig.rounds,
          countdownValue: 3,
          roundStartedAt: null,
          roundEndsAt: null,
          nextRoundAt: null,
          suddenDeathTriggered: false,
          syncedBuzzStage: 0,
          currentTrackPublic: null,
          currentTrackRevealed: null,
          roundWinnerId: null,
          forfeitWinnerId: null,
          players: [
            this._makePlayer({
              id,
              accountId,
              name: profile.name || 'Host',
              avatar: profile.avatar || '🎧',
              elo,
              isHost: true,
              colorIdx: 0,
            }),
          ],
          roundHistory: [],
        };

        this._startHostHeartbeat();
        this._emitState();
        resolve(this.state);
      });

      peer.on('connection', (conn) => this._handleIncomingGuest(conn));

      peer.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this.leave();
          reject(err);
        } else {
          this.onSystemNotice('peer_error', err?.type || 'error');
        }
      });
    });
  }

  // --------------------------------------------------------------------------
  // Guest: Join Existing Room by 6-char Code
  // --------------------------------------------------------------------------
  async joinRoom({ code, profile, elo = 1000, accountId = null }) {
    this.leave();
    const cleanCode = sanitizeRoomCode(code);
    if (cleanCode.length < 4) throw new Error('Invalid room code');

    const Peer = await loadPeerJS();
    const hostPeerId = `${ROOM_PREFIX}${cleanCode}`;

    return new Promise((resolve, reject) => {
      let settled = false;
      const peer = new Peer(undefined, { config: ICE_CONFIG, debug: 0 });
      this.peer = peer;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.leave();
          reject(new Error('Room not found or host unreachable'));
        }
      }, 13000);

      peer.on('open', (myId) => {
        this.isHost = false;
        this.myId = myId;
        this.roomCode = cleanCode;

        const conn = peer.connect(hostPeerId, { reliable: true });
        this.hostConn = conn;

        conn.on('open', () => {
          conn.send({
            type: 'JOIN_HELLO',
            accountId,
            name: profile.name || 'Guest',
            avatar: profile.avatar || '🔥',
            elo,
            sentAt: Date.now(),
          });
        });

        conn.on('data', (msg) => {
          if (msg?.type === 'JOIN_REJECTED') {
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              this.leave();
              reject(new Error(msg.reason || 'Room full or already in progress'));
            }
            return;
          }
          if (msg?.type === 'ROOM_STATE') {
            if (typeof msg.serverTime === 'number') {
              this.clockOffsetMs = msg.serverTime - Date.now();
            }
            this.state = msg.state;
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              resolve(this.state);
            }
            this._emitState();
            return;
          }
          if (msg?.type === 'PONG') {
            const rtt = Math.max(1, Date.now() - msg.clientSentAt);
            this.clockOffsetMs = msg.serverTime + rtt / 2 - Date.now();
            conn.send({ type: 'PING_REPORT', pingMs: Math.round(rtt / 2) });
            return;
          }
          if (msg?.type === 'REACTION') {
            this.onReaction(msg);
            return;
          }
          if (msg?.type === 'GUESS_FEEDBACK') {
            this.onGuessFeedback(msg);
            return;
          }
          if (msg?.type === 'HOST_LEAVE') {
            handleHostDropped();
            return;
          }
        });

        let hostDroppedHandled = false;
        const handleHostDropped = () => {
          if (hostDroppedHandled) return;
          hostDroppedHandled = true;
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error('Disconnected from host'));
          } else {
            const snap = this.state ? structuredClone(this.state) : null;
            const myPrevId = this.myId;
            const wasMidRanked =
              Boolean(snap?.config?.ranked) &&
              snap.phase !== 'lobby' &&
              snap.phase !== 'finished';
            this.leave(false);
            this.onDisconnect(wasMidRanked ? 'ranked_host_forfeit' : 'host_left', snap, myPrevId);
          }
        };

        conn.on('close', handleHostDropped);
        conn.peerConnection?.addEventListener?.('iceconnectionstatechange', () => {
          const st = conn.peerConnection?.iceConnectionState;
          if (st === 'failed' || st === 'closed' || st === 'disconnected') {
            setTimeout(() => {
              const st2 = conn.peerConnection?.iceConnectionState;
              if (!conn.open || st2 === 'failed' || st2 === 'closed' || st2 === 'disconnected') {
                handleHostDropped();
              }
            }, 1200);
          }
        });

        conn.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            this.leave();
            reject(err);
          }
        });
      });

      peer.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this.leave();
          reject(err);
        }
      });
    });
  }

  _makePlayer({ id, accountId = null, name, avatar, elo, isHost, colorIdx }) {
    return {
      id,
      accountId: accountId || null,
      name: String(name || 'Player').trim().slice(0, 18) || 'Player',
      avatar: avatar || '🎧',
      color: PLAYER_COLORS[colorIdx % PLAYER_COLORS.length],
      isHost: Boolean(isHost),
      ready: Boolean(isHost),
      connected: true,
      pingMs: isHost ? 0 : 35,
      elo: Number(elo || 1000),
      score: 0,
      wins: 0,
      streak: 0,
      lives: 2,
      eliminated: false,
      stageIndex: 0,
      status: 'waiting',
      solvedAtMs: null,
      solvedStage: null,
      roundPoints: 0,
      wrongCount: 0,
    };
  }

  _handleIncomingGuest(conn) {
    conn.on('data', (msg) => {
      if (!this.state || !this.isHost) return;
      const pid = conn.peer;

      if (msg?.type === 'JOIN_HELLO') {
        const maxPlayers = this.state.config.format === 'duel' ? 2 : 16;
        const activeCount = this.state.players.filter((p) => p.connected).length;
        if (this.state.phase !== 'lobby') {
          conn.send({ type: 'JOIN_REJECTED', reason: 'Match already started' });
          setTimeout(() => conn.close(), 120);
          return;
        }
        if (activeCount >= maxPlayers) {
          conn.send({ type: 'JOIN_REJECTED', reason: 'Room is full' });
          setTimeout(() => conn.close(), 120);
          return;
        }

        this.guestConns.set(pid, conn);
        const existing = this.state.players.find((p) => p.id === pid);
        if (existing) {
          existing.connected = true;
          existing.accountId = msg.accountId || existing.accountId;
          existing.name = String(msg.name || existing.name).slice(0, 18);
          existing.avatar = msg.avatar || existing.avatar;
        } else {
          this.state.players.push(
            this._makePlayer({
              id: pid,
              accountId: msg.accountId || null,
              name: msg.name,
              avatar: msg.avatar,
              elo: msg.elo,
              isHost: false,
              colorIdx: this.state.players.length,
            })
          );
        }
        this._broadcastState();
        this.onGuestJoined(this.state);
        return;
      }

      if (msg?.type === 'PING') {
        conn.send({ type: 'PONG', clientSentAt: msg.clientSentAt, serverTime: Date.now() });
        return;
      }

      if (msg?.type === 'PING_REPORT') {
        const p = this.state.players.find((x) => x.id === pid);
        if (p) {
          p.pingMs = Math.max(1, Math.min(999, Number(msg.pingMs || 25)));
          this._broadcastState();
        }
        return;
      }

      if (msg?.type === 'PLAYER_LEAVE') {
        this._handleGuestDisconnect(pid);
        return;
      }

      this._processPlayerAction(pid, msg);
    });

    conn.on('close', () => this._handleGuestDisconnect(conn.peer));
    conn.peerConnection?.addEventListener?.('iceconnectionstatechange', () => {
      const st = conn.peerConnection?.iceConnectionState;
      if (st === 'failed' || st === 'closed' || st === 'disconnected') {
        setTimeout(() => {
          const st2 = conn.peerConnection?.iceConnectionState;
          if (!conn.open || st2 === 'failed' || st2 === 'closed' || st2 === 'disconnected') {
            this._handleGuestDisconnect(conn.peer);
          }
        }, 1200);
      }
    });
  }

  _handleGuestDisconnect(peerId) {
    const conn = this.guestConns.get(peerId);
    if (conn) {
      this.guestConns.delete(peerId);
      try {
        conn.close();
      } catch {}
    }
    if (!this.state) return;
    const p = this.state.players.find((x) => x.id === peerId);
    if (!p || !p.connected) return;

    if (this.state.phase === 'lobby') {
      this.state.players = this.state.players.filter((x) => x.id !== peerId);
      this._broadcastState();
    } else {
      p.connected = false;
      // In Official PvP Ranked, mid-match disconnect awards forfeit victory to remaining player!
      if (this.state.config.ranked && this.state.phase !== 'finished') {
        this.state.forfeitWinnerId = this.myId;
        this._finishMatch();
        return;
      }
      if (this.state.phase === 'playing' && p.status !== 'solved') {
        p.status = 'failed';
        this._checkRoundCompletion();
      }
      this._broadcastState();
    }
  }

  _startHostHeartbeat() {
    clearInterval(this.pingIntervalHandle);
    this.pingIntervalHandle = setInterval(() => {
      if (!this.isHost || !this.state) return;
      this.guestConns.forEach((conn, peerId) => {
        const ice = conn.peerConnection?.iceConnectionState;
        if (!conn.open || ice === 'failed' || ice === 'closed' || ice === 'disconnected') {
          this._handleGuestDisconnect(peerId);
          return;
        }
        try {
          conn.send({ type: 'ROOM_STATE', state: this.state, serverTime: Date.now() });
        } catch {
          this._handleGuestDisconnect(peerId);
        }
      });
    }, 2000);
  }

  _broadcastState() {
    if (!this.isHost || !this.state) return;
    const payload = { type: 'ROOM_STATE', state: this.state, serverTime: Date.now() };
    this.guestConns.forEach((conn) => {
      if (conn.open) {
        try {
          conn.send(payload);
        } catch {}
      }
    });
    this._emitState();
  }

  _emitState() {
    if (this.state) this.onStateChange(this.state);
  }

  _sendToHost(msg) {
    if (this.isHost) {
      this._processPlayerAction(this.myId, msg);
    } else if (this.hostConn?.open) {
      this.hostConn.send(msg);
    }
  }

  // --------------------------------------------------------------------------
  // Public Client Actions (Work Identically for Host & Guest!)
  // --------------------------------------------------------------------------

  updateConfig(partial) {
    if (!this.isHost || !this.state || this.state.phase !== 'lobby') return;
    this.state.config = { ...this.state.config, ...partial };
    this.state.totalRounds = Number(this.state.config.rounds || 5);
    this._broadcastState();
  }

  toggleReady() {
    this._sendToHost({ type: 'TOGGLE_READY' });
  }

  notifyAudioReady(roundIndex) {
    this._sendToHost({ type: 'AUDIO_READY', roundIndex });
  }

  notifyTyping(isTyping) {
    this._sendToHost({ type: 'TYPING', isTyping: Boolean(isTyping) });
  }

  submitGuess(candidate) {
    this._sendToHost({ type: 'GUESS', candidate });
  }

  requestSkip() {
    this._sendToHost({ type: 'SKIP' });
  }

  sendReaction(emoji) {
    const me = this.getMe();
    if (!me) return;
    const payload = {
      type: 'REACTION',
      emoji,
      fromId: me.id,
      fromName: me.name,
      fromAvatar: me.avatar,
      color: me.color,
      ts: Date.now(),
    };
    if (this.isHost) {
      this.onReaction(payload);
      this.guestConns.forEach((c) => c.open && c.send(payload));
    } else if (this.hostConn?.open) {
      this.hostConn.send(payload);
    }
  }

  // Host starts the match with a pre-picked list of full verified track objects
  startMatch(trackList) {
    if (!this.isHost || !this.state) return;
    if (!trackList || !trackList.length) return;
    this._clearAllTimers();

    this.secretTracks = trackList.slice(0, this.state.config.rounds);
    this.state.totalRounds = this.secretTracks.length;
    this.state.roundIndex = 0;
    this.state.roundHistory = [];

    const startLives = this.state.config.ruleset === 'knockout' ? 2 : 99;
    this.state.players.forEach((p) => {
      p.score = 0;
      p.wins = 0;
      p.streak = 0;
      p.lives = startLives;
      p.eliminated = false;
      p.stageIndex = 0;
      p.status = 'waiting';
      p.solvedAtMs = null;
      p.solvedStage = null;
      p.roundPoints = 0;
      p.wrongCount = 0;
    });

    this._beginHostRound(0);
  }

  triggerNextRoundNow() {
    if (!this.isHost || !this.state || this.state.phase !== 'round_result') return;
    clearTimeout(this.autoNextHandle);
    this._advanceOrFinish();
  }

  rematchToLobby() {
    if (!this.isHost || !this.state) return;
    this._clearAllTimers();
    this.state.phase = 'lobby';
    this.state.currentTrackPublic = null;
    this.state.currentTrackRevealed = null;
    this.state.roundHistory = [];
    this.state.players = this.state.players.filter((p) => p.connected);
    this.state.players.forEach((p) => {
      p.ready = p.isHost;
      p.score = 0;
      p.wins = 0;
      p.streak = 0;
      p.eliminated = false;
      p.status = 'waiting';
    });
    this._broadcastState();
  }

  // --------------------------------------------------------------------------
  // Host Authoritative State Machine
  // --------------------------------------------------------------------------

  _beginHostRound(idx) {
    this._clearAllTimers();
    const track = this.secretTracks[idx];
    if (!track) {
      this._finishMatch();
      return;
    }

    this.buzzLockoutUntil.clear();
    this.state.roundIndex = idx;
    this.state.phase = 'loading';
    this.state.countdownValue = 3;
    this.state.suddenDeathTriggered = false;
    this.state.syncedBuzzStage = 0;
    this.state.roundWinnerId = null;
    this.state.roundStartedAt = null;
    this.state.roundEndsAt = null;
    this.state.nextRoundAt = null;
    this.state.currentTrackRevealed = null;
    // Zero-spoiler public envelope! Never includes title, artist, album, or artwork!
    this.state.currentTrackPublic = {
      id: track.id,
      previewUrl: track.previewUrl,
      difficulty: track.difficulty || 'medium',
      genre: track.genre || 'pop',
      era: track.era || '2020s',
    };

    this.state.players.forEach((p) => {
      p.stageIndex = 0;
      p.solvedAtMs = null;
      p.solvedStage = null;
      p.roundPoints = 0;
      p.wrongCount = 0;
      p.status = p.eliminated ? 'eliminated' : 'waiting';
    });

    this._broadcastState();

    // Wait up to 3.2s for all active connected players to pre-buffer the audio, then launch 3-2-1 countdown
    this.audioBarrierHandle = setTimeout(() => {
      if (this.state?.phase === 'loading') {
        this._startCountdown();
      }
    }, 3200);
  }

  _startCountdown() {
    clearTimeout(this.audioBarrierHandle);
    if (!this.state || this.state.phase !== 'loading') return;
    this.state.phase = 'countdown';
    this.state.countdownValue = 3;
    this._broadcastState();

    const step = () => {
      if (!this.state || this.state.phase !== 'countdown') return;
      if (this.state.countdownValue > 1) {
        this.state.countdownValue -= 1;
        this._broadcastState();
        this.countdownHandle = setTimeout(step, 720);
      } else {
        this._startPlayingRound();
      }
    };
    this.countdownHandle = setTimeout(step, 720);
  }

  _startPlayingRound() {
    if (!this.state) return;
    const now = Date.now();
    const isBuzz = this.state.config.ruleset === 'buzz';
    const durationSec = isBuzz ? 33 : this.state.config.roundSeconds;

    this.state.phase = 'playing';
    this.state.roundStartedAt = now;
    this.state.roundEndsAt = now + durationSec * 1000;
    this.state.syncedBuzzStage = 0;

    this.state.players.forEach((p) => {
      if (!p.eliminated && p.connected) {
        p.status = 'playing';
        p.stageIndex = 0;
      }
    });

    this._broadcastState();

    // Master round timeout
    this.roundTimerHandle = setTimeout(() => {
      this._endHostRound();
    }, durationSec * 1000 + 80);

    // In First-to-Buzz mode, automatically step everyone's synced clue stage forward together!
    if (isBuzz) {
      const schedule = [6000, 12000, 18000, 25000]; // 0.1s -> 0.5s -> 2s -> 8s -> 15s
      schedule.forEach((ms, idx) => {
        setTimeout(() => {
          if (this.state?.phase === 'playing' && this.state.roundStartedAt === now) {
            this.state.syncedBuzzStage = idx + 1;
            this.state.players.forEach((p) => {
              if (!p.eliminated && p.status !== 'solved') p.stageIndex = idx + 1;
            });
            this._broadcastState();
          }
        }, ms);
      });
    }
  }

  _processPlayerAction(pid, msg) {
    if (!this.state || !msg) return;
    const player = this.state.players.find((p) => p.id === pid);
    if (!player) return;

    if (msg.type === 'REACTION') {
      this.onReaction(msg);
      this.guestConns.forEach((c, id) => {
        if (id !== pid && c.open) c.send(msg);
      });
      return;
    }

    if (msg.type === 'TOGGLE_READY' && this.state.phase === 'lobby') {
      player.ready = !player.ready;
      this._broadcastState();
      return;
    }

    if (msg.type === 'AUDIO_READY' && this.state.phase === 'loading' && msg.roundIndex === this.state.roundIndex) {
      if (!player.eliminated) player.status = 'ready_audio';
      const activePlayers = this.state.players.filter((p) => p.connected && !p.eliminated);
      if (activePlayers.every((p) => p.status === 'ready_audio')) {
        this._startCountdown();
      } else {
        this._broadcastState();
      }
      return;
    }

    if (this.state.phase !== 'playing' || player.eliminated || player.status === 'solved' || player.status === 'failed') {
      return;
    }

    if (msg.type === 'TYPING') {
      player.status = msg.isTyping ? 'typing' : 'playing';
      this._broadcastState();
      return;
    }

    if (msg.type === 'SKIP') {
      if (this.state.config.ruleset === 'buzz') return; // Buzz mode advances automatically in sync
      if (player.stageIndex < STAGES.length - 1) {
        player.stageIndex += 1;
        player.status = 'playing';
        this._sendFeedback(pid, {
          type: 'GUESS_FEEDBACK',
          result: 'skipped',
          newStageIndex: player.stageIndex,
        });
      } else {
        player.status = 'failed';
        this._sendFeedback(pid, { type: 'GUESS_FEEDBACK', result: 'gave_up' });
      }
      this._broadcastState();
      this._checkRoundCompletion();
      return;
    }

    if (msg.type === 'GUESS') {
      const isBuzz = this.state.config.ruleset === 'buzz';
      if (isBuzz) {
        const until = this.buzzLockoutUntil.get(pid) || 0;
        if (Date.now() < until) {
          this._sendFeedback(pid, { type: 'GUESS_FEEDBACK', result: 'cooldown', waitMs: until - Date.now() });
          return;
        }
      }

      const secret = this.secretTracks[this.state.roundIndex];
      const verdict = evaluateGuess(msg.candidate, secret, this.state.config.easySearch !== false);
      const effectiveStage = isBuzz ? this.state.syncedBuzzStage : player.stageIndex;

      if (verdict.status === 'correct') {
        const elapsedMs = Math.max(100, Date.now() - this.state.roundStartedAt);
        const totalMs = Math.max(1000, this.state.roundEndsAt - this.state.roundStartedAt);
        const speedFrac = Math.max(0, 1 - elapsedMs / totalMs);
        const base = STAGES[effectiveStage]?.basePoints || 200;
        const mult = DIFF_MULTIPLIERS[secret.difficulty || 'medium'] || 1;
        const speedBonus = Math.round(speedFrac * 350);
        const firstBonus = !this.state.roundWinnerId ? 150 : 0;
        const pts = Math.round(base * mult) + speedBonus + firstBonus;

        player.status = 'solved';
        player.solvedAtMs = elapsedMs;
        player.solvedStage = effectiveStage;
        player.roundPoints = pts;
        player.score += pts;
        player.streak += 1;

        if (!this.state.roundWinnerId) {
          this.state.roundWinnerId = pid;
          player.wins += 1;
        }

        this._sendFeedback(pid, {
          type: 'GUESS_FEEDBACK',
          result: 'correct',
          points: pts,
          stageIndex: effectiveStage,
          elapsedMs,
          firstBonus: firstBonus > 0,
        });

        // First-to-Buzz ends round IMMEDIATELY!
        if (isBuzz) {
          this._endHostRound();
          return;
        }

        // Speed Race / Knockout: trigger tense 8-second sudden countdown when first player solves!
        if (!this.state.suddenDeathTriggered) {
          const remaining = this.state.roundEndsAt - Date.now();
          if (remaining > 8500) {
            this.state.suddenDeathTriggered = true;
            this.state.roundEndsAt = Date.now() + 8000;
            clearTimeout(this.roundTimerHandle);
            this.roundTimerHandle = setTimeout(() => this._endHostRound(), 8080);
          }
        }

        this._broadcastState();
        this._checkRoundCompletion();
        return;
      }

      // Wrong or Warm Artist
      player.wrongCount += 1;
      const isWarm = verdict.status === 'warm-artist';

      if (isBuzz) {
        this.buzzLockoutUntil.set(pid, Date.now() + 2400);
        player.status = isWarm ? 'warm' : 'playing';
        this._sendFeedback(pid, {
          type: 'GUESS_FEEDBACK',
          result: isWarm ? 'warm-artist' : 'wrong',
          artist: isWarm ? secret.artist : null,
          candidate: msg.candidate,
          stageIndex: effectiveStage,
          newStageIndex: effectiveStage,
          cooldownMs: 2400,
        });
      } else if (player.stageIndex < STAGES.length - 1) {
        player.stageIndex += 1;
        player.status = isWarm ? 'warm' : 'playing';
        this._sendFeedback(pid, {
          type: 'GUESS_FEEDBACK',
          result: isWarm ? 'warm-artist' : 'wrong',
          artist: isWarm ? secret.artist : null,
          candidate: msg.candidate,
          stageIndex: effectiveStage,
          newStageIndex: player.stageIndex,
        });
      } else {
        player.status = 'failed';
        player.streak = 0;
        this._sendFeedback(pid, {
          type: 'GUESS_FEEDBACK',
          result: 'out_of_tries',
          candidate: msg.candidate,
          stageIndex: effectiveStage,
        });
      }

      this._broadcastState();
      this._checkRoundCompletion();
    }
  }

  _sendFeedback(pid, payload) {
    if (pid === this.myId) {
      this.onGuessFeedback(payload);
    } else {
      const conn = this.guestConns.get(pid);
      if (conn?.open) conn.send(payload);
    }
  }

  _checkRoundCompletion() {
    if (!this.state || this.state.phase !== 'playing') return;
    const active = this.state.players.filter((p) => p.connected && !p.eliminated);
    if (!active.length || active.every((p) => p.status === 'solved' || p.status === 'failed')) {
      this._endHostRound();
    }
  }

  _endHostRound() {
    if (!this.state || this.state.phase !== 'playing') return;
    clearTimeout(this.roundTimerHandle);

    const secret = this.secretTracks[this.state.roundIndex];
    const isKnockout = this.state.config.ruleset === 'knockout';

    this.state.players.forEach((p) => {
      if (p.eliminated) return;
      if (p.status !== 'solved') {
        p.status = 'failed';
        p.streak = 0;
        if (isKnockout) {
          p.lives = Math.max(0, p.lives - 1);
          if (p.lives <= 0) {
            p.eliminated = true;
            p.status = 'eliminated';
          }
        }
      }
    });

    this.state.phase = 'round_result';
    this.state.currentTrackRevealed = secret;
    this.state.roundHistory.push({
      roundIndex: this.state.roundIndex,
      title: secret.title,
      artist: secret.artist,
      artwork: secret.artwork,
      winnerId: this.state.roundWinnerId,
    });

    const nextDelay = 7500;
    this.state.nextRoundAt = Date.now() + nextDelay;
    this._broadcastState();

    this.autoNextHandle = setTimeout(() => {
      this._advanceOrFinish();
    }, nextDelay);
  }

  _advanceOrFinish() {
    if (!this.state) return;
    const survivors = this.state.players.filter((p) => p.connected && !p.eliminated);
    const knockoutDone =
      this.state.config.ruleset === 'knockout' &&
      this.state.players.length > 1 &&
      survivors.length <= 1;

    if (knockoutDone || this.state.roundIndex >= this.state.totalRounds - 1) {
      this._finishMatch();
    } else {
      this._beginHostRound(this.state.roundIndex + 1);
    }
  }

  _finishMatch() {
    this._clearAllTimers();
    if (!this.state) return;
    this.state.phase = 'finished';
    this.state.nextRoundAt = null;
    this._broadcastState();
  }

  _clearAllTimers() {
    clearTimeout(this.roundTimerHandle);
    clearTimeout(this.countdownHandle);
    clearTimeout(this.audioBarrierHandle);
    clearTimeout(this.autoNextHandle);
    clearInterval(this.buzzIntervalHandle);
  }

  leave(notifyReset = true) {
    this._clearAllTimers();
    clearInterval(this.pingIntervalHandle);

    const peerToDestroy = this.peer;
    const connsToClose = [];
    this.guestConns.forEach((c) => {
      try {
        if (c.open) c.send({ type: 'HOST_LEAVE' });
      } catch {}
      connsToClose.push(c);
    });
    this.guestConns.clear();

    if (this.hostConn) {
      try {
        if (this.hostConn.open) this.hostConn.send({ type: 'PLAYER_LEAVE' });
      } catch {}
      connsToClose.push(this.hostConn);
      this.hostConn = null;
    }

    this.peer = null;
    this.isHost = false;
    this.myId = null;
    this.roomCode = null;
    this.state = null;
    this.secretTracks = [];

    // Briefly allow LEAVE packet to flush over SCTP before tearing down the Peer
    setTimeout(() => {
      connsToClose.forEach((c) => {
        try {
          c.close();
        } catch {}
      });
      if (peerToDestroy) {
        try {
          peerToDestroy.destroy();
        } catch {}
      }
    }, 60);

    if (notifyReset) this.onStateChange(null);
  }
}

export const onlineRoom = new OnlineRoomManager();
