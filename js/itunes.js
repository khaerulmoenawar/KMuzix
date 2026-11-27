// Live Apple Music iTunes API integration:
// 1. Live debounced autocomplete search (combined with local curated catalog)
// 2. Custom Any Artist mode (builds instant playable studio pool for ANY artist on Earth)
// 3. Auto-refresh previewUrl by permanent Apple Music trackId if a CDN preview ever rotates

import { normalizeText } from './scoring.js';

const BAD_PATTERNS = /karaoke|tribute|lullaby|ringtone|8-bit|instrumental|made famous|originally performed|sped up|slowed|music box|commentary|acapella|a cappella/i;

const searchCache = new Map();
const lookupCache = new Map();

function cleanTitle(t) {
  return String(t || '')
    .replace(/\s*\((?:Remastered|Remaster|Radio Edit|Single Version|Album Version|Original Mix|Explicit|Clean|Deluxe)[^)]*\)/gi, '')
    .replace(/\s*-\s*(?:\d{4}\s*)?(?:Remaster(?:ed)?|Single Version|Radio Edit).*$/i, '')
    .trim();
}

function eraFromYear(year) {
  if (!year || year < 1980) return 'classic';
  if (year < 1990) return '1980s';
  if (year < 2000) return '1990s';
  if (year < 2010) return '2000s';
  if (year < 2020) return '2010s';
  return '2020s';
}

function mapItunesItem(item, fallbackDifficulty = 'medium') {
  const year = item.releaseDate ? Number(String(item.releaseDate).slice(0, 4)) : 2020;
  return {
    id: item.trackId,
    title: cleanTitle(item.trackName) || item.trackName,
    artist: item.artistName,
    featuredArtist: null,
    album: item.collectionName || '',
    year,
    era: eraFromYear(year),
    genre: guessGenre(item.primaryGenreName),
    region: 'global',
    difficulty: fallbackDifficulty,
    previewUrl: item.previewUrl || '',
    artwork: (item.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    appleUrl: item.trackViewUrl || '',
    isLive: true,
  };
}

function guessGenre(primaryGenre = '') {
  const g = primaryGenre.toLowerCase();
  if (g.includes('k-pop')) return 'kpop';
  if (g.includes('hip-hop') || g.includes('rap')) return 'hiphop';
  if (g.includes('r&b') || g.includes('soul')) return 'rnb';
  if (g.includes('electronic') || g.includes('dance') || g.includes('house')) return 'electronic';
  if (g.includes('alternative') || g.includes('indie')) return 'alternative';
  if (g.includes('rock') || g.includes('metal') || g.includes('punk')) return 'rock';
  return 'pop';
}

export async function lookupTrackById(trackId) {
  const key = String(trackId);
  if (lookupCache.has(key)) return lookupCache.get(key);
  try {
    const res = await fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(key)}&entity=song`);
    if (!res.ok) return null;
    const data = await res.json();
    const item = (data.results || []).find((r) => r.kind === 'song' && r.previewUrl);
    if (!item) return null;
    const mapped = mapItunesItem(item);
    lookupCache.set(key, mapped);
    return mapped;
  } catch {
    return null;
  }
}

export async function searchLiveSongs(query, { country = 'US', limit = 12, signal } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const cacheKey = `${country}:${q.toLowerCase()}`;
  if (searchCache.has(cacheKey)) return searchCache.get(cacheKey);

  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&country=${country}&limit=${limit}`;
    const res = await fetch(url, { signal });
    if (!res.ok) return [];
    const data = await res.json();
    const seen = new Set();
    const results = [];
    for (const item of data.results || []) {
      if (item.kind !== 'song' || !item.trackName) continue;
      if (BAD_PATTERNS.test(`${item.trackName} ${item.collectionName || ''} ${item.artistName || ''}`)) continue;
      const sig = `${normalizeText(item.trackName)}::${normalizeText(item.artistName)}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      results.push(mapItunesItem(item));
    }
    searchCache.set(cacheKey, results);
    return results;
  } catch {
    return [];
  }
}

export async function buildCustomArtistPool(artistQuery, country = 'ID') {
  const q = String(artistQuery || '').trim();
  if (q.length < 2) return { artistName: '', tracks: [] };

  // Query both local storefront and US storefront in parallel (up to 200 raw studio candidates!)
  const urls = [
    `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&country=${country}&limit=100`,
    `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&country=US&limit=100`,
  ];

  const responses = await Promise.all(
    urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : { results: [] })).catch(() => ({ results: [] })))
  );

  const raw = [...(responses[0].results || []), ...(responses[1].results || [])];
  const nq = normalizeText(q);

  // Determine whether this is a direct artist query or a broader topic/soundtrack/genre query
  const artistCounts = new Map();
  for (const item of raw) {
    if (item.kind !== 'song' || !item.previewUrl) continue;
    const na = normalizeText(item.artistName);
    if (na === nq || na.includes(nq) || nq.includes(na)) {
      artistCounts.set(item.artistName, (artistCounts.get(item.artistName) || 0) + 1);
    }
  }

  let canonicalArtist = q;
  let maxCount = 0;
  for (const [name, count] of artistCounts.entries()) {
    if (count > maxCount) {
      maxCount = count;
      canonicalArtist = name;
    }
  }
  const isStrictArtist = maxCount >= 3;
  const nCanon = normalizeText(canonicalArtist);

  const seenSigs = new Set();
  const pool = [];
  for (const item of raw) {
    if (item.kind !== 'song' || !item.previewUrl) continue;
    if (BAD_PATTERNS.test(`${item.trackName} ${item.collectionName || ''} ${item.artistName || ''}`)) continue;
    if (/\blive\b|\bremix\b/i.test(item.trackName)) continue;

    if (isStrictArtist) {
      const na = normalizeText(item.artistName);
      if (!na.includes(nCanon) && !nCanon.includes(na) && !na.includes(nq)) continue;
    }

    const cleaned = cleanTitle(item.trackName);
    const sig = `${normalizeText(cleaned)}::${normalizeText(item.artistName)}`;
    if (!cleaned || seenSigs.has(sig)) continue;
    seenSigs.add(sig);

    const idx = pool.length;
    const diff =
      idx < 6 ? 'easy' : idx < 18 ? 'medium' : idx < 38 ? 'hard' : idx < 65 ? 'expert' : 'impossible';

    pool.push(mapItunesItem(item, diff));
    if (pool.length >= 120) break;
  }

  return { artistName: isStrictArtist ? canonicalArtist : q, tracks: pool };
}
