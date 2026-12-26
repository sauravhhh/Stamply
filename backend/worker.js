// Stamply private accounts backend — Cloudflare Worker + D1 + private KV.
// Images live only in KV (no public URL) and are served solely to the
// authenticated owner. Passwords: PBKDF2-HMAC-SHA256, per-user salt.
// Session tokens: random, stored only as SHA-256 hashes, 30-day expiry.
const ALLOWED_ORIGINS = new Set([
  'https://sauravhhh.com',
  'http://localhost:8000', 'http://127.0.0.1:8000',
  'http://localhost:5500', 'http://127.0.0.1:5500',
]);
const SESSION_MS = 30 * 24 * 3600 * 1000;
const PBKDF2_ITER = 60000;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_STAMPS_PER_USER = 2000;

const now = () => new Date().toISOString();
const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
const newId = p => p + '_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20);

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const h = {
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  };
  if (ALLOWED_ORIGINS.has(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
const json = (request, data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...corsHeaders(request) } });

async function sha256(text) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
function hashEq(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function hashPassword(password, saltHex, iterations = PBKDF2_ITER) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return hex(bits);
}

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, salt TEXT NOT NULL,
      iterations INTEGER NOT NULL, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS stamps (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, client_id TEXT NOT NULL,
      place TEXT NOT NULL, stamp_date TEXT NOT NULL, kv_key TEXT NOT NULL,
      size_bytes INTEGER NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(user_id, client_id))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_stamps_user ON stamps(user_id, stamp_date DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)'),
  ]);
  try { await env.DB.prepare('ALTER TABLE users ADD COLUMN google_sub TEXT').run(); } catch {}
  try { await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)').run(); } catch {}
  schemaReady = true;
}

async function rateLimit(env, key, limit, windowMs) {
  const t = Date.now();
  const row = await env.DB.prepare('SELECT window_start, count FROM rate_limits WHERE key=?').bind(key).first();
  if (!row || t - row.window_start >= windowMs) {
    await env.DB.prepare('INSERT INTO rate_limits (key,window_start,count) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET window_start=?, count=1')
      .bind(key, t, t).run();
    return true;
  }
  if (row.count >= limit) return false;
  await env.DB.prepare('UPDATE rate_limits SET count=count+1 WHERE key=?').bind(key).run();
  return true;
}
const clientIp = request => request.headers.get('CF-Connecting-IP') || 'unknown';

async function readJson(request, maxBytes = 65536) {
  const text = await request.text();
  if (text.length > maxBytes) throw new Error('too-large');
  try { return JSON.parse(text || '{}'); } catch { throw new Error('bad-json'); }
}

async function createSession(env, userId) {
  const token = newToken();
  await env.DB.prepare('INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)')
    .bind(await sha256(token), userId, Date.now() + SESSION_MS, now()).run();
  return token;
}
async function authUser(env, request) {
  const m = (request.headers.get('Authorization') || '').match(/^Bearer\s+([A-Za-z0-9_-]{16,128})$/);
  if (!m) return null;
  const tokenHash = await sha256(m[1]);
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, s.expires_at FROM sessions s
     JOIN users u ON u.id = s.user_id WHERE s.token_hash=?`).bind(tokenHash).first();
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(tokenHash).run();
    return null;
  }
  return { id: row.id, username: row.username, tokenHash };
}

const validUsername = u => /^[a-z0-9][a-z0-9_.-]{2,23}$/.test(u);
const publicStamp = r => ({
  id: r.id, clientId: r.client_id, place: r.place, date: r.stamp_date,
  sizeBytes: r.size_bytes, createdAt: r.created_at,
});

function decodePngBase64(b64) {
  if (typeof b64 !== 'string' || b64.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  let bin;
  try { bin = atob(b64); } catch { return null; }
  if (bin.length < 100 || bin.length > MAX_IMAGE_BYTES) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  // PNG signature + IHDR dimensions sanity
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return null;
  const dv = new DataView(bytes.buffer);
  const w = dv.getUint32(16), h = dv.getUint32(20);
  if (!w || !h || w > 2400 || h > 2400) return null;
  return bytes;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    try {
      await ensureSchema(env);

      if (path === '/health' && request.method === 'GET')
        return json(request, { ok: true, service: 'stamply-api', private: true });

      if (path === '/auth/signup' && request.method === 'POST') {
        if (!(await rateLimit(env, 'signup:' + clientIp(request), 10, 3600e3)))
          return json(request, { error: 'Too many attempts. Try again later.' }, 429);
        const b = await readJson(request);
        const username = clean(b.username, 24).toLowerCase();
        const password = String(b.password || '');
        if (!validUsername(username))
          return json(request, { error: 'Username must be 3-24 letters, numbers, dot, dash or underscore.' }, 400);
        if (password.length < 8 || password.length > 128)
          return json(request, { error: 'Password must be at least 8 characters.' }, 400);
        const existing = await env.DB.prepare('SELECT id FROM users WHERE username=?').bind(username).first();
        if (existing) return json(request, { error: 'That username is taken. Try another.' }, 409);
        const salt = hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
        const userId = newId('usr');
        try {
          await env.DB.prepare('INSERT INTO users (id,username,password_hash,salt,iterations,created_at) VALUES (?,?,?,?,?,?)')
            .bind(userId, username, await hashPassword(password, salt), salt, PBKDF2_ITER, now()).run();
        } catch {
          return json(request, { error: 'That username is taken. Try another.' }, 409);
        }
        const token = await createSession(env, userId);
        return json(request, { token, user: { id: userId, username } }, 201);
      }

      if (path === '/auth/login' && request.method === 'POST') {
        if (!(await rateLimit(env, 'login:' + clientIp(request), 20, 600e3)))
          return json(request, { error: 'Too many attempts. Try again later.' }, 429);
        const b = await readJson(request);
        const username = clean(b.username, 24).toLowerCase();
        const password = String(b.password || '');
        const user = validUsername(username)
          ? await env.DB.prepare('SELECT * FROM users WHERE username=?').bind(username).first()
          : null;
        // Always run PBKDF2 so unknown users cost the same as wrong passwords.
        const salt = user ? user.salt : '00'.repeat(16);
        const iter = user ? user.iterations : PBKDF2_ITER;
        const candidate = await hashPassword(password.slice(0, 128), salt, iter);
        if (!user || password.length > 128 || !hashEq(candidate, user.password_hash))
          return json(request, { error: 'Wrong username or password.' }, 401);
        const token = await createSession(env, user.id);
        return json(request, { token, user: { id: user.id, username: user.username } });
      }


      if (path === '/auth/google' && request.method === 'POST') {
        // Config-ready: enabled only when GOOGLE_CLIENT_ID var is set on the
        // Worker (needs a Web OAuth client with origin https://sauravhhh.com).
        if (!env.GOOGLE_CLIENT_ID)
          return json(request, { error: 'Google sign-in is not set up yet.' }, 501);
        if (!(await rateLimit(env, 'google:' + clientIp(request), 20, 600e3)))
          return json(request, { error: 'Too many attempts. Try again later.' }, 429);
        const b = await readJson(request);
        const idToken = String(b.idToken || '');
        if (!idToken || idToken.length > 4096)
          return json(request, { error: 'Google sign-in failed.' }, 401);
        const infoRes = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken));
        if (!infoRes.ok) return json(request, { error: 'Google sign-in failed.' }, 401);
        const info = await infoRes.json().catch(() => ({}));
        const issOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
        if (!issOk || info.aud !== env.GOOGLE_CLIENT_ID || !info.sub ||
            Number(info.exp) * 1000 < Date.now())
          return json(request, { error: 'Google sign-in failed.' }, 401);
        let user = await env.DB.prepare('SELECT * FROM users WHERE google_sub=?').bind(info.sub).first();
        if (!user) {
          const base = clean(String(info.email || '').split('@')[0], 18).toLowerCase()
            .replace(/[^a-z0-9_.-]/g, '') || 'user';
          let username = base.length >= 3 ? base : base + '-stamply';
          for (let i = 0; i < 20; i++) {
            const taken = await env.DB.prepare('SELECT id FROM users WHERE username=?').bind(username).first();
            if (!taken) break;
            username = base.slice(0, 16) + '-' + Math.random().toString(36).slice(2, 6);
          }
          const userId = newId('usr');
          await env.DB.prepare(
            'INSERT INTO users (id,username,password_hash,salt,iterations,created_at,google_sub) VALUES (?,?,?,?,?,?,?)')
            .bind(userId, username, '', '', 0, now(), info.sub).run();
          user = { id: userId, username };
        }
        const token = await createSession(env, user.id);
        return json(request, { token, user: { id: user.id, username: user.username } });
      }

      // Everything below requires a valid session; ownership comes from
      // the session only, never from client-supplied ids.
      const user = await authUser(env, request);
      if (!user) return json(request, { error: 'Login required.' }, 401);

      if (path === '/auth/logout' && request.method === 'POST') {
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(user.tokenHash).run();
        return json(request, { ok: true });
      }
      if (path === '/me' && request.method === 'GET')
        return json(request, { user: { id: user.id, username: user.username } });

      if (path === '/stamps' && request.method === 'GET') {
        const rows = await env.DB.prepare(
          'SELECT * FROM stamps WHERE user_id=? ORDER BY stamp_date DESC, created_at DESC LIMIT ?')
          .bind(user.id, MAX_STAMPS_PER_USER).all();
        return json(request, { stamps: rows.results.map(publicStamp) });
      }

      if (path === '/stamps' && request.method === 'POST') {
        if (!(await rateLimit(env, 'upload:' + user.id, 120, 3600e3)))
          return json(request, { error: 'Too many uploads. Try again later.' }, 429);
        const b = await readJson(request, MAX_IMAGE_BYTES * 2);
        const clientId = clean(b.clientId, 64);
        if (!/^[A-Za-z0-9_-]{4,64}$/.test(clientId))
          return json(request, { error: 'Invalid stamp.' }, 400);
        const existing = await env.DB.prepare('SELECT * FROM stamps WHERE user_id=? AND client_id=?')
          .bind(user.id, clientId).first();
        if (existing) return json(request, { stamp: publicStamp(existing), duplicate: true });
        const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM stamps WHERE user_id=?')
          .bind(user.id).first();
        if (count.n >= MAX_STAMPS_PER_USER)
          return json(request, { error: 'Collection is full.' }, 409);
        const bytes = decodePngBase64(b.imageBase64);
        if (!bytes) return json(request, { error: 'Invalid stamp image.' }, 400);
        const place = clean(b.place, 28) || 'Somewhere';
        const date = !isNaN(Date.parse(b.date)) ? new Date(b.date).toISOString() : now();
        const id = newId('st');
        const kvKey = 'stamp:' + user.id + ':' + id;
        await env.IMAGES.put(kvKey, bytes, { metadata: { userId: user.id } });
        try {
          await env.DB.prepare(
            'INSERT INTO stamps (id,user_id,client_id,place,stamp_date,kv_key,size_bytes,created_at) VALUES (?,?,?,?,?,?,?,?)')
            .bind(id, user.id, clientId, place, date, kvKey, bytes.length, now()).run();
        } catch (e) {
          await env.IMAGES.delete(kvKey).catch(() => {});
          const dup = await env.DB.prepare('SELECT * FROM stamps WHERE user_id=? AND client_id=?')
            .bind(user.id, clientId).first();
          if (dup) return json(request, { stamp: publicStamp(dup), duplicate: true });
          throw e;
        }
        return json(request, { stamp: { id, clientId, place, date, sizeBytes: bytes.length, createdAt: now() } }, 201);
      }

      const m = path.match(/^\/stamps\/([A-Za-z0-9_-]+)(\/image)?$/);
      if (m) {
        const row = await env.DB.prepare('SELECT * FROM stamps WHERE id=? AND user_id=?')
          .bind(m[1], user.id).first();
        if (!row) return json(request, { error: 'Stamp not found.' }, 404);
        if (m[2] && request.method === 'GET') {
          const obj = await env.IMAGES.get(row.kv_key, { type: 'arrayBuffer' });
          if (!obj) return json(request, { error: 'Stamp not found.' }, 404);
          return new Response(obj, { headers: {
            'Content-Type': 'image/png', ...corsHeaders(request),
          } });
        }
        if (!m[2] && request.method === 'GET')
          return json(request, { stamp: publicStamp(row) });
        if (!m[2] && request.method === 'DELETE') {
          await env.IMAGES.delete(row.kv_key);
          await env.DB.prepare('DELETE FROM stamps WHERE id=? AND user_id=?').bind(row.id, user.id).run();
          return json(request, { ok: true });
        }
      }

      return json(request, { error: 'Not found.' }, 404);
    } catch (e) {
      if (e && e.message === 'too-large') return json(request, { error: 'Request too large.' }, 413);
      if (e && e.message === 'bad-json') return json(request, { error: 'Invalid request.' }, 400);
      return json(request, { error: 'Something went wrong. Try again.' }, 500);
    }
  },
};
