// KMode — Personal Playlist Arena Engine for KMuzix
// - IndexedDB multi-playlist persistence (with localStorage fallback + legacy migration)
// - Built-in Apple Music 100M+ studio search & album import
// - Official multi-platform importers: Deezer JSONP playlists, Apple Music albums/songs,
//   Spotify track links & Exportify CSV, YouTube/YT Music links, M3U/M3U8, TXT, JSON, & Share Links (#kmode=)

import {
  lookupTrackById,
  lookupTracksByIds,
  lookupAppleMusicCollection,
  resolveSongQuery,
} from './itunes.js';
import { normalizeText } from './scoring.js';

const IDB_NAME = 'kmuzix_kmode_v1';
const LEGACY_IDB_NAME = 'songpulse_kmode_v1';
const IDB_STORE = 'playlists';
const LS_FALLBACK_KEY = 'kmuzix_kmode_playlists_v1';
const LEGACY_LS_KEY = 'songpulse_kmode_playlists_v1';

export const KMODE_EMOJIS = ['🎧', '💿', '🔥', '🌙', '⚡', '🌸', '🎸', '👑'];

// ============================================================================
// IndexedDB + LocalStorage Persistence (Cached Singleton Connection)
// ============================================================================

let _dbPromise = null;

function openDbByName(name) {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function openDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = openDbByName(IDB_NAME).then((db) => {
    if (!db) _dbPromise = null;
    else {
      db.onclose = () => {
        _dbPromise = null;
      };
    }
    return db;
  });
  return _dbPromise;
}

function readAllFromDb(db) {
  return new Promise((resolve) => {
    if (!db) return resolve([]);
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbLoadAll() {
  const db = await openDb();
  if (!db) {
    try {
      let raw = localStorage.getItem(LS_FALLBACK_KEY);
      if (!raw) {
        const legacy = localStorage.getItem(LEGACY_LS_KEY);
        if (legacy) {
          localStorage.setItem(LS_FALLBACK_KEY, legacy);
          raw = legacy;
        }
      }
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }
  const rows = await readAllFromDb(db);
  if (rows.length) return rows;

  // One-time silent migration from legacy songpulse_kmode_v1 DB if present
  try {
    const legacyDb = await openDbByName(LEGACY_IDB_NAME);
    if (legacyDb) {
      const legacyRows = await readAllFromDb(legacyDb);
      legacyDb.close();
      if (legacyRows.length) {
        for (const r of legacyRows) await idbPut(r);
        return legacyRows;
      }
    }
  } catch {}
  return [];
}

async function idbPut(playlist) {
  const db = await openDb();
  if (!db) {
    try {
      const all = await idbLoadAll();
      const idx = all.findIndex((p) => p.id === playlist.id);
      if (idx >= 0) all[idx] = playlist;
      else all.unshift(playlist);
      localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(all));
    } catch {}
    return;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(playlist);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDelete(id) {
  const db = await openDb();
  if (!db) {
    try {
      const all = (await idbLoadAll()).filter((p) => p.id !== id);
      localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(all));
    } catch {}
    return;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ============================================================================
// Playlist Deduplication & Helpers
// ============================================================================

export function makeTrackSignature(track) {
  return `${normalizeText(track?.title || '')}::${normalizeText(track?.artist || '')}`;
}

export function dedupeTracks(tracks = []) {
  const seenIds = new Set();
  const seenSigs = new Set();
  const out = [];
  for (const t of tracks) {
    if (!t || !t.title || !t.previewUrl) continue;
    const idKey = t.id ? String(t.id) : '';
    const sig = makeTrackSignature(t);
    if ((idKey && seenIds.has(idKey)) || (sig !== '::' && seenSigs.has(sig))) continue;
    if (idKey) seenIds.add(idKey);
    if (sig !== '::') seenSigs.add(sig);
    out.push({
      id: t.id || `km_${Date.now()}_${out.length}`,
      title: String(t.title).trim(),
      artist: String(t.artist || 'Unknown Artist').trim(),
      featuredArtist: t.featuredArtist || null,
      album: t.album || '',
      year: t.year || 2020,
      era: t.era || '2020s',
      genre: t.genre || 'pop',
      region: t.region || 'global',
      difficulty: t.difficulty || 'medium',
      previewUrl: t.previewUrl,
      artwork: t.artwork || '',
      appleUrl: t.appleUrl || '',
      isLive: true,
    });
  }
  return out;
}

export function computeKModeGrade(accuracyPct, instantRatePct = 0) {
  if (accuracyPct >= 95 && instantRatePct >= 20) return 'S+';
  if (accuracyPct >= 88) return 'S';
  if (accuracyPct >= 74) return 'A';
  if (accuracyPct >= 55) return 'B';
  return 'C';
}

const GRADE_ORDER = { '': -1, C: 0, B: 1, A: 2, S: 3, 'S+': 4 };

// ============================================================================
// Share Link Encoding & Decoding (#kmode=...)
// ============================================================================

export function encodeKModeShareLink(playlist) {
  const numericIds = (playlist?.tracks || [])
    .map((t) => Number(t.id))
    .filter((n) => Number.isFinite(n) && n > 10000)
    .slice(0, 100);

  if (!numericIds.length) return '';

  const payload = {
    v: 1,
    n: String(playlist.name || 'KMode Playlist').slice(0, 48),
    e: playlist.emoji || '🎧',
    ids: numericIds,
  };

  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${window.location.origin}${window.location.pathname}#kmode=${b64}`;
}

export function decodeKModeHash(hashStr = '') {
  const match = String(hashStr || '').match(/kmode=([A-Za-z0-9_-]+)/);
  if (!match) return null;
  try {
    let b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || !Array.isArray(parsed.ids) || !parsed.ids.length) return null;
    return {
      name: String(parsed.n || 'Shared KMode Playlist').slice(0, 48),
      emoji: String(parsed.e || '🎧').slice(0, 4),
      ids: parsed.ids.slice(0, 120),
    };
  } catch {
    return null;
  }
}

export function exportPlaylistToJson(playlist) {
  return JSON.stringify(
    {
      format: 'kmuzix-kmode-v1',
      name: playlist.name,
      emoji: playlist.emoji || '🎧',
      sourceTag: playlist.sourceTag || 'KMode',
      exportedAt: new Date().toISOString(),
      tracks: dedupeTracks(playlist.tracks),
    },
    null,
    2
  );
}

export function parsePlaylistJson(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && Array.isArray(parsed.tracks)) {
      const tracks = dedupeTracks(parsed.tracks);
      if (tracks.length) {
        return {
          name: String(parsed.name || 'Imported Playlist').slice(0, 48),
          emoji: String(parsed.emoji || '🎧').slice(0, 4),
          tracks,
        };
      }
    }
  } catch {}
  return null;
}

// ============================================================================
// Official Deezer JSONP Helper (Zero CORS Issues, Official Public API)
// ============================================================================

function fetchDeezerJsonp(path, timeoutMs = 9000, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('ABORTED'));
    const cbName = `__kmDzCb_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const script = document.createElement('script');
    const sep = path.includes('?') ? '&' : '?';
    const src = `https://api.deezer.com${path}${sep}output=jsonp&callback=${cbName}`;

    let finished = false;
    const onAbort = () => {
      cleanup();
      reject(new Error('ABORTED'));
    };

    const cleanup = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      try {
        delete window[cbName];
      } catch {
        window[cbName] = undefined;
      }
      script.remove();
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('ERR_DEEZER_TIMEOUT'));
    }, timeoutMs);

    window[cbName] = (data) => {
      cleanup();
      if (data?.error) reject(new Error(data.error.message || 'ERR_DEEZER_API'));
      else resolve(data);
    };

    script.onerror = () => {
      cleanup();
      reject(new Error('ERR_DEEZER_UNREACHABLE'));
    };

    script.src = src;
    document.head.appendChild(script);
  });
}

// ============================================================================
// Official oEmbed Helpers (Spotify Track/Playlist & YouTube Video)
// ============================================================================

async function fetchSpotifyOembed(url, signal) {
  const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`, { signal });
  if (!res.ok) return null;
  return res.json();
}

async function fetchYouTubeOembed(url, signal) {
  const res = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(url)}`, { signal });
  if (!res.ok) return null;
  const data = await res.json();
  if (data?.error) return null;
  return data;
}

function cleanYouTubeVideoTitle(rawTitle = '', authorName = '') {
  let s = String(rawTitle || '')
    .replace(/\[[^\]]*(?:official|mv|music video|lyric|lyrics|audio|hd|4k|live|visualizer|prod\.?|topic)[^\]]*\]/gi, '')
    .replace(/\([^)]*(?:official|mv|music video|lyric|lyrics|audio|hd|4k|visualizer|remaster|explicit|clean)[^)]*\)/gi, '')
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s*\/\/\s*.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Check if video title is already "Artist - Song Title"
  const dashSplit = s.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashSplit) {
    return {
      artist: dashSplit[1].replace(/\s*(?:ft\.?|feat\.?).*$/i, '').trim(),
      title: dashSplit[2].trim(),
    };
  }

  const cleanAuthor = String(authorName || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/Official$/i, '')
    .trim();

  return { artist: cleanAuthor, title: s };
}

// ============================================================================
// RFC-4180 CSV, TSV, M3U/M3U8 & Plain-Text Line Parsers
// ============================================================================

function splitCsvRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

export function parseCsvTracks(rawText) {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const firstLine = cleaned.split(/\r?\n/)[0] || '';
  const strippedFirst = firstLine.replace(/"[^"]*"/g, '');
  const tabCount = (strippedFirst.match(/\t/g) || []).length;
  const commaCount = (strippedFirst.match(/,/g) || []).length;
  const semiCount = (strippedFirst.match(/;/g) || []).length;
  const delimiter = tabCount >= commaCount && tabCount > 0 ? '\t' : semiCount > commaCount ? ';' : ',';

  const rows = splitCsvRows(cleaned, delimiter);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.toLowerCase().trim());

  const titleCol = headers.findIndex((h) =>
    /^(track\s*name|song\s*name|song\s*title|track\s*title|title|name|track|song|judul)/.test(h)
  );
  const artistCol = headers.findIndex((h) =>
    /^(artist\s*name\(s\)|artist\s*names?|artists?|performer|band|artis|penyanyi)/.test(h)
  );

  // If no header row recognized, assume column 0 = Title, column 1 = Artist (prevent tIdx === aIdx!)
  const hasHeader = titleCol !== -1 || artistCol !== -1;
  const startIdx = hasHeader ? 1 : 0;
  let tIdx = titleCol !== -1 ? titleCol : artistCol === 0 ? 1 : 0;
  let aIdx = artistCol !== -1 ? artistCol : tIdx === 1 ? 0 : 1;
  if (tIdx === aIdx) aIdx = tIdx === 0 ? 1 : 0;

  const entries = [];
  for (let i = startIdx; i < rows.length; i++) {
    const r = rows[i];
    const title = (r[tIdx] || '').trim();
    const artist = (r[aIdx] || '').replace(/;/g, ', ').trim();
    if (!title && !artist) continue;
    entries.push({
      type: 'query',
      title,
      artist,
      rawQuery: artist ? `${title} ${artist}` : title,
    });
  }
  return entries;
}

export function parseM3uTracks(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const entries = [];
  let lastWasExtinf = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line === '#EXTM3U') continue;
    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.indexOf(',');
      if (commaIdx !== -1) {
        const label = line.slice(commaIdx + 1).trim();
        if (label) {
          const parsed = parseSingleTextLine(label);
          if (parsed) entries.push(parsed);
          lastWasExtinf = true;
        }
      }
    } else if (!line.startsWith('#')) {
      if (!lastWasExtinf && /\.(mp3|m4a|flac|wav|ogg|aac)$/i.test(line)) {
        const base = line.split(/[/\\]/).pop().replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
        const parsed = parseSingleTextLine(base);
        if (parsed) entries.push(parsed);
      }
      lastWasExtinf = false;
    }
  }
  return entries.filter(Boolean);
}

function parseSingleTextLine(rawLine) {
  const line = String(rawLine || '').trim();
  if (!line || line.startsWith('#')) return null;

  // 1. Spotify Track URL (supports hyphenated locales like intl-pt-br)
  const spTrack = line.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]+)/i);
  if (spTrack) {
    return {
      type: 'spotify_track',
      url: `https://open.spotify.com/track/${spTrack[1]}`,
      rawQuery: line,
    };
  }

  // 2. Apple Music Song or Album URL (supports slugless /album/id12345 too)
  const amUrl = line.match(/music\.apple\.com\/[^\s]+/i);
  if (amUrl) {
    const full = amUrl[0].startsWith('http') ? amUrl[0] : `https://${amUrl[0]}`;
    const songQueryParam = full.match(/[?&]i=(\d+)/);
    const directSong = full.match(/\/song\/(?:[^/]+\/)?(?:id)?(\d+)/);
    if (songQueryParam || directSong) {
      return { type: 'apple_song', id: (songQueryParam || directSong)[1], rawQuery: full };
    }
    const albumMatch = full.match(/\/album\/(?:[^/]+\/)?(?:id)?(\d+)/);
    if (albumMatch) {
      return { type: 'apple_album', id: albumMatch[1], rawQuery: full };
    }
  }

  // 3. YouTube / YouTube Music Video URL
  const ytMatch = line.match(
    /(?:(?:www\.|m\.|music\.)?youtube\.com\/watch\?[^\s]*v=|youtu\.be\/)([A-Za-z0-9_-]{11})/i
  );
  if (ytMatch) {
    return {
      type: 'youtube_video',
      url: `https://www.youtube.com/watch?v=${ytMatch[1]}`,
      rawQuery: line,
    };
  }

  // 4. Deezer Track URL
  const dzTrack = line.match(/deezer\.com\/(?:[a-z]{2}\/)?track\/(\d+)/i);
  if (dzTrack) {
    return { type: 'deezer_track', id: dzTrack[1], rawQuery: line };
  }

  // 5. Plain text song line ("1. Artist - Title", "Title — Artist", or bare title)
  let cleaned = line
    .replace(/^\d+[\.\)\-:]\s+/, '')
    .replace(/^[-•*]\s+/, '')
    .replace(/\s*\[\d{1,2}:\d{2}\]\s*$/, '')
    .replace(/\s+\d{1,2}:\d{2}\s*$/, '')
    .trim();

  if (cleaned.length < 2) return null;

  // "Artist - Title" or "Title — Artist"
  const sepMatch = cleaned.match(/^(.+?)\s+[-–—|]\s+(.+)$/);
  if (sepMatch) {
    return {
      type: 'query',
      artist: sepMatch[1].trim(),
      title: sepMatch[2].trim(),
      rawQuery: cleaned,
    };
  }

  // Only split "Title by Artist" when left != right and right isn't a common pronoun/lyric word ("Stand By Me")
  const byMatch = cleaned.match(/^(.+?)\s+by\s+(.+)$/i);
  if (byMatch) {
    const left = byMatch[1].trim();
    const right = byMatch[2].trim();
    if (
      left.length >= 3 &&
      right.length >= 3 &&
      left.toLowerCase() !== right.toLowerCase() &&
      !/^(me|you|my|the|your|side|night|day|hand|myself|design|chance|heart)$/i.test(right)
    ) {
      return {
        type: 'query',
        title: left,
        artist: right,
        rawQuery: cleaned,
      };
    }
  }

  return { type: 'query', title: cleaned, artist: '', rawQuery: cleaned };
}

export function parsePlainTextLines(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (raw.includes('#EXTM3U') || raw.includes('#EXTINF:')) {
    const m3u = parseM3uTracks(raw);
    if (m3u.length) return m3u;
  }
  const lines = raw.split(/\r?\n/);
  // Auto-detect CSV pasted directly into textarea
  if (
    lines.length >= 2 &&
    /(track\s*name|artist\s*name|song\s*title)/i.test(lines[0]) &&
    (lines[0].includes(',') || lines[0].includes('\t'))
  ) {
    return parseCsvTracks(raw);
  }
  return lines.map(parseSingleTextLine).filter(Boolean);
}

// ============================================================================
// Concurrent Batch Song Resolver (Polite Rate-Limiting + Real-Time Progress)
// ============================================================================

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function resolveEntriesToTracks(entries = [], { country = 'ID', signal, onProgress } = {}) {
  const limited = entries.slice(0, 150);
  const total = limited.length;
  const resolved = [];
  const skipped = [];
  let done = 0;

  const notify = (label = '') => {
    if (signal?.aborted) return;
    onProgress?.({ done, total, matched: resolved.length, skipped: skipped.length, currentLabel: label });
  };

  notify('');

  // Process with polite concurrency = 3 to stay fast and avoid Apple API throttling
  const CONCURRENCY = 3;
  let cursor = 0;

  async function worker() {
    while (cursor < limited.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      const entry = limited[idx];
      let foundList = [];
      let label = entry.title || entry.rawQuery || '';

      try {
        if (entry.type === 'apple_song') {
          const track = await lookupTrackById(entry.id, { signal });
          if (track) foundList = [track];
        } else if (entry.type === 'apple_album') {
          const col = await lookupAppleMusicCollection(entry.id, { country, signal });
          foundList = col.tracks || [];
          label = col.name || label;
        } else if (entry.type === 'spotify_track') {
          const oe = await fetchSpotifyOembed(entry.url, signal).catch(() => null);
          if (oe?.title) {
            label = oe.title;
            const track = await resolveSongQuery({ title: oe.title, country, signal });
            if (track) foundList = [track];
          }
        } else if (entry.type === 'youtube_video') {
          const oe = await fetchYouTubeOembed(entry.url, signal).catch(() => null);
          if (oe?.title) {
            const parsed = cleanYouTubeVideoTitle(oe.title, oe.author_name);
            label = parsed.artist ? `${parsed.title} — ${parsed.artist}` : parsed.title;
            const track = await resolveSongQuery({
              title: parsed.title,
              artist: parsed.artist,
              rawQuery: `${parsed.title} ${parsed.artist}`.trim(),
              country,
              signal,
            });
            if (track) foundList = [track];
          }
        } else if (entry.type === 'deezer_track') {
          const dz = await fetchDeezerJsonp(`/track/${entry.id}`, 9000, signal).catch(() => null);
          if (dz?.title) {
            label = `${dz.title} — ${dz.artist?.name || ''}`;
            const track = await resolveSongQuery({
              title: dz.title_short || dz.title,
              artist: dz.artist?.name || '',
              country,
              signal,
            });
            if (track) {
              foundList = [track];
            } else if (dz.preview) {
              foundList = [mapDeezerFallbackTrack(dz)];
            }
          }
        } else if (entry.type === 'deezer_item') {
          const dz = entry.dz;
          label = `${dz.title_short || dz.title} — ${dz.artist?.name || ''}`;
          const track = await resolveSongQuery({
            title: dz.title_short || dz.title,
            artist: dz.artist?.name || '',
            country,
            signal,
          });
          if (track) {
            foundList = [track];
          } else if (dz.preview) {
            foundList = [mapDeezerFallbackTrack(dz)];
          }
        } else {
          // Standard text query ("Artist - Title" OR "Title - Artist" smart retry!)
          let track = await resolveSongQuery({
            title: entry.title,
            artist: entry.artist,
            rawQuery: entry.rawQuery,
            country,
            signal,
          });
          // If formatted as "Title - Artist" instead of "Artist - Title", swap & retry once
          if (!track && entry.title && entry.artist && !signal?.aborted) {
            track = await resolveSongQuery({
              title: entry.artist,
              artist: entry.title,
              rawQuery: `${entry.artist} ${entry.title}`,
              country,
              signal,
            });
          }
          if (track) foundList = [track];
        }
      } catch {
        if (signal?.aborted) return;
        foundList = [];
      }

      if (signal?.aborted) return;

      if (foundList.length) {
        resolved.push(...foundList);
      } else {
        skipped.push(label || entry.rawQuery || 'Unknown');
      }

      done += 1;
      notify(label);
      if (cursor < limited.length && !signal?.aborted) {
        await delay(140);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, total)) }, () => worker()));
  return {
    tracks: dedupeTracks(resolved),
    skipped,
    total,
  };
}

function mapDeezerFallbackTrack(dz) {
  return {
    id: `dz_${dz.id}`,
    title: dz.title_short || dz.title || 'Unknown',
    artist: dz.artist?.name || 'Unknown Artist',
    featuredArtist: null,
    album: dz.album?.title || '',
    year: 2020,
    era: '2020s',
    genre: 'pop',
    region: 'global',
    difficulty: 'medium',
    previewUrl: dz.preview || '',
    artwork: dz.album?.cover_big || dz.album?.cover_medium || '',
    appleUrl: '',
    isLive: true,
  };
}

// ============================================================================
// Single-URL Smart Auto-Importer (Deezer, Apple Music, Spotify, YouTube, KMode)
// ============================================================================

export async function importFromSmartUrl(rawUrl, { country = 'ID', signal, onProgress } = {}) {
  const input = String(rawUrl || '').trim();
  if (!input) return { type: 'error', reason: 'empty' };

  // 1. KMuzix KMode Share Link (#kmode=...)
  const kmodePayload = decodeKModeHash(input);
  if (kmodePayload) {
    onProgress?.({ done: 0, total: kmodePayload.ids.length, matched: 0, skipped: 0, currentLabel: kmodePayload.name });
    const tracks = await lookupTracksByIds(kmodePayload.ids, { signal });
    onProgress?.({ done: kmodePayload.ids.length, total: kmodePayload.ids.length, matched: tracks.length, skipped: 0, currentLabel: kmodePayload.name });
    return {
      type: 'tracks',
      sourceTag: 'KMode Share',
      suggestedName: kmodePayload.name,
      suggestedEmoji: kmodePayload.emoji,
      tracks: dedupeTracks(tracks),
      skipped: [],
    };
  }

  // 2. Deezer Public Playlist URL (100% Official JSONP!)
  const dzPlaylist = input.match(/deezer\.com\/(?:[a-z]{2}\/)?playlist\/(\d+)/i);
  if (dzPlaylist) {
    const pid = dzPlaylist[1];
    const meta = await fetchDeezerJsonp(`/playlist/${pid}`, 9000, signal);
    const initialList = meta?.tracks?.data || [];
    let dzItems = [...initialList];
    // Fetch extra page if playlist has >50 tracks (up to 120 tracks)
    if ((meta?.nb_tracks || 0) > dzItems.length && dzItems.length < 120 && !signal?.aborted) {
      const more = await fetchDeezerJsonp(`/playlist/${pid}/tracks?index=${dzItems.length}&limit=80`, 9000, signal).catch(() => null);
      if (more?.data?.length) dzItems = [...dzItems, ...more.data];
    }
    const entries = dzItems.slice(0, 120).map((dz) => ({
      type: 'deezer_item',
      dz,
      title: dz.title_short || dz.title,
      artist: dz.artist?.name || '',
      rawQuery: `${dz.title} ${dz.artist?.name || ''}`,
    }));
    const res = await resolveEntriesToTracks(entries, { country, signal, onProgress });
    return {
      type: 'tracks',
      sourceTag: 'Deezer',
      suggestedName: meta?.title || 'Deezer Playlist',
      suggestedEmoji: '💿',
      tracks: res.tracks,
      skipped: res.skipped,
    };
  }

  // 3. Deezer Single Track URL
  const dzTrack = input.match(/deezer\.com\/(?:[a-z]{2}\/)?track\/(\d+)/i);
  if (dzTrack) {
    const res = await resolveEntriesToTracks([{ type: 'deezer_track', id: dzTrack[1], rawQuery: input }], {
      country,
      signal,
      onProgress,
    });
    return { type: 'tracks', sourceTag: 'Deezer', suggestedName: '', tracks: res.tracks, skipped: res.skipped };
  }

  // 4. Apple Music Song or Album URL
  if (/music\.apple\.com/i.test(input)) {
    const songQ = input.match(/[?&]i=(\d+)/);
    const songDirect = input.match(/\/song\/(?:[^/]+\/)?(?:id)?(\d+)/);
    if (songQ || songDirect) {
      const id = (songQ || songDirect)[1];
      const track = await lookupTrackById(id, { signal });
      return {
        type: 'tracks',
        sourceTag: 'Apple Music',
        suggestedName: '',
        tracks: track ? [track] : [],
        skipped: track ? [] : [input],
      };
    }
    const albumMatch = input.match(/\/album\/(?:[^/]+\/)?(?:id)?(\d+)/);
    if (albumMatch) {
      onProgress?.({ done: 0, total: 1, matched: 0, skipped: 0, currentLabel: 'Apple Music Album...' });
      const col = await lookupAppleMusicCollection(albumMatch[1], { country, signal });
      onProgress?.({ done: 1, total: 1, matched: col.tracks.length, skipped: 0, currentLabel: col.name });
      return {
        type: 'tracks',
        sourceTag: 'Apple Music',
        suggestedName: col.name || 'Apple Music Album',
        suggestedEmoji: '💿',
        tracks: col.tracks,
        skipped: [],
      };
    }
    if (/\/playlist\//i.test(input)) {
      return {
        type: 'guide',
        platform: 'apple_playlist',
        playlistName: '',
        thumbnail: '',
        url: input,
      };
    }
  }

  // 5. Spotify Playlist URL -> Official Spotify oEmbed preview + 5-sec guide!
  const spPlaylist = input.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/([A-Za-z0-9]+)/i);
  if (spPlaylist) {
    const cleanUrl = `https://open.spotify.com/playlist/${spPlaylist[1]}`;
    const oe = await fetchSpotifyOembed(cleanUrl, signal).catch(() => null);
    return {
      type: 'guide',
      platform: 'spotify_playlist',
      playlistName: oe?.title || 'Spotify Playlist',
      thumbnail: oe?.thumbnail_url || '',
      url: cleanUrl,
    };
  }

  // 6. Spotify Track URL(s) -> Official Spotify oEmbed + Apple Music resolve!
  const spTracks = [...input.matchAll(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]+)/gi)];
  if (spTracks.length) {
    const entries = spTracks.map((m) => ({
      type: 'spotify_track',
      url: `https://open.spotify.com/track/${m[1]}`,
      rawQuery: m[0],
    }));
    const res = await resolveEntriesToTracks(entries, { country, signal, onProgress });
    return { type: 'tracks', sourceTag: 'Spotify', suggestedName: '', tracks: res.tracks, skipped: res.skipped };
  }

  // 7. YouTube / YouTube Music Playlist URL
  if (/(?:youtube\.com|youtu\.be)/i.test(input) && /[?&]list=([A-Za-z0-9_-]+)/i.test(input) && !/[?&]v=/.test(input)) {
    return {
      type: 'guide',
      platform: 'youtube_playlist',
      playlistName: '',
      thumbnail: '',
      url: input,
    };
  }

  // 8. YouTube / YouTube Music Video URL(s)
  const ytMatches = [
    ...input.matchAll(/(?:(?:www\.|m\.|music\.)?youtube\.com\/watch\?[^\s]*v=|youtu\.be\/)([A-Za-z0-9_-]{11})/gi),
  ];
  if (ytMatches.length) {
    const entries = ytMatches.map((m) => ({
      type: 'youtube_video',
      url: `https://www.youtube.com/watch?v=${m[1]}`,
      rawQuery: m[0],
    }));
    const res = await resolveEntriesToTracks(entries, { country, signal, onProgress });
    return { type: 'tracks', sourceTag: 'YouTube', suggestedName: '', tracks: res.tracks, skipped: res.skipped };
  }

  return { type: 'error', reason: 'unsupported_url' };
}

// ============================================================================
// KMode Library Manager Singleton
// ============================================================================

export class KModeLibrary {
  constructor() {
    this.playlists = [];
    this.loaded = false;
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) {
      try {
        fn(this.playlists);
      } catch {}
    }
  }

  async init() {
    if (this.loaded) return this.playlists;
    const rows = await idbLoadAll();
    this.playlists = rows
      .filter((p) => p && p.id && Array.isArray(p.tracks))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    this.loaded = true;
    this.emit();
    return this.playlists;
  }

  getAll() {
    return this.playlists;
  }

  getById(id) {
    return this.playlists.find((p) => p.id === id) || null;
  }

  async savePlaylist({ id = null, name, emoji = '🎧', sourceTag = 'KMode', tracks = [] }) {
    const now = Date.now();
    const existing = id ? this.getById(id) : null;
    const cleanTracks = dedupeTracks(tracks);

    const record = {
      id: existing?.id || `km_${now}_${Math.random().toString(36).slice(2, 7)}`,
      name: String(name || 'KMode Playlist').trim().slice(0, 48),
      emoji: emoji || existing?.emoji || '🎧',
      sourceTag: sourceTag || existing?.sourceTag || 'KMode',
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      plays: existing?.plays || 0,
      bestScore: existing?.bestScore || 0,
      bestAccuracy: existing?.bestAccuracy || 0,
      bestGrade: existing?.bestGrade || '',
      tracks: cleanTracks,
    };

    const idx = this.playlists.findIndex((p) => p.id === record.id);
    if (idx >= 0) this.playlists[idx] = record;
    else this.playlists.unshift(record);
    this.playlists.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    await idbPut(record);
    this.emit();
    return record;
  }

  async deletePlaylist(id) {
    this.playlists = this.playlists.filter((p) => p.id !== id);
    await idbDelete(id);
    this.emit();
  }

  async recordRunStats(id, { score = 0, accuracyPct = 0, grade = '' }) {
    const pl = this.getById(id);
    if (!pl) return;
    pl.plays = (pl.plays || 0) + 1;
    if (score > (pl.bestScore || 0)) pl.bestScore = score;
    if (accuracyPct > (pl.bestAccuracy || 0)) {
      pl.bestAccuracy = accuracyPct;
    }
    if (grade && (GRADE_ORDER[grade] ?? -1) > (GRADE_ORDER[pl.bestGrade || ''] ?? -1)) {
      pl.bestGrade = grade;
    }
    pl.updatedAt = Date.now();
    await idbPut(pl);
    this.emit();
  }

  async mergeFromCloud(cloudPlaylists = []) {
    if (!Array.isArray(cloudPlaylists) || !cloudPlaylists.length) return;
    await this.init();
    const map = new Map(this.playlists.map((p) => [p.id, p]));
    for (const cp of cloudPlaylists) {
      if (!cp || !cp.id || !Array.isArray(cp.tracks)) continue;
      const existing = map.get(cp.id);
      if (!existing || (cp.updatedAt || 0) >= (existing.updatedAt || 0)) {
        const clean = { ...cp, tracks: dedupeTracks(cp.tracks) };
        if (clean.tracks.length) {
          map.set(clean.id, clean);
          await idbPut(clean);
        }
      }
    }
    this.playlists = [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    this.emit();
  }
}

export const kmodeLibrary = new KModeLibrary();
