// Accounts and synced PocketPal data. Each account is one SQLite-backed Durable Object.
// The browser stretches the password with PBKDF2, so the password itself never gets here.
const DAY = 86_400_000, STAY = 365 * DAY, MAX_SESSIONS = 20;
const MAX_FAILS = 10, LOCK = 15 * 60_000;
const MAX_BODY = 3_000_000, CHUNK = 200_000;
const NAME = /^[a-z0-9_-]{3,30}$/, KEY = /^[0-9a-f]{64}$/;

const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hash = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
function equal(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const STATUS = { taken: 409, login: 401, locked: 429, signed_out: 401, bad_request: 400 };

function validData(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d) || d.v !== 1 ||
      !Number.isSafeInteger(d.updatedAt) || d.updatedAt < 0 || !Array.isArray(d.profiles) || !d.profiles.length) return false;
  return d.profiles.every(p => {
    if (!p || typeof p !== 'object' || !p.jars || !Array.isArray(p.goals)) return false;
    const { savings, spending } = p.jars;
    if (!Number.isSafeInteger(savings) || savings < 0 || !Number.isSafeInteger(spending) || spending < 0) return false;
    let held = 0;
    for (const g of p.goals) {
      if (!g || !Number.isSafeInteger(g.saved) || g.saved < 0) return false;
      if (!g.bought) held += g.saved;
    }
    return savings >= held;
  });
}

export class Account {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.chain = Promise.resolve();
  }

  fetch(req) {
    const run = this.chain.then(() => this.handle(req));
    this.chain = run.catch(() => {});
    return run;
  }

  async startSession() {
    const sql = this.ctx.storage.sql;
    const token = random();
    sql.exec('DELETE FROM sessions WHERE used <= ?', Date.now() - STAY);
    sql.exec('DELETE FROM sessions WHERE token NOT IN (SELECT token FROM sessions ORDER BY used DESC LIMIT ?)', MAX_SESSIONS - 1);
    sql.exec('INSERT INTO sessions (token, used) VALUES (?, ?)', await hash(token), Date.now());
    return token;
  }

  readState() {
    const sql = this.ctx.storage.sql;
    const rows = sql.exec('SELECT rev, updated FROM account_state WHERE id = 1').toArray();
    if (!rows.length) return { rev: 0, updatedAt: 0, data: null };
    const body = sql.exec('SELECT body FROM account_chunks ORDER BY idx').toArray().map(r => r.body).join('');
    return { rev: rows[0].rev, updatedAt: rows[0].updated, data: JSON.parse(body) };
  }

  writeState(data, rev) {
    const sql = this.ctx.storage.sql, body = JSON.stringify(data);
    this.ctx.storage.transactionSync(() => {
      sql.exec('DELETE FROM account_chunks');
      for (let i = 0, n = 0; i < body.length; n++) {
        let end = Math.min(body.length, i + CHUNK);
        const c = body.charCodeAt(end - 1);
        if (end < body.length && c >= 0xd800 && c <= 0xdbff) end--;
        sql.exec('INSERT INTO account_chunks (idx, body) VALUES (?, ?)', n, body.slice(i, end));
        i = end;
      }
      sql.exec('INSERT OR REPLACE INTO account_state (id, rev, updated) VALUES (1, ?, ?)', rev, data.updatedAt);
    });
  }

  async handle(req) {
    const step = new URL(req.url).pathname.split('/').pop();
    const body = await req.json();
    const storage = this.ctx.storage, sql = storage.sql;
    const user = await storage.get('user');

    if (step === 'signup') {
      if (user) return reply({ code: 'taken' }, 409);
      const salt = random(), hashed = await hash(salt + body.key);
      sql.exec('CREATE TABLE IF NOT EXISTS account_state (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, updated INTEGER NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS account_chunks (idx INTEGER PRIMARY KEY, body TEXT NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, used INTEGER NOT NULL)');
      await storage.put('user', { salt, hash: hashed });
      if (body.data) this.writeState(body.data, 1);
      return reply({ token: await this.startSession() }, 201);
    }

    if (step === 'signin') {
      if (!user) return reply({ code: 'login' }, 401);
      const fails = await storage.get('fails') || { n: 0, at: 0 };
      if (Date.now() - fails.at > LOCK) fails.n = 0;
      if (fails.n >= MAX_FAILS) return reply({ code: 'locked' }, 429);
      const right = equal(await hash(user.salt + body.key), user.hash);
      if (!right) {
        await storage.put('fails', { n: fails.n + 1, at: fails.n ? fails.at : Date.now() });
        return reply({ code: 'login' }, 401);
      }
      await storage.delete('fails');
      return reply({ token: await this.startSession() });
    }

    if (!user) return reply(step === 'signout' ? {} : { code: 'signed_out' }, step === 'signout' ? 200 : 401);
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const tokenHash = await hash(token);
    const session = sql.exec('SELECT used FROM sessions WHERE token = ?', tokenHash).toArray()[0];
    if (step === 'signout') {
      sql.exec('DELETE FROM sessions WHERE token = ?', tokenHash);
      return reply({});
    }
    if (!session || Date.now() - session.used >= STAY) return reply({ code: 'signed_out' }, 401);
    if (Date.now() - session.used > DAY) sql.exec('UPDATE sessions SET used = ? WHERE token = ?', Date.now(), tokenHash);

    if (step === 'delete') {
      if (typeof body.key !== 'string' || !KEY.test(body.key) || !equal(await hash(user.salt + body.key), user.hash))
        return reply({ code: 'login' }, 401);
      await storage.deleteAll();
      return reply({});
    }

    if (step === 'sync') {
      const meta = sql.exec('SELECT rev, updated FROM account_state WHERE id = 1').toArray()[0] || { rev: 0, updated: 0 };
      if (body.data) {
        const accept = meta.rev === 0 ||
          (!body.initial && body.rev === meta.rev) ||
          body.data.updatedAt > meta.updated;
        if (accept) {
          this.writeState(body.data, meta.rev + 1);
          return reply({ rev: meta.rev + 1, accepted: true });
        }
      } else if (body.rev === meta.rev && !body.initial) {
        return reply({ rev: meta.rev, unchanged: true });
      }
      const current = this.readState();
      return reply({ rev: current.rev, data: current.data });
    }
    return reply({ code: 'bad_request' }, 400);
  }
}

export function localOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && u.origin === origin;
  } catch { return false; }
}

export async function accounts(req, env) {
  const origin = req.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = !origin || allowed.includes(origin) || (env.ALLOW_LOCAL_DEV !== 'false' && localOrigin(origin));
  const cors = { 'Vary': 'Origin' };
  if (origin && ok) {
    cors['Access-Control-Allow-Origin'] = origin;
    cors['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    cors['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    cors['Access-Control-Max-Age'] = '86400';
  }
  const finish = res => {
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  };
  const no = (code, status) => finish(reply({ code }, status));
  try {
    if (!ok) return no('forbidden', 403);
    if (req.method === 'OPTIONS') return finish(new Response(null, { status: 204 }));
    const step = new URL(req.url).pathname.slice('/api/account/'.length);
    if (!['signup', 'signin', 'signout', 'sync', 'delete'].includes(step)) return no('not_found', 404);
    if (req.method !== 'POST') return no('method', 405);
    if (Number(req.headers.get('Content-Length') || 0) > MAX_BODY) return no('too_large', 413);
    const raw = await req.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY) return no('too_large', 413);
    let body;
    try { body = JSON.parse(raw); } catch { return no('bad_request', 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return no('bad_request', 400);

    let name, token = '';
    if (step === 'signup' || step === 'signin') {
      if (env.SIGN_INS) {
        const { success } = await env.SIGN_INS.limit({ key: req.headers.get('CF-Connecting-IP') || 'unknown' });
        if (!success) return no('slow_down', 429);
      }
      name = body.name;
      if (typeof name !== 'string' || !NAME.test(name) || typeof body.key !== 'string' || !KEY.test(body.key)) return no('bad_request', 400);
      if (body.data !== undefined && (step !== 'signup' || !validData(body.data))) return no('bad_request', 400);
    } else {
      if (env.LIMIT) {
        const { success } = await env.LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') || 'unknown' });
        if (!success) return no('slow_down', 429);
      }
      const m = (req.headers.get('Authorization') || '').match(/^Bearer ([a-z0-9_-]{3,30})\.([a-f0-9]{64})$/);
      if (!m) return no('signed_out', 401);
      [, name, token] = m;
      if (body.name !== name) return no('signed_out', 401);
      if (step === 'sync') {
        if (!Number.isSafeInteger(body.rev) || body.rev < 0) return no('bad_request', 400);
        if (body.data !== undefined && !validData(body.data)) return no('bad_request', 400);
      }
    }
    const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(name));
    const res = await stub.fetch(new Request('https://account.internal/' + step, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body)
    }));
    return finish(res);
  } catch {
    return no('unavailable', 500);
  }
}
