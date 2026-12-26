// Runs the actual relay Worker in a local HTTP server with in-memory Durable Object storage.
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');

async function startRelay() {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'relay', 'worker.js')).href);
  const objects = new Map();
  const control = { failAck: false, offline: false, requests: [] };
  const env = {
    ALLOWED_ORIGINS: '*',
    QUEUES: {
      idFromName: name => name,
      get(name) {
        if (!objects.has(name)) {
          const map = new Map();
          const storage = {
            async get(k) { return structuredClone(map.get(k)); },
            async put(k, v) { map.set(k, structuredClone(v)); },
            async deleteAll() { map.clear(); },
            async setAlarm(t) { this.alarm = t; },
            async deleteAlarm() { this.alarm = null; }
          };
          objects.set(name, new mod.PurchaseQueue({ storage }, {}));
        }
        return objects.get(name);
      }
    }
  };
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      control.requests.push(req.method + ' ' + req.url);
      if (control.offline) { req.socket.destroy(); return; }
      if (control.failAck && req.url === '/v1/ack') { req.socket.destroy(); return; }
      // Reflect the test app's origin by allowing that specific origin.
      if (req.headers.origin) env.ALLOWED_ORIGINS = req.headers.origin;
      const body = Buffer.concat(chunks);
      const request = new Request('http://localhost' + req.url, {
        method: req.method,
        headers: req.headers,
        ...(body.length ? { body } : {})
      });
      const response = await mod.default.fetch(request, env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      res.writeHead(500); res.end(String(e));
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  return {
    url, env, mod, objects, control,
    async post(code, data) {
      const r = await fetch(url + '/v1/purchases', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, ...data })
      });
      return { status: r.status, body: await r.json() };
    },
    async queue(pair) {
      const r = await fetch(url + '/v1/purchases', { headers: { Authorization: 'Bearer ' + pair.owner } });
      return { status: r.status, body: await r.json() };
    },
    close() { server.closeAllConnections(); return new Promise(r => server.close(r)); }
  };
}
module.exports = { startRelay };
