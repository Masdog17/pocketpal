import { accounts } from './account.js';
export { Account } from './account.js';

// PocketPal relay: holds purchases from an iPhone Shortcut until the paired app saves them.
// Each pairing has its own Durable Object. The Shortcut's code can only add purchases;
// the app keeps a separate code for reading and deleting them.

const DAY = 86400000;
const INACTIVE = 365 * DAY;
const MAX_QUEUE = 200;
const MAX_BODY = 8192;
const CATS = ['Games', 'Toys', 'Food', 'Clothes', 'Sports', 'Books', 'School', 'Other'];
const TOKEN = /^pp_([a-f0-9]{32})_([a-f0-9]{32})$/;

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const problem = (status, message) => { throw new Problem(status, message); };
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const hash = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
  .map(b => b.toString(16).padStart(2, '0')).join('');
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function bodyOf(req) {
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) problem(413, 'This request is too large.');
  const text = await req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY) problem(413, 'This request is too large.');
  let body;
  try { body = JSON.parse(text); } catch { problem(400, 'Send the purchase as JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) problem(400, 'Send the purchase as JSON.');
  return body;
}

// PocketPal uses US dollars. Accept 5, 5.50, $5.50, $1,234.50 and USD 5.50.
export function parseAmount(value) {
  let s;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) problem(400, 'The amount must be more than zero.');
    const c = Math.round(value * 100);
    if (Math.abs(value * 100 - c) > 0.000001) problem(400, 'The amount must be in whole cents.');
    s = (c / 100).toFixed(2);
  } else if (typeof value === 'string') {
    s = value.replace(/[\u00a0\u202f]/g, ' ').trim();
    s = s.replace(/^(?:USD\s*|US\$\s*|\$\s*)/i, '').replace(/\s*USD$/i, '').trim();
    if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
  } else problem(400, 'Add the purchase amount.');
  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(s)) problem(400, 'Use a positive US dollar amount, like 5.50.');
  const [whole, frac = ''] = s.split('.');
  const c = Number(whole || 0) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(c) || c <= 0 || c > 100000000) problem(400, 'The amount must be more than zero and no more than $1,000,000.');
  return c;
}

function purchaseOf(b) {
  const now = Date.now();
  const price = parseAmount(b.amount);
  if (b.currency !== undefined && b.currency !== '' && String(b.currency).toUpperCase() !== 'USD')
    problem(400, 'PocketPal only records US dollars.');
  if (b.merchant !== undefined && b.merchant !== null && typeof b.merchant !== 'string')
    problem(400, 'The merchant must be text.');
  const name = (b.merchant || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) || 'Apple Cash purchase';
  let at = now, day;
  if (b.date !== undefined && b.date !== null && b.date !== '') {
    if (typeof b.date !== 'string') problem(400, 'Use an ISO 8601 date.');
    if (/^\d{4}-\d{2}-\d{2}$/.test(b.date)) {
      const d = new Date(b.date + 'T12:00:00Z');
      if (isNaN(d) || d.toISOString().slice(0, 10) !== b.date) problem(400, 'Use a valid date.');
      day = b.date;
      at = d.getTime();
    } else {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(b.date))
        problem(400, 'Use an ISO 8601 date with a time zone.');
      at = Date.parse(b.date);
      if (!Number.isFinite(at)) problem(400, 'Use a valid date.');
    }
    if (at > now + DAY) problem(400, 'The purchase date is in the future.');
    if (!day && at > now) at = now;
  }
  const cat = CATS.includes(b.category) ? b.category : 'Other';
  let want = true;
  if (b.want === false || b.want === 0 || b.want === '0' || b.want === 'false') want = false;
  let external;
  if (b.id !== undefined && b.id !== '') {
    if (typeof b.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(b.id)) problem(400, 'The purchase id is not valid.');
    external = b.id;
  }
  return {
    entry: { id: crypto.randomUUID().replace(/-/g, ''), name, price, at, ...(day ? { day } : {}), cat, want },
    external
  };
}

export class PurchaseQueue {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.chain = Promise.resolve();
  }

  // Handle one request at a time so simultaneous purchases cannot overwrite each other.
  fetch(req) {
    const run = this.chain.then(() => this.handle(req));
    this.chain = run.catch(() => {});
    return run;
  }

  async save(data) {
    data.updatedAt = Date.now();
    await this.ctx.storage.put('data', data);
    if (!data.alarmAt || data.alarmAt - Date.now() < INACTIVE - DAY) {
      data.alarmAt = Date.now() + INACTIVE;
      await this.ctx.storage.put('data', data);
      await this.ctx.storage.setAlarm(data.alarmAt);
    }
  }

  async alarm() {
    const run = this.chain.then(async () => {
      const data = await this.ctx.storage.get('data');
      if (!data) return;
      const expires = data.updatedAt + INACTIVE;
      if (expires <= Date.now()) {
        await this.ctx.storage.deleteAll();
      } else {
        data.alarmAt = expires;
        await this.ctx.storage.put('data', data);
        await this.ctx.storage.setAlarm(expires);
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  async handle(req) {
    try {
      const path = new URL(req.url).pathname;
      const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const tokenHash = await hash(token);
      const storage = this.ctx.storage;
      let data = await storage.get('data');

      if (path === '/v1/pair' && req.method === 'POST') {
        const b = await bodyOf(req);
        const senderHash = await hash(b.sender);
        if (data) {
          if (equal(data.owner, tokenHash) && equal(data.sender, senderHash)) return reply({ ok: true });
          problem(409, 'This pairing already exists.');
        }
        data = { owner: tokenHash, sender: senderHash, queue: [], receipts: [], updatedAt: Date.now() };
        await this.save(data);
        return reply({ ok: true }, 201);
      }

      if (!data) problem(404, 'This pairing was not found. Connect PocketPal again.');
      const owner = equal(data.owner, tokenHash);
      const sender = equal(data.sender, tokenHash);

      if (path === '/v1/purchases' && req.method === 'POST') {
        if (!owner && !sender) problem(401, 'Wrong pairing code.');
        const b = await bodyOf(req);
        const { entry, external } = purchaseOf(b);
        data.receipts = (data.receipts || []).filter(r => r.at > Date.now() - 30 * DAY);
        if (external) {
          const old = data.receipts.find(r => r.external === external);
          if (old) return reply({ ok: true, id: old.id, duplicate: true, message: 'PocketPal already has this purchase.' });
        }
        if (data.queue.length >= MAX_QUEUE) problem(507, 'PocketPal has too many waiting purchases. Open PocketPal, then try again.');
        data.queue.push(entry);
        if (external) {
          data.receipts.push({ external, id: entry.id, at: Date.now() });
          data.receipts = data.receipts.slice(-1000);
        }
        await this.save(data);
        return reply({ ok: true, id: entry.id, message: 'Saved for PocketPal.' }, 201);
      }

      if (!owner) problem(401, 'Only the paired PocketPal app can do this.');

      if (path === '/v1/purchases' && req.method === 'GET') {
        return reply({ purchases: data.queue.slice(0, 50), more: data.queue.length > 50 });
      }
      if (path === '/v1/ack' && req.method === 'POST') {
        const b = await bodyOf(req);
        if (!Array.isArray(b.ids) || b.ids.length > 200 || b.ids.some(id => typeof id !== 'string'))
          problem(400, 'Send the ids of saved purchases.');
        const ids = new Set(b.ids);
        const before = data.queue.length;
        data.queue = data.queue.filter(e => !ids.has(e.id));
        if (data.queue.length !== before) await this.save(data);
        return reply({ ok: true });
      }
      if (path === '/v1/pair' && req.method === 'DELETE') {
        await storage.deleteAll();
        await storage.deleteAlarm();
        return reply({ ok: true });
      }
      problem(404, 'Not found.');
    } catch (e) {
      if (e instanceof Problem) return reply({ ok: false, error: e.message }, e.status);
      return reply({ ok: false, error: 'The relay could not save or read this purchase. Try again.' }, 500);
    }
  }
}

export default {
  async fetch(req, env) {
    if (new URL(req.url).pathname.startsWith('/api/account/')) return accounts(req, env);
    const origin = req.headers.get('Origin');
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = { 'Vary': 'Origin' };
    if (origin && allowed.includes(origin)) {
      cors['Access-Control-Allow-Origin'] = origin;
      cors['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
      cors['Access-Control-Allow-Headers'] = 'Authorization, Content-Type, X-PocketPal-Setup';
      cors['Access-Control-Max-Age'] = '86400';
    }
    const finish = res => {
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    };
    try {
      if (origin && !allowed.includes(origin)) problem(403, 'This website cannot use this relay.');
      const url = new URL(req.url);
      if (req.method === 'OPTIONS') return finish(new Response(null, { status: 204 }));
      if (url.pathname === '/' && req.method === 'GET') return finish(reply({ app: 'PocketPal relay', ok: true }));
      const routes = { '/v1/pair': ['POST', 'DELETE'], '/v1/purchases': ['GET', 'POST'], '/v1/ack': ['POST'] };
      if (!Object.prototype.hasOwnProperty.call(routes, url.pathname)) problem(404, 'Not found.');
      if (!routes[url.pathname].includes(req.method)) problem(405, 'Method not allowed.');

      const creating = url.pathname === '/v1/pair' && req.method === 'POST';
      const limiter = creating ? env.PAIR_LIMIT : env.LIMIT;
      if (limiter) {
        const { success } = await limiter.limit({ key: req.headers.get('CF-Connecting-IP') || 'unknown' });
        if (!success) problem(429, 'Too many requests. Try again in a minute.');
      }
      if (creating && env.PAIRING_SECRET) {
        const given = req.headers.get('X-PocketPal-Setup') || '';
        if (!equal(await hash(given), await hash(env.PAIRING_SECRET))) problem(403, 'Wrong relay setup password.');
      }

      let token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
      let body;
      if (req.method === 'POST') {
        body = await bodyOf(req);
        // Shortcuts may put the pairing code in the JSON body instead of a header.
        if (!token && url.pathname === '/v1/purchases' && typeof body.code === 'string') token = body.code.trim();
      }
      const match = TOKEN.exec(token);
      if (!match) problem(401, 'Wrong pairing code.');
      if (creating) {
        const sender = typeof body.sender === 'string' && TOKEN.exec(body.sender);
        if (!sender || sender[1] !== match[1] || body.sender === token) problem(400, 'Invalid pairing codes.');
      }
      const stub = env.QUEUES.get(env.QUEUES.idFromName(match[1]));
      const forwarded = new Request('https://relay.internal' + url.pathname, {
        method: req.method,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      return finish(await stub.fetch(forwarded));
    } catch (e) {
      if (e instanceof Problem) return finish(reply({ ok: false, error: e.message }, e.status));
      return finish(reply({ ok: false, error: 'The relay is unavailable. Try again.' }, 500));
    }
  }
};
