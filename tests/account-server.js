// Starts the real Cloudflare Worker runtime locally for account tests.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { ROOT } = require('./helpers');

function findWrangler() {
  const tries = [
    process.env.WRANGLER,
    path.join(ROOT, 'relay', 'node_modules', '.bin', 'wrangler'),
    path.join(ROOT, 'node_modules', '.bin', 'wrangler'),
    path.resolve(ROOT, '..', 'trip-planner', 'node_modules', '.bin', 'wrangler')
  ].filter(Boolean);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) tries.push(path.join(dir, 'wrangler'));
  return tries.find(p => fs.existsSync(p));
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => resolve(port)); });
  });
}

async function startWorker() {
  const wrangler = findWrangler();
  if (!wrangler) throw new Error('Wrangler was not found. Install Wrangler for the account tests or set WRANGLER to its path.');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketpal-worker-'));
  const port = await freePort(), inspector = await freePort();
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'relay', 'wrangler.jsonc'), 'utf8')
    .split('\n').filter(l => !l.trim().startsWith('//')).join('\n'));
  config.main = path.join(ROOT, 'relay', config.main);
  // Allow repeated test sign-ins; production limits remain in relay/wrangler.jsonc.
  for (const l of config.ratelimits || []) l.simple.limit = 1000;
  const configPath = path.join(tmp, 'wrangler.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  const child = spawn(wrangler, ['dev', '--local', '--config', configPath, '--ip', '127.0.0.1',
    '--port', String(port), '--inspector-port', String(inspector), '--persist-to', path.join(tmp, 'state')], {
    cwd: tmp, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' }
  });
  let log = '';
  child.stdout.on('data', d => { log = (log + d).slice(-12000); });
  child.stderr.on('data', d => { log = (log + d).slice(-12000); });
  const url = 'http://127.0.0.1:' + port;
  const close = async () => {
    if (child.exitCode === null) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      await new Promise(r => {
        const t = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} r(); }, 3000);
        child.once('exit', () => { clearTimeout(t); r(); });
      });
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error('Wrangler stopped:\n' + log);
      try { const r = await fetch(url + '/'); if (r.ok) return { url, close, log: () => log }; } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error('Wrangler did not start:\n' + log);
  } catch (e) { await close(); throw e; }
}
module.exports = { startWorker };
