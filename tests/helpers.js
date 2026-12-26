// Shared helpers for PocketPal tests. The app itself needs none of these.
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

function loadPlaywright() {
  const tries = [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean);
  for (const dir of ['/usr/local/lib/node_modules', '/usr/lib/node_modules', '/usr/local/lib/pnpm/5/.pnpm/node_modules']) {
    tries.push(path.join(dir, 'playwright'), path.join(dir, 'playwright-core'));
  }
  for (const t of tries) {
    try { return require(t); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  }
  throw new Error('Playwright was not found. Install Playwright for testing only, or set PLAYWRIGHT_MODULE to its location. See tests/README.md.');
}

async function launch() {
  const { chromium } = loadPlaywright();
  const explicit = process.env.CHROME_PATH;
  if (explicit) return chromium.launch({ executablePath: explicit });
  try { return await chromium.launch(); }
  catch (first) {
    const found = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => fs.existsSync(p));
    if (!found) throw first;
    return chromium.launch({ executablePath: found });
  }
}

function logic() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/<script id="logic">([\s\S]*?)<\/script>/);
  assert(m, 'logic script not found');
  const ctx = vm.createContext({ console });
  vm.runInContext(m[1], ctx);
  // const declarations stay inside the script's lexical scope; expose the ones tests use.
  vm.runInContext('Object.assign(globalThis, {uid, money, cents, ymd, pd, today, addDays, total, earmarked})', ctx);
  return ctx;
}

const plain = x => JSON.parse(JSON.stringify(x));

async function serve() {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const state = { overrides: {} };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/__test') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><link rel="icon" href="data:,"><title>Test setup</title>');
      return;
    }
    if (!u.pathname.startsWith('/pocketpal/')) { res.writeHead(404); res.end(); return; }
    const rel = decodeURIComponent(u.pathname.slice('/pocketpal/'.length)) || 'index.html';
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
    const send = body => {
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(body);
    };
    if (rel in state.overrides) return send(state.overrides[rel]);
    fs.readFile(file, (err, body) => {
      if (err) { res.writeHead(404); res.end(); return; }
      send(body);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, state, base: 'http://127.0.0.1:' + server.address().port + '/pocketpal/' };
}

module.exports = { ROOT, launch, logic, plain, serve };
