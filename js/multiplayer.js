// Real-Time Online Multiplayer Engine
// Primary Transport: Supabase Realtime (Broadcast + Presence over WSS/443 — works across 4G/5G CGNAT, symmetric NAT, mobile Safari/Chrome & Wi-Fi)
// Fallback Transport: PeerJS WebRTC DataChannel (when Cloud is unconfigured)
// Supports:
//  - Official PvP Ranked 1v1, Online 1v1 Duel & 2–16 Player Party Rooms
//  - 3 Rulesets: Speed Race, First-to-Buzz, Knockout Royale
//  - Zero-spoiler host-authoritative answer validation (titles/art never sent until round end!)
//  - Synchronized audio pre-buffering barrier + 3-2-1 countdown + clock offset compensation
//  - Live telemetry (typing, stage progression, warm artist, latency ping, floating reactions)
//  - Deep-link room invites (#room=XXXXXX / #ranked=XXXXXX) + instant Rematch

import { STAGES, DIFF_MULTIPLIERS, evaluateGuess } from './scoring.js';
import { accountService } from './account.js';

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

const ROOM_PREFIX = 'kmuzix-v2-rm-';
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
        reject(new Error('ERR_PEERJS_LOAD'));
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
  const str = String(raw || '').trim();
  const hashMatch = str.match(/#(?:room|ranked)=([A-Za-z0-9]{4,8})/i);
  if (hashMatch) return hashMatch[1].toUpperCase().slice(0, 6);
  // If someone pasted a chat message like "Join room K7M4P2", grab the standalone 6-char code token
  if (/\s/.test(str)) {
    const token = str
      .toUpperCase()
      .split(/[^A-Z0-9]+/)
      .find((tok) => tok.length === 6 && /[A-Z]/.test(tok) && /[0-9]/.test(tok));
    if (token) return token;
  }
  return str
    .toUpperCase()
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
    this.transport = null; // 'supabase' | 'peerjs' | null
    this.peer = null;
    this.rtClient = null;
    this.rtChannel = null;
    this.rtPresenceLeaveTimers = new Map();
    this.rtGuestPingTimer = null;
    this.joinRetryHandle = null;
    this.lastHostSeenAt = 0;
    this.connectTimers = new Set();
    this.hostLeaveTimer = null;
    this.sessionNonce = 0;

    this.isHost = false;
    this.myId = null;
    this.roomCode = null;
    this.clockOffsetMs = 0; // hostTime - localTime

    // PeerJS fallback connections
    this.guestConns = new Map();
    this.hostConn = null;

    // Shared synced state
    this.state = null;

    // Host-only secret queue of full track objects (never exposed early!)
    this.secretTracks = [];
    this.roundTimerHandle = null;
    this.buzzTimers = [];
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
      document.addEventListener('visibilitychange', () => this._handleVisibilityResume());
    }
  }

  _handleVisibilityResume() {
    if (document.visibilityState !== 'visible') return;
    if (this.transport !== 'supabase' || !this.rtChannel || !this.state) return;
    if (this.isHost) {
      this.rtChannel
        .track({ role: 'host', id: this.myId, code: this.roomCode, ts: Date.now() })
        .catch(() => {});
      this._broadcastState();
    } else {
      this.rtChannel
        .track({ role: 'guest', id: this.myId, ts: Date.now() })
        .catch(() => {});
      this._sendToHost({ type: 'SYNC_REQUEST' });
    }
  }

  _notifyAbruptExit() {
    if (!this.state) return;
    if (this.transport === 'supabase' && this.rtChannel) {
      try {
        if (this.isHost) {
          this.rtChannel.send({ type: 'broadcast', event: 'to_all', payload: { type: 'HOST_LEAVE' } });
        } else {
          this.rtChannel.send({
            type: 'broadcast',
            event: 'to_host',
            payload: { type: 'PLAYER_LEAVE', fromId: this.myId },
          });
        }
        this.rtChannel.untrack();
      } catch {}
      return;
    }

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
    return Boolean((this.rtChannel || this.peer) && this.state);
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

  _buildInitialHostState({ code, id, profile, elo, accountId, config }) {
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

    return {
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
  }

  _getPresenceKeys(channel) {
    const keys = new Set();
    if (!channel) return keys;
    try {
      const pres = channel.presenceState() || {};
      Object.keys(pres).forEach((k) => {
        if (Array.isArray(pres[k]) && pres[k].length > 0) keys.add(k);
      });
    } catch {}
    return keys;
  }

  _hasHostInPresence(channel) {
    if (!channel) return false;
    try {
      const pres = channel.presenceState() || {};
      return Object.values(pres).some(
        (entries) => Array.isArray(entries) && entries.some((e) => e?.role === 'host')
      );
    } catch {
      return false;
    }
  }

  // --------------------------------------------------------------------------
  // Host: Create Online Room (Supabase Realtime primary, PeerJS fallback)
  // --------------------------------------------------------------------------
  async createRoom({ profile, elo = 1000, accountId = null, config = {} }) {
    this.leave();
    const sbClient = await accountService.ensureRealtimeClient();
    if (sbClient) {
      try {
        return await this._createRoomSupabase({ sbClient, profile, elo, accountId, config });
      } catch (err) {
        // Only fall back to PeerJS if Supabase Realtime itself could not connect
        this.leave(false);
        try {
          return await this._createRoomPeerJS({ profile, elo, accountId, config });
        } catch {
          throw err;
        }
      }
    }
    return this._createRoomPeerJS({ profile, elo, accountId, config });
  }

  _trackTimer(fn, ms) {
    const h = setTimeout(() => {
      this.connectTimers.delete(h);
      fn();
    }, ms);
    this.connectTimers.add(h);
    return h;
  }

  _clearTrackedTimer(h) {
    if (!h) return;
    clearTimeout(h);
    this.connectTimers.delete(h);
  }

  _createRoomSupabase({ sbClient, profile, elo, accountId, config }) {
    const code = generateRoomCode();
    const myId = `host_${code}_${Math.random().toString(36).slice(2, 7)}`;
    const myNonce = this.sessionNonce;

    return new Promise((resolve, reject) => {
      let settled = false;
      const channel = sbClient.channel(`kmuzix:room:${code}`, {
        config: {
          broadcast: { self: false, ack: false },
          presence: { key: myId },
        },
      });

      this.transport = 'supabase';
      this.rtClient = sbClient;
      this.rtChannel = channel;

      const timeout = this._trackTimer(() => {
        if (!settled && this.sessionNonce === myNonce) {
          settled = true;
          this.leave();
          reject(new Error('ERR_ROOM_TIMEOUT'));
        }
      }, 10000);

      channel
        .on('broadcast', { event: 'to_host' }, ({ payload }) => {
          if (!payload?.fromId || !this.isHost || !this.state) return;
          this._handleHostPayload(payload.fromId, payload, null);
        })
        .on('presence', { event: 'join' }, ({ key }) => {
          if (key && this.rtPresenceLeaveTimers.has(key)) {
            clearTimeout(this.rtPresenceLeaveTimers.get(key));
            this.rtPresenceLeaveTimers.delete(key);
          }
        })
        .on('presence', { event: 'leave' }, ({ key }) => {
          if (!key || key === myId || !this.isHost || !this.state) return;
          const prev = this.rtPresenceLeaveTimers.get(key);
          if (prev) clearTimeout(prev);
          const graceMs = this.state?.config?.ranked ? 7500 : 4500;
          const handle = setTimeout(() => {
            this.rtPresenceLeaveTimers.delete(key);
            if (!this.rtChannel || !this.state) return;
            if (!this._getPresenceKeys(this.rtChannel).has(key)) {
              this._handleGuestDisconnect(key);
            }
          }, graceMs);
          this.rtPresenceLeaveTimers.set(key, handle);
        })
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED') {
            if (settled || this.sessionNonce !== myNonce) return;
            settled = true;
            this._clearTrackedTimer(timeout);
            this.isHost = true;
            this.myId = myId;
            this.roomCode = code;
            this.state = this._buildInitialHostState({ code, id: myId, profile, elo, accountId, config });

            try {
              await channel.track({ role: 'host', id: myId, code, createdAt: Date.now() });
            } catch {}

            this._startHostHeartbeat();
            this._emitState();
            resolve(this.state);
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            if (!settled && this.sessionNonce === myNonce) {
              settled = true;
              this._clearTrackedTimer(timeout);
              this.leave();
              reject(new Error('ERR_ROOM_CONNECT'));
            }
          }
        });
    });
  }

  async _createRoomPeerJS({ profile, elo = 1000, accountId = null, config = {} }) {
    const Peer = await loadPeerJS();
    const code = generateRoomCode();
    const peerId = `${ROOM_PREFIX}${code}`;
    const myNonce = this.sessionNonce;

    return new Promise((resolve, reject) => {
      let settled = false;
      const peer = new Peer(peerId, { config: ICE_CONFIG, debug: 0 });
      this.transport = 'peerjs';
      this.peer = peer;

      const timeout = this._trackTimer(() => {
        if (!settled && this.sessionNonce === myNonce) {
          settled = true;
          this.leave();
          reject(new Error('ERR_SIGNAL_TIMEOUT'));
        }
      }, 12000);

      peer.on('open', (id) => {
        if (settled || this.sessionNonce !== myNonce) return;
        settled = true;
        this._clearTrackedTimer(timeout);
        this.isHost = true;
        this.myId = id;
        this.roomCode = code;
        this.state = this._buildInitialHostState({ code, id, profile, elo, accountId, config });

        this._startHostHeartbeat();
        this._emitState();
        resolve(this.state);
      });

      peer.on('connection', (conn) => this._handleIncomingGuest(conn));

      peer.on('error', (err) => {
        if (!settled && this.sessionNonce === myNonce) {
          settled = true;
          this._clearTrackedTimer(timeout);
          this.leave();
          reject(err);
        } else if (this.sessionNonce === myNonce) {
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
    if (cleanCode.length < 4) throw new Error('INVALID_CODE');

    const sbClient = await accountService.ensureRealtimeClient();
    if (sbClient) {
      try {
        return await this._joinRoomSupabase({ sbClient, cleanCode, profile, elo, accountId });
      } catch (err) {
        if (err?.message === 'ROOM_FULL' || err?.message === 'ROOM_IN_PROGRESS') {
          throw err;
        }
        // Fallback to PeerJS if Host fell back to WebRTC
        this.leave(false);
        try {
          return await this._joinRoomPeerJS({ cleanCode, profile, elo, accountId });
        } catch {
          throw err;
        }
      }
    }
    return this._joinRoomPeerJS({ cleanCode, profile, elo, accountId });
  }

  _joinRoomSupabase({ sbClient, cleanCode, profile, elo, accountId }) {
    const myId = `guest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const myNonce = this.sessionNonce;

    return new Promise((resolve, reject) => {
      let settled = false;
      let hostDroppedHandled = false;

      const channel = sbClient.channel(`kmuzix:room:${cleanCode}`, {
        config: {
          broadcast: { self: false, ack: false },
          presence: { key: myId },
        },
      });

      this.transport = 'supabase';
      this.rtClient = sbClient;
      this.rtChannel = channel;
      this.isHost = false;
      this.myId = myId;
      this.roomCode = cleanCode;
      this.lastHostSeenAt = Date.now();

      const clearJoinTimers = () => {
        this._clearTrackedTimer(timeout);
        clearInterval(this.joinRetryHandle);
        this.joinRetryHandle = null;
      };

      const handleHostDropped = () => {
        if (hostDroppedHandled || this.sessionNonce !== myNonce) return;
        hostDroppedHandled = true;
        clearTimeout(this.hostLeaveTimer);
        this.hostLeaveTimer = null;
        clearJoinTimers();
        if (!settled) {
          settled = true;
          this.leave();
          reject(new Error('ROOM_NOT_FOUND'));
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

      const sendHello = () => {
        if (settled || this.rtChannel !== channel) return;
        channel
          .send({
            type: 'broadcast',
            event: 'to_host',
            payload: {
              type: 'JOIN_HELLO',
              fromId: myId,
              accountId,
              name: profile.name || 'Guest',
              avatar: profile.avatar || '🎧',
              elo,
              sentAt: Date.now(),
            },
          })
          .catch(() => {});
      };

      const startGuestKeepalive = () => {
        clearInterval(this.rtGuestPingTimer);
        this.rtGuestPingTimer = setInterval(() => {
          if (this.rtChannel !== channel || !this.state) return;
          channel
            .send({
              type: 'broadcast',
              event: 'to_host',
              payload: { type: 'PING', fromId: myId, clientSentAt: Date.now() },
            })
            .catch(() => {});

          if (
            Date.now() - this.lastHostSeenAt > 14000 &&
            !this._hasHostInPresence(channel)
          ) {
            handleHostDropped();
          }
        }, 4000);
      };

      const handleIncoming = (msg) => {
        if (!msg || this.rtChannel !== channel) return;
        this.lastHostSeenAt = Date.now();
        if (this.hostLeaveTimer) {
          clearTimeout(this.hostLeaveTimer);
          this.hostLeaveTimer = null;
        }

        if (msg.type === 'JOIN_REJECTED') {
          if (!settled) {
            settled = true;
            clearJoinTimers();
            this.leave();
            reject(new Error(msg.reason || 'ROOM_FULL'));
          }
          return;
        }

        if (msg.type === 'ROOM_STATE') {
          if (!settled) {
            const amRegistered = Boolean(msg.state?.players?.some((p) => p.id === myId));
            if (!amRegistered) {
              sendHello();
              return;
            }
          }
          if (typeof msg.serverTime === 'number') {
            this.clockOffsetMs = msg.serverTime - Date.now();
          }
          this.state = msg.state;
          if (!settled) {
            settled = true;
            clearJoinTimers();
            startGuestKeepalive();
            resolve(this.state);
          }
          this._emitState();
          return;
        }

        if (msg.type === 'PONG') {
          const rtt = Math.max(1, Date.now() - msg.clientSentAt);
          this.clockOffsetMs = msg.serverTime + rtt / 2 - Date.now();
          this._sendToHost({ type: 'PING_REPORT', pingMs: Math.round(rtt / 2) });
          return;
        }

        if (msg.type === 'REACTION') {
          if (msg.fromId !== myId) this.onReaction(msg);
          return;
        }

        if (msg.type === 'GUESS_FEEDBACK') {
          this.onGuessFeedback(msg);
          return;
        }

        if (msg.type === 'HOST_LEAVE') {
          handleHostDropped();
        }
      };

      const timeout = this._trackTimer(() => {
        if (!settled && this.sessionNonce === myNonce) {
          settled = true;
          clearJoinTimers();
          this.leave();
          reject(new Error('ROOM_NOT_FOUND'));
        }
      }, 9000);

      channel
        .on('broadcast', { event: 'to_all' }, ({ payload }) => handleIncoming(payload))
        .on('broadcast', { event: 'to_guest' }, ({ payload }) => {
          if (payload?.targetId === myId) handleIncoming(payload);
        })
        .on('presence', { event: 'sync' }, () => {
          if (!settled && this._hasHostInPresence(channel)) {
            sendHello();
          }
        })
        .on('presence', { event: 'join' }, ({ newPresences }) => {
          const hostJoined = Array.isArray(newPresences) && newPresences.some((p) => p?.role === 'host');
          if (hostJoined) {
            if (this.hostLeaveTimer) {
              clearTimeout(this.hostLeaveTimer);
              this.hostLeaveTimer = null;
            }
            if (!settled) sendHello();
          }
        })
        .on('presence', { event: 'leave' }, ({ leftPresences }) => {
          if (!settled || !this.state) return;
          const hostLeft = Array.isArray(leftPresences) && leftPresences.some(
            (p) => p?.role === 'host' || p?.id === this.state?.hostId
          );
          if (hostLeft) {
            clearTimeout(this.hostLeaveTimer);
            const graceMs = this.state?.config?.ranked ? 7500 : 4500;
            this.hostLeaveTimer = setTimeout(() => {
              this.hostLeaveTimer = null;
              if (this.rtChannel === channel && !this._hasHostInPresence(channel)) {
                handleHostDropped();
              }
            }, graceMs);
          }
        })
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED') {
            try {
              await channel.track({ role: 'guest', id: myId, joinedAt: Date.now() });
            } catch {}
            sendHello();
            clearInterval(this.joinRetryHandle);
            this.joinRetryHandle = setInterval(() => {
              if (!settled) sendHello();
            }, 900);
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            if (!settled && this.sessionNonce === myNonce) {
              settled = true;
              clearJoinTimers();
              this.leave();
              reject(new Error('ROOM_NOT_FOUND'));
            }
          }
        });
    });
  }

  async _joinRoomPeerJS({ cleanCode, profile, elo = 1000, accountId = null }) {
    const Peer = await loadPeerJS();
    const hostPeerId = `${ROOM_PREFIX}${cleanCode}`;
    const myNonce = this.sessionNonce;

    return new Promise((resolve, reject) => {
      let settled = false;
      const peer = new Peer(undefined, { config: ICE_CONFIG, debug: 0 });
      this.transport = 'peerjs';
      this.peer = peer;

      const timeout = this._trackTimer(() => {
        if (!settled && this.sessionNonce === myNonce) {
          settled = true;
          this.leave();
          reject(new Error('ROOM_NOT_FOUND'));
        }
      }, 10000);

      peer.on('open', (myId) => {
        if (this.sessionNonce !== myNonce) return;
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
            avatar: profile.avatar || '🎧',
            elo,
            sentAt: Date.now(),
          });
        });

        conn.on('data', (msg) => {
          if (this.sessionNonce !== myNonce) return;
          if (msg?.type === 'JOIN_REJECTED') {
            if (!settled) {
              settled = true;
              this._clearTrackedTimer(timeout);
              this.leave();
              reject(new Error(msg.reason || 'ROOM_FULL'));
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
              this._clearTrackedTimer(timeout);
              clearInterval(this.rtGuestPingTimer);
              this.rtGuestPingTimer = setInterval(() => {
                if (this.hostConn?.open) {
                  this.hostConn.send({ type: 'PING', clientSentAt: Date.now() });
                }
              }, 4000);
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
            if (msg.fromId !== myId) this.onReaction(msg);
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
          if (hostDroppedHandled || this.sessionNonce !== myNonce) return;
          hostDroppedHandled = true;
          if (!settled) {
            settled = true;
            this._clearTrackedTimer(timeout);
            this.leave(false);
            reject(new Error('ROOM_NOT_FOUND'));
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
            this._trackTimer(() => {
              if (this.sessionNonce !== myNonce) return;
              const st2 = conn.peerConnection?.iceConnectionState;
              if (!conn.open || st2 === 'failed' || st2 === 'closed' || st2 === 'disconnected') {
                handleHostDropped();
              }
            }, 1500);
          }
        });

        conn.on('error', (err) => {
          if (!settled && this.sessionNonce === myNonce) {
            settled = true;
            this._clearTrackedTimer(timeout);
            this.leave();
            reject(err);
          }
        });
      });

      peer.on('error', (err) => {
        if (!settled && this.sessionNonce === myNonce) {
          settled = true;
          this._clearTrackedTimer(timeout);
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
    const myNonce = this.sessionNonce;
    conn.on('data', (msg) => {
      if (!this.state || !this.isHost || this.sessionNonce !== myNonce) return;
      this._handleHostPayload(conn.peer, msg, conn);
    });

    conn.on('close', () => this._handleGuestDisconnect(conn.peer));
    conn.peerConnection?.addEventListener?.('iceconnectionstatechange', () => {
      const st = conn.peerConnection?.iceConnectionState;
      if (st === 'failed' || st === 'closed' || st === 'disconnected') {
        this._trackTimer(() => {
          if (this.sessionNonce !== myNonce) return;
          const st2 = conn.peerConnection?.iceConnectionState;
          if (!conn.open || st2 === 'failed' || st2 === 'closed' || st2 === 'disconnected') {
            this._handleGuestDisconnect(conn.peer);
          }
        }, 1500);
      }
    });
  }

  _handleHostPayload(pid, msg, peerConn = null) {
    if (!this.state || !this.isHost || !msg) return;

    if (msg.type === 'JOIN_HELLO') {
      const existing = this.state.players.find((p) => p.id === pid);
      const maxPlayers = this.state.config.format === 'duel' ? 2 : 16;
      const activeCount = this.state.players.filter((p) => p.connected).length;

      if (this.state.phase !== 'lobby' && !existing) {
        this._sendToGuest(pid, { type: 'JOIN_REJECTED', reason: 'ROOM_IN_PROGRESS' }, peerConn);
        if (peerConn) setTimeout(() => peerConn.close(), 120);
        return;
      }
      if (activeCount >= maxPlayers && !existing) {
        this._sendToGuest(pid, { type: 'JOIN_REJECTED', reason: 'ROOM_FULL' }, peerConn);
        if (peerConn) setTimeout(() => peerConn.close(), 120);
        return;
      }

      if (peerConn) this.guestConns.set(pid, peerConn);
      if (this.rtPresenceLeaveTimers.has(pid)) {
        clearTimeout(this.rtPresenceLeaveTimers.get(pid));
        this.rtPresenceLeaveTimers.delete(pid);
      }

      let isNewlyJoined = false;
      if (existing) {
        existing.connected = true;
        existing.accountId = msg.accountId || existing.accountId;
        existing.name = String(msg.name || existing.name).slice(0, 18);
        existing.avatar = msg.avatar || existing.avatar;
      } else {
        isNewlyJoined = true;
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
      if (isNewlyJoined) this.onGuestJoined(this.state);
      return;
    }

    if (msg.type === 'SYNC_REQUEST') {
      this._sendToGuest(pid, { type: 'ROOM_STATE', state: this.state, serverTime: Date.now() }, peerConn);
      return;
    }

    if (msg.type === 'PING') {
      this._sendToGuest(pid, { type: 'PONG', clientSentAt: msg.clientSentAt, serverTime: Date.now() }, peerConn);
      return;
    }

    if (msg.type === 'PING_REPORT') {
      const p = this.state.players.find((x) => x.id === pid);
      if (p) {
        p.pingMs = Math.max(1, Math.min(999, Number(msg.pingMs || 25)));
        this._broadcastState();
      }
      return;
    }

    if (msg.type === 'PLAYER_LEAVE') {
      this._handleGuestDisconnect(pid);
      return;
    }

    this._processPlayerAction(pid, msg);
  }

  _handleGuestDisconnect(peerId) {
    if (this.rtPresenceLeaveTimers.has(peerId)) {
      clearTimeout(this.rtPresenceLeaveTimers.get(peerId));
      this.rtPresenceLeaveTimers.delete(peerId);
    }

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
      if (this.transport === 'supabase' && this.rtChannel) {
        this._sendToAllGuests({ type: 'ROOM_STATE', state: this.state, serverTime: Date.now() });
        return;
      }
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
    }, 2200);
  }

  _sendToGuest(pid, payload, explicitConn = null) {
    if (this.transport === 'supabase' && this.rtChannel) {
      this.rtChannel
        .send({ type: 'broadcast', event: 'to_guest', payload: { ...payload, targetId: pid } })
        .catch(() => {});
      return;
    }
    const conn = explicitConn || this.guestConns.get(pid);
    if (conn?.open) {
      try {
        conn.send(payload);
      } catch {}
    }
  }

  _sendToAllGuests(payload) {
    if (this.transport === 'supabase' && this.rtChannel) {
      this.rtChannel.send({ type: 'broadcast', event: 'to_all', payload }).catch(() => {});
      return;
    }
    this.guestConns.forEach((conn) => {
      if (conn.open) {
        try {
          conn.send(payload);
        } catch {}
      }
    });
  }

  _broadcastState() {
    if (!this.isHost || !this.state) return;
    const payload = { type: 'ROOM_STATE', state: this.state, serverTime: Date.now() };
    this._sendToAllGuests(payload);
    this._emitState();
  }

  _emitState() {
    if (this.state) this.onStateChange(this.state);
  }

  _sendToHost(msg) {
    if (this.isHost) {
      this._processPlayerAction(this.myId, msg);
    } else if (this.transport === 'supabase' && this.rtChannel) {
      this.rtChannel
        .send({ type: 'broadcast', event: 'to_host', payload: { ...msg, fromId: this.myId } })
        .catch(() => {});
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

  updateMyElo(elo) {
    if (!this.state) return;
    const cleanElo = Math.max(400, Math.round(Number(elo || 1000)));
    this._sendToHost({ type: 'UPDATE_ELO', elo: cleanElo });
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
    this.onReaction(payload);
    if (this.isHost) {
      this._sendToAllGuests(payload);
    } else {
      this._sendToHost(payload);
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
    this.state.forfeitWinnerId = null;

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
    this.state.forfeitWinnerId = null;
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
    this.state.roundDurationMs = null;
    this.state.roundEndsAt = null;
    this.state.nextRoundAt = null;
    this.state.currentTrackRevealed = null;
    // Zero-spoiler public envelope! Masks Apple trackId & never includes title, artist, album, or artwork!
    this.state.currentTrackPublic = {
      id: `vs_r${idx}_${Date.now().toString(36)}`,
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
    this.state.roundDurationMs = durationSec * 1000;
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
        const h = setTimeout(() => {
          if (this.state?.phase === 'playing' && this.state.roundStartedAt === now) {
            this.state.syncedBuzzStage = idx + 1;
            this.state.players.forEach((p) => {
              if (!p.eliminated && p.status !== 'solved') p.stageIndex = idx + 1;
            });
            this._broadcastState();
          }
        }, ms);
        this.buzzTimers.push(h);
      });
    }
  }

  _processPlayerAction(pid, msg) {
    if (!this.state || !msg) return;
    const player = this.state.players.find((p) => p.id === pid);
    if (!player) return;

    if (msg.type === 'REACTION') {
      this.onReaction(msg);
      this._sendToAllGuests(msg);
      return;
    }

    if (msg.type === 'UPDATE_ELO') {
      const nextElo = Math.max(400, Math.round(Number(msg.elo || player.elo || 1000)));
      if (player.elo !== nextElo) {
        player.elo = nextElo;
        this._broadcastState();
      }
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
        // Use immutable roundDurationMs so sudden-death 8s shrink doesn't distort 2nd solver's speed bonus!
        const totalMs = Math.max(1000, this.state.roundDurationMs || (this.state.roundEndsAt - this.state.roundStartedAt));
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
      this._sendToGuest(pid, payload);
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
    this._clearAllTimers();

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
    this.buzzTimers.forEach((h) => clearTimeout(h));
    this.buzzTimers = [];
  }

  leave(notifyReset = true) {
    this.sessionNonce += 1;
    this._clearAllTimers();
    clearInterval(this.pingIntervalHandle);
    clearInterval(this.rtGuestPingTimer);
    clearInterval(this.joinRetryHandle);
    clearTimeout(this.hostLeaveTimer);
    this.pingIntervalHandle = null;
    this.rtGuestPingTimer = null;
    this.joinRetryHandle = null;
    this.hostLeaveTimer = null;

    this.connectTimers.forEach((h) => clearTimeout(h));
    this.connectTimers.clear();

    this.rtPresenceLeaveTimers.forEach((h) => clearTimeout(h));
    this.rtPresenceLeaveTimers.clear();

    const rtClientToClean = this.rtClient;
    const rtChannelToClean = this.rtChannel;
    const wasHost = this.isHost;
    const prevMyId = this.myId;
    const hadState = Boolean(this.state);

    if (rtChannelToClean && hadState) {
      try {
        if (wasHost) {
          rtChannelToClean.send({ type: 'broadcast', event: 'to_all', payload: { type: 'HOST_LEAVE' } });
        } else {
          rtChannelToClean.send({
            type: 'broadcast',
            event: 'to_host',
            payload: { type: 'PLAYER_LEAVE', fromId: prevMyId },
          });
        }
        rtChannelToClean.untrack();
      } catch {}
    }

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

    this.transport = null;
    this.rtChannel = null;
    this.peer = null;
    this.isHost = false;
    this.myId = null;
    this.roomCode = null;
    this.state = null;
    this.secretTracks = [];

    // Briefly allow LEAVE packet to flush before tearing down channel / peer
    setTimeout(() => {
      if (rtChannelToClean && rtClientToClean) {
        try {
          rtClientToClean.removeChannel(rtChannelToClean);
        } catch {}
      }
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
    }, 80);

    if (notifyReset) this.onStateChange(null);
  }
}

export const onlineRoom = new OnlineRoomManager();
