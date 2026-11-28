// ============================================================================
// SongPulse Cloud Configuration (Supabase Free Tier)
// ============================================================================
// Untuk mengaktifkan Login Lintas Perangkat, Leaderboard Global, & Auto-Matchmaking:
// 1. Buat project gratis di https://supabase.com
// 2. Jalankan isi file supabase/schema.sql di SQL Editor Supabase
// 3. Matikan "Confirm email" di Authentication -> Providers -> Email
// 4. Tempel Project URL & Publishable/Anon Key di bawah ini!
//
// Catatan: Anon Key aman dipasang di frontend karena akses dilindungi Row Level Security (RLS).

export const DEFAULT_SUPABASE_URL = 'https://bvvrcronoifpwnzsveue.supabase.co';
export const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_erOL6MT7dOz1xFr-B6Zm9g_ibV_KUgX';

const RUNTIME_KEY = 'songpulse_supabase_runtime_v1';

function normalizeSupabaseUrl(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

export function getActiveSupabaseConfig() {
  if (DEFAULT_SUPABASE_URL && DEFAULT_SUPABASE_ANON_KEY) {
    return {
      url: normalizeSupabaseUrl(DEFAULT_SUPABASE_URL),
      anonKey: DEFAULT_SUPABASE_ANON_KEY.trim(),
      source: 'file',
    };
  }
  try {
    const raw = localStorage.getItem(RUNTIME_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.url && parsed?.anonKey) {
        return {
          url: normalizeSupabaseUrl(parsed.url),
          anonKey: String(parsed.anonKey).trim(),
          source: 'runtime',
        };
      }
    }
  } catch {}
  return { url: '', anonKey: '', source: 'none' };
}

export function saveRuntimeSupabaseConfig(url, anonKey) {
  const cleanUrl = normalizeSupabaseUrl(url);
  const cleanKey = String(anonKey || '').trim();
  if (!cleanUrl || !cleanKey) {
    localStorage.removeItem(RUNTIME_KEY);
    return { url: '', anonKey: '', source: 'none' };
  }
  localStorage.setItem(RUNTIME_KEY, JSON.stringify({ url: cleanUrl, anonKey: cleanKey }));
  return { url: cleanUrl, anonKey: cleanKey, source: 'runtime' };
}

export function clearRuntimeSupabaseConfig() {
  localStorage.removeItem(RUNTIME_KEY);
}
