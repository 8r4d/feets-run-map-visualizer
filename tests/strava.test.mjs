// Strava import against a stand-in for Strava: connecting, importing, the
// rate limit, token refresh, renames, the webhook and disconnecting. Run by
// tests/run.sh, which points api.php at this file's server (the 'api_base'
// in the test config) on FEETS_STRAVA_PORT.
//
// Ids are BigInts here and written into the JSON as bare numbers, as Strava
// does, so ids past 2^53 and 2^63 (Strava's 64-bit ids, from June 2027) show
// whether api.php keeps every digit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
import { Client, URL_BASE, admin, member } from './lib.mjs';

const PORT = Number(process.env.FEETS_STRAVA_PORT);
const API = `http://127.0.0.1:${PORT}`;
const SUBSCRIPTION = 4242;

const sql = q => execSync(`${process.env.FEETS_DB} -N -e "${q}"`).toString().trim();

// --- The stand-in ---

const fake = {
  athletes: new Map(),   // id (string) -> { id, firstname, lastname, activities: [] }
  tokens: new Map(),     // access token -> athlete id
  refresh: new Map(),    // refresh token -> athlete id
  revoked: new Set(),    // athlete ids that took feets's access away
  limited: false,        // answer every /api/v3 request with 429
  limitAfter: Infinity,  // ...or after this many more of them
  requests: [],          // [method, path] of each request
  revokes: [],           // refresh tokens sent to /oauth/revoke
  subscription: null,    // { id, callback_url, verify_token }
};
let tokenCount = 0;

// JSON with BigInts as bare numbers.
const json = value => JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? `__big__${v}` : v)).replace(/"__big__(\d+)"/g, '$1');

function athlete(id, firstname = 'Test', lastname = 'Runner') {
  const a = { id: BigInt(id), firstname, lastname, activities: [] };
  fake.athletes.set(String(a.id), a);
  return a;
}

// An activity with a route going north from `start`, `n` points 20 m and 6 s
// apart, with a heart rate unless `hr` is false.
function activity(a, { id, name = 'Morning Run', sport = 'Run', at, manual = false, route = true, idStr = false, start = [49.28, -123.12], n = 30, hr = true }) {
  const act = {
    id: BigInt(id), name, sport_type: sport, type: sport, start_date: new Date(at).toISOString().replace('.000', ''),
    distance: (n - 1) * 20, manual, map: { summary_polyline: route ? 'abc' : '' },
    streams: {
      latlng: { data: Array.from({ length: n }, (_, i) => [+(start[0] + (i * 20) / 111320).toFixed(6), start[1]]) },
      time: { data: Array.from({ length: n }, (_, i) => i * 6) },
      altitude: { data: Array.from({ length: n }, (_, i) => 10 + i) },
      ...(hr ? { heartrate: { data: Array.from({ length: n }, (_, i) => 120 + i) } } : {}),
    },
  };
  if (idStr) act.id_str = String(act.id);
  a.activities.push(act);
  return act;
}

const summary = ({ streams, ...rest }) => rest;

function issue(athleteId) {
  const n = ++tokenCount;
  fake.tokens.set(`access-${n}`, athleteId);
  fake.refresh.set(`refresh-${n}`, athleteId);
  return { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_at: Math.floor(Date.now() / 1000) + 21600 };
}

async function body(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return Object.fromEntries(new URLSearchParams(text));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, API);
  const send = (status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(value === undefined ? '' : json(value));
  };
  fake.requests.push([req.method, url.pathname]);
  const form = req.method === 'POST' ? await body(req) : {};
  const p = url.pathname;

  if (p === '/oauth/token') {
    if (form.client_id !== 'test-client' || form.client_secret !== 'test-secret') return send(401, { message: 'Bad client' });
    if (form.grant_type === 'authorization_code') {
      const a = fake.athletes.get(form.code.replace(/^code-/, ''));
      if (!a) return send(400, { message: 'Bad Request' });
      const { activities, ...profile } = a;
      return send(200, { ...issue(String(a.id)), athlete: { ...profile, id_str: String(a.id) } });
    }
    const id = fake.refresh.get(form.refresh_token);
    if (!id || fake.revoked.has(id)) return send(400, { message: 'Bad Request' });
    return send(200, issue(id));
  }
  if (p === '/oauth/revoke') {
    fake.revokes.push(form.token);
    return send(200, {});
  }
  if (p.startsWith('/api/v3/push_subscriptions')) {
    if (req.method === 'POST') {
      fake.subscription = { id: SUBSCRIPTION, callback_url: form.callback_url, verify_token: form.verify_token };
      return send(201, { id: SUBSCRIPTION });
    }
    if (req.method === 'GET') return send(200, fake.subscription ? [fake.subscription] : []);
    if (req.method === 'DELETE') {
      fake.subscription = null;
      return send(204);
    }
  }
  if (p.startsWith('/api/v3/')) {
    if (fake.limited || fake.limitAfter-- <= 0) return send(429, { message: 'Rate Limit Exceeded' });
    const id = fake.tokens.get((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!id || fake.revoked.has(id)) return send(401, { message: 'Authorization Error' });
    const a = fake.athletes.get(id);
    if (p === '/api/v3/athlete') return send(200, { id: a.id });
    if (p === '/api/v3/athlete/activities') {
      const after = Number(url.searchParams.get('after') || 0) * 1000;
      const beforeTime = Number(url.searchParams.get('before') || 0) * 1000;
      const perPage = Number(url.searchParams.get('per_page') || 30);
      const page = Number(url.searchParams.get('page') || 1);
      // Oldest first with `after`, newest first otherwise, as Strava seems to.
      let list = a.activities.filter(x => Date.parse(x.start_date) > after && (!beforeTime || Date.parse(x.start_date) < beforeTime));
      list.sort((x, y) => Date.parse(x.start_date) - Date.parse(y.start_date));
      if (!url.searchParams.has('after')) list.reverse();
      return send(200, list.slice((page - 1) * perPage, page * perPage).map(summary));
    }
    const m = p.match(/^\/api\/v3\/activities\/(\d+)(\/streams)?$/);
    // Matched by the id's exact digits: a rounded id finds nothing.
    const act = m && a.activities.find(x => String(x.id) === m[1]);
    if (!act) return send(404, { message: 'Record Not Found' });
    if (!m[2]) return send(200, summary(act));
    // Only the streams asked for, as Strava sends.
    const keys = (url.searchParams.get('keys') || '').split(',');
    return send(200, Object.fromEntries(Object.entries(act.streams).filter(([k]) => keys.includes(k))));
  }
  send(404, { message: 'Not found' });
});

before(() => new Promise(resolve => server.listen(PORT, '127.0.0.1', resolve)));
after(() => new Promise(resolve => server.close(resolve)));

// --- feets's side ---

// Connects `client` to Strava as athlete `a`, through Strava's approval screen
// and back. Returns the Location feets sends the browser to at the end.
async function connect(client, a, { scope = 'read,activity:read_all', code = `code-${a.id}`, state } = {}) {
  const start = await fetch(`${URL_BASE}api.php?action=strava_connect`, {
    redirect: 'manual', headers: { Cookie: client.cookie, 'CF-Connecting-IP': client.ip },
  });
  assert.equal(start.status, 302);
  const approval = new URL(start.headers.get('location'));
  assert.equal(approval.origin + approval.pathname, `${API}/oauth/authorize`);
  assert.equal(approval.searchParams.get('client_id'), 'test-client');
  assert.equal(approval.searchParams.get('scope'), 'activity:read_all');
  const stateCookie = start.headers.getSetCookie().find(c => c.startsWith('feets_strava_state=')).split(';')[0];
  const back = new URL(approval.searchParams.get('redirect_uri'));
  back.searchParams.set('state', state ?? approval.searchParams.get('state'));
  back.searchParams.set('code', code);
  back.searchParams.set('scope', scope);
  // The session cookie is SameSite=Strict, so it isn't sent on the way back from Strava.
  const done = await fetch(back, { redirect: 'manual', headers: { Cookie: stateCookie } });
  assert.equal(done.status, 302);
  return new URL(done.headers.get('location'));
}

// Calls strava_sync until it's done (or rate limited): { tracks, last }.
async function syncAll(client) {
  const tracks = [];
  for (let i = 0; i < 20; i++) {
    const r = await client.call('strava_sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    tracks.push(...r.body.tracks);
    if (r.body.done || r.body.rateLimited) return { tracks, last: r.body };
  }
  throw new Error('strava_sync never finished');
}

const day = d => Date.UTC(2026, 10, d, 15);
const listed = async client => (await client.call('')).body;

// Past signed 64-bit (2^63 - 1 = 9223372036854775807) and near the top of unsigned.
const HUGE = '9223372036854775899';
const TOP = '18446744073709551000';

// --- The tests ---

test('strava: set up, not yet connected', async () => {
  const { client } = await member();
  const { body } = await client.call('strava_status');
  assert.deepEqual(body, { configured: true, connected: false, athlete: null, autoImport: false });
});

test('strava: connecting keeps a 64-bit athlete id to the digit', async () => {
  const { client } = await member();
  const a = athlete(TOP, 'Ada', 'Lovelace');
  const back = await connect(client, a);
  assert.equal(back.searchParams.get('strava'), 'connected', back.href);
  const { body } = await client.call('strava_status');
  assert.equal(body.connected, true);
  assert.equal(body.athlete, 'Ada Lovelace');
  assert.equal(sql(`SELECT COUNT(*) FROM strava_accounts WHERE athlete_id = ${TOP}`), '1');
});

test('strava: connecting fails cleanly on a wrong state, a missing permission or a refused code', async () => {
  const { client } = await member();
  const a = athlete('5001');
  const wrongState = await connect(client, a, { state: 'f'.repeat(32) });
  assert.equal(wrongState.searchParams.get('strava'), 'error');
  assert.match(wrongState.searchParams.get('message'), /expired or was started in another browser/);
  const noScope = await connect(client, a, { scope: 'read' });
  assert.equal(noScope.searchParams.get('strava'), 'error');
  assert.match(noScope.searchParams.get('message'), /permission to view your activities/);
  const refused = await connect(client, a, { code: 'code-nobody' });
  assert.equal(refused.searchParams.get('strava'), 'error');
  assert.match(refused.searchParams.get('message'), /Strava refused the connection/);
  assert.equal((await client.call('strava_status')).body.connected, false);
});

test('strava: import brings in activities with routes, once, keeping ids past 2^53 and 2^63 exact', async () => {
  const { client } = await member();
  const a = athlete('5002');
  activity(a, { id: '1001', name: 'Small id', at: day(1) });
  activity(a, { id: '9007199254740993', name: 'Past 2^53', at: day(2), sport: 'Walk', hr: false });  // 2^53 + 1: a JS number would round it
  activity(a, { id: HUGE, name: 'Past 2^63', at: day(3) });
  activity(a, { id: TOP, name: 'Near the top', at: day(4), idStr: true });
  activity(a, { id: '1002', name: 'Typed in', at: day(5), manual: true });
  activity(a, { id: '1003', name: 'Treadmill', at: day(6), route: false });
  await connect(client, a);

  const { tracks, last } = await syncAll(client);
  assert.equal(last.done, true);
  assert.deepEqual(tracks.map(t => t.name), ['Small id', 'Past 2^53', 'Past 2^63', 'Near the top'], 'no manual or treadmill activities');
  const byName = Object.fromEntries((await listed(client)).map(t => [t.name, t]));
  assert.equal(byName['Past 2^63'].fileName, `strava-${HUGE}.gpx`);
  assert.equal(byName['Near the top'].fileName, `strava-${TOP}.gpx`);
  assert.equal(byName['Past 2^53'].fileName, 'strava-9007199254740993.gpx');
  assert.equal(byName['Past 2^53'].sport, 'Walk');
  assert.equal(sql(`SELECT GROUP_CONCAT(strava_id ORDER BY strava_id) FROM tracks WHERE strava_id IN (1001, 9007199254740993, ${HUGE}, ${TOP})`),
    `1001,9007199254740993,${HUGE},${TOP}`);
  // Heart rates, where Strava has them, kept in the GPX as Garmin's extension.
  const hrs = id => Number(sql(`SELECT (LENGTH(gpx) - LENGTH(REPLACE(gpx, '<gpxtpx:hr>', ''))) / LENGTH('<gpxtpx:hr>') FROM tracks WHERE strava_id = ${id}`));
  assert.equal(hrs(1001), 30, 'a heart rate on every point');
  assert.equal(hrs('9007199254740993'), 0, 'none without');

  // Again: nothing new.
  const again = await syncAll(client);
  assert.deepEqual(again.tracks, []);
  assert.equal((await listed(client)).length, 4);
  // A new one on Strava comes in next time.
  activity(a, { id: '1004', name: 'Next day', at: day(7) });
  assert.deepEqual((await syncAll(client)).tracks.map(t => t.name), ['Next day']);
});

test("strava: Strava's rate limit stops an import, and the next one carries on without doubles", async () => {
  const { client } = await member();
  const a = athlete('5003');
  for (let i = 1; i <= 4; i++) activity(a, { id: `${2000 + i}`, name: `Run ${i}`, at: day(i) });
  await connect(client, a);

  fake.limitAfter = 3;  // the list, then two activities' streams
  const first = await syncAll(client);
  fake.limitAfter = Infinity;
  assert.equal(first.last.rateLimited, true);
  assert.equal(first.last.done, false);
  assert.deepEqual(first.tracks.map(t => t.name), ['Run 1', 'Run 2']);

  const rest = await syncAll(client);
  assert.equal(rest.last.done, true);
  assert.deepEqual(rest.tracks.map(t => t.name), ['Run 3', 'Run 4']);
  assert.equal((await listed(client)).length, 4);
});

test('strava: Refresh names picks up renames and new types', async () => {
  const { client } = await member();
  const a = athlete('5004');
  activity(a, { id: '3001', name: 'Morning Run', at: day(1) });
  activity(a, { id: HUGE, name: 'Evening Run', at: day(2) });
  await connect(client, a);
  await syncAll(client);

  a.activities[1].name = 'Sunset Hike';
  a.activities[1].sport_type = 'Hike';
  const { body } = await client.call('strava_refresh', {});
  assert.equal(body.checked, 2);
  assert.deepEqual(body.changed.map(c => [c.name, c.sport]), [['Sunset Hike', 'Hike']]);
  assert.deepEqual((await listed(client)).map(t => t.name).sort(), ['Morning Run', 'Sunset Hike']);
});

test('strava: an expired token is refreshed, and a revoked one disconnects', async () => {
  const { client } = await member();
  const a = athlete('5005');
  await connect(client, a);
  sql(`UPDATE strava_accounts SET expires_at = 0 WHERE athlete_id = 5005`);
  const before = sql(`SELECT access_token FROM strava_accounts WHERE athlete_id = 5005`);
  assert.equal((await client.call('strava_sync', {})).status, 200);
  const after = sql(`SELECT access_token FROM strava_accounts WHERE athlete_id = 5005`);
  assert.notEqual(after, before, 'a new access token');

  fake.revoked.add('5005');
  const r = await client.call('strava_sync', {});
  assert.equal(r.status, 400);
  assert.match(r.body.error, /revoked/);
  assert.equal((await client.call('strava_status')).body.connected, false);
});

test('strava: Disconnect revokes the token and keeps the imported tracks', async () => {
  const { client } = await member();
  const a = athlete('5006');
  activity(a, { id: '4001', at: day(1) });
  await connect(client, a);
  await syncAll(client);
  const refreshToken = sql(`SELECT refresh_token FROM strava_accounts WHERE athlete_id = 5006`);
  assert.equal((await client.call('strava_disconnect', {})).status, 200);
  assert.ok(fake.revokes.includes(refreshToken));
  assert.equal((await client.call('strava_status')).body.connected, false);
  assert.equal((await listed(client)).length, 1);
});

test('strava: only the admin turns automatic import on', async () => {
  const { client } = await member();
  assert.equal((await client.call('strava_auto_on', { siteUrl: URL_BASE })).status, 403);
});

test('strava webhook: verified, then creates, renames and deletes arrive, with ids as bare 64-bit numbers', async () => {
  const a = await admin();
  assert.equal((await a.call('strava_auto_on', { siteUrl: URL_BASE })).status, 200);
  assert.equal(fake.subscription.callback_url, `${URL_BASE}strava-webhook.php`);
  assert.equal((await a.call('strava_status')).body.autoImport, true);

  // Strava checks the callback with the verify token feets gave it.
  const check = token => fetch(`${URL_BASE}strava-webhook.php?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=xyz`);
  const ok = await check(fake.subscription.verify_token);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { 'hub.challenge': 'xyz' });
  assert.equal((await check('wrong')).status, 403);

  const { client } = await member();
  const runner = athlete(HUGE);
  activity(runner, { id: '6001', name: 'Imported first', at: day(20) });
  await connect(client, runner);
  await syncAll(client);

  // Written by hand, as Strava sends them: bare numbers, no id_str.
  const event = (objectId, aspect, { owner = HUGE, subscription = SUBSCRIPTION } = {}) => fetch(`${URL_BASE}strava-webhook.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: `{"aspect_type":"${aspect}","event_time":1765000000,"object_id":${objectId},"object_type":"activity","owner_id":${owner},"subscription_id":${subscription},"updates":{}}`,
  });
  const waiting = () => sql(`SELECT COUNT(*) FROM strava_events WHERE owner_id = ${HUGE}`);

  // Started before the last import, so only the webhook can bring it in.
  activity(runner, { id: TOP, name: 'From the webhook', at: day(10) });
  assert.equal((await event(TOP, 'create')).status, 200);
  assert.equal(waiting(), '1', 'kept until feets is next open (PHP\'s own server can\'t finish the reply early)');
  await event('1', 'create', { subscription: 999 });
  await event('1', 'create', { owner: '777' });
  assert.equal(waiting(), '1', 'events for another subscription or an unknown athlete are dropped');

  assert.deepEqual((await syncAll(client)).tracks.map(t => t.name), ['From the webhook']);
  assert.equal(waiting(), '0');
  const track = (await listed(client)).find(t => t.fileName === `strava-${TOP}.gpx`);
  assert.ok(track);

  runner.activities.find(x => x.name === 'From the webhook').name = 'Renamed on Strava';
  await event(TOP, 'update');
  await syncAll(client);
  assert.equal((await listed(client)).find(t => t.id === track.id).name, 'Renamed on Strava');

  runner.activities = runner.activities.filter(x => String(x.id) !== TOP);
  await event(TOP, 'delete');
  await syncAll(client);
  assert.deepEqual((await listed(client)).map(t => t.name), ['Imported first']);

  assert.equal((await a.call('strava_auto_off', {})).status, 200);
  assert.equal(fake.subscription, null);
  assert.equal((await a.call('strava_status')).body.autoImport, false);
});
