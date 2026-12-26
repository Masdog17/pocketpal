// Run with: node tests/run.js
const fs = require('fs');
const assert = require('assert');
const { launch, logic, plain, serve } = require('./helpers');

const L = logic();
const PCT = { savings: 60, spending: 40 };
const tests = [];
const test = (name, fn, browser = false) => tests.push({ name, fn, browser });
const ui = (name, fn) => test(name, fn, true);

function kid(savings = 6000, spending = 4000, name = 'Sam') {
  const p = L.newProfile(name, 0, PCT);
  p.jars = { savings, spending };
  return p;
}
function state(profiles, extra = {}) {
  return { v: 1, updatedAt: Date.now(), active: profiles[0].id, profiles, pin: null, limit: 0, ...extra };
}
function buy(p, price, extra = {}) {
  L.purchase(p, { name: 'Toy', price, date: L.today(), cat: 'Toys', want: true, ...extra });
  return p.tx[p.tx.length - 1];
}
function goal(p, target, saved = 0, name = 'Bike') {
  const g = { id: L.uid(), name, target, saved };
  p.goals.push(g);
  return g;
}
function invariant(p) {
  for (const j of ['savings', 'spending']) {
    assert(Number.isSafeInteger(p.jars[j]) && p.jars[j] >= 0, j + ' must be non-negative whole cents');
  }
  assert(p.jars.savings >= L.earmarked(p), 'Savings must cover unbought goals');
}

test('money input becomes whole cents and rejects invalid amounts', () => {
  assert.equal(L.cents('5.50'), 550);
  assert.equal(L.cents('$1,234.05'), 123405);
  assert.equal(L.cents('.29'), 29);
  assert.equal(L.cents('0'), 0);
  assert.equal(L.cents('1000000'), 100000000);
  for (const bad of ['-1', '1.234', '', 'abc', '1000000.01', '1e3', 'NaN']) assert(Number.isNaN(L.cents(bad)), bad);
});

test('splits add up exactly to the original amount', () => {
  assert.deepEqual(plain(L.split(1001, PCT)), { savings: 601, spending: 400 });
  assert.deepEqual(plain(L.split(1, { savings: 0, spending: 100 })), { savings: 0, spending: 1 });
  assert.deepEqual(plain(L.split(1, { savings: 100, spending: 0 })), { savings: 1, spending: 0 });
  for (const s of [0, 1, 33, 50, 60, 99, 100]) {
    for (const amount of [0, 1, 2, 3, 7, 99, 100, 101, 999, 2500, 123457, 100000000]) {
      const out = L.split(amount, { savings: s, spending: 100 - s });
      assert.equal(out.savings + out.spending, amount);
      assert(Number.isInteger(out.savings) && Number.isInteger(out.spending));
      if (s === 0) assert.equal(out.savings, 0);
      if (s === 100) assert.equal(out.spending, 0);
    }
  }
  const p = kid(0, 0);
  p.allowance.pct = { savings: 25, spending: 75 };
  L.addMoney(p, 1001, 'Gift');
  assert.deepEqual(plain(p.jars), { savings: 250, spending: 751 });
  assert.equal(p.tx[0].verified, false);
});

test('purchases draw Spending, then free savings, then goals; removal restores all', () => {
  const p = kid(6000, 4000);
  const g1 = goal(p, 4000, 3000);
  const g2 = goal(p, 4000, 2000, 'Game');
  const before = plain(p);
  const t = buy(p, 6500);
  assert.deepEqual(plain(t.parts), { spending: 4000, savings: 2500 });
  assert.deepEqual(plain(t.cuts), [{ id: g1.id, amt: 1500 }]);
  assert.deepEqual(plain(p.jars), { savings: 3500, spending: 0 });
  assert.equal(g1.saved, 1500);
  invariant(p);
  L.undoTx(p, t.id);
  assert.deepEqual(plain(p.jars), before.jars);
  assert.deepEqual(plain(p.goals), before.goals);
  assert.equal(p.tx.length, 0);

  const small = buy(p, 500);
  assert.deepEqual(plain(small.parts), { spending: 500 });
  const all = buy(p, 9500);
  assert.equal(L.total(p), 0);
  assert.equal(all.cuts.length, 2);
  invariant(p);
  L.undoTx(p, all.id);
  L.undoTx(p, small.id);
  assert.deepEqual(plain(p.jars), before.jars);
  assert.deepEqual(plain(p.goals), before.goals);
});

test('invalid purchases are rejected without changing money', () => {
  const p = kid(1000, 1000);
  const before = plain(p);
  for (const extra of [{ price: 2001 }, { price: 0 }, { price: -5 }, { price: NaN }, { name: '  ' },
    { date: L.addDays(L.today(), 1) }, { date: '' }]) {
    assert.throws(() => L.purchase(p, { name: 'Toy', price: 100, date: L.today(), cat: 'Toys', want: true, ...extra }));
    assert.deepEqual(plain(p), before);
  }
  L.addMoney(p, 100, 'Gift');
  assert.throws(() => L.undoTx(p, p.tx[0].id));
});

test('removing a purchase keeps money in Savings if its goal was deleted', () => {
  const p = kid(2000, 0);
  const g = goal(p, 2000, 2000);
  const t = buy(p, 1000);
  p.goals = [];
  L.undoTx(p, t.id);
  assert.equal(p.jars.savings, 2000);
  invariant(p);
  assert.equal(g.saved, 1000);
});

test('goals are funded from free savings or Spending and protected from transfers', () => {
  const p = kid(3000, 2000);
  const g = goal(p, 4000);
  L.fundGoal(p, g, 1000, 'savings');
  L.fundGoal(p, g, 1500, 'spending');
  assert.equal(g.saved, 2500);
  assert.deepEqual(plain(p.jars), { savings: 4500, spending: 500 });
  assert.throws(() => L.fundGoal(p, g, 1501, 'savings'));
  assert.throws(() => L.move(p, 'savings', 'spending', 2001));
  assert.throws(() => L.resplit(p, { savings: 2000, spending: 3000 }));
  assert.throws(() => L.resplit(p, { savings: 3000, spending: 3000 }));
  L.move(p, 'savings', 'spending', 2000);
  assert.throws(() => L.fundGoal(p, g, 1, 'savings'));
  assert.throws(() => L.fundGoal(p, g, 1501, 'spending'));
  assert.throws(() => L.buyGoal(p, g));
  invariant(p);
  L.fundGoal(p, g, 1500, 'spending');
  assert.equal(g.saved, 4000);
  L.buyGoal(p, g);
  assert.equal(g.bought, true);
  assert.equal(p.jars.savings, 0);
  const t = p.tx[p.tx.length - 1];
  assert.equal(t.goalId, g.id);
  assert.equal(t.amt, 4000);
  L.undoTx(p, t.id);
  assert.equal(g.bought, false);
  assert.equal(g.saved, 4000);
  assert.equal(p.jars.savings, 4000);
  invariant(p);
});

test('old saves fold Giving and Investing into Savings', () => {
  const p = kid(1000, 1000);
  p.jars.giving = 200; p.jars.investing = 300;
  p.allowance.pct = { savings: 40, spending: 40, giving: 10, investing: 10 };
  p.badges.give = L.today();
  p.tx.push({ id: 'old1', date: L.today(), at: 1, type: 'gift', amt: 100, name: 'Gift', from: 'giving' });
  p.tx.push({ id: 'old2', date: L.today(), at: 2, type: 'purchase', amt: 300, name: 'Old', parts: { giving: 100, investing: 100, spending: 100 }, cuts: [] });
  const s = state([p]);
  L.tidy(s);
  assert.deepEqual(plain(p.jars), { savings: 1500, spending: 1000 });
  assert.deepEqual(plain(p.allowance.pct), { savings: 60, spending: 40 });
  assert.equal(p.tx[0].from, 'savings');
  assert.deepEqual(plain(p.tx[1].parts), { spending: 100, savings: 200 });
  assert(!('give' in p.badges));
  const once = plain(s);
  assert.deepEqual(plain(L.tidy(s)), once);
});

let serverInfo, browser;
const sessions = [];

async function open(saved, opts = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    timezoneId: 'America/Los_Angeles',
    serviceWorkers: opts.serviceWorkers ? 'allow' : 'block',
    acceptDownloads: true,
    reducedMotion: 'reduce'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  if (!opts.serviceWorkers) {
    await context.addInitScript(() => {
      if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.resolve();
    });
  }
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text() + ' ' + (m.location().url || '')); });
  page.on('pageerror', e => errors.push(e.message));
  const session = { context, page, errors, allowErrors: !!opts.allowErrors };
  sessions.push(session);
  await page.goto(new URL('/__test', serverInfo.base).href);
  if (saved) {
    await page.evaluate(({ saved, extra }) => {
      localStorage.setItem('pocketpal.v1', JSON.stringify(saved));
      for (const [k, v] of Object.entries(extra || {})) localStorage.setItem(k, JSON.stringify(v));
    }, { saved: plain(saved), extra: opts.extra });
  }
  if (opts.time) await page.clock.setFixedTime(new Date(opts.time));
  await page.goto(serverInfo.base + (opts.query || ''));
  return {
    page, context, errors,
    get: () => page.evaluate(() => JSON.parse(localStorage.getItem('pocketpal.v1'))),
    go: q => page.goto(serverInfo.base + q),
    click: (a, id) => page.locator('[data-a="' + a + '"]' + (id !== undefined ? '[data-id="' + id + '"]' : '')).first().click(),
    submit: () => page.locator('#dlg form button:not([type])').click(),
    fill: (n, v) => page.locator('#dlg [name="' + n + '"]').fill(v)
  };
}

ui('app starts, adds money, buys, removes, and saves across reloads', async () => {
  const a = await open();
  await a.page.fill('#start [name=name]', '<b>Alex</b>');
  await a.page.fill('#start [name=start]', '100');
  await a.page.click('#start button:not([type])');
  let p = (await a.get()).profiles[0];
  assert.deepEqual(p.jars, { savings: 6000, spending: 4000 });
  assert.equal(await a.page.locator('header h1').textContent(), 'Hi, <b>Alex</b>');
  await a.click('addMoney'); await a.fill('a', '10.01'); await a.submit();
  p = (await a.get()).profiles[0];
  assert.deepEqual(p.jars, { savings: 6601, spending: 4400 });
  await a.click('go', 'buys'); await a.click('buy');
  await a.fill('name', 'Comic'); await a.fill('price', '5'); await a.submit();
  p = (await a.get()).profiles[0];
  assert.equal(p.jars.spending, 3900);
  const t = p.tx.find(t => t.type === 'purchase');
  await a.page.locator('.item [data-a=undo][data-id="' + t.id + '"]').click();
  await a.submit();
  await a.page.reload();
  p = (await a.get()).profiles[0];
  assert.deepEqual(p.jars, { savings: 6601, spending: 4400 });
  for (const tab of ['home', 'buys', 'coach', 'goals', 'plan']) await a.click('go', tab);
});

ui('goals can be created, funded, deleted, bought and restored in the app', async () => {
  const a = await open(state([kid(3000, 2000)]));
  await a.click('go', 'goals');
  for (const name of ['Skateboard', 'Book']) {
    await a.click('newGoal'); await a.fill('name', name); await a.fill('target', '20'); await a.submit();
  }
  let p = (await a.get()).profiles[0];
  const [g1, g2] = p.goals;
  await a.click('fund', g1.id); await a.fill('a', '5'); await a.submit();
  await a.click('editGoal', g1.id); await a.page.check('#dlg [name=del]'); await a.submit();
  p = (await a.get()).profiles[0];
  assert.equal(p.goals.length, 1);
  assert.equal(p.jars.savings, 3000);
  await a.click('fund', g2.id); await a.fill('a', '20'); await a.submit();
  await a.page.evaluate(() => { S.limit = 100; save(); render(); });
  await a.click('buyGoal', g2.id); await a.submit();
  p = (await a.get()).profiles[0];
  assert.equal(p.goals[0].bought, true);
  assert.equal(p.jars.savings, 1000);
  assert.equal(p.requests.length, 0);
  await a.click('go', 'buys');
  await a.click('undo'); await a.submit();
  p = (await a.get()).profiles[0];
  assert.equal(p.goals[0].bought, false);
  assert.equal(p.goals[0].saved, 2000);
  assert.equal(p.jars.savings, 3000);
});

ui('purchases at or above the approval limit wait for a parent', async () => {
  const a = await open(state([kid(3000, 2000)], { pin: '1234', limit: 1000 }));
  await a.click('go', 'buys');
  const add = async (name, price) => { await a.click('buy'); await a.fill('name', name); await a.fill('price', price); await a.submit(); };
  await add('Small', '9.99');
  await add('Exact', '10');
  await add('Bigger', '15');
  let p = (await a.get()).profiles[0];
  assert.equal(p.jars.spending, 2000 - 999);
  assert.deepEqual(p.requests.map(r => r.name), ['Exact', 'Bigger']);
  await a.click('go', 'home'); await a.click('go', 'settings'); await a.click('go', 'parent');
  await a.click('unlock'); await a.fill('pin', '0000'); await a.submit();
  assert.match(await a.page.locator('#dlg .err').textContent(), /Wrong PIN/);
  await a.fill('pin', '1234'); await a.submit();
  await a.click('approve', p.requests[0].id);
  await a.click('decline', p.requests[1].id);
  p = (await a.get()).profiles[0];
  assert.equal(p.requests.length, 0);
  assert.equal(p.jars.spending, 1);
  assert.deepEqual(p.tx.filter(t => t.type === 'purchase').map(t => t.name), ['Small', 'Exact']);
  await a.click('limit'); await a.fill('a', '0'); await a.submit();
  await a.click('lock');
  await a.go('?pay=1.00&name=Off');
  await a.click('go', 'buys');
  await add('No limit', '1');
  p = (await a.get()).profiles[0];
  assert.equal(p.requests.length, 0);
  assert.equal(p.tx.filter(t => t.type === 'purchase').length, 4);
});

ui('URL ?add and ?pay entries reach the active profile and clear the address', async () => {
  const first = kid(1000, 1000, 'First'), second = kid(5000, 5000, 'Second');
  const a = await open(state([first, second], { active: second.id }), { query: '?add=20.00&name=Grandma' });
  let s = await a.get();
  assert.equal(L.total(s.profiles[0]), 2000);
  assert.deepEqual(s.profiles[1].jars, { savings: 6200, spending: 5800 });
  assert.equal(s.profiles[1].tx[0].verified, false);
  assert.equal(new URL(a.page.url()).search, '');
  await a.go('?pay=5.00&name=Notebook&want=0&cat=School');
  s = await a.get();
  let t = s.profiles[1].tx.at(-1);
  assert.equal(t.type, 'purchase'); assert.equal(t.amt, 500);
  assert.equal(t.name, 'Notebook'); assert.equal(t.want, false); assert.equal(t.cat, 'School');
  await a.go('?pay=1');
  t = (await a.get()).profiles[1].tx.at(-1);
  assert.equal(t.name, 'Apple Cash purchase'); assert.equal(t.want, true); assert.equal(t.cat, 'Other');
  await a.go('?add=1');
  assert.equal((await a.get()).profiles[1].tx.at(-1).name, 'Apple Cash');
  await a.go('?pay=2&cat=school&name=' + 'x'.repeat(60));
  t = (await a.get()).profiles[1].tx.at(-1);
  assert.equal(t.name, 'x'.repeat(40)); assert.equal(t.cat, 'Other');
  await a.go('?pay=1&name=' + encodeURIComponent('<img src=x onerror=alert(1)>'));
  await a.click('go', 'buys');
  assert.equal(await a.page.locator('#app img').count(), 0);
  assert.match(await a.page.locator('#app').textContent(), /<img src=x onerror=alert\(1\)>/);
});

ui('URL entries ignore duplicates for 60 seconds and respect approval', async () => {
  const start = new Date('2026-12-26T12:00:00-08:00').getTime();
  const a = await open(state([kid(5000, 5000)], { limit: 2000 }), { time: start, query: '?add=10&name=Gift' });
  const count = async () => (await a.get()).profiles[0].tx.length;
  assert.equal(await count(), 1);
  await a.go('?add=10&name=Gift');
  assert.equal(await count(), 1);
  await a.page.clock.setFixedTime(new Date(start + 59000));
  await a.go('?add=10&name=Gift');
  assert.equal(await count(), 1);
  await a.page.clock.setFixedTime(new Date(start + 61000));
  await a.go('?add=10&name=Gift');
  assert.equal(await count(), 2);
  await a.go('?pay=10&name=Gift');
  assert.equal(await count(), 3);
  await a.go('?pay=10&name=Gift');
  assert.equal(await count(), 3);
  await a.go('?pay=20&name=Big');
  await a.go('?pay=20&name=Big');
  const p = (await a.get()).profiles[0];
  assert.equal(p.requests.length, 1);
  assert.equal(p.tx.length, 3);
});

ui('invalid URL entries and entries without a profile do nothing', async () => {
  const a = await open(state([kid(1000, 1000)]));
  const before = await a.get();
  for (const q of ['?add=-5', '?add=0', '?add=abc', '?pay=1.234', '?pay=', '?pay=999']) {
    await a.go(q);
    assert.deepEqual(await a.get(), before, q);
  }
  const b = await open(null, { query: '?add=10' });
  assert.equal(await b.get(), null);
  assert.equal(await b.page.locator('#start').count(), 1);
  await b.go('?pay=10');
  assert.equal(await b.get(), null);
});

ui('big-purchase warnings belong to one profile and disappear on erase-all', async () => {
  const one = kid(5000, 2000, 'One'), two = kid(5000, 2000, 'Two');
  const a = await open(state([one, two], { pin: '1234' }), { query: '?pay=15&name=First%20toy' });
  assert.match(await a.page.locator('.warncard').textContent(), /First toy/);
  const sw = async id => { await a.click('go', 'home'); await a.click('go', 'settings'); await a.click('switch', id); await a.click('go', 'home'); };
  await sw(two.id);
  assert.equal(await a.page.locator('.warncard').count(), 0);
  await a.click('go', 'buys');
  assert.equal(await a.page.locator('.warncard').count(), 0);
  await a.click('buy'); await a.fill('name', 'Second toy'); await a.fill('price', '15'); await a.submit();
  assert.match(await a.page.locator('.warncard').textContent(), /Second toy/);
  await a.page.reload();
  assert.match(await a.page.locator('.warncard').textContent(), /Second toy/);
  await a.click('dismissWarn');
  assert.equal(await a.page.locator('.warncard').count(), 0);
  await sw(one.id);
  assert.match(await a.page.locator('.warncard').textContent(), /First toy/);
  await a.click('go', 'settings'); await a.click('reset');
  await a.fill('pin', '0000'); await a.submit();
  assert(await a.page.evaluate(() => localStorage.getItem('pocketpal.warn')));
  await a.fill('pin', '1234'); await a.submit();
  assert.equal(await a.page.evaluate(() => localStorage.getItem('pocketpal.warn')), null);
  await a.click('demo');
  assert.equal(await a.page.locator('.warncard').count(), 0);
  await a.page.reload();
  assert.equal(await a.page.locator('.warncard').count(), 0);
});

ui('an older warning is kept for the active profile only', async () => {
  const one = kid(5000, 2000, 'One'), two = kid(5000, 2000, 'Two');
  const legacy = { name: 'Old toy', price: 1500, title: 'Consider waiting', why: ['A big purchase.'], tip: 'Wait a bit.', at: Date.now() };
  const a = await open(state([one, two], { active: two.id }), { extra: { 'pocketpal.warn': legacy } });
  assert.match(await a.page.locator('.warncard').textContent(), /Old toy/);
  await a.click('go', 'settings'); await a.click('switch', one.id); await a.click('go', 'home');
  assert.equal(await a.page.locator('.warncard').count(), 0);
});

ui('service worker removes old PocketPal caches and serves the current app offline', async () => {
  const fs = require('fs'), path = require('path');
  const a = await open(state([kid()]), { serviceWorkers: true, allowErrors: true });
  await a.page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const old = await caches.open('pocketpal-v6');
    await old.put('./index.html', new Response('old version'));
    await old.put('./', new Response('old version'));
    const other = await caches.open('another-app-v1');
    await other.put('./other', new Response('keep me'));
  });
  const current = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  assert.match(current, /pocketpal-v11/);
  serverInfo.state.overrides['sw.js'] = current + '\n/* test update */\n';
  await a.page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('service worker update timed out')), 5000);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w.addEventListener('statechange', () => {
          if (w.state === 'activated') { clearTimeout(timer); resolve(); }
        });
      });
      reg.update().catch(reject);
    });
  });
  const keys = await a.page.evaluate(() => caches.keys());
  assert.deepEqual(keys.sort(), ['another-app-v1', 'pocketpal-v11']);

  // Put an older cache ahead of the current one to check offline lookup order.
  await a.page.evaluate(async () => {
    const cur = await caches.open('pocketpal-v11');
    const saved = await Promise.all((await cur.keys()).map(async k => [k, await cur.match(k)]));
    await caches.delete('pocketpal-v11');
    const old = await caches.open('pocketpal-v6');
    await old.put('./', new Response('old version', { headers: { 'Content-Type': 'text/html' } }));
    const restored = await caches.open('pocketpal-v11');
    for (const [k, v] of saved) await restored.put(k, v);
  });
  await a.context.setOffline(true);
  await a.page.reload();
  assert.equal(await a.page.locator('header h1').textContent(), 'Hi, Sam');
  assert.deepEqual(a.errors.filter(e => !/ERR_INTERNET_DISCONNECTED/.test(e)), []);
});

test('monthly allowance remembers the original day through short months and leap years', () => {
  const a = { freq: 'monthly', monthDay: 31 };
  let d = '2027-01-31';
  const seen = [];
  for (let i = 0; i < 12; i++) { d = L.nextPay(a, d); seen.push(d); }
  assert.deepEqual(seen, ['2027-02-28','2027-03-31','2027-04-30','2027-05-31','2027-06-30','2027-07-31','2027-08-31','2027-09-30','2027-10-31','2027-11-30','2027-12-31','2028-01-31']);
  assert.equal(L.nextPay(a, '2028-01-31'), '2028-02-29');
  assert.equal(L.nextPay({ freq: 'monthly', monthDay: 30 }, '2028-02-29'), '2028-03-30');
  assert.equal(L.nextPay({ freq: 'weekly' }, '2027-01-31'), '2027-02-07');
  assert.equal(L.nextPay({ freq: 'biweekly' }, '2027-01-31'), '2027-02-14');
  assert.equal(L.nextPay({ freq: 'custom', days: 3 }, '2027-01-31'), '2027-02-03');

  const p = kid();
  Object.assign(p.allowance, { amt: 1000, freq: 'monthly', next: '2027-01-31' });
  const s = L.tidy(state([p]));
  assert.equal(s.profiles[0].allowance.monthDay, 31);
  p.allowance.freq = 'weekly';
  delete p.allowance.monthDay;
  L.tidy(s);
  assert.equal(p.allowance.monthDay, undefined);
});

ui('monthly allowance keeps its day across payments, reloads and plan edits', async () => {
  const p = kid();
  Object.assign(p.allowance, { amt: 1000, freq: 'monthly', next: '2027-01-31' });
  const a = await open(state([p]), { time: '2027-01-31T12:00:00-08:00' });
  const pay = async () => { await a.click('go', 'plan'); await a.click('payday'); await a.submit(); return (await a.get()).profiles[0].allowance; };
  assert.equal((await pay()).next, '2027-02-28');
  await a.page.reload();
  await a.click('go', 'plan'); await a.click('editAllowance'); await a.fill('a', '12'); await a.submit();
  assert.equal((await a.get()).profiles[0].allowance.monthDay, 31);
  await a.page.clock.setFixedTime(new Date('2027-02-28T12:00:00-08:00'));
  assert.equal((await pay()).next, '2027-03-31');
  await a.page.clock.setFixedTime(new Date('2027-04-02T12:00:00-07:00'));
  assert.equal((await pay()).next, '2027-05-31');
  await a.click('editAllowance'); await a.fill('next', '2027-05-15'); await a.submit();
  assert.equal((await a.get()).profiles[0].allowance.monthDay, 15);
  assert.equal((await pay()).next, '2027-06-15');
  await a.click('editAllowance'); await a.page.selectOption('#dlg [name=freq]', 'weekly'); await a.submit();
  assert.equal((await a.get()).profiles[0].allowance.monthDay, undefined);
  assert.equal((await pay()).next, '2027-06-22');
});

function backupProfile(name = 'Backup kid') {
  const p = L.newProfile(name, 10000, PCT);
  const g = goal(p, 8000, 0);
  L.fundGoal(p, g, 3000, 'savings');
  buy(p, 6000);
  const done = goal(p, 500, 500, 'Small goal');
  L.buyGoal(p, done);
  p.requests.push({ id: L.uid(), name: 'Waiting toy', price: 1000, date: L.today(), cat: 'Toys', want: true });
  Object.assign(p.allowance, { amt: 2000, freq: 'monthly', next: '2027-02-28', monthDay: 31 });
  L.award(p);
  return p;
}

test('backup validation accepts normal and legacy data and rejects damaged data', () => {
  const s = plain(L.tidy(state([backupProfile()], { limit: 1000 })));
  assert.deepEqual(plain(L.readBackup(JSON.stringify({ app: 'PocketPal', backupVersion: 1, data: s }))), s);

  const old = plain(s), p = old.profiles[0];
  p.jars.giving = 300;
  p.allowance.pct = { savings: 50, spending: 40, giving: 10 };
  delete p.allowance.monthDay;
  p.tx.push({ id: 'gift1', date: L.today(), at: 1, type: 'gift', amt: 100, name: 'Gift', from: 'giving' });
  const migrated = L.readBackup(JSON.stringify(old)).profiles[0];
  assert.equal(migrated.jars.savings, p.jars.savings + 300);
  assert.equal(migrated.tx.at(-1).from, 'savings');
  assert.equal(migrated.allowance.monthDay, 28);

  for (const bad of ['', 'not json', 'null', '[]', '{}', '{"v":2,"profiles":[]}']) assert.throws(() => L.readBackup(bad));
  const mutations = [
    x => x.profiles[0].jars.savings = 1.5,
    x => x.profiles[0].jars.spending = -1,
    x => x.profiles[0].jars.savings = '100',
    x => { x.profiles[0].jars.savings = 0; },
    x => x.profiles[0].allowance.pct.savings = 10,
    x => x.profiles[0].allowance.next = '2027-02-30',
    x => x.profiles[0].id = '"><img src=x onerror=alert(1)>',
    x => x.profiles.push(x.profiles[0]),
    x => delete x.profiles[0].tx,
    x => { const t = x.profiles[0].tx.find(t => t.parts); delete t.cuts; },
    x => { const t = x.profiles[0].tx.find(t => t.parts); t.cat = '<img src=x>'; },
    x => x.profiles[0].requests[0].price = 0,
    x => x.profiles[0].badges.goal1 = '<b>bad</b>',
    x => x.limit = -1
  ];
  for (const m of mutations) {
    const x = plain(s); m(x);
    assert.throws(() => L.readBackup(JSON.stringify(x)), m.toString());
  }
  assert.throws(() => L.readBackup(JSON.stringify(s).replace('"v":1', '"v":1,"__proto__":{"polluted":true}')));
});

async function upload(a, content) {
  await a.page.locator('#backupFile').setInputFiles({
    name: 'backup.json', mimeType: 'application/json',
    buffer: Buffer.from(typeof content === 'string' ? content : JSON.stringify(content))
  });
}

ui('export and import restore a backup and require the parent PIN', async () => {
  const fs = require('fs');
  const original = state([backupProfile('<i>Kid</i>'), kid(100, 200, 'Second')], { pin: '1234', limit: 1000 });
  const a = await open(original, { query: '?pay=1&name=Snack' });
  await a.click('go', 'settings');
  let downloads = 0;
  a.page.on('download', () => downloads++);
  await a.click('exportBackup'); await a.fill('pin', '0000'); await a.submit();
  assert.match(await a.page.locator('#dlg .err').textContent(), /Wrong PIN/);
  assert.equal(downloads, 0);
  await a.fill('pin', '1234');
  const [download] = await Promise.all([a.page.waitForEvent('download'), a.submit()]);
  assert.match(download.suggestedFilename(), /^pocketpal-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const text = fs.readFileSync(await download.path(), 'utf8');
  const backup = JSON.parse(text);
  assert.equal(backup.app, 'PocketPal');
  assert(!('pin' in backup.data));
  assert.deepEqual(backup.data.profiles, (await a.get()).profiles);

  await a.page.evaluate(() => { addMoney(P(), 500, 'Later'); save(); render(); });
  const changed = await a.get();
  await upload(a, text);
  await a.page.locator('#dlg[open]').waitFor();
  assert.equal(await a.page.locator('#dlg i').count(), 0);
  await a.fill('pin', '9999'); await a.submit();
  assert.match(await a.page.locator('#dlg .err').textContent(), /Wrong PIN/);
  assert.deepEqual(await a.get(), changed);
  await a.fill('pin', '1234'); await a.submit();
  const restored = await a.get();
  assert.deepEqual(restored.profiles, backup.data.profiles);
  assert.equal(restored.limit, 1000);
  assert.equal(restored.pin, '1234');
  await a.page.reload();
  assert.deepEqual((await a.get()).profiles, backup.data.profiles);
  for (const tab of ['home', 'buys', 'coach', 'goals', 'plan']) await a.click('go', tab);

  const fresh = await open();
  await upload(fresh, text);
  await fresh.page.locator('#dlg[open]').waitFor();
  await fresh.submit();
  assert.deepEqual((await fresh.get()).profiles, backup.data.profiles);
  assert.equal((await fresh.get()).pin, null);
});

ui('invalid or cancelled imports and failed saves leave existing data unchanged', async () => {
  const a = await open(state([kid()]));
  await a.click('go', 'settings');
  const before = await a.get();
  await upload(a, '{broken');
  await a.page.waitForFunction(() => document.querySelector('#toast').textContent.includes('not a PocketPal backup'));
  assert.deepEqual(await a.get(), before);
  const bad = plain(state([backupProfile()]));
  bad.profiles[0].jars.savings = 0;
  await upload(a, bad);
  await a.page.waitForFunction(() => document.querySelector('#toast').textContent.includes('goals with more money'));
  assert.deepEqual(await a.get(), before);

  const good = plain(state([backupProfile()]));
  await upload(a, good);
  await a.page.locator('#dlg[open]').waitFor();
  await a.page.click('#dlg [data-x]');
  assert.deepEqual(await a.get(), before);

  await upload(a, good);
  await a.page.locator('#dlg[open]').waitFor();
  await a.page.evaluate(() => {
    window.realSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { throw new Error('QuotaExceededError'); };
  });
  await a.submit();
  assert.match(await a.page.locator('#dlg .err').textContent(), /could not save/);
  await a.page.evaluate(() => { Storage.prototype.setItem = window.realSet; });
  assert.deepEqual(await a.get(), before);
  assert.equal(await a.page.evaluate(() => P().name), 'Sam');
  await a.page.click('#dlg [data-x]');

  const [download] = await Promise.all([a.page.waitForEvent('download'), a.click('exportBackup')]);
  assert(download.suggestedFilename().endsWith('.json'));

  const legacy = plain(good);
  legacy.pin = '9999';
  legacy.profiles[0].jars.giving = 100;
  await upload(a, legacy);
  await a.page.locator('#dlg[open]').waitFor();
  await a.submit();
  const after = await a.get();
  assert.equal(after.profiles[0].jars.savings, good.profiles[0].jars.savings + 100);
  assert.equal(after.pin, null);
});


async function withRelay(fn) {
  const { startRelay } = require('./relay-server');
  const relay = await startRelay();
  try { await fn(relay); } finally { await relay.close(); }
}
async function connect(a, relay, pin) {
  await a.click('go', 'home');
  await a.click('go', 'settings');
  await a.click('relayOn');
  if (pin) { await a.fill('pin', pin); await a.submit(); }
  await a.page.locator('#dlg [name=url]').waitFor();
  await a.fill('url', relay.url);
  await a.submit();
  await a.page.locator('#relayCode').waitFor();
  const code = await a.page.locator('#relayCode').inputValue();
  await a.click('relayClose');
  return a.page.evaluate(() => relay.pairs.at(-1));
}
async function settle(a) {
  await a.page.evaluate(async () => {
    await new Promise(r => setTimeout(r, 30));
    if (relayBusy) await relayBusy;
    await new Promise(r => setTimeout(r, 30));
    if (relayBusy) await relayBusy;
  });
}

ui('relay accepts Shortcut purchases, protects queues and rejects invalid data', async () => withRelay(async relay => {
  const a = await open(state([kid()]));
  const pair = await connect(a, relay);
  assert.notEqual(pair.owner, pair.sender);

  const one = await relay.post(pair.sender, { amount: '$1,234.50', merchant: 'Store', id: 'same-id' });
  assert.equal(one.status, 201);
  const dup = await relay.post(pair.sender, { amount: '1234.50', merchant: 'Store', id: 'same-id' });
  assert.equal(dup.body.duplicate, true);
  assert.equal((await relay.post(pair.sender, { amount: 5.25 })).status, 201);
  for (const amount of ['-5', '0', 'abc', '1.234', '€5', '', null]) {
    assert.equal((await relay.post(pair.sender, { amount })).status, 400, String(amount));
  }
  assert.equal((await relay.post(pair.sender, { amount: 5, currency: 'EUR' })).status, 400);
  assert.equal((await relay.post('wrong', { amount: 5 })).status, 401);

  const senderRead = await fetch(relay.url + '/v1/purchases', { headers: { Authorization: 'Bearer ' + pair.sender } });
  assert.equal(senderRead.status, 401);
  const senderDelete = await fetch(relay.url + '/v1/pair', { method: 'DELETE', headers: { Authorization: 'Bearer ' + pair.sender } });
  assert.equal(senderDelete.status, 401);

  const q = await relay.queue(pair);
  assert.deepEqual(q.body.purchases.map(p => p.price), [123450, 525]);
  assert.equal(q.body.purchases[1].name, 'Apple Cash purchase');

  const stored = JSON.stringify([...relay.objects.values()].map(o => o.ctx.storage));
  assert(!stored.includes(pair.sender));
  for (const o of relay.objects.values()) {
    const data = JSON.stringify(await o.ctx.storage.get('data'));
    assert(!data.includes(pair.sender) && !data.includes(pair.owner));
  }

  const blocked = await relay.mod.default.fetch(new Request(relay.url + '/v1/purchases', {
    headers: { Origin: 'https://other.example', Authorization: 'Bearer ' + pair.owner }
  }), { ...relay.env, ALLOWED_ORIGINS: 'https://masdog17.github.io' });
  assert.equal(blocked.status, 403);
}));

ui('paired app collects purchases on open and focus for the correct kid', async () => withRelay(async relay => {
  const one = kid(5000, 2000, 'One'), two = kid(5000, 2000, 'Two');
  const a = await open(state([one, two], { pin: '1234', limit: 3000 }));
  await a.click('go', 'settings'); await a.click('relayOn');
  await a.fill('pin', '0000'); await a.submit();
  assert.match(await a.page.locator('#dlg .err').textContent(), /Wrong PIN/);
  await a.page.click('#dlg [data-x]');

  const pair = await connect(a, relay, '1234');
  await a.click('relayShow');
  assert.equal(await a.page.locator('#relayCode').count(), 0);
  await a.fill('pin', '1234'); await a.submit();
  await a.page.locator('#relayCode').waitFor();
  await a.click('relayClose');

  await a.click('switch', two.id);
  await relay.post(pair.sender, { amount: '2.00', merchant: '<b>Snack</b>', date: '2026-12-25' });
  await relay.post(pair.sender, { amount: '2.00', merchant: '<b>Snack</b>', date: '2026-12-25' });
  await relay.post(pair.sender, { amount: '15.00', merchant: 'Big toy' });
  await relay.post(pair.sender, { amount: '30.00', merchant: 'Needs approval' });
  await relay.post(pair.sender, { amount: '500.00', merchant: 'Too expensive' });

  await a.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await settle(a);
  let s = await a.get();
  let p = s.profiles[0];
  assert.equal(s.profiles[1].tx.length, 0);
  assert.equal(p.tx.filter(t => t.type === 'purchase').length, 3);
  assert.equal(p.tx[0].date, '2026-12-25');
  assert.equal(p.requests.length, 1);
  assert.equal(p.requests[0].name, 'Needs approval');
  assert.equal(p.autoPending.length, 1);
  assert.equal(p.autoPending[0].price, 50000);
  assert.equal((await relay.queue(pair)).body.purchases.length, 0);

  await a.click('switch', one.id);
  await a.click('go', 'home');
  assert.match(await a.page.locator('.warncard').textContent(), /Big toy/);
  assert.match(await a.page.locator('#app').textContent(), /Purchases waiting to be saved/);
  assert.equal(await a.page.locator('#app b b').count(), 0);

  await relay.post(pair.sender, { amount: '1.00', merchant: 'On reopen' });
  await a.page.reload(); await settle(a);
  s = await a.get();
  assert.equal(s.profiles[0].tx.filter(t => t.type === 'purchase').length, 4);

  await a.page.evaluate(() => { addMoney(P(), 50000, 'Gift'); save(); render(); });
  await a.click('autoRetry');
  p = (await a.get()).profiles[0];
  assert.equal(p.autoPending.length, 0);
  assert.equal(p.requests.length, 2);

  const backup = await a.page.evaluate(() => {
    const copy = JSON.stringify(S);
    readBackup(copy);
    return copy;
  });
  assert(backup.includes('autoSeen'));
  await a.click('go', 'settings');
  const [dl] = await Promise.all([
    a.page.waitForEvent('download'),
    (async () => { await a.click('exportBackup'); await a.fill('pin', '1234'); await a.submit(); })()
  ]);
  const exported = require('fs').readFileSync(await dl.path(), 'utf8');
  assert(!exported.includes(pair.owner) && !exported.includes(pair.sender));

  // Existing URL fallback still works.
  await a.go('?pay=1.00&name=Fallback');
  await settle(a);
  assert((await a.get()).profiles[0].tx.some(t => t.name === 'Fallback'));
}));

ui('relay purchases survive lost acknowledgements and failed local saves without duplicates', async () => withRelay(async relay => {
  const a = await open(state([kid(5000, 5000)]), { allowErrors: true });
  const pair = await connect(a, relay);
  await settle(a);
  await relay.post(pair.sender, { amount: '3', merchant: 'Book' });

  await a.page.evaluate(() => {
    window.realSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'pocketpal.v1') throw new Error('QuotaExceededError');
      return window.realSet.call(this, k, v);
    };
  });
  await a.page.evaluate(() => syncRelay());
  assert.equal((await relay.queue(pair)).body.purchases.length, 1);
  assert.equal(await a.page.evaluate(() => P().tx.length), 0);
  await a.page.evaluate(() => { Storage.prototype.setItem = window.realSet; });

  relay.control.failAck = true;
  await a.page.evaluate(() => syncRelay());
  assert.equal((await a.get()).profiles[0].tx.length, 1);
  assert.equal((await relay.queue(pair)).body.purchases.length, 1);

  // Removing the saved purchase must not make a repeated delivery bring it back.
  await a.click('go', 'home'); await a.click('go', 'buys');
  await a.click('undo'); await a.submit();
  relay.control.failAck = false;
  await a.page.reload(); await settle(a);
  assert.equal((await a.get()).profiles[0].tx.length, 0);
  assert.equal((await relay.queue(pair)).body.purchases.length, 0);

  // Wait until an open dialog closes before applying new purchases.
  await a.click('go', 'home'); await a.click('addMoney');
  await relay.post(pair.sender, { amount: '4', merchant: 'Later' });
  await a.page.evaluate(() => syncRelay());
  assert.equal((await relay.queue(pair)).body.purchases.length, 1);
  await a.page.click('#dlg [data-x]');
  await a.page.waitForFunction(() => P().tx.some(t => t.name === 'Later'));
  await settle(a);

  const unexpected = a.errors.filter(e => !e.includes(relay.url));
  assert.deepEqual(unexpected, []);
}));

ui('disconnecting and erasing remove relay data, including after going offline', async () => withRelay(async relay => {
  const a = await open(state([kid()]), { allowErrors: true });
  let pair = await connect(a, relay);
  await a.click('relayOff'); await a.submit();
  await a.page.waitForFunction(() => relay.removed.length === 0);
  assert.equal((await relay.queue(pair)).status, 404);

  pair = await connect(a, relay);
  await settle(a);
  relay.control.offline = true;
  await a.click('reset'); await a.submit();
  await settle(a);
  assert.equal(await a.page.evaluate(() => relay.pairs.length), 0);
  assert.equal(await a.page.evaluate(() => relay.removed.length), 1);
  relay.control.offline = false;
  await a.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await a.page.waitForFunction(() => relay.removed.length === 0);
  assert.equal((await relay.queue(pair)).status, 404);
  assert.deepEqual(a.errors.filter(e => !e.includes(relay.url)), []);
}));


ui('optional purchase reminder appears after the chosen days and supports quick add', async () => {
  const p = kid(5000, 5000);
  buy(p, 300, { name: '<i>Snack</i>', date: '2026-12-23', cat: 'Food' });
  p.tx[0].at = new Date('2026-12-23T12:00:00-08:00').getTime();
  const other = kid(1000, 1000, 'Other');
  const a = await open(state([p, other], { limit: 1000 }), { time: '2026-12-26T12:00:00-08:00' });
  assert.equal(await a.page.locator('#purchaseReminder').count(), 0);

  await a.click('go', 'settings'); await a.click('reminderSet');
  await a.page.selectOption('#dlg [name=days]', '3'); await a.submit();
  await a.page.reload();
  assert.match(await a.page.locator('#purchaseReminder').textContent(), /3 days/);

  await a.click('reminderDone');
  assert.equal(await a.page.locator('#purchaseReminder').count(), 0);
  await a.page.reload();
  assert.equal(await a.page.locator('#purchaseReminder').count(), 0);

  await a.page.clock.setFixedTime(new Date('2026-12-27T12:00:00-08:00'));
  await a.page.reload();
  assert.equal(await a.page.locator('#purchaseReminder').count(), 1);
  await a.click('quickAdd');
  assert.equal(await a.page.locator('#dlg i').count(), 0);
  await a.click('quickRepeat');
  let s = await a.get();
  assert.equal(s.profiles[0].tx.at(-1).name, '<i>Snack</i>');
  assert.equal(s.profiles[0].tx.at(-1).date, '2026-12-27');
  assert.equal(await a.page.locator('#purchaseReminder').count(), 0);

  await a.click('go', 'buys'); await a.click('quickAdd');
  await a.fill('price', '12'); await a.submit();
  s = await a.get();
  assert.equal(s.profiles[0].requests.length, 1);
  assert.equal(s.profiles[0].requests[0].name, 'Purchase');

  await a.click('quickAdd'); await a.fill('price', '999'); await a.submit();
  assert.match(await a.page.locator('#dlg .err').textContent(), /more than all your money/);
  await a.page.click('#dlg [data-x]');

  await a.click('go', 'home'); await a.click('go', 'settings');
  await a.click('switch', other.id); await a.click('go', 'home');
  assert.equal(await a.page.locator('#purchaseReminder').count(), 0);

  await a.click('go', 'settings'); await a.click('switch', p.id); await a.click('reminderSet');
  await a.page.selectOption('#dlg [name=days]', '0'); await a.submit();
  await a.page.clock.setFixedTime(new Date('2027-01-10T12:00:00-08:00'));
  await a.page.reload();
  assert.equal(await a.page.locator('#purchaseReminder').count(), 0);
  await a.page.evaluate(() => readBackup(JSON.stringify(S)));
});


ui('wrong PIN delays are shared by every PIN entry point and survive reloads', async () => {
  const p = kid(1000, 1000);
  p.autoPending = [{ id: 'pending1', name: 'Toy', price: 5000, date: '2026-12-26', cat: 'Toys', want: true, reason: 'Not enough money.' }];
  const a = await open(state([p], { pin: '1234' }));
  let now = new Date('2026-12-26T12:00:00-08:00').getTime();
  await a.page.clock.install({ time: new Date(now) });
  await a.page.reload();

  const close = async () => { if (await a.page.locator('#dlg').evaluate(d => d.open)) await a.page.locator('#dlg [data-x]').click(); };
  const settings = async () => { await close(); await a.click('go', 'home'); await a.click('go', 'settings'); };
  const entries = {
    dashboard: async () => { await settings(); await a.click('go', 'parent'); await a.click('unlock'); },
    erase: async () => { await settings(); await a.click('reset'); },
    pair: async () => { await settings(); await a.click('relayOn'); },
    export: async () => { await settings(); await a.click('exportBackup'); },
    import: async () => {
      await settings();
      await upload(a, plain(state([kid(2000, 2000, 'Imported')])));
      await a.page.locator('#dlg[open]').waitFor();
    },
    pending: async () => { await close(); await a.click('go', 'home'); await a.click('autoDrop'); }
  };
  const stored = () => a.page.evaluate(() => JSON.parse(localStorage.getItem('pocketpal.pinDelay')));
  const attempt = async pin => {
    await a.fill('pin', pin);
    // Submit directly as well, to verify that the check itself blocks attempts while locked.
    await a.page.locator('#dlg form').evaluate(f => f.requestSubmit());
  };
  const advance = async seconds => {
    now += seconds * 1000;
    await a.page.clock.setFixedTime(new Date(now));
  };

  await entries.dashboard(); await attempt('0000');
  assert.match(await a.page.locator('#dlg .err').textContent(), /2 more tries/);
  await entries.export(); await attempt('0000');
  assert.match(await a.page.locator('#dlg .err').textContent(), /1 more try/);
  await entries.import(); await attempt('0000');
  assert(Math.abs((await stored()).until - now - 30000) < 2000);
  assert.match(await a.page.locator('#pinCountdown').textContent(), /\d+ seconds/);

  await a.page.reload();
  const before = await a.get();
  for (const [name, enter] of Object.entries(entries)) {
    await enter();
    assert.equal(await a.page.locator('#dlg form button:not([type])').isDisabled(), true, name);
    assert.match(await a.page.locator('#pinCountdown').textContent(), /try the PIN again/, name);
    await attempt('1234');
    assert.match(await a.page.locator('#dlg .err').textContent(), /Try again in/, name);
    assert.deepEqual(await a.get(), before, name);
  }

  // The countdown updates while the dialog stays open.
  await advance(10);
  await a.page.waitForFunction(() => /in (19|20|21) seconds/.test(document.querySelector('#pinCountdown')?.textContent || ''));

  const delays = [60, 120, 300, 600, 900, 900];
  await advance(22);
  await a.page.waitForFunction(() => !document.querySelector('#dlg form button:not([type])').disabled);
  const cycle = [entries.erase, entries.pair, entries.dashboard, entries.export, entries.import, entries.pending];
  for (let i = 0; i < delays.length; i++) {
    await cycle[i]();
    await attempt('0000');
    assert(Math.abs((await stored()).until - now - delays[i] * 1000) < 2000);
    await advance(delays[i] + 2);
  }

  await entries.dashboard(); await attempt('1234');
  assert.equal(await stored(), null);
  assert.equal(await a.page.evaluate(() => unlocked), true);
  assert.equal((await a.get()).pin, '1234');
  assert.equal((await a.get()).pinDelay, undefined);

  // Erasing all data removes the delay record.
  await entries.erase(); await attempt('0000');
  assert.equal((await stored()).fails, 1);
  await attempt('1234');
  assert.equal(await stored(), null);
  assert.equal((await a.get()).profiles.length, 0);
});

/* Accounts and cross-device sync, using the real local Cloudflare Worker runtime. */
let accountWorker;
async function workerForAccounts() {
  if (!accountWorker) accountWorker = await require('./account-server').startWorker();
  return accountWorker;
}
const accountCrypto = require('crypto');
const PASSWORD = 'sunny garden 42';
const accountName = () => 'kid-' + accountCrypto.randomBytes(5).toString('hex');
const deriveKey = (name, password = PASSWORD) =>
  accountCrypto.pbkdf2Sync(password.normalize('NFKC'), 'pocketpal:' + name, 600000, 32, 'sha256').toString('hex');

async function accountApi(step, body = {}, session = null, origin) {
  const w = await workerForAccounts();
  const headers = { 'Content-Type': 'application/json' };
  if (session) headers.Authorization = 'Bearer ' + session.name + '.' + session.token;
  if (origin) headers.Origin = origin;
  const r = await fetch(w.url + '/api/account/' + step, {
    method: 'POST', headers,
    body: JSON.stringify(session ? { ...body, name: session.name } : body)
  });
  return { status: r.status, body: await r.json(), headers: r.headers };
}
async function apiAccount(data) {
  const name = accountName(), key = accountCrypto.randomBytes(32).toString('hex');
  const r = await accountApi('signup', data ? { name, key, data: plain(data) } : { name, key });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { name, key, token: r.body.token };
}
const storedAccount = a => a.page.evaluate(() => JSON.parse(localStorage.getItem('pocketpal.account') || 'null'));

async function until(fn, message = 'condition') {
  const end = Date.now() + 12000;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for ' + message + (last instanceof Error ? ': ' + last.message : ''));
}
async function synced(a) {
  await until(async () => a.page.evaluate(() =>
    !!acct.session && !acct.session.dirty && !acct.session.initial && !accountBusy && !accountTimer), 'device to finish syncing');
}
async function remoteData(a) {
  const s = (await storedAccount(a)).session;
  const r = await accountApi('sync', { rev: 0, initial: true }, s);
  assert.equal(r.status, 200);
  return r.body.data;
}
async function settingsPage(a) {
  if (await a.page.evaluate(() => tab) === 'settings') return;
  await a.click('go', 'home');
  await a.click('go', 'settings');
}
async function setAccountServer(a) {
  const w = await workerForAccounts();
  await settingsPage(a);
  await a.click('accountServer');
  await a.fill('server', w.url);
  await a.submit();
  assert.equal((await storedAccount(a)).url, w.url);
}
async function auth(a, mode, name, password = PASSWORD, pin) {
  const w = await workerForAccounts();
  const fresh = await a.page.locator('#start').count();
  if (!fresh) await settingsPage(a);
  await a.click(mode === 'signup' ? 'accountUp' : 'accountIn');
  if (pin) {
    await a.fill('pin', pin); await a.submit();
  }
  await a.page.locator('#accountForm').waitFor();
  if (fresh) await a.fill('server', w.url);
  await a.fill('username', name);
  await a.fill('password', password);
  if (mode === 'signup') await a.fill('confirm', password);
  await a.submit();
}
function expectErrors(a, pattern) {
  const kept = a.errors.filter(e => !pattern.test(e));
  a.errors.splice(0, a.errors.length, ...kept);
}
const AUTH_ERROR = /401|Failed to load resource.*\/api\/account\/(signin|signup)/;
function checkInvariants(s) {
  if (s) for (const p of s.profiles) invariant(p);
}

ui('accounts: two devices sign up and sync kids, purchases, goals and settings', async () => {
  const w = await workerForAccounts();
  const a = await open();
  const name = accountName();
  await a.page.fill('#start [name=name]', 'Maya');
  await a.page.fill('#start [name=start]', '100');
  await a.page.click('#start button:not([type])');
  await settingsPage(a); await a.click('newProfile');
  await a.fill('name', 'Leo'); await a.fill('a', '20'); await a.submit();
  await a.click('go', 'buys'); await a.click('buy');
  await a.fill('name', 'Comic book'); await a.fill('price', '3'); await a.submit();
  await a.click('go', 'goals'); await a.click('newGoal');
  await a.fill('name', 'Kite'); await a.fill('target', '10'); await a.submit();
  await a.page.evaluate(() => {
    const p = P();
    p.goals[0].saved = 500;
    p.allowance = { ...p.allowance, amt: 1500, freq: 'monthly', next: '2027-01-31', monthDay: 31 };
    p.badges.smart = today();
    p.reminder = { days: 3, since: today(), dismissed: '' };
    S.limit = 2500;
    save(); render();
  });

  const requests = [];
  a.page.on('request', r => { if (r.url().includes('/api/account/')) requests.push(r.postData() || ''); });
  await setAccountServer(a);
  await auth(a, 'signup', name);
  await until(async () => (await storedAccount(a))?.session, 'sign-up');
  await synced(a);

  const original = await a.get();
  assert.deepEqual(await remoteData(a), plain(L.tidy(plain(original))), 'existing local data is carried into the new account');
  const signup = requests.map(x => JSON.parse(x)).find(x => x.key);
  assert.equal(signup.key, deriveKey(name));
  assert(!requests.some(x => x.includes(PASSWORD)), 'raw password must not be sent');

  const b = await open();
  assert.equal(await b.page.getByRole('button', { name: 'Sign in to an existing account' }).count(), 1);
  await auth(b, 'signin', name.toUpperCase());
  await until(async () => (await b.get())?.profiles?.length === 2, 'second device to download data');
  await synced(b);
  assert.deepEqual(await b.get(), plain(L.tidy(plain(original))));
  assert.match(await b.page.locator('header h1').textContent(), /Leo/);

  // Changes on device 2 upload automatically after saving.
  await b.click('go', 'buys'); await b.click('buy');
  await b.fill('name', 'Apple'); await b.fill('price', '2'); await b.submit();
  await b.page.evaluate(() => { S.limit = 1800; save(); });
  await until(async () => (await remoteData(b))?.limit === 1800, 'automatic upload from device 2');
  await synced(b);

  await a.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await until(async () => (await a.get()).limit === 1800, 'device 1 to receive changes on focus');
  assert.deepEqual((await a.get()).profiles, (await b.get()).profiles);
  assert((await a.get()).profiles[1].tx.some(t => t.name === 'Apple'));

  // Device 1 adds another child; device 2 receives it when reopened.
  await settingsPage(a); await a.click('newProfile');
  await a.fill('name', '<i>Zoe</i>'); await a.fill('a', '5'); await a.submit();
  await until(async () => (await remoteData(a))?.profiles.length === 3, 'automatic upload from device 1');
  await b.page.reload();
  await until(async () => (await b.get()).profiles.length === 3, 'device 2 to receive changes on open');
  assert.equal(await b.page.locator('header h1').textContent(), 'Hi, Leo');
  await settingsPage(b);
  assert.equal(await b.page.locator('#app i').count(), 0);
  assert.match(await b.page.locator('#app').textContent(), /<i>Zoe<\/i>/);
  assert.match(await b.page.locator('#accountStatus').textContent(), /Saved to your account/);
  checkInvariants(await a.get()); checkInvariants(await b.get());

  // Signing out revokes this device's session and leaves the other device signed in.
  const old = (await storedAccount(b)).session;
  await b.click('accountOut'); await b.submit();
  await until(async () => !(await storedAccount(b)).session, 'sign-out');
  await until(async () => (await accountApi('sync', { rev: 0 }, old)).status === 401, 'revoked session');
  assert.equal((await b.get()).profiles.length, 3);
  await b.click('go', 'home'); await b.click('addMoney'); await b.fill('a', '1'); await b.submit();
  await b.page.waitForTimeout(1500);
  assert.notDeepEqual((await b.get()).profiles, (await a.get()).profiles);
  assert.deepEqual((await remoteData(a)).profiles, (await a.get()).profiles);

  await settingsPage(a); await a.click('accountOut');
  await a.page.check('#dlg [name=remove]'); await a.submit();
  await a.page.locator('#start').waitFor();
  assert.equal((await a.get()).profiles.length, 0);
  assert.equal((await storedAccount(a)).session, null);

  // The account still has its data after both devices sign out.
  await auth(a, 'signin', name);
  await until(async () => (await a.get())?.profiles?.length === 3, 'sign back in');
  assert.equal((await storedAccount(a)).session.url, w.url);
});

ui('accounts: wrong passwords, duplicate names, PIN protection and deletion', async () => {
  const p = kid(6000, 4000, 'Private kid');
  const a = await open(state([p]));
  const name = accountName();
  await setAccountServer(a);
  await auth(a, 'signup', name);
  await until(async () => (await storedAccount(a))?.session, 'sign-up');
  await synced(a);

  const b = await open(state([kid(1000, 1000, 'Other device')]));
  await setAccountServer(b);
  await auth(b, 'signin', name, 'wrong password');
  await until(async () => /Wrong username or password/.test(await b.page.locator('#dlg .err').textContent()), 'wrong password message');
  assert.equal((await storedAccount(b)).session, null);
  assert.equal((await b.get()).profiles[0].name, 'Other device');
  await b.page.click('#dlg [data-account-cancel]');

  await auth(b, 'signup', name);
  await until(async () => /already taken/.test(await b.page.locator('#dlg .err').textContent()), 'duplicate username message');
  await b.page.click('#dlg [data-account-cancel]');
  await b.page.waitForTimeout(100);
  expectErrors(b, /401|409/);

  await a.page.evaluate(() => { S.pin = '1234'; save(); render(); });
  await synced(a);
  await settingsPage(a); await a.click('accountOut');
  await a.fill('pin', '0000'); await a.submit();
  assert.match(await a.page.locator('#dlg .err').textContent(), /Wrong PIN/);
  assert((await storedAccount(a)).session);
  await a.fill('pin', '1234'); await a.submit();
  await a.page.locator('#dlg [name=remove]').waitFor();
  await a.page.click('#dlg [data-account-cancel]');

  const session = (await storedAccount(a)).session;
  await a.click('accountDelete'); await a.fill('pin', '1234'); await a.submit();
  await a.page.locator('#dlg [name=password]').waitFor();
  await a.fill('password', 'wrong password'); await a.submit();
  await until(async () => /Wrong username or password/.test(await a.page.locator('#dlg .err').textContent()), 'delete rejection');
  assert.equal((await accountApi('sync', { rev: 0 }, session)).status, 200);
  await a.fill('password', PASSWORD); await a.submit();
  await until(async () => !(await storedAccount(a)).session, 'account deletion');
  assert.equal((await accountApi('sync', { rev: 0 }, session)).status, 401);
  assert.equal((await a.get()).profiles[0].name, 'Private kid');
  await a.page.waitForTimeout(100);
  expectErrors(a, /401/);
});

ui('accounts: offline changes sync when the device comes back online', async () => {
  const a = await open(state([kid()]));
  const name = accountName();
  await setAccountServer(a);
  await auth(a, 'signup', name);
  await until(async () => (await storedAccount(a))?.session, 'sign-up');
  await synced(a);
  const session = (await storedAccount(a)).session;

  await a.context.setOffline(true);
  await a.click('go', 'home'); await a.click('addMoney'); await a.fill('a', '10'); await a.submit();
  await until(async () => /offline/.test(await a.page.evaluate(() => accountStatus)), 'offline status');
  assert.equal((await storedAccount(a)).session.dirty, true);
  assert.equal((await accountApi('sync', { rev: 0 }, session)).body.data.profiles[0].jars.savings, 6000);

  await a.context.setOffline(false);
  await a.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => (await accountApi('sync', { rev: 0 }, session)).body.data.profiles[0].jars.savings === 6600, 'online sync');
  await synced(a);
  expectErrors(a, /ERR_INTERNET_DISCONNECTED|Failed to fetch|ERR_FAILED/);
});

ui('accounts: conflicting copies use the latest data and preserve money rules', async () => {
  const remote = kid(6000, 4000, 'Online kid');
  goal(remote, 3000, 2000);
  const name = accountName(), key = deriveKey(name);
  const created = await accountApi('signup', { name, key, data: plain(state([remote], { updatedAt: Date.now() - 10000 })) });
  assert.equal(created.status, 201);
  const session = { name, token: created.body.token };

  const older = await open(state([kid(1000, 1000, 'Older local kid')], { updatedAt: Date.now() - 20000 }));
  await setAccountServer(older);
  await auth(older, 'signin', name);
  await until(async () => (await older.get()).profiles[0].name === 'Online kid', 'newer online data');
  await synced(older);
  checkInvariants(await older.get());

  const newer = kid(8000, 2000, 'Newer local kid');
  goal(newer, 4000, 3000);
  const b = await open(state([newer], { updatedAt: Date.now() }));
  await setAccountServer(b);
  await auth(b, 'signin', name);
  await until(async () => (await accountApi('sync', { rev: 0 }, session)).body.data.profiles[0].name === 'Newer local kid', 'newer local data');
  await synced(b);

  // Two devices change their copies before either sees the other's change.
  await older.page.evaluate(() => syncAccount());
  await until(async () => (await older.get()).profiles[0].name === 'Newer local kid', 'older device update');
  const first = (await storedAccount(older)).session;
  const second = (await storedAccount(b)).session;
  const one = await older.get(), two = await b.get();
  one.profiles[0].name = 'First change'; one.updatedAt = Date.now() + 1000;
  two.profiles[0].name = 'Latest change'; two.updatedAt = Date.now() + 2000;
  assert.equal((await accountApi('sync', { rev: first.rev, data: one }, first)).body.accepted, true);
  assert.equal((await accountApi('sync', { rev: second.rev, data: two }, second)).body.accepted, true);
  const stale = await accountApi('sync', { rev: first.rev, data: one }, first);
  assert.equal(stale.body.data.profiles[0].name, 'Latest change');

  const invalid = plain(two);
  invalid.profiles[0].jars.savings = 0;
  assert.equal((await accountApi('sync', { rev: 0, data: invalid }, session)).status, 400);
  const final = (await accountApi('sync', { rev: 0 }, session)).body.data;
  assert.equal(final.profiles[0].name, 'Latest change');
  checkInvariants(final);

  // Erasing this device signs it out without deleting the online account.
  await settingsPage(b); await b.click('reset'); await b.submit();
  await b.page.locator('#start').waitFor();
  assert.equal((await storedAccount(b)).session, null);
  assert.equal((await accountApi('sync', { rev: 0 }, session)).body.data.profiles[0].name, 'Latest change');
});

test('accounts: separate accounts, CORS, lockout and purchase relay in the same Worker', async () => {
  const w = await workerForAccounts();
  const one = await apiAccount(state([kid(6000, 4000, 'Account one')]));
  const two = await apiAccount(null);
  assert.equal((await accountApi('sync', { rev: 0, initial: true }, two)).body.data, null);
  assert.equal((await accountApi('signin', { name: one.name, key: one.key })).status, 200);

  const forged = { ...one, token: two.token };
  assert.equal((await accountApi('sync', { rev: 0 }, forged)).status, 401);
  assert.equal((await accountApi('sync', { rev: 0 })).status, 401);
  const mismatch = await fetch(w.url + '/api/account/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + two.name + '.' + two.token },
    body: JSON.stringify({ name: one.name, rev: 0 })
  });
  assert.equal(mismatch.status, 401);

  const large = state([kid(6000, 4000, 'Account two')]);
  large.note = '😀'.repeat(120000);
  assert.equal((await accountApi('sync', { rev: 0, data: plain(large) }, two)).body.accepted, true);
  assert.equal((await accountApi('sync', { rev: 0 }, two)).body.data.note, large.note);
  assert.equal((await accountApi('sync', { rev: 0 }, one)).body.data.profiles[0].name, 'Account one');

  for (const origin of ['https://masdog17.github.io', 'http://localhost:8080', 'http://127.0.0.1:3000']) {
    const r = await fetch(w.url + '/api/account/sync', {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' }
    });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), origin);
    assert.match(r.headers.get('access-control-allow-headers'), /Authorization/i);
  }
  const blocked = await accountApi('sync', { rev: 0 }, one, 'https://example.com');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.get('access-control-allow-origin'), null);

  for (let i = 0; i < 10; i++) {
    assert.equal((await accountApi('signin', { name: one.name, key: '0'.repeat(64) })).status, 401);
  }
  assert.equal((await accountApi('signin', { name: one.name, key: one.key })).status, 429);

  const id = accountCrypto.randomBytes(16).toString('hex');
  const owner = 'pp_' + id + '_' + accountCrypto.randomBytes(16).toString('hex');
  const sender = 'pp_' + id + '_' + accountCrypto.randomBytes(16).toString('hex');
  const relay = (path, method, token, body) => fetch(w.url + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  assert.equal((await relay('/v1/pair', 'POST', owner, { sender })).status, 201);
  assert.equal((await relay('/v1/purchases', 'POST', sender, { amount: 4, merchant: 'Bookshop' })).status, 201);
  const queued = await (await relay('/v1/purchases', 'GET', owner)).json();
  assert.equal(queued.purchases[0].name, 'Bookshop');
  assert.equal((await relay('/v1/ack', 'POST', owner, { ids: [queued.purchases[0].id] })).status, 200);
  assert.equal((await (await relay('/v1/purchases', 'GET', owner)).json()).purchases.length, 0);
  assert.equal((await relay('/v1/pair', 'DELETE', owner)).status, 200);
});

ui('accounts: different accounts stay separate in the browser', async () => {
  const a = await open(state([kid(6000, 4000, 'First family')]));
  const b = await open(state([kid(2000, 1000, 'Second family')]));
  const first = accountName(), second = accountName();
  await setAccountServer(a); await setAccountServer(b);
  await auth(a, 'signup', first);
  await until(async () => (await storedAccount(a))?.session, 'first account');
  await auth(b, 'signup', second);
  await until(async () => (await storedAccount(b))?.session, 'second account');
  await synced(a); await synced(b);
  assert.equal((await remoteData(a)).profiles[0].name, 'First family');
  assert.equal((await remoteData(b)).profiles[0].name, 'Second family');

  const c = await open();
  await auth(c, 'signin', second);
  await until(async () => (await c.get())?.profiles?.length === 1, 'second account on fresh device');
  assert.equal((await c.get()).profiles[0].name, 'Second family');
  assert.doesNotMatch(await c.page.locator('body').textContent(), /First family/);
});

async function main() {
  let failed = 0, passed = 0;
  try {
    serverInfo = await serve();
    browser = await launch();
    for (const t of tests) {
      if (process.env.TEST_FILTER && !t.name.includes(process.env.TEST_FILTER)) continue;
      try {
        await t.fn();
        for (const s of sessions) if (!s.allowErrors) assert.deepEqual(s.errors, [], 'browser console errors: ' + s.errors.join(' | '));
        passed++; console.log('ok   ' + t.name);
      } catch (e) {
        failed++; console.error('FAIL ' + t.name + '\n' + (e.stack || e));
      } finally {
        while (sessions.length) await sessions.pop().context.close();
        serverInfo.state.overrides = {};
      }
    }
  } finally {
    if (browser) await browser.close();
    if (accountWorker) await accountWorker.close();
    if (serverInfo) { serverInfo.server.closeAllConnections(); serverInfo.server.close(); }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
}
main().catch(e => { console.error(e); process.exitCode = 1; });
