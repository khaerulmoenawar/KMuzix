// KMuzix Infinite Live Music Engine (Thousands -> Tens of Thousands -> Unlimited Real Studio Tracks)
// Zero API keys, zero backend: streams clean studio tracks from Apple Music Search & Live Top Charts,
// strictly filters out covers/karaoke/remixes, deduplicates globally, and persists in IndexedDB.

import { CATALOG } from './catalog.js';
import { normalizeText } from './scoring.js';

const DB_NAME = 'kmuzix_infinite_catalog_v1';
const DB_VERSION = 1;
const STORE_TRACKS = 'tracks';
const STORE_META = 'meta';

const BAD_TRACK_RE =
  /karaoke|tribute|lullaby|ringtone|8-bit|8 bit|instrumental|made famous|originally performed|sped up|slowed|nightcore|reverb|music box|commentary|acapella|a cappella|soundalike|parody|workout mix|backing track|minus one|piano version|guitar cover|acoustic cover|cover version|live at |live from |live in |\(live\)|\[live\]|medley|skit|interlude|dialogue|intro \(|outro \(/i;

const BAD_ARTIST_RE =
  /kidz bop|karaoke|vitamin string|piano tribute|lullaby|tribute band|hit crew|prosource|ameritz|party tyme|countdown singers|cover|soundalike|backing|made famous|rockabye baby|twinkle twinkle|relaxing piano|sleep baby|music box/i;

// ============================================================================
// Massive Multi-Region Curated Seed Atlas (300+ Iconic Seeds -> 25,000+ Tracks)
// ============================================================================

const SEEDS = [
  // ---- INDONESIA (Pop, Rock, Indie, Nostalgia 90s-2020s, HipHop, Koplo) ----
  ...[
    'Dewa 19', 'Sheila On 7', 'NOAH', 'Peterpan', 'Padi', 'Tulus', 'Hindia', 'Bernadya',
    'Nadin Amizah', 'Juicy Luicy', 'Mahalini', 'Lyodra', 'Tiara Andini', 'Rizky Febian',
    'Pamungkas', 'Sal Priadi', 'Fourtwnty', 'Payung Teduh', 'Maliq & D\'Essentials', 'Kahitna',
    'Yovie & Nuno', 'Glenn Fredly', 'Chrisye', 'Rossa', 'Raisa', 'Afgan', 'Judika',
    'Isyana Sarasvati', 'Yura Yunita', 'Slank', 'Gigi', 'Ungu', 'Nidji', 'D\'Masiv',
    'Letto', 'Samsons', 'ST12', 'Armada', 'Wali', 'Kangen Band', 'Kotak', 'Ada Band',
    'Kerispatih', 'Jamrud', 'Naif', 'KLa Project', 'Iwan Fals', 'Nike Ardilla', 'Ebiet G Ade',
    'Cokelat', 'Vierra', 'Vierratale', 'Geisha', 'Drive', 'J-Rocks', 'Repvblik', 'Seventeen',
    'Bondan Prakoso', 'Efek Rumah Kaca', 'Feast', 'Reality Club', 'Lomba Sihir', 'Perunggu',
    'Banda Neira', 'Danilla', 'Barasuara', 'Sore', 'Mocca', 'White Shoes & The Couples Company',
    'Ardhito Pramono', 'Kunto Aji', 'Teddy Adhitya', 'Feby Putri', 'Fiersa Besari', 'Last Child',
    'For Revenge', 'Virgoun', 'Budi Doremi', 'Anji', 'Cakra Khan', 'Melly Goeslaw', 'Agnez Mo',
    'Maudy Ayunda', 'Ziva Magnolya', 'Keisya Levronka', 'Fabio Asher', 'Nadhif Basalamah',
    'Salma Salsabil', 'Rony Parulian', 'Ghea Indrawari', 'Anggi Marito', 'Aziz Hedra', 'Jaz',
    'HIVI!', 'RAN', 'GAC', 'JKT48', 'Superman Is Dead', 'Tipe-X', 'Endank Soekamti',
    'Shaggydog', 'Denny Caknan', 'NDX A.K.A.', 'Guyon Waton', 'Happy Asmara', 'Weird Genius',
    'Rich Brian', 'NIKI', 'Stephanie Poetri', 'Ramengvrl', 'Saykoji', 'Adrian Khalif',
  ].map((term) => ({ term, region: 'indonesia', country: 'ID', kind: 'artist' })),

  // ---- GLOBAL POP & CHART ICONS ----
  ...[
    'Taylor Swift', 'The Weeknd', 'Bruno Mars', 'Billie Eilish', 'Dua Lipa', 'Ariana Grande',
    'Olivia Rodrigo', 'Sabrina Carpenter', 'Chappell Roan', 'Ed Sheeran', 'Adele', 'Rihanna',
    'Beyonce', 'Lady Gaga', 'Justin Bieber', 'Harry Styles', 'Post Malone', 'Maroon 5',
    'OneRepublic', 'Imagine Dragons', 'Katy Perry', 'Britney Spears', 'Michael Jackson',
    'Madonna', 'Whitney Houston', 'Mariah Carey', 'Celine Dion', 'ABBA', 'Elton John',
    'Stevie Wonder', 'Backstreet Boys', 'Westlife', 'One Direction', 'Shawn Mendes',
    'Charlie Puth', 'Sam Smith', 'Lewis Capaldi', 'Sia', 'Halsey', 'Troye Sivan',
    'Charli xcx', 'Gracie Abrams', 'Benson Boone', 'Teddy Swims', 'Hozier', 'Noah Kahan',
    'Conan Gray', 'Lauv', 'LANY', 'John Mayer', 'Jason Mraz', 'Miley Cyrus', 'Selena Gomez',
    'Shakira', 'Bad Bunny', 'Rosalia', 'Justin Timberlake', 'P!nk', 'Kelly Clarkson',
    'Avril Lavigne', 'Christina Aguilera', 'Nelly Furtado', 'Pharrell Williams',
  ].map((term) => ({ term, region: 'global', country: 'US', genreHint: 'pop', kind: 'artist' })),

  // ---- GLOBAL ROCK, CLASSIC & METAL ----
  ...[
    'Queen', 'The Beatles', 'Coldplay', 'Linkin Park', 'Nirvana', 'Radiohead',
    'Arctic Monkeys', 'Oasis', 'Green Day', 'Red Hot Chili Peppers', 'Foo Fighters',
    'Metallica', 'AC/DC', 'Guns N Roses', 'Pink Floyd', 'Led Zeppelin', 'Fleetwood Mac',
    'Bon Jovi', 'U2', 'The Rolling Stones', 'David Bowie', 'Prince', 'Muse', 'The Killers',
    'The Strokes', 'Paramore', 'My Chemical Romance', 'Fall Out Boy', 'Blink-182',
    'Twenty One Pilots', 'System of a Down', 'Bring Me The Horizon', 'Avenged Sevenfold',
    'Slipknot', 'Evanescence', 'Hoobastank', 'Nickelback', 'The 1975', 'Blur', 'Pulp',
    'Aerosmith', 'Eagles', 'Journey', 'Toto', 'Creedence Clearwater Revival', 'The Police',
    'Depeche Mode', 'The Cure', 'The Smiths', 'R.E.M.', 'Pearl Jam', 'Soundgarden',
  ].map((term) => ({ term, region: 'global', country: 'US', genreHint: 'rock', kind: 'artist' })),

  // ---- GLOBAL ALT & INDIE ----
  ...[
    'Tame Impala', 'Lana Del Rey', 'Cigarettes After Sex', 'Clairo', 'Mac DeMarco',
    'Mitski', 'Phoebe Bridgers', 'Rex Orange County', 'Boy Pablo', 'Men I Trust',
    'Beabadoobee', 'The Neighbourhood', 'Chase Atlantic', 'Joji', 'Keshi', 'HONNE',
    'Glass Animals', 'Gorillaz', 'Vampire Weekend', 'Cage The Elephant', 'Foster The People',
    'MGMT', 'M83', 'Beach House', 'Deftones', 'Weezer', 'Bon Iver', 'Dominic Fike',
    'd4vd', 'Laufey', 'Faye Webster', 'Wave to Earth', 'Suki Waterhouse', 'Wallows',
  ].map((term) => ({ term, region: 'global', country: 'US', genreHint: 'alternative', kind: 'artist' })),

  // ---- GLOBAL HIP-HOP & RAP ----
  ...[
    'Kendrick Lamar', 'Drake', 'Eminem', 'Kanye West', 'Travis Scott', 'J. Cole',
    'Tyler, The Creator', '2Pac', 'The Notorious B.I.G.', '50 Cent', 'Snoop Dogg',
    'Dr. Dre', 'JAY-Z', 'Lil Wayne', 'Nicki Minaj', 'Cardi B', 'Doja Cat', 'Future',
    'Metro Boomin', '21 Savage', 'Playboi Carti', 'A$AP Rocky', 'Kid Cudi', 'Mac Miller',
    'Juice WRLD', 'XXXTENTACION', 'Pop Smoke', 'Central Cee', 'Outkast', 'Nas',
    'Megan Thee Stallion', 'Lil Uzi Vert', 'Baby Keem', 'Gunna', 'Ice Cube',
  ].map((term) => ({ term, region: 'global', country: 'US', genreHint: 'hiphop', kind: 'artist' })),

  // ---- GLOBAL R&B & SOUL ----
  ...[
    'SZA', 'Frank Ocean', 'Daniel Caesar', 'Giveon', 'Summer Walker', 'Bryson Tiller',
    'Khalid', 'Usher', 'Alicia Keys', 'Ne-Yo', 'Chris Brown', 'Miguel', 'H.E.R.',
    'Brent Faiyaz', 'Kehlani', 'Jhene Aiko', 'Victoria Monet', 'Tyla', 'Amy Winehouse',
    'Lauryn Hill', 'Marvin Gaye', 'Aretha Franklin', 'Erykah Badu', 'Anderson .Paak',
    'Silk Sonic', 'The Isley Brothers', 'Sade', 'SnoH Aalegra',
  ].map((term) => ({ term, region: 'global', country: 'US', genreHint: 'rnb', kind: 'artist' })),

  // ---- GLOBAL ELECTRONIC & DANCE ----
  ...[
    'Daft Punk', 'Avicii', 'Calvin Harris', 'David Guetta', 'Martin Garrix', 'Kygo',
    'Zedd', 'Skrillex', 'Marshmello', 'Alan Walker', 'The Chainsmokers',
    'Swedish House Mafia', 'Tiesto', 'deadmau5', 'Disclosure', 'Flume', 'ODESZA',
    'Porter Robinson', 'Fred again..', 'Peggy Gou', 'Illenium', 'Clean Bandit',
    'Major Lazer', 'DJ Snake', 'Justice', 'KAYTRANADA', 'RUFUS DU SOL', 'Bicep',
  ].map((term) => ({ term, region: 'global', country: 'US', genreHint: 'electronic', kind: 'artist' })),

  // ---- K-POP ----
  ...[
    'BTS', 'BLACKPINK', 'NewJeans', 'TWICE', 'SEVENTEEN', 'Stray Kids', 'EXO', 'BIGBANG',
    'aespa', 'IVE', 'LE SSERAFIM', '(G)I-DLE', 'ITZY', 'Red Velvet', 'Girls\' Generation',
    'SHINee', 'NCT 127', 'NCT DREAM', 'ENHYPEN', 'TOMORROW X TOGETHER', 'ATEEZ', 'IU',
    'Jung Kook', 'Jimin', 'TAEYEON', 'JENNIE', 'ROSE', 'LISA', 'PSY', 'DAY6', 'AKMU',
    'ILLIT', 'BABYMONSTER', 'KISS OF LIFE', 'FIFTY FIFTY', 'G-DRAGON', 'ZICO', 'Crush',
    'DEAN', 'DPR IAN', 'BIBI', 'TREASURE', 'MONSTA X', 'GOT7', 'MAMAMOO', '2NE1',
    'Super Junior', 'RIIZE', 'BOYNEXTDOOR', 'TWS',
  ].map((term) => ({ term, region: 'kpop', country: 'US', genreHint: 'kpop', kind: 'artist' })),

  // ---- J-POP / ANIME / CITY POP ----
  ...[
    'YOASOBI', 'Kenshi Yonezu', 'Official HIGE DANdism', 'Fujii Kaze', 'Ado', 'Eve',
    'LiSA', 'Aimer', 'RADWIMPS', 'King Gnu', 'Vaundy', 'Mrs. GREEN APPLE', 'Hikaru Utada',
    'ONE OK ROCK', 'Creepy Nuts', 'Yorushika', 'ZUTOMAYO', 'Aimyon', 'back number',
    'Miki Matsubara', 'Mariya Takeuchi', 'Anri', 'Tatsuro Yamashita', 'BABYMETAL',
    'ASIAN KUNG-FU GENERATION', 'KANA-BOON', 'FLOW', 'imase', 'ATARASHII GAKKO!',
  ].map((term) => ({ term, region: 'jpop', country: 'JP', genreHint: 'pop', kind: 'artist' })),
];

// Infinite procedural queries so discovery NEVER hits a ceiling (decades × genres × storefronts)
const ERA_KEYWORDS = {
  classic: ['1970s hits', '1970s rock', '1960s classic', 'disco classic', 'soul classic'],
  '1980s': ['1980s hits', '80s pop', '80s rock', 'synthpop 80s', 'new wave 80s'],
  '1990s': ['1990s hits', '90s pop', '90s rock', '90s rnb', '90s hip hop', 'lagu indonesia 90an'],
  '2000s': ['2000s hits', '2000s pop', '2000s rock', '2000s rnb', 'band indonesia 2000an'],
  '2010s': ['2010s hits', '2010s pop', '2010s edm', '2010s hip hop', 'pop indonesia 2010'],
  '2020s': ['2024 hits', '2025 pop', 'viral tiktok hits', 'pop indonesia terbaru', 'kpop 2024'],
};

const GENRE_KEYWORDS = {
  pop: ['top pop hits', 'pop anthem', 'chart pop'],
  rock: ['rock anthem', 'classic rock', 'indie rock'],
  alternative: ['indie pop', 'alternative hits', 'shoegaze dream pop'],
  hiphop: ['hip hop hits', 'rap anthem', 'trap hits'],
  rnb: ['rnb soul hits', 'modern rnb', '90s rnb'],
  electronic: ['edm hits', 'house anthem', 'electronic dance'],
  kpop: ['k-pop hits', 'kpop comeback', 'korean pop'],
};

// ============================================================================
// Helpers: Strict Cleaning, Classification & IndexedDB Persistence
// ============================================================================

function cleanTitle(t) {
  return String(t || '')
    .replace(/\s*\((?:Remastered|Remaster|Radio Edit|Single Version|Album Version|Original Mix|Explicit|Clean|Deluxe|Bonus Track)[^)]*\)/gi, '')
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

function classifyGenre(primaryGenre = '', fallback = 'pop') {
  const g = String(primaryGenre || '').toLowerCase();
  if (g.includes('k-pop')) return 'kpop';
  if (g.includes('hip-hop') || g.includes('rap')) return 'hiphop';
  if (g.includes('r&b') || g.includes('soul') || g.includes('funk')) return 'rnb';
  if (g.includes('electronic') || g.includes('dance') || g.includes('house') || g.includes('techno')) return 'electronic';
  if (g.includes('alternative') || g.includes('indie') || g.includes('folk') || g.includes('singer/songwriter')) return 'alternative';
  if (g.includes('rock') || g.includes('metal') || g.includes('punk') || g.includes('grunge')) return 'rock';
  if (g.includes('pop') || g.includes('j-pop') || g.includes('anime')) return 'pop';
  return fallback || 'pop';
}

function isValidStudioItem(item) {
  if (!item || item.kind !== 'song' || !item.trackId || !item.trackName || !item.artistName) return false;
  if (!item.previewUrl || !item.artworkUrl100) return false;
  if (item.trackTimeMillis && item.trackTimeMillis < 70000) return false;
  if (BAD_ARTIST_RE.test(item.artistName)) return false;
  if (BAD_TRACK_RE.test(`${item.trackName} ${item.collectionName || ''}`)) return false;
  return true;
}

function mapRawToTrack(item, { region = 'global', genreHint = null, rankIndex = 12, featuredArtist = null } = {}) {
  const year = item.releaseDate ? Number(String(item.releaseDate).slice(0, 4)) : 2020;
  const title = cleanTitle(item.trackName) || item.trackName;
  const genre = region === 'kpop' ? 'kpop' : classifyGenre(item.primaryGenreName, genreHint || 'pop');
  const difficulty =
    rankIndex < 5 ? 'easy' :
    rankIndex < 14 ? 'medium' :
    rankIndex < 30 ? 'hard' :
    rankIndex < 55 ? 'expert' : 'impossible';

  return {
    id: item.trackId,
    title,
    artist: item.artistName,
    featuredArtist,
    album: item.collectionName || '',
    year: year > 1940 && year <= 2030 ? year : 2020,
    era: eraFromYear(year),
    genre,
    region,
    difficulty,
    previewUrl: item.previewUrl,
    artwork: String(item.artworkUrl100).replace('100x100bb', '600x600bb'),
    appleUrl: item.trackViewUrl || '',
    isLive: true,
  };
}

function openCacheDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_TRACKS)) {
          db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// ============================================================================
// InfinitePoolManager Singleton
// ============================================================================

class InfinitePoolManager {
  constructor() {
    this.tracks = [];
    this.idSet = new Set();
    this.sigSet = new Set();
    this.usedSeeds = new Set();
    this.listeners = new Set();
    this.db = null;
    this.isFetching = false;
    this.proceduralNonce = 0;
    this.lastFetchAt = 0;
    this.rateLimitedUntil = 0;

    // Seed synchronously with curated 494 anchor hits (zero startup wait!)
    this._ingestTracks(CATALOG, false);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    this.listeners.forEach((fn) => {
      try {
        fn({ total: this.tracks.length, isFetching: this.isFetching });
      } catch {}
    });
  }

  _ingestTracks(list, persist = true) {
    const added = [];
    for (const tr of list) {
      if (!tr || !tr.id || !tr.title || !tr.artist || !tr.previewUrl) continue;
      if (this.idSet.has(tr.id)) continue;
      const sig = `${normalizeText(tr.title)}::${normalizeText(tr.artist)}`;
      if (!sig || sig === '::' || this.sigSet.has(sig)) continue;
      this.idSet.add(tr.id);
      this.sigSet.add(sig);
      this.tracks.push(tr);
      added.push(tr);
    }
    if (added.length > 0) {
      if (persist) this._persistTracks(added);
      this._emit();
    }
    return added.length;
  }

  async _persistTracks(list) {
    if (!this.db || !list.length) return;
    try {
      const tx = this.db.transaction([STORE_TRACKS, STORE_META], 'readwrite');
      const store = tx.objectStore(STORE_TRACKS);
      for (const tr of list) store.put(tr);
      tx.objectStore(STORE_META).put({ key: 'usedSeeds', value: Array.from(this.usedSeeds) });
    } catch {}
  }

  async init() {
    this.db = await openCacheDb();
    if (this.db) {
      try {
        const loaded = await new Promise((resolve) => {
          const tx = this.db.transaction([STORE_TRACKS, STORE_META], 'readonly');
          const tracksReq = tx.objectStore(STORE_TRACKS).getAll();
          const metaReq = tx.objectStore(STORE_META).get('usedSeeds');
          let tRes = [];
          let mRes = null;
          tracksReq.onsuccess = () => { tRes = tracksReq.result || []; };
          metaReq.onsuccess = () => { mRes = metaReq.result?.value || null; };
          tx.oncomplete = () => resolve({ tRes, mRes });
          tx.onerror = () => resolve({ tRes: [], mRes: null });
        });
        if (Array.isArray(loaded.mRes)) {
          loaded.mRes.forEach((s) => this.usedSeeds.add(s));
        }
        if (loaded.tRes.length) {
          this._ingestTracks(loaded.tRes, false);
        }
      } catch {}
    }

    // Gentle non-blocking starter hydration (1.4s after load so audio & UI stay 100% instant)
    setTimeout(() => {
      if (this.tracks.length < 1800) {
        this.expandBatches(5, { region: 'all' });
      }
    }, 1400);
  }

  getAllTracks() {
    return this.tracks;
  }

  getCount() {
    return this.tracks.length;
  }

  getFiltered(f = {}) {
    return this.tracks.filter((s) => {
      if (f.difficulty && f.difficulty !== 'all' && s.difficulty !== f.difficulty) return false;
      if (f.region && f.region !== 'all' && s.region !== f.region) return false;
      if (f.genre && f.genre !== 'all' && s.genre !== f.genre) return false;
      if (f.era && f.era !== 'all' && s.era !== f.era) return false;
      if (f.artist && f.artist !== 'all') {
        const fa = f.artist.toLowerCase();
        if (s.featuredArtist !== f.artist && !s.artist.toLowerCase().includes(fa)) return false;
      }
      return true;
    });
  }

  _pickSeedsForFilters(filters = {}, count = 3) {
    const region = filters.region && filters.region !== 'all' ? filters.region : null;
    const genre = filters.genre && filters.genre !== 'all' ? filters.genre : null;
    const era = filters.era && filters.era !== 'all' ? filters.era : null;
    const artist = filters.artist && filters.artist !== 'all' ? filters.artist : null;

    const chosen = [];

    // 1. Direct artist filter boost
    if (artist) {
      const country = region === 'indonesia' ? 'ID' : region === 'jpop' ? 'JP' : 'US';
      chosen.push({
        term: artist,
        region: region || 'global',
        country,
        genreHint: genre || null,
        kind: 'artist',
        key: `artist:${artist}:${country}`,
      });
      return chosen;
    }

    // 2. Era + Region/Genre procedural queries when era or specific genre is requested
    if (era && ERA_KEYWORDS[era]) {
      const kws = ERA_KEYWORDS[era];
      const kw = kws[this.proceduralNonce % kws.length];
      this.proceduralNonce += 1;
      const country = region === 'indonesia' ? 'ID' : region === 'jpop' ? 'JP' : 'US';
      chosen.push({
        term: region === 'indonesia' ? `${kw} indonesia` : region === 'kpop' ? `kpop ${era}` : kw,
        region: region || 'global',
        country,
        genreHint: genre || null,
        kind: 'topic',
        key: `era:${era}:${region || 'all'}:${this.proceduralNonce}`,
      });
    }

    // 3. Curated artist seeds matching region & genre
    let pool = SEEDS.filter((s) => {
      if (region && s.region !== region) return false;
      if (genre && s.genreHint && s.genreHint !== genre) return false;
      return !this.usedSeeds.has(`seed:${s.term}`);
    });

    // If genre filter narrows too far, broaden to matching region
    if (pool.length < count && region) {
      pool = SEEDS.filter((s) => s.region === region && !this.usedSeeds.has(`seed:${s.term}`));
    }
    if (pool.length < count) {
      pool = SEEDS.filter((s) => !this.usedSeeds.has(`seed:${s.term}`));
    }

    // Shuffle and pick balanced multi-region mix when region === 'all'
    if (!region && pool.length >= count && count >= 3) {
      const byReg = {
        indonesia: pool.filter((s) => s.region === 'indonesia'),
        global: pool.filter((s) => s.region === 'global'),
        kpop: pool.filter((s) => s.region === 'kpop'),
        jpop: pool.filter((s) => s.region === 'jpop'),
      };
      const order = ['indonesia', 'global', 'global', 'kpop', 'indonesia', 'jpop'];
      for (let i = 0; i < count && chosen.length < count; i++) {
        const bucket = byReg[order[i % order.length]];
        if (bucket && bucket.length) {
          const pick = bucket.splice(Math.floor(Math.random() * bucket.length), 1)[0];
          chosen.push({ ...pick, key: `seed:${pick.term}` });
        }
      }
    } else {
      const shuffled = [...pool].sort(() => Math.random() - 0.5);
      for (const s of shuffled) {
        if (chosen.length >= count) break;
        chosen.push({ ...s, key: `seed:${s.term}` });
      }
    }

    // 4. Infinite procedural generator fallback once all 300+ curated seeds are fetched!
    while (chosen.length < count) {
      this.proceduralNonce += 1;
      const gList = genre && GENRE_KEYWORDS[genre] ? GENRE_KEYWORDS[genre] : Object.values(GENRE_KEYWORDS).flat();
      const years = [1978, 1984, 1989, 1994, 1999, 2003, 2007, 2011, 2015, 2018, 2021, 2023, 2024, 2025];
      const yr = years[this.proceduralNonce % years.length];
      const kw = gList[(this.proceduralNonce * 7) % gList.length];
      const country = region === 'indonesia' ? 'ID' : region === 'jpop' ? 'JP' : ['US', 'GB', 'ID'][this.proceduralNonce % 3];
      const resolvedReg = region || (country === 'ID' ? 'indonesia' : country === 'JP' ? 'jpop' : 'global');
      chosen.push({
        term: `${kw} ${yr}`,
        region: resolvedReg,
        country,
        genreHint: genre || null,
        kind: 'topic',
        key: `proc:${kw}:${yr}:${country}:${this.proceduralNonce}`,
      });
    }

    return chosen;
  }

  async _fetchSeed(seed) {
    if (Date.now() < this.rateLimitedUntil) return 0;

    // Gentle spacing (~350ms) so Apple Music Search API never throttles us
    const since = Date.now() - this.lastFetchAt;
    if (since < 350) {
      await new Promise((r) => setTimeout(r, 350 - since));
    }
    this.lastFetchAt = Date.now();

    const limit = seed.kind === 'artist' ? 120 : 160;
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(seed.term)}&media=music&entity=song&country=${seed.country || 'US'}&limit=${limit}`;

    try {
      const res = await fetch(url);
      if (res.status === 403 || res.status === 429) {
        this.rateLimitedUntil = Date.now() + 15000;
        return 0;
      }
      if (!res.ok) return 0;
      const data = await res.json();
      const raw = data.results || [];
      if (seed.key) this.usedSeeds.add(seed.key);

      const nSeed = normalizeText(seed.term);
      const mapped = [];
      let rank = 0;

      for (const item of raw) {
        if (!isValidStudioItem(item)) continue;

        // On artist seeds, ensure track actually belongs to or features that artist (prevents tribute/compilation pollution!)
        if (seed.kind === 'artist') {
          const na = normalizeText(item.artistName);
          const nt = normalizeText(item.trackName);
          const matchesArtist =
            na === nSeed ||
            na.includes(nSeed) ||
            nSeed.includes(na) ||
            nt.includes(nSeed);
          if (!matchesArtist) continue;
        }

        mapped.push(
          mapRawToTrack(item, {
            region: seed.region || 'global',
            genreHint: seed.genreHint || null,
            rankIndex: rank,
            featuredArtist: seed.kind === 'artist' ? item.artistName : null,
          })
        );
        rank += 1;
      }

      return this._ingestTracks(mapped, true);
    } catch {
      return 0;
    }
  }

  async expandBatches(batchCount = 3, filters = {}) {
    if (this.isFetching && this._activeFetchPromise) {
      // Wait for current hydration batch to finish, then satisfy filter-specific request if still needed
      await this._activeFetchPromise.catch(() => {});
    }
    if (this.isFetching) return 0;

    this.isFetching = true;
    this._emit();

    let totalAdded = 0;
    const run = (async () => {
      try {
        const seeds = this._pickSeedsForFilters(filters, batchCount);
        for (const seed of seeds) {
          if (Date.now() < this.rateLimitedUntil) break;
          const added = await this._fetchSeed(seed);
          totalAdded += added;
        }
      } finally {
        this.isFetching = false;
        this._activeFetchPromise = null;
        this._emit();
      }
      return totalAdded;
    })();

    this._activeFetchPromise = run;
    return run;
  }

  async ensureForFilters(filters = {}, minCount = 35) {
    if (this.getFiltered(filters).length >= minCount) return 0;
    if (this.isFetching && this._activeFetchPromise) {
      await this._activeFetchPromise.catch(() => {});
      if (this.getFiltered(filters).length >= minCount) return 0;
    }
    return this.expandBatches(3, filters);
  }
}

export const infinitePool = new InfinitePoolManager();
