// The real page in headless Chrome: logging in, adding GPX, FIT and TCX
// files, miles, and dark mode. Skipped without Chrome (see chrome.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { URL_BASE, member, fixture, gpxText } from './lib.mjs';
import { chromePath, launch } from './chrome.mjs';

const skip = !chromePath && 'Chrome or Chromium not found (set CHROME to its path)';
let page, account;

before(async () => {
  if (skip) return;
  account = await member();  // a fresh account, with no tracks yet
  page = await launch();
});
after(async () => { if (page) await page.close(); });

// FEETS_SCREENSHOTS=folder saves a picture of the page at a few points, to look at.
const snap = async name => {
  if (process.env.FEETS_SCREENSHOTS) await page.screenshot(path.join(process.env.FEETS_SCREENSHOTS, `${name}.png`));
};

const rows = () => page.eval(`[...document.querySelectorAll('#track-list li')].map(li => ({
  name: li.querySelector('strong').textContent, details: li.querySelector('small').textContent }))`);

test('log in', { skip }, async () => {
  await page.goto(URL_BASE);
  // Headless Chrome says it's US English, which would mean miles; start in km.
  await page.eval(`localStorage.setItem('feets-units', 'km')`);
  // Where the generated test runs start (49.28, -123.12), so the cards' place lookup never goes to OpenStreetMap.
  await page.eval(`localStorage.setItem('feets-places', JSON.stringify({ '986,-2462': { cc: 'ca', country: 'Canada', town: 'Vancouver' } }))`);
  await page.reload();
  await page.waitFor(`!document.getElementById('auth').hidden && document.getElementById('auth-username').offsetParent`, { what: 'the login form' });
  await snap('login');
  await page.eval(`
    document.getElementById('auth-username').value = ${JSON.stringify(account.username)};
    document.getElementById('auth-password').value = ${JSON.stringify(account.password)};
    document.getElementById('auth-form').requestSubmit();`);
  await page.waitFor(`document.getElementById('auth').hidden`, { what: 'the login form to close' });
  assert.equal(await page.eval(`document.getElementById('user-name').textContent`), account.username);
});

test('add GPX, FIT and TCX files', { skip }, async () => {
  await page.setFiles('#file-input', [fixture('trail-run.fit'), fixture('walk.tcx'), fixture('../../samples/stanley-park.gpx')]);
  await page.waitFor(`document.querySelectorAll('#track-list li').length === 3`, { what: 'three tracks in the list' });
  assert.deepEqual(page.dialogs, [], 'no "could not be loaded" alert');
  const list = await rows();
  const fit = list.find(r => r.name === 'trail-run');
  assert.ok(fit, `the FIT file is listed under its file name: ${JSON.stringify(list)}`);
  assert.match(fit.details, /^Trail Run · /, 'its sport, as the server keeps it');
  assert.match(fit.details, /6\.2\d km/, 'about 2π km around the circle');
  assert.match(fit.details, /\d:\d\d \/km/, 'a pace, from its times');
  assert.match(fit.details, /↑ \d+ m/, 'a climb, from its heights');
  const walk = list.find(r => r.name === 'Morning walk to the seawall');
  assert.ok(walk, 'the TCX file is named from its notes');
  assert.match(walk.details, /^Walk · /);
  assert.match(walk.details, /0\.2\d km/);
  // Kept as GPX: that's what downloads.
  const kept = await page.eval(`fetch('api.php').then(r => r.json()).then(ts => ts.map(t => t.fileName).sort())`);
  assert.deepEqual(kept, ['stanley-park.gpx', 'trail-run.gpx', 'walk.gpx']);
});

test('custom dates: the year menu narrows the list to a range of days', { skip }, async () => {
  // Each track's day, in the browser's time zone, as the filter sees it.
  const days = await page.eval(`fetch('api.php').then(r => r.json()).then(ts => ts.filter(t => t.time).map(t => {
    const d = new Date(t.time);
    return [t.name, d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')];
  }).sort((a, b) => a[1].localeCompare(b[1])))`);
  assert.ok(days.length >= 2, JSON.stringify(days));
  const [name, day] = days.at(-1);
  const set = (id, value) => page.eval(`(() => { const el = document.getElementById('${id}'); el.value = '${value}';
    el.dispatchEvent(new Event('change')); })()`);
  const shown = async () => (await rows()).map(r => r.name);
  assert.ok(await page.eval(`document.getElementById('filter-dates').hidden`), 'no dates until Custom is picked');
  await set('filter-year', 'custom');
  assert.equal(await page.eval(`document.getElementById('filter-dates').hidden`), false);
  assert.equal((await shown()).length, 3, 'blank dates: everything');
  await set('filter-from', day);
  await set('filter-to', day);
  assert.ok((await shown()).includes(name), `${name} on ${day}: ${JSON.stringify(await shown())}`);
  assert.equal((await shown()).length, days.filter(d => d[1] === day).length, 'only that day');
  assert.match(await page.eval(`document.getElementById('summary').textContent`), / of 3 tracks/);
  await set('filter-year', '');
  assert.equal((await shown()).length, 3, 'All years again');
  assert.ok(await page.eval(`document.getElementById('filter-dates').hidden`));
});

test('Questing: the modes\' new names, and the game in a column over the map', { skip }, async () => {
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#mode button')].map(b => b.innerText)`),
    ['Tracks', 'Heatmap', 'Questing', 'Road Fill', 'Planning']);
  const where = () => page.eval(`({ hud: !document.getElementById('quest-hud').hidden,
    inHud: document.getElementById('quest-hud').contains(document.getElementById('xp-box')),
    shown: !document.getElementById('questing-panel').hidden,
    boxes: [...document.querySelectorAll('#questing-panel > details')].map(d => d.id) })`);
  assert.equal((await where()).shown, false, 'not in Tracks mode');
  await page.eval(`document.querySelector('#mode [data-mode=fog]').click()`);
  const q = await where();
  assert.ok(q.shown && q.hud && q.inHud, JSON.stringify(q));
  assert.deepEqual(q.boxes, ['xp-box', 'quests-box', 'cards-box', 'trophies-box']);
  assert.ok(await page.eval(`!document.getElementById('sidebar').contains(document.getElementById('trophies-box'))`), 'gone from the sidebar');
  // On a phone there's no room beside the map: the panel under it has them.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 800, deviceScaleFactor: 2, mobile: true });
  await page.waitFor(`document.getElementById('quest-hud').hidden`, { what: 'the column to go on a phone' });
  assert.ok(await page.eval(`document.getElementById('sidebar').contains(document.getElementById('xp-box'))`), 'in the panel on a phone');
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#mode button')].map(b => b.innerText)`),
    ['Tracks', 'Heat', 'Quest', 'Roads', 'Plan'], 'shorter names on a phone');
  const fits = await page.eval(`document.getElementById('mode').getBoundingClientRect().right
    <= document.querySelector('.leaflet-control-layers').getBoundingClientRect().left`);
  assert.ok(fits, 'clear of the layers button');
  await snap('questing-phone');
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.waitFor(`!document.getElementById('quest-hud').hidden`, { what: 'the column back' });
  await page.eval(`document.querySelector('#mode [data-mode=tracks]').click()`);
  assert.equal((await where()).shown, false);
});

test('each mode keeps its own base map, and the layers menu opens over the Questing column', { skip }, async () => {
  const base = () => page.eval(`[...document.querySelectorAll('.leaflet-control-layers-base input')]
    .find(i => i.checked).nextSibling.textContent.trim()`);
  const mode = m => page.eval(`document.querySelector('#mode [data-mode=${m}]').click()`);
  const pick = name => page.eval(`[...document.querySelectorAll('.leaflet-control-layers-base label')]
    .find(l => l.textContent.trim() === ${JSON.stringify(name)}).querySelector('input').click()`);
  await mode('tracks');
  assert.equal(await base(), 'OpenStreetMap');
  await mode('heatmap');
  assert.equal(await base(), 'Dark', 'the heatmap starts on the dark map');
  await mode('fog');
  assert.equal(await base(), 'OpenStreetMap');
  await pick('OpenTopoMap');
  await mode('tracks');
  await pick('Dark');
  await mode('fog');
  assert.equal(await base(), 'OpenTopoMap', 'Questing kept its pick');
  await mode('tracks');
  assert.equal(await base(), 'Dark', 'and Tracks its own');
  await page.reload();
  await page.waitFor(`document.querySelector('.leaflet-control-layers-base input:checked')`);
  assert.equal(await base(), 'Dark', 'remembered');
  await mode('heatmap');
  assert.equal(await base(), 'Dark');

  // Questing: open the layers menu; it's on top where it overlaps the column.
  await mode('fog');
  await page.eval(`document.querySelector('.leaflet-control-layers').classList.add('leaflet-control-layers-expanded')`);
  const onTop = await page.eval(`(() => {
    const menu = document.querySelector('.leaflet-control-layers-list').getBoundingClientRect();
    const hud = document.getElementById('quest-hud').getBoundingClientRect();
    const x = Math.max(menu.left, hud.left) + 5, y = Math.max(menu.top, hud.top) + 5;
    const overlap = x < Math.min(menu.right, hud.right) && y < Math.min(menu.bottom, hud.bottom);
    return { overlap, top: document.elementFromPoint(x, y)?.closest('.leaflet-control-layers') !== null };
  })()`);
  assert.ok(onTop.overlap, 'they do overlap');
  assert.ok(onTop.top, 'and the menu is the one on top');
  await page.eval(`document.querySelector('.leaflet-control-layers').classList.remove('leaflet-control-layers-expanded')`);
  await pick('OpenStreetMap');
  await mode('tracks');
  await pick('OpenStreetMap');
});

test('XP: old activities earn none, a new run does', { skip }, async () => {
  await page.eval(`document.querySelector('#mode [data-mode=fog]').click()`);
  const xp = () => page.eval(`({ shown: !document.getElementById('xp-box').hidden,
    level: document.getElementById('xp-level').textContent, progress: document.getElementById('xp-progress').textContent })`);
  await page.waitFor(`!document.getElementById('xp-box').hidden`, { what: 'the XP box' });
  await new Promise(r => setTimeout(r, 3000));  // quests (and so XP) are checked after a pause
  assert.match((await xp()).progress, /^0 of 200 XP/, 'the files above were recorded before XP started');

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'feets-xp-')), 'This morning.gpx');
  // Recorded just after this account's XP started (a day before the login above).
  const since = await page.eval(`xpState.since`);
  fs.writeFileSync(file, gpxText({ name: 'This morning', n: 300, step: 15, seconds: 5, at: since + 1000 }));
  await page.setFiles('#file-input', [file]);
  const progress = await page.waitFor(`(t => /^[1-9]\\d* of 200 XP/.test(t) && t)(document.getElementById('xp-progress').textContent)`,
    { what: 'XP for the new run', timeout: 15000 });
  assert.match(progress, /XP in all/);
  assert.match(await page.eval(`document.getElementById('xp-recent').textContent`), /This morning\+\d+/);
  assert.ok(page.dialogs.length === 0);
  await page.eval(`document.getElementById('xp-box').open = true`);
  await snap('xp');
  // Deleting it takes its XP away again (and keeps the other tests' three tracks).
  await page.eval(`fetch('api.php').then(r => r.json()).then(ts => ts.find(t => t.name === 'This morning').id)
    .then(id => fetch('api.php?action=delete&id=' + id, { method: 'POST', body: '{}' }))`);
  await page.reload();
  await page.waitFor(`/^0 of 200 XP/.test(document.getElementById('xp-progress').textContent)`, { what: 'the XP to go' });
  await page.eval(`document.querySelector('#mode [data-mode=tracks]').click()`);
});

test('cards: only from runs recorded from here on, shown by set in Questing', { skip }, async () => {
  await page.eval(`document.querySelector('#mode [data-mode=fog]').click()`);
  await page.waitFor(`!document.getElementById('cards-box').hidden && cardsSince !== null`, { what: 'the cards box' });
  await new Promise(r => setTimeout(r, 2500));  // cards are checked with the trophies, after a pause
  // The 6 km trail run was recorded before cards started: no 5K card from it. (The XP test's
  // run, recorded since, may have found a card or two: cards stay once found.)
  assert.ok(!(await page.eval(`cards.map(c => c.code)`)).some(c => c.startsWith('f:distance:5000@')), 'old files find no cards');
  // A 5.1 km run recorded just after cards started.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'feets-cards-')), 'Card run.gpx');
  fs.writeFileSync(file, gpxText({ name: 'Card run', n: 341, step: 15, seconds: 5, at: (await page.eval(`cardsSince`)) + 1000 }));
  await page.setFiles('#file-input', [file]);
  const year = new Date().getFullYear();
  await page.waitFor(`cards.some(c => c.code === 'f:distance:5000@${year}')`, { what: "this year's 5K card", timeout: 15000 });
  const codes = await page.eval(`cards.map(c => c.code)`);
  assert.ok(codes.some(c => c.startsWith('f:month:') && c.endsWith(`@${year}`)), JSON.stringify(codes));
  assert.ok(codes.includes('p:ca') || (await page.eval(`(cards.some(c => c.code === 'p:ca'))`)), 'a passport stamp for Canada');
  assert.match(await page.eval(`document.getElementById('cards-count').textContent`), /^\d+ found$/);
  await page.eval(`document.getElementById('cards-box').open = true;
    document.querySelectorAll('.card-set').forEach(d => { if (/Long Way Round|Halloween|Passport/.test(d.textContent)) d.open = true; })`);
  const faces = await page.eval(`[...document.querySelectorAll('.card-set[open] .card')].map(c => c.className + ':' + c.querySelector('strong').textContent)`);
  assert.ok(faces.includes('card:5K'), JSON.stringify(faces));
  assert.ok(faces.includes('card:Canada'), 'Passport shows the country');
  assert.ok(faces.includes('card missing:'), 'cards not found yet are face down');
  assert.match(await page.eval(`document.getElementById('cards-note').textContent`), /Each quest you finish turns over a.*legend/);
  // This month's boss, above the quests.
  await page.waitFor(`!document.getElementById('boss').hidden`, { what: "the month's boss" });
  const legend = await page.eval(`Cards.legend(new Date().getMonth()).name`);
  assert.match(await page.eval(`document.getElementById('boss').textContent.replace(/\\s+/g, ' ')`), new RegExp(`${legend} ?Plan it .* days? left`));
  await snap('cards');
  await page.eval(`document.getElementById('cards-box').open = false; document.getElementById('quests-box').open = true`);
  // An expedition under the boss; giving it up brings the next a day later.
  await page.waitFor(`!document.getElementById('expedition').hidden && questState.expedition`, { what: 'an expedition' });
  assert.match(await page.eval(`document.getElementById('expedition').textContent.replace(/\\s+/g, ' ')`), /expedition ?Give up .* no deadline/);
  await snap('boss');
  page.answers.push(true);
  await page.eval(`document.querySelector('#expedition button').click()`);
  await page.waitFor(`/Arrives in about 24 hours/.test(document.getElementById('expedition').textContent)`, { what: 'the wait for the next' });
  assert.ok((await page.eval(`Store.quests()`)).expeditionAt > Date.now() + 86000000, 'kept on the server');
  // Taken out again, so the tests after this see the three files they expect.
  await page.eval(`fetch('api.php').then(r => r.json()).then(ts => ts.find(t => t.name === 'Card run').id)
    .then(id => fetch('api.php?action=delete&id=' + id, { method: 'POST', body: '{}' }))`);
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#track-list li').length === 3`, { what: 'the three tracks again' });
  await page.eval(`document.querySelector('#mode [data-mode=tracks]').click()`);
});

test('cards: looking back once for past travels adds Passport and Places from older activities', { skip }, async () => {
  // Stand-in answers for OpenStreetMap: the sample files' places count as somewhere in France.
  await page.eval(`OSM.place = async () => ({ cc: 'fr', country: 'France', town: 'Lyon' }); localStorage.removeItem('feets-places'); placeCache = {}`);
  await page.eval(`document.querySelector('#mode [data-mode=fog]').click(); document.getElementById('cards-box').open = true`);
  await page.waitFor(`document.querySelector('#card-sets .look-back')`, { what: 'the look-back button' });
  await page.eval(`document.querySelector('#card-sets .look-back').click()`);  // its confirm is accepted
  await page.waitFor(`cards.some(c => c.code === 'p:fr') && cardsLookedBack`, { what: 'France from the past', timeout: 20000 });
  assert.ok(await page.eval(`cards.some(c => c.code === 't:fr:lyon')`));
  assert.equal(await page.eval(`!!document.querySelector('#card-sets .look-back')`), false, 'gone once done');
  await page.reload();
  await page.waitFor(`document.getElementById('auth').hidden && cardsSince !== null`, { what: 'the app again' });
  assert.equal(await page.eval(`cardsLookedBack`), true, 'and stays gone');
  await page.eval(`document.querySelector('#mode [data-mode=tracks]').click()`);
});

test('miles', { skip }, async () => {
  await page.eval(`localStorage.setItem('feets-units', 'mi')`);
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#track-list li').length === 3`, { what: 'the list again' });
  const fit = (await rows()).find(r => r.name === 'trail-run');
  assert.match(fit.details, /3\.8\d mi/);
  assert.match(fit.details, /\d:\d\d \/mi/);
  assert.match(fit.details, /↑ \d+ ft/);
  assert.match(await page.eval(`document.getElementById('summary').textContent`), / mi$/);
  assert.match(await page.eval(`document.querySelector('.leaflet-control-scale-line').textContent`), /\b(ft|mi)$/, 'the map scale too');
  assert.equal(await page.eval(`document.querySelector('#plan-explore .unit').textContent`), 'mi');
  assert.match(await page.eval(`document.getElementById('goal-week').parentNode.textContent`), /^Miles per week/);
  assert.equal(await page.eval(`[...document.querySelectorAll('.lang-row select')].find(s => s.getAttribute('aria-label') === 'Units').value`), 'mi');
  // A track's popup, with its pace and elevation chart.
  await page.eval(`document.getElementById('stats-box').open = true;
    [...document.querySelectorAll('#track-list li .name')].find(n => n.textContent.startsWith('trail-run')).click()`);
  const popup = await page.waitFor(`document.querySelector('.track-popup')?.textContent`, { what: 'the popup' });
  assert.match(popup, /mi/);
  await page.waitFor(`document.querySelector('.leaflet-popup .elevation')`, { what: 'the elevation chart' });
  assert.match(await page.eval(`document.querySelector('.leaflet-popup .elevation').textContent`), /\d+ ft.*mi/);
  await snap('miles');
  await page.eval(`document.getElementById('settings-box').open = true; document.getElementById('settings-box').scrollIntoView()`);
  await snap('account');
  await page.eval(`localStorage.setItem('feets-units', 'km')`);
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#track-list li').length === 3`);
  assert.match((await rows()).find(r => r.name === 'trail-run').details, /6\.2\d km/);
});

test('dark mode', { skip }, async () => {
  const theme = () => page.eval(`document.documentElement.dataset.theme`);
  const before = await theme();
  await page.eval(`document.getElementById('theme-toggle').click()`);
  const flipped = before === 'dark' ? 'light' : 'dark';
  assert.equal(await theme(), flipped);
  await page.reload();
  assert.equal(await theme(), flipped, 'remembered');
  const bg = await page.eval(`getComputedStyle(document.getElementById('sidebar')).backgroundColor`);
  assert.equal(bg, flipped === 'dark' ? 'rgb(24, 26, 27)' : 'rgb(250, 250, 250)');
  await snap(flipped);
});

test('palettes', { skip }, async () => {
  const sidebarBg = () => page.eval(`getComputedStyle(document.getElementById('sidebar')).backgroundColor`);
  const pick = value => page.eval(`(p => { p.value = ${JSON.stringify(value)}; p.onchange(); })(document.getElementById('palette'))`);
  await pick('neon');
  assert.equal(await page.eval(`document.documentElement.dataset.theme`), 'dark', 'neon is dark');
  assert.equal(await page.eval(`document.getElementById('theme-toggle').hidden`), true);
  assert.equal(await sidebarBg(), 'rgb(5, 7, 13)');
  await page.reload();
  assert.equal(await page.eval(`document.documentElement.dataset.palette`), 'neon', 'remembered');
  await snap('neon');
  for (const season of ['spring', 'summer', 'autumn', 'winter']) {
    await pick(season);
    await snap(season);
  }
  await pick('seasonal');
  assert.match(await page.eval(`document.documentElement.dataset.palette`), /^(spring|summer|autumn|winter)$/);
  assert.equal(await page.eval(`document.getElementById('theme-toggle').hidden`), false);
  await pick('');
  assert.equal(await page.eval(`document.documentElement.dataset.palette ?? null`), null);
  assert.equal(await page.eval(`localStorage.getItem('feets-palette')`), null, 'classic is the default');
});

test('installable, and opens offline', { skip }, async () => {
  const manifest = await page.eval(`fetch(document.querySelector('link[rel=manifest]').href).then(r => r.json())`);
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    assert.equal(await page.eval(`fetch(${JSON.stringify(icon.src)}).then(r => r.status)`), 200, icon.src);
  }
  await page.waitFor(`navigator.serviceWorker.ready.then(r => Boolean(r.active))`, { what: 'the service worker' });
  await page.reload();  // now the worker sees the page and its scripts
  await page.waitFor(`Boolean(navigator.serviceWorker.controller)`);
  await page.waitFor(`document.querySelectorAll('#track-list li').length === 3`);

  await page.setOffline(true);
  try {
    // The worker's own requests are offline too: one it has no copy of fails.
    assert.equal(await page.eval(`fetch('help/overview.html?probe=' + Date.now()).then(() => 'fetched', () => 'failed')`), 'failed');
    await page.reload();
    assert.equal(await page.eval(`document.querySelector('#sidebar h1').textContent`), 'feets dashboard', 'the page, from its copy');
    assert.equal(await page.eval(`typeof L`), 'object', 'and Leaflet');
    await page.waitFor(`/Could not reach the server/.test(document.body.textContent)`, { what: "the can't-reach-the-server note" });
    const kept = await page.eval(`caches.keys().then(ks => Promise.all(ks.map(k => caches.open(k).then(c => c.keys()))))
      .then(all => all.flat().map(r => r.url))`);
    assert.ok(!kept.some(u => u.includes('api.php')), 'nothing from api.php is kept');
    assert.ok(kept.some(u => /app\.js\?v=/.test(u)));
  } finally {
    await page.setOffline(false);
  }
});

test('naming an unnamed path: its pieces become one street, kept after a reload, renamed and taken off together', { skip }, async () => {
  // A small square area off Stanley Park with two unnamed paths and a named road.
  const box = [[49.30, -123.15], [49.30, -123.14], [49.31, -123.14], [49.31, -123.15], [49.30, -123.15]];
  const street = (id, name, cat, lat) => ({ id, name, cat, hood: -1, len: 500, runs: [[[lat, -123.148], [lat, -123.142]]] });
  const data = { boundary: [box], hoods: [], streets: [street(101, '', 'path', 49.302), street(102, '', 'path', 49.304), street(103, 'Test Road', 'road', 49.306)] };
  const id = await page.eval(`Store.saveArea({ osmId: 999001, name: 'Test Square', data: ${JSON.stringify(data)} }).then(a => a.id)`);
  await page.reload();
  await page.waitFor(`areas.some(a => a.id === ${id})`, { what: 'the area to load' });
  await page.eval(`document.querySelector('#mode [data-mode=streets]').click(); setActiveArea('${id}')`);
  await page.waitFor(`coverage && activeArea.area.id === ${id}`, { what: 'the coverage' });
  const groups = () => page.eval(`coverage.summary.groups.map(g => [g.name, g.ways.length]).sort()`);
  assert.deepEqual(await groups(), [['', 1], ['', 1], ['Test Road', 1]]);

  // Names a path from its popup: w is its index in the area, button the one to press.
  let offered = [];  // the names the dialog offered
  const name = async (w, button, text) => {
    await page.eval(`streetPopup(${w}, L.latLng(49.30, -123.145))`);
    await page.eval(`[...document.querySelectorAll('.street-popup button')].find(b => b.textContent === ${JSON.stringify(button)}).click()`);
    if (text === undefined) return;
    await page.waitFor(`document.getElementById('name-dialog').open`, { what: 'the name dialog' });
    offered = await page.eval(`[...document.querySelectorAll('#name-dialog-list option')].map(o => o.value)`);
    await page.eval(`document.getElementById('name-dialog-input').value = ${JSON.stringify(text)};
      document.getElementById('name-dialog-ok').click()`);
  };
  await name(0, 'Name it', 'Fern Trail');
  await page.waitFor(`coverage.summary.groups.some(g => g.name === 'Fern Trail')`, { what: 'the first piece named' });
  await name(1, 'Name it', 'Fern Trail');
  assert.deepEqual(offered, ['Fern Trail'], 'offered for the next piece');
  await page.waitFor(`coverage.summary.groups.some(g => g.name === 'Fern Trail' && g.ways.length === 2)`, { what: 'one street of two pieces' });
  assert.equal(await page.eval(`[...document.querySelectorAll('.street-popup button')].length`), 0, 'the popup closes');

  await page.reload();
  await page.waitFor(`areas.some(a => a.id === ${id})`, { what: 'the area to load again' });
  await page.eval(`document.querySelector('#mode [data-mode=streets]').click(); setActiveArea('${id}')`);
  await page.waitFor(`coverage && activeArea.area.id === ${id}`, { what: 'the coverage again' });
  assert.deepEqual(await groups(), [['Fern Trail', 2], ['Test Road', 1]], 'kept on the server');
  assert.equal(await page.eval(`(streetPopup(2, L.latLng(49.30, -123.145)),
    [...document.querySelectorAll('.street-popup button')].some(b => /Name it|Rename/.test(b.textContent)))`), false,
    "OSM's own names can't be changed");

  await name(1, 'Rename', 'Moss Path');
  await page.waitFor(`coverage.summary.groups.some(g => g.name === 'Moss Path' && g.ways.length === 2)`, { what: 'both pieces renamed' });
  await name(0, 'Remove the name');
  await page.waitFor(`coverage.summary.groups.filter(g => g.name === '').length === 2`, { what: 'both names off' });
  assert.deepEqual(await page.eval(`Store.wayNames()`), {});

  await page.eval(`Store.deleteArea(${id})`);
  await page.reload();
  await page.waitFor(`!areas.length`, { what: 'the area to go' });
  await page.eval(`document.querySelector('#mode [data-mode=tracks]').click()`);
});

test('a virtual race: made from a route, then entered on its own page', { skip }, async () => {
  // A 1.4 km loop round a block, as a saved route.
  const loop = [[49.28, -123.12], [49.28, -123.1145], [49.2827, -123.1145], [49.2827, -123.12], [49.28, -123.12]];
  const legs = loop.slice(1).map((p, i) => [loop[i], p]);
  await page.eval(`Store.saveRoute({ name: 'Block loop', distance: 1400, data: { waypoints: ${JSON.stringify(loop)},
    legs: ${JSON.stringify(legs)}, straight: [false, false, false, false] } }).then(r => raceDialog({ route: r }))`);
  await page.waitFor(`document.getElementById('race-dialog').open`, { what: 'the race dialog' });
  assert.equal(await page.eval(`document.getElementById('race-dialog-name').value`), 'Block loop', "named for the route");
  page.answers.push(true);  // the prompt with the link
  await page.eval(`document.getElementById('race-dialog-name').value = 'Lunch loop'; document.getElementById('race-dialog-ok').click()`);
  await page.waitFor(`!document.getElementById('race-list').hidden`, { what: 'the race under Account' });
  assert.match(await page.eval(`document.getElementById('race-list').textContent`), /Lunch loop.*open.*0 times/);
  assert.match(page.dialogs.at(-1), /"Lunch loop" is ready/);
  const code = await page.eval(`Store.races().then(rs => rs[0].code)`);

  await page.goto(`${URL_BASE}race.html?code=${code}`);
  await page.waitFor(`document.getElementById('race-name').textContent === 'Lunch loop'`, { what: 'the race page' });
  assert.equal(await page.eval(`!document.getElementById('race-map').hidden && !!document.querySelector('#race-map .leaflet-interactive')`), true, 'the course on a map');
  assert.match(await page.eval(`document.getElementById('race-empty').textContent`), /No times yet/);
  // A run of it, a little while ago, at 2 s a point.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'feets-race-')), 'Lunch run.gpx');
  const points = [];
  for (let i = 1; i < loop.length; i++) {
    for (let k = i === 1 ? 0 : 1; k <= 40; k++) points.push(loop[i - 1].map((v, j) => v + (loop[i][j] - v) * k / 40));
  }
  const from = Date.now() - 3600000;
  fs.writeFileSync(file, '<gpx><trk><trkseg>' + points.map(([la, lo], i) =>
    `<trkpt lat="${la.toFixed(7)}" lon="${lo.toFixed(7)}"><time>${new Date(from + i * 2000).toISOString()}</time></trkpt>`).join('') + '</trkseg></trk></gpx>');
  await page.setFiles('#race-file', [file]);
  await page.eval(`document.getElementById('race-runner').value = 'Sam'; document.getElementById('race-form').requestSubmit()`);
  const result = await page.waitFor(`(t => /^Your time/.test(t) && t)(document.getElementById('race-result').textContent)`, { what: 'a time' });
  assert.match(result, /^Your time: \d+:\d\d \(.+\/km\)\. That's 1st of 1\.$/);
  const rows = await page.eval(`[...document.querySelectorAll('#race-board tbody tr')].map(tr => [...tr.cells].map(td => td.textContent))`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1], 'Sam (you)');
  assert.equal(rows[0][5], 'Remove', 'the host, logged in, can take times off');
  await snap('race');
  await page.goto(URL_BASE);
  await page.waitFor(`document.getElementById('auth').hidden`, { what: 'the app again' });
});

test('finding areas: a place on the edge of an area you have still counts, from its points outside', { skip }, async () => {
  // An area covering the south half of one ~1 km square; two runs start in it and go north out of it.
  // In Edmonton, away from the other tests' tracks.
  const box = [[53.500, -113.500], [53.500, -113.490], [53.505, -113.490], [53.505, -113.500], [53.500, -113.500]];
  const id = await page.eval(`Store.saveArea({ osmId: 999002, name: 'South Half', data: { boundary: [${JSON.stringify(box)}], hoods: [],
    streets: [{ id: 501, name: 'Test Lane', cat: 'road', hood: -1, len: 100, runs: [[[53.501, -113.499], [53.501, -113.491]]] }] } }).then(a => a.id)`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feets-scan-'));
  const files = [1, 2].map(n => {
    const file = path.join(dir, `Edge run ${n}.gpx`);
    fs.writeFileSync(file, gpxText({ name: `Edge run ${n}`, start: [53.502, -113.495], n: 30, step: 20, at: Date.UTC(2026, 8, n) }));
    return file;
  });
  await page.reload();
  await page.waitFor(`areas.some(a => a.id === ${id})`, { what: 'the area' });
  await page.setFiles('#file-input', files);
  await page.waitFor(`[...loaded.values()].filter(e => /^Edge run/.test(e.track.name)).length === 2`, { what: 'the two runs' });
  const place = await page.eval(`unmappedPlaces(new Set()).find(p => p.key === '5350,-11350')`);
  assert.ok(place, 'the square counts: both runs go outside the area in it, though each starts inside');
  assert.equal(place.runs, 2);
  assert.ok(place.lat > 53.505, `looked up from a point outside the area: ${place.lat}`);
  // Tidy up for the tests after.
  await page.eval(`fetch('api.php').then(r => r.json()).then(ts => Promise.all(ts.filter(t => /^Edge run/.test(t.name))
    .map(t => fetch('api.php?action=delete&id=' + t.id, { method: 'POST', body: '{}' })))).then(() => Store.deleteArea(${id}))`);
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#track-list li').length === 3 && !areas.length`, { what: 'back to three tracks' });
});

test('road fill: streets coloured by when they were finished, the newest listed, and the date in the popup', { skip }, async () => {
  // Two streets going north, in Edmonton away from the other tests; a run along each, a year apart.
  const street = (id, name, lon) => ({ id, name, cat: 'road', hood: 0, len: 500, runs: [[[53.601, lon], [53.6055, lon]]] });
  const box = [[53.6, -113.5], [53.6, -113.48], [53.61, -113.48], [53.61, -113.5], [53.6, -113.5]];
  const id = await page.eval(`Store.saveArea({ osmId: 999003, name: 'Finish Test', data: { boundary: [${JSON.stringify(box)}],
    hoods: [{ name: 'Finish Hood', lines: [] }], streets: [${JSON.stringify(street(601, 'New Avenue', -113.495))}, ${JSON.stringify(street(602, 'Old Avenue', -113.49))}] } }).then(a => a.id)`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feets-finish-'));
  const recent = Date.now() - 86400000, old = Date.UTC(new Date().getFullYear() - 1, 5, 1);
  const files = [['Finish new', -113.495, recent], ['Finish old', -113.49, old]].map(([name, lon, at]) => {
    const file = path.join(dir, `${name}.gpx`);
    fs.writeFileSync(file, gpxText({ name, start: [53.601, lon], n: 30, step: 20, at }));
    return file;
  });
  await page.reload();
  await page.waitFor(`areas.some(a => a.id === ${id})`, { what: 'the area' });
  await page.setFiles('#file-input', files);
  await page.waitFor(`[...loaded.values()].filter(e => /^Finish /.test(e.track.name)).length === 2`, { what: 'the two runs' });
  await page.eval(`setMode('streets'); setActiveArea(${id});
    { const select = document.getElementById('street-colour'); select.value = 'when'; select.onchange(); }
    document.getElementById('finished').open = true; renderFinished();`);
  await page.waitFor(`document.querySelectorAll('#finished-list li').length === 2`, { what: 'both streets in Finished lately' });
  const items = await page.eval(`[...document.querySelectorAll('#finished-list li')].map(li => li.textContent)`);
  assert.match(items[0], /^New Avenue.*Finish new/, 'newest first, with the run that finished it');
  assert.match(items[1], /^Old Avenue.*Finish old/);
  assert.match(await page.eval(`document.querySelector('#finished .count').textContent`), /1 this month/);
  assert.match(await page.eval(`document.querySelector('#coverage .legend').textContent`), /this month.*earlier this year.*before that.*not finished/);
  const popup = await page.eval(`(() => { streetPopup(0, L.latLng(53.603, -113.495)); return document.querySelector('.street-popup').textContent; })()`);
  assert.match(popup, /Finished .* by Finish new/);
  await snap('road-fill-when');
  // Back to how much is done, and tidy up for the tests after.
  await page.eval(`map.closePopup(); { const select = document.getElementById('street-colour'); select.value = 'done'; select.onchange(); } setMode('tracks')`);
  await page.eval(`fetch('api.php').then(r => r.json()).then(ts => Promise.all(ts.filter(t => /^Finish /.test(t.name))
    .map(t => fetch('api.php?action=delete&id=' + t.id, { method: 'POST', body: '{}' })))).then(() => Store.deleteArea(${id}))`);
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#track-list li').length === 3 && !areas.length`, { what: 'back to three tracks' });
});

test('starting points: placed on the map, with a card of what is there, also on a view link', { skip }, async () => {
  await page.eval(`document.querySelector('#mode [data-mode=plan]').click()`);
  await page.eval(`document.getElementById('start-add').click()`);
  assert.match(await page.eval(`planStatus.textContent`), /Click the map where you park/);
  // Where the race test's Block loop starts, so it's a route from here.
  await page.eval(`void map.fire('click', { latlng: L.latLng(49.2801, -123.1201) })`);
  await page.waitFor(`document.getElementById('start-edit').open`, { what: 'the form for a new starting point' });
  await page.eval(`
    document.getElementById('start-edit-name').value = 'Block lot';
    document.getElementById('start-edit-parking').value = 'free';
    document.getElementById('start-edit-lighting').value = 'dark';
    document.getElementById('start-edit-notes').value = 'Gate shuts at 11';
    document.querySelectorAll('#start-edit-stars button')[3].click();`);
  await snap('start-edit');
  await page.eval(`document.querySelector('#start-edit .dialog-ok').click()`);
  await page.waitFor(`document.getElementById('start-dialog').open`, { what: 'its card' });
  const card = await page.eval(`({
    name: document.getElementById('start-dialog-name').textContent,
    rating: document.getElementById('start-dialog-rating').textContent,
    info: [...document.querySelectorAll('#start-dialog-info li')].map(li => li.textContent + (li.classList.contains('lacks') ? ' (lacks)' : '')),
    notes: document.getElementById('start-dialog-notes').textContent,
    routes: document.querySelector('#start-dialog-routes ul').textContent,
    plan: !document.getElementById('start-dialog-plan').hidden,
    owner: !document.getElementById('start-dialog-owner').hidden })`);
  assert.deepEqual(card, { name: 'Block lot', rating: '★★★★☆', info: ['🅿️Free parking', '💡Not lit (lacks)'], notes: 'Gate shuts at 11',
    routes: card.routes, plan: true, owner: true });
  assert.match(card.routes, /Block loop/, 'the saved route that starts here');
  assert.equal(await page.eval(`document.querySelectorAll('.start-spot').length`), 1, 'a pin on the map');
  await snap('start-card');
  await page.eval(`document.getElementById('start-dialog-close').click()`);
  assert.match(await page.eval(`document.getElementById('start-list').textContent`), /Block lot.*🅿️.*★★★★☆/);

  // A landmark part way along one side of the Block loop: it passes by.
  await page.eval(`document.getElementById('landmark-add').click()`);
  await page.eval(`void map.fire('click', { latlng: L.latLng(49.2803, -123.1172) })`);
  await page.waitFor(`document.getElementById('start-edit').open`, { what: 'the form for a new landmark' });
  assert.deepEqual(await page.eval(`[document.getElementById('start-edit-amenities').hidden, document.getElementById('start-edit-type-row').hidden]`),
    [true, false], 'what it is, not parking and washrooms');
  await page.eval(`
    document.getElementById('start-edit-name').value = 'Corner arch';
    document.getElementById('start-edit-type').value = 'monument';
    document.querySelector('#start-edit .dialog-ok').click();`);
  await page.waitFor(`document.getElementById('start-dialog').open`, { what: "the landmark's card" });
  assert.deepEqual(await page.eval(`({
    info: document.getElementById('start-dialog-info').textContent,
    heading: document.querySelector('#start-dialog-routes h3').textContent,
    routes: document.querySelector('#start-dialog-routes ul').textContent,
    button: document.getElementById('start-dialog-plan').textContent })`),
    { info: '🏛️Monument', heading: 'Routes that pass by', routes: 'Block loop 1.4 km', button: 'Add to route' });
  assert.equal(await page.eval(`document.querySelector('.landmark-spot').textContent`), '🏛️');
  await snap('landmark-card');
  await page.eval(`document.getElementById('start-dialog-close').click()`);
  assert.match(await page.eval(`document.getElementById('landmark-list').textContent`), /Corner arch.*🏛️/);

  // A view link sees it, and its card, but can't start a route or change it.
  const code = await page.eval(`Store.createViewLink('Starts').then(l => l.code)`);
  await page.goto(`${URL_BASE}?view=${code}`);
  await page.waitFor(`document.querySelectorAll('.start-spot').length === 1`, { what: 'the pin on the view link' });
  await page.eval(`document.querySelector('.start-spot').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await page.waitFor(`document.getElementById('start-dialog').open`, { what: 'the card on the view link' });
  assert.deepEqual(await page.eval(`[document.getElementById('start-dialog-plan').hidden, document.getElementById('start-dialog-owner').hidden]`), [true, true]);
  await page.goto(URL_BASE);
  await page.waitFor(`document.getElementById('auth').hidden && currentUser && !currentUser.viewLink`, { what: 'the app again' });
  await page.eval(`Store.starts().then(ss => Promise.all(ss.map(s => Store.deleteStart(s.id))))`);
  await page.eval(`document.querySelector('#mode [data-mode=tracks]').click()`);
});

test('notes: dated entries on an activity and a map note, all in the Notebook', { skip }, async () => {
  await page.eval(`document.querySelector('#mode [data-mode=tracks]').click()`);
  const track = await page.eval(`[...loaded.values()].find(e => e.track.name === 'trail-run').track.id`);
  // From the activity's popup.
  await page.eval(`trackPopup(loaded.get(${track}).track, L.latLng(49.28, -123.12))`);
  assert.equal(await page.eval(`document.querySelector('.track-popup [data-note-target]').textContent`), 'Add a note');
  await page.eval(`document.querySelector('.track-popup [data-note-target]').click()`);
  await page.waitFor(`document.getElementById('notes-dialog').open`, { what: 'the notes dialog' });
  const add = (text, on, shared = false) => page.eval(`
    document.getElementById('notes-text').value = ${JSON.stringify(text)};
    document.getElementById('notes-on').value = ${JSON.stringify(on)};
    document.getElementById('notes-shared').checked = ${shared};
    document.getElementById('notes-form').requestSubmit();`);
  await add('Muddy by the creek', '2026-04-02');
  await page.waitFor(`notes.length === 1`, { what: 'the note saved' });
  await add('Dry again', '2026-06-10', true);
  await page.waitFor(`document.querySelectorAll('#notes-list li').length === 2`, { what: 'two entries' });
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#notes-list li p')].map(p => p.textContent)`),
    ['Dry again', 'Muddy by the creek'], 'newest first');
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#notes-list .note-shared')].map(s => !s.hidden)`), [true, false]);
  // Editing one.
  await page.eval(`document.querySelector('#notes-list li:last-child .actions button').click()`);
  assert.equal(await page.eval(`document.getElementById('notes-save').textContent`), 'Save changes');
  await add('Muddy by the creek, ankle deep', '2026-04-02');
  await page.waitFor(`notes.some(n => n.text === 'Muddy by the creek, ankle deep')`, { what: 'the edit saved' });
  await snap('notes-dialog');
  await page.eval(`document.getElementById('notes-close').click()`);
  assert.match(await page.eval(`[...document.querySelectorAll('#track-list li')].find(li => li.textContent.includes('trail-run')).textContent`), /📝 2/);

  // A map note, from the Notebook.
  await page.eval(`document.getElementById('notebook').open = true; document.getElementById('notebook-add').click()`);
  await page.eval(`void map.fire('click', { latlng: L.latLng(49.285, -123.125) })`);
  await page.waitFor(`document.getElementById('notes-dialog').open && !document.getElementById('notes-name-row').hidden`, { what: 'a new map note' });
  await page.eval(`document.getElementById('notes-name').value = 'Big puddle'`);
  await add('Floods every spring', '2026-03-15');
  await page.waitFor(`document.querySelectorAll('.note-pin').length === 1`, { what: "the map note's pin" });
  assert.equal(await page.eval(`document.getElementById('notes-title').textContent`), 'Big puddle');
  await page.eval(`document.getElementById('notes-close').click()`);

  const listed = () => page.eval(`[...document.querySelectorAll('#notebook-list li .name')].map(b => b.textContent)`);
  assert.deepEqual(await listed(), ['trail-run', 'trail-run', 'Big puddle'], 'every note, newest first');
  await page.eval(`notebookSearch.value = 'spring'; notebookSearch.oninput()`);
  assert.deepEqual(await listed(), ['Big puddle']);
  await page.eval(`notebookSearch.value = ''; notebookKind.value = 'track'; notebookKind.onchange()`);
  assert.deepEqual(await listed(), ['trail-run', 'trail-run']);
  await page.eval(`document.querySelector('#notebook-list .name').click()`);
  await page.waitFor(`document.getElementById('notes-dialog').open && document.getElementById('notes-title').textContent === 'trail-run'`,
    { what: 'its notes, from the notebook' });
  await page.eval(`document.getElementById('notes-close').click(); notebookKind.value = ''; notebookKind.onchange()`);
  await page.eval(`notebookPins.click()`);
  assert.equal(await page.eval(`document.querySelectorAll('.note-pin').length`), 0, 'map notes can be hidden');
  await page.eval(`notebookPins.click()`);
  await snap('notebook');
  // Tidy up.
  await page.eval(`Promise.all(notes.map(n => Store.deleteNote(n.id))).then(loadNotes)`);
});

test('year in review: the year\'s numbers, months, records and a picture; the card in December', { skip }, async () => {
  await page.eval(`document.getElementById('stats-box').open = true; document.getElementById('review-open').click()`);
  await page.waitFor(`document.getElementById('review-dialog').open && document.querySelectorAll('.review-tile').length >= 3`, { what: 'the review' });
  const year = Number(await page.eval(`document.getElementById('review-year').value`));
  const want = await page.eval(`[...loaded.values()].filter(e => trackYear(e.track) === ${year}).length`);
  const tiles = await page.eval(`[...document.querySelectorAll('.review-tiles')[0].children].map(el => el.textContent)`);
  assert.ok(tiles.some(text => text.startsWith(String(want)) && /activit/.test(text)), `${want} activities in ${tiles.join(' | ')}`);
  assert.equal(await page.eval(`document.querySelectorAll('.review-bar').length`), 12, 'a bar for each month');
  assert.equal(await page.eval(`document.querySelectorAll('.review-bar.best').length`), 1, 'the best month labelled');
  // Around the year: a bar per activity in the rings' years, and pointing at one names it.
  const ring = await page.eval(`(() => {
    const years = [...document.querySelectorAll('.ring-year')].map(el => Number(el.textContent));
    const expected = [...loaded.values()].filter(e => e.track.distance > 0 && years.includes(trackYear(e.track))).length;
    const bar = document.querySelector('.ring-bar');
    const r = bar.getBoundingClientRect();
    bar.ownerSVGElement.dispatchEvent(new PointerEvent('pointermove', { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
    return { years, bars: document.querySelectorAll('.ring-bar').length, expected,
      readout: document.querySelector('.review-ring .review-readout').textContent };
  })()`);
  assert.equal(ring.years.at(-1), year, 'the year shown is the outer ring');
  assert.ok(ring.bars > 0 && ring.bars === ring.expected, `a bar per activity (${ring.bars} of ${ring.expected})`);
  assert.match(ring.readout, /\d/, `pointing at a bar names its activity: ${ring.readout}`);
  // And the keys: focusing picks the year's latest, left goes back a day with an activity.
  const keys = await page.eval(`(() => {
    const svg = document.querySelector('.review-ring svg');
    const readout = document.querySelector('.review-ring .review-readout');
    svg.blur();
    svg.focus();
    const first = readout.textContent;
    svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    const back = readout.textContent;
    svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    const end = readout.textContent;
    svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const past = readout.textContent;
    const latest = [...loaded.values()].map(e => e.track).filter(x => x.distance > 0).sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
    return { first, back, end, past, latest: latest.name, live: readout.getAttribute('aria-live'), tab: svg.tabIndex };
  })()`);
  assert.equal(keys.tab, 0, 'the ring takes focus');
  assert.notEqual(keys.first, keys.back, `left steps back: ${keys.first} / ${keys.back}`);
  assert.ok(keys.end.includes(keys.latest), `End: the latest (${keys.end})`);
  assert.equal(keys.past, keys.end, 'and no further');
  assert.equal(keys.live, 'polite', 'read out as it changes');
  // Routes you came back to: a constellation per route done three times that year, or a note.
  await page.waitFor(`!document.querySelector('.review-wait')`, { what: 'the routes, matched' });
  const routes = await page.eval(`(() => {
    const { routes } = freshRoutes();
    const repeated = routes.filter(r => r.tracks.filter(x => trackYear(x) === ${year}).length >= 3).length;
    return { repeated, panels: document.querySelectorAll('.review-route').length,
      note: Boolean(document.querySelector('.review-routes > .review-note')) };
  })()`);
  assert.equal(routes.panels, Math.min(6, routes.repeated), 'a panel per repeated route');
  if (!routes.repeated) assert.ok(routes.note, 'a note when nothing was repeated');
  await page.waitFor(`!document.querySelector('.review-wait')`, { what: 'the new streets and the game, worked out' });
  // Fingerprints: each month's longest outing, 28 bars each.
  const prints = await page.eval(`(() => ({
    months: fingerprintTracks(${year}).length,
    cells: document.querySelectorAll('.review-print').length,
    bars: [...document.querySelectorAll('.review-print svg')].map(s => s.querySelectorAll('.print-bar').length),
  }))()`);
  assert.ok(prints.months > 0 && prints.cells === prints.months, `a fingerprint a month (${prints.cells} of ${prints.months})`);
  assert.ok(prints.bars.every(n => n === 28), `28 bars each: ${prints.bars}`);
  await snap('review');
  // The picture: a portrait PNG with something drawn in it.
  const size = await page.eval(`reviewPicture('map').then(c => [c.width, c.height, c.toDataURL('image/png').length])`);
  assert.deepEqual(size.slice(0, 2), [1080, 1350]);
  assert.ok(size[2] > 20000, `an image with lines and numbers (${size[2]} bytes)`);
  // The other pictures: the ring alone, and the fingerprints, each its own image.
  const kinds = await page.eval(`Promise.all(['map', 'ring', 'prints'].map(k => reviewPicture(k).then(c => c.toDataURL('image/png'))))`);
  assert.equal(new Set(kinds).size, 3, 'three different pictures');
  assert.deepEqual(await page.eval(`[...document.getElementById('review-picture').options].map(o => o.value)`), ['map', 'ring', 'prints']);
  if (process.env.FEETS_SCREENSHOTS) {
    for (const [i, k] of ['ring', 'prints'].entries()) {
      fs.writeFileSync(path.join(process.env.FEETS_SCREENSHOTS, `review-picture-${k}.png`), Buffer.from(kinds[i + 1].split(',')[1], 'base64'));
    }
  }
  // Which outings get fingerprints: each choice redraws them, and is remembered.
  for (const pick of ['longest', 'fastest', 'hilliest', 'monthly']) {
    await page.eval(`(() => { const s = document.querySelector('.review-pick'); s.value = '${pick}'; s.onchange(); })()`);
    await page.waitFor(`!document.querySelector('.review-section .review-wait')`, { what: `the ${pick} fingerprints` });
    const drawn = await page.eval(`({ cells: document.querySelectorAll('.review-print').length,
      expected: fingerprintTracks(${year}, '${pick}').filter(x => shapeCache.get(x.id)).length,
      saved: localStorage.getItem('feets-prints') })`);
    assert.equal(drawn.cells, drawn.expected, `${pick}: a fingerprint each`);
    assert.equal(drawn.saved, pick, 'remembered');
  }
  if (process.env.FEETS_SCREENSHOTS) {
    const png = await page.eval(`reviewPicture('map').then(c => c.toDataURL('image/png'))`);
    fs.writeFileSync(path.join(process.env.FEETS_SCREENSHOTS, 'review-picture.png'), Buffer.from(png.split(',')[1], 'base64'));
    await page.eval(`document.querySelector('.review-ring').scrollIntoView()`);
    await snap('review-ring');
    await page.eval(`document.querySelector('.review-routes').scrollIntoView()`);
    await snap('review-routes');
    await page.eval(`document.querySelector('.review-prints').scrollIntoView()`);
    await snap('review-prints');
    await page.eval(`document.getElementById('review-content').scrollTop = 99999`);
    await snap('review-end');
  }
  // All years: every activity, the years as bars, no game, and its own picture.
  await page.eval(`(() => { const s = document.getElementById('review-year'); s.value = 'all'; s.onchange(); })()`);
  await page.waitFor(`!document.querySelector('.review-wait')`, { what: 'all years, worked out' });
  const every = await page.eval(`({
    title: document.getElementById('review-title').textContent,
    bars: document.querySelectorAll('.review-bar').length,
    years: reviewYears().length,
    game: [...document.querySelectorAll('.review-section h3')].some(h => h.textContent === 'The game'),
    count: document.querySelectorAll('.review-tile strong')[1].textContent,
    all: [...loaded.values()].filter(e => e.track.time).length,
  })`);
  assert.equal(every.title, 'All your years in feets');
  assert.equal(every.bars, every.years, 'a bar a year');
  assert.equal(every.game, false, 'the game is per year');
  assert.equal(Number(every.count), every.all, 'every dated activity');
  assert.deepEqual(await page.eval(`reviewPicture('map').then(c => [c.width, c.height])`), [1080, 1350]);
  await snap('review-all');
  await page.eval(`document.getElementById('review-close').click()`);
  // The card at the top of the sidebar: in December, until put away.
  await page.eval(`localStorage.removeItem('feets-review-seen'); updateReviewNudge(new Date(${year}, 11, 5))`);
  assert.equal(await page.eval(`document.getElementById('review-nudge').hidden`), false, 'shown in December');
  await page.eval(`updateReviewNudge(new Date(${year}, 6, 5))`);
  assert.equal(await page.eval(`document.getElementById('review-nudge').hidden`), true, 'not in July');
  await page.eval(`updateReviewNudge(new Date(${year}, 11, 5)); document.getElementById('review-nudge-close').click(); updateReviewNudge(new Date(${year}, 11, 5))`);
  assert.equal(await page.eval(`document.getElementById('review-nudge').hidden`), true, 'put away');
});

test('routes: an activity done again says where it stands on its route, and shows them all on the map', { skip }, async () => {
  // A second, faster outing on the same way as a real one, for a while.
  const result = await page.eval(`(() => {
    const real = [...loaded.values()].map(e => e.track).find(x => x.metrics && x.metrics.moving && x.segments.flat().length > 10);
    const again = { ...real, id: -1, name: 'Again', time: new Date(Date.parse(real.time) + 864e5).toISOString(),
      metrics: { ...real.metrics, moving: Math.round(real.metrics.moving * 0.9) } };
    loaded.set(-1, { track: again });
    return matchRoutes().then(() => {
    const s = routeStanding(again);
    trackPopup(again, again.segments[0][0]);
    return { outing: s.outing, total: s.total, rank: s.rank, versus: s.versus,
      popupText: document.querySelector('.track-popup').textContent };
    });
  })()`);
  await snap('route-popup');
  result.shown = await page.eval(`(() => {
    [...document.querySelectorAll('.track-popup button')].find(b => /Show all 2/.test(b.textContent)).click();
    return { panel: document.querySelector('.route-shown')?.textContent, lines: routeShown.layer.getLayers().length };
  })()`);
  await snap('route-shown');
  result.after = await page.eval(`(() => {
    document.querySelector('.route-shown button').click();
    loaded.delete(-1);
    return Boolean(document.querySelector('.route-shown'));
  })()`);
  assert.equal(result.total, 2, 'the two are one route');
  assert.equal(result.outing, 2, 'the second time');
  assert.equal(result.rank, 1, 'and the faster');
  assert.match(result.versus, /faster than usual/);
  assert.match(result.popupText, /Route.*Outing2 of 2.*Pace rank#1 of 2/s);
  assert.ok(result.shown.panel && result.shown.lines >= 2, `both on the map: ${JSON.stringify(result.shown)}`);
  assert.equal(result.after, false, 'Done takes them away');
});

test('routes panel: the ways gone more than once, each with its constellation, and on the map', { skip }, async () => {
  await page.eval(`(() => {
    const real = [...loaded.values()].map(e => e.track).find(x => x.metrics && x.metrics.moving && x.segments.flat().length > 10);
    const again = { ...real, id: -2, name: 'Again', time: new Date(Date.parse(real.time) + 864e5).toISOString() };
    loaded.set(-2, { track: again, layer: buildLayer(again) });
    document.getElementById('repeat-box').open = true;
    render();
  })()`);
  await page.waitFor(`document.querySelector('#repeat-list .repeat')`, { what: 'the route listed' });
  const panel = await page.eval(`({
    rows: document.querySelectorAll('#repeat-list .repeat').length,
    facts: document.querySelector('#repeat-list .repeat small').textContent,
    stars: document.querySelectorAll('#repeat-list .repeat .route-star').length,
    count: document.getElementById('repeat-count').textContent,
  })`);
  assert.equal(panel.rows, 1);
  assert.match(panel.facts, /^2 outings · last /);
  assert.equal(panel.stars, 2, 'a star an outing');
  assert.equal(panel.count, '(1)');
  await page.eval(`document.getElementById('repeat-box').scrollIntoView()`);
  await snap('routes-panel');
  await page.eval(`document.querySelector('#repeat-list .repeat .link-button').click()`);
  assert.ok(await page.eval(`Boolean(document.querySelector('.route-shown'))`), 'Show on map');
  await page.eval(`document.querySelector('.route-shown button').click(); loaded.get(-2).layer.remove(); loaded.delete(-2); render()`);
  await page.waitFor(`!document.querySelector('#repeat-list .repeat')`, { what: 'gone again once it is' });
  await page.eval(`document.getElementById('repeat-box').open = false`);
});

test('year in review: new streets are the ones first run that year, and what it finished', { skip }, async () => {
  // Two streets in one neighbourhood; one run along each, a year apart.
  const result = await page.eval(`(async () => {
    const line = lat => Array.from({ length: 30 }, (_, i) => [lat, -113.499 + i * 0.0003]);
    const street = (id, name, lat) => ({ id, name, cat: 'road', hood: 0, len: 570, runs: [[[lat, -113.499], [lat, -113.4903]]] });
    const area = { id: -1, osmId: -1, name: 'Test', excluded: [], data: { boundary: [[[53.5, -113.5], [53.5, -113.49], [53.51, -113.49], [53.51, -113.5]]],
      hoods: [{ name: 'Test Hood' }], streets: [street(1, 'First Street', 53.501), street(2, 'Second Street', 53.503)] } };
    const run = (id, time, lat) => ({ track: { id, name: 'r' + id, time, distance: 570, sport: 'Run', metrics: null, segments: [line(lat)] } });
    const saved = [areas, new Map(loaded)];
    areas = [area];
    loaded.clear();
    loaded.set(-1, run(-1, '2025-06-01T10:00:00Z', 53.501));
    loaded.set(-2, run(-2, '2026-06-01T10:00:00Z', 53.503));
    try {
      return await reviewExploring(2026, reviewToken);
    } finally {
      areas = saved[0];
      loaded.clear();
      for (const [k, v] of saved[1]) loaded.set(k, v);
    }
  })()`);
  assert.ok(Math.abs(result.metres - 570) < 60, `about the second street's length new: ${result.metres}`);
  assert.equal(result.streets, 1, 'only the second street finished this year');
  assert.deepEqual(result.hoods, ['Test Hood'], 'the neighbourhood finished this year');
});

test('year in review: a year in two countries draws home large, and the trip in its own corner', { skip }, async () => {
  const result = await page.eval(`(() => {
    // A loop of ~1 km around a point: n points on a circle.
    const loop = (lat, lon, id, metres) => ({ id, distance: metres, segments: [Array.from({ length: 60 }, (_, i) => {
      const a = i / 59 * 2 * Math.PI;
      return [lat + Math.sin(a) * 0.004, lon + Math.cos(a) * 0.006];
    })] });
    const tracks = [loop(53.54, -113.49, 1, 12000), loop(53.545, -113.5, 2, 8000), loop(9.93, -84.08, 3, 5000)];  // Edmonton, and San José
    const clusters = yearClusters(tracks);
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 420;
    drawYearLines(canvas, tracks);
    // Where the lines are lit, in the main view (left of the corner panel) and in the panel.
    const { data } = canvas.getContext('2d').getImageData(0, 0, 900, 420);
    let minX = 900, maxX = 0, minY = 420, maxY = 0, panel = 0;
    const size = Math.round(Math.min(420 * 0.34, 900 * 0.24));
    for (let y = 0; y < 420; y++) for (let x = 0; x < 900; x++) {
      if (data[(y * 900 + x) * 4] < 120) continue;
      if (x > 900 - size - 12 && y > 420 - size - 12) { panel++; continue; }
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    return { clusters: clusters.map(c => c.tracks.length), width: maxX - minX, height: maxY - minY, panel, png: canvas.toDataURL('image/png') };
  })()`);
  assert.deepEqual(result.clusters, [2, 1], 'home (two runs) first, then the trip');
  assert.ok(result.height > 250, `home fills the frame, not a dot: ${result.width}×${result.height} px`);
  assert.ok(result.panel > 200, `the trip is drawn in its corner panel (${result.panel} lit px)`);
  if (process.env.FEETS_SCREENSHOTS) fs.writeFileSync(path.join(process.env.FEETS_SCREENSHOTS, 'review-two-places.png'), Buffer.from(result.png.split(',')[1], 'base64'));
});

test('in French: the summary, Stats and track popups are translated', { skip }, async () => {
  await page.eval(`localStorage.setItem('feets-lang', 'fr'); localStorage.setItem('feets-mode', 'tracks')`);
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#track-list li').length > 0`, { what: 'the tracks, in French' });
  assert.match(await page.eval(`document.getElementById('summary').textContent`), /^\d+ traces · \d+ sur la carte · /);
  const labels = await page.eval(`[...document.querySelectorAll('#stats-list dt')].map(dt => dt.textContent)`);
  assert.ok(labels.includes('Activités') && labels.includes('Moyenne') && labels.includes('Plus longue'), labels.join(', '));
  await page.eval(`[...document.querySelectorAll('#track-list li .name')][0].click()`);
  const popup = await page.waitFor(`document.querySelector('.track-popup')?.textContent`, { what: 'a popup, in French' });
  assert.match(popup, /Allure|Vitesse/);
  await page.eval(`localStorage.setItem('feets-lang', 'en')`);
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#track-list li').length > 0`, { what: 'the tracks, in English again' });
});

test('opens in each mode it was last left in', { skip }, async () => {
  // The page's script is split across app.js and app-*.js: opening in a mode
  // runs setMode while they load, so this catches it reaching a file not loaded yet.
  for (const mode of ['heatmap', 'fog', 'streets', 'plan', 'tracks']) {
    await page.eval(`localStorage.setItem('feets-mode', '${mode}')`);
    await page.reload();
    await page.waitFor(`document.querySelectorAll('#track-list li').length > 0`, { what: `the tracks, opened in ${mode} mode` });
    assert.equal(await page.eval(`mapMode`), mode);
  }
});

test('no errors on the page', { skip }, async () => {
  assert.deepEqual(page.errors.map(e => e.exception?.description || e.text), []);
});
