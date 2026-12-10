// Accounts, Strava, the collapsible boxes, admin, virtual races and Help.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Accounts ---
const auth = document.getElementById('auth');
const authForm = document.getElementById('auth-form');
const authError = document.getElementById('auth-error');
const setupInput = document.getElementById('auth-setup');
// Query parameters: ?invite=CODE from an invite link, ?strava=connected|error&message=…
// when Strava sends the browser back after the approval screen.
const params = new URLSearchParams(location.search);
const inviteCode = params.get('invite');
const resetCode = params.get('reset');  // ?reset=CODE from a password reset link
// ?view=CODE from a view link: the owner's map, view-only, with no login.
// &route=ID opens that saved route in Plan mode.
const viewCode = params.get('view');
const routeParam = Number(params.get('route')) || null;
Store.setViewCode(viewCode);
let stravaResult = params.get('strava');
const stravaMessage = params.get('message');
let authMode = 'login';

// fields: which inputs each form shows. "change" opens over the signed-in app
// and can be cancelled; the rest stand in front of the app until done.
const AUTH_MODES = {
  setup: {
    title: 'Create your account',
    intro: 'First time: enter the app_password from feets-config.php, then choose your username and password. You will be the admin.',
    button: 'Create account',
    fields: ['setup', 'username', 'password'],
  },
  signup: {
    title: 'Join feets',
    intro: "You've been invited. Choose a username and password.",
    button: 'Create account',
    fields: ['username', 'password'],
  },
  login: { title: 'Log in', intro: '', button: 'Log in', fields: ['username', 'password'], forgot: true },
  recover: {
    title: 'Reset a password',
    intro: 'Locked out? Enter the app_password from feets-config.php, the username, and a new password. ' +
      'Anyone else: ask the admin for a reset link.',
    button: 'Reset and log in',
    fields: ['setup', 'username', 'password'],
    cancel: true,
  },
  reset: {
    title: 'Choose a new password',
    intro: 'This will log you out on your other devices.',
    button: 'Save and log in',
    fields: ['username', 'password'],
  },
  change: {
    title: 'Change your password',
    intro: 'This will log you out on your other devices.',
    button: 'Change password',
    fields: ['current', 'password'],
    cancel: true,
  },
};

const currentInput = document.getElementById('auth-current');
const usernameInput = document.getElementById('auth-username');
const passwordInput = document.getElementById('auth-password');

// options.username pre-fills (and locks) the username, for reset links.
function showAuth(mode, options = {}) {
  authMode = mode;
  const m = AUTH_MODES[mode];
  authForm.reset();
  document.getElementById('auth-title').textContent = t(m.title);
  document.getElementById('auth-intro').textContent = m.intro && t(m.intro);
  document.getElementById('auth-submit').textContent = t(m.button);
  const inputs = { setup: setupInput, current: currentInput, username: usernameInput, password: passwordInput };
  for (const [field, input] of Object.entries(inputs)) {
    input.hidden = !m.fields.includes(field);
    input.required = !input.hidden;
  }
  usernameInput.readOnly = Boolean(options.username);
  if (options.username) usernameInput.value = options.username;
  passwordInput.placeholder = mode === 'login' ? t('Password') : t('New password (8+ characters)');
  passwordInput.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  document.getElementById('auth-forgot').hidden = !m.forgot;
  document.getElementById('auth-cancel').hidden = !m.cancel;
  authError.textContent = '';
  if (mode !== 'change') {
    for (const id of ['user-bar', 'settings-box', 'import-box']) document.getElementById(id).hidden = true;
  }
  auth.hidden = false;
  m.fields.map(f => inputs[f]).find(input => !input.readOnly).focus();
}

function clearTracks() {
  for (const { layer } of loaded.values()) layer.remove();
  loaded.clear();
  tracksLoaded = false;
  render();
}

async function loadTracks() {
  try {
    (await Store.all()).forEach(show);
    tracksLoaded = true;
    render();
    if (!home) fitAll();
  } catch (err) {
    document.getElementById('summary').textContent = t('Could not load tracks: {message}', { message: err.message });
  }
}

let currentUser = null;

// A view link: the owner's saved routes on a plain map, with the one in the
// link (or the newest) open. The server sends nothing else to a view link.
async function showPublicView(user) {
  document.getElementById('user-name').textContent = user.owner;
  document.getElementById('user-bar').firstElementChild.firstChild.textContent = t('Routes shared by') + ' ';
  setMode('plan');
  fadeInput.value = 0;
  applyFade();
  const expiry = document.getElementById('view-expiry');
  expiry.hidden = !user.expiresAt;
  if (user.expiresAt) expiry.textContent = t('This link expires {when}.', { when: whenText(user.expiresAt) });
  await loadRoutes();
  await loadStarts();
  await loadNotes();
  const route = routes.find(r => r.id === routeParam) || routes[0];
  if (route) openRoute(route);
  else renderPlan();
}

async function signedIn(user) {
  currentUser = user;
  auth.hidden = true;
  authForm.reset();
  // A view link keeps its code in the address, so it can be bookmarked.
  if (location.search && !user.viewLink) history.replaceState(null, '', location.pathname);
  document.getElementById('user-name').textContent = user.viewLink ? t("{name}'s map", { name: user.owner })
    : user.readOnly ? t("{username} (view-only: {name}'s map)", { username: user.username, name: user.owner }) : user.username;
  document.getElementById('user-bar').firstElementChild.firstChild.textContent = (user.viewLink ? t('Viewing') : t('Signed in as')) + ' ';
  document.getElementById('logout').textContent = user.viewLink ? t('Log in') : t('Log out');
  document.body.classList.toggle('read-only', Boolean(user.readOnly));
  document.body.classList.toggle('public-view', Boolean(user.viewLink));
  document.getElementById('invite').hidden = !user.isAdmin;
  document.getElementById('invite-viewer').hidden = !user.isAdmin;
  // View-only accounts have nothing to add and no settings.
  document.getElementById('import-box').hidden = Boolean(user.readOnly);
  document.getElementById('settings-box').hidden = Boolean(user.readOnly);
  document.querySelector('#settings-box summary').textContent = user.isAdmin ? t('Account & admin') : t('Account');
  document.getElementById('reset-link').hidden = !user.isAdmin;
  adminAccounts.hidden = !user.isAdmin;
  document.getElementById('user-bar').hidden = false;
  if (user.viewLink) {
    await showPublicView(user);
    return;
  }
  trophyBox.hidden = false;
  document.getElementById('stats-box').hidden = false;
  document.getElementById('goals-box').hidden = false;
  repeatBox.hidden = false;
  setHome(user.home);
  goHome();  // straight away, while the tracks load
  clearTracks();
  await loadTracks();
  await loadGoals();
  backfillMetrics();  // in the background
  // Routes too (app-tools.js), a slice at a time, so popups can say where an activity stands on its route.
  setTimeout(() => matchRoutes().then(renderRepeats).catch(() => {}), 2000);
  await loadAreas();
  await loadTrophies();
  await loadCards();
  await loadXp();
  await loadSegments();
  await loadArtShapes();
  scheduleTrophies();
  await loadRoutes();
  await loadStarts();
  await loadNotes();
  if (planMode) renderPlan();
  if (!user.readOnly) loadViewLinks();
  if (!user.readOnly) loadRaces();
  autoAreas.checked = Boolean(user.autoAreas);
  showScanResult(user.autoAreasLast);
  if (autoAreas.checked) scheduleFindAreas(SCAN_FIRST);
  await initStrava();
  const shared = routeParam && routes.find(r => r.id === routeParam);
  if (shared) {
    setMode('plan');
    openRoute(shared);
  }
}

function signedOut() {
  currentUser = null;
  questState = null;
  segments = [];
  segmentsBox.hidden = true;
  questsBox.hidden = true;
  setHome(null);
  clearTimeout(scanTimer);
  document.body.classList.remove('public-view');
  document.getElementById('view-expiry').hidden = true;
  Store.setViewCode('');  // a turned-off view link: logging in works normally
  document.body.classList.remove('read-only');
  clearTimeout(stravaResumeTimer);
  clearTracks();
  clearAreas();
  clearTimeout(trophyTimer);
  trophies = [];
  trophyBox.hidden = true;
  cards = [];
  cardsSince = null;
  cardsBox.hidden = true;
  xpState = null;
  xpFirsts = null;
  xpBox.hidden = true;
  document.getElementById('stats-box').hidden = true;
  document.getElementById('goals-box').hidden = true;
  repeatBox.hidden = true;
  repeatDrawn = null;
  repeatAll = false;
  goals = { week: null, month: null };
  metricsLeft = 0;
  routes = [];
  starts = [];
  notes = [];
  stopPlacingNote();
  if (notesDialog.open) notesDialog.close();
  drawNotePins();
  renderNotebook();
  stopPlacingStart();
  if (startDialog.open) startDialog.close();
  drawStarts();
  renderStartList();
  resetPlan();
  stravaBox.hidden = true;
  showAuth('login');
}

// --- Strava ---
const stravaBox = document.getElementById('strava');
const stravaStatus = document.getElementById('strava-status');
const stravaImport = document.getElementById('strava-import');
const stravaAutoToggle = document.getElementById('strava-auto-toggle');
let stravaImporting = false;
let stravaResumeTimer = null;
let stravaAutoImport = false;

// --- Collapsible boxes ---
// "Account" and "Add tracks" start collapsed and remember whether they were
// left open. While "Add tracks" is collapsed, its heading repeats the Strava
// status so import progress stays visible.
for (const id of ['settings-box', 'import-box']) {
  const box = document.getElementById(id);
  try { box.open = localStorage.getItem('feets-open-' + id) === '1'; } catch {}
  box.addEventListener('toggle', () => {
    try { localStorage.setItem('feets-open-' + id, box.open ? '1' : '0'); } catch {}
  });
}
new MutationObserver(() => {
  document.getElementById('import-summary').textContent = stravaStatus.textContent;
}).observe(stravaStatus, { childList: true, characterData: true, subtree: true });

async function refreshStrava() {
  const status = await Store.stravaStatus();
  stravaBox.hidden = !status.configured;
  document.getElementById('strava-connect').hidden = status.connected;
  document.getElementById('strava-connected').hidden = !status.connected;
  document.getElementById('welcome-strava').hidden = !status.configured || status.connected;
  document.getElementById('welcome-strava-import').hidden = !status.configured || !status.connected;
  stravaStatus.textContent = status.connected ? t('Connected as {name}', { name: status.athlete }) : '';

  // Automatic import (Strava's webhook) is one switch for the whole site: the admin flips it.
  stravaAutoImport = status.autoImport;
  const isAdmin = Boolean(currentUser && currentUser.isAdmin);
  document.getElementById('strava-auto').hidden = !status.connected || !(status.autoImport || isAdmin);
  document.getElementById('strava-auto-text').textContent = status.autoImport
    ? t('New Strava activities are imported automatically.')
    : t('Automatic import is off.');
  stravaAutoToggle.hidden = !isAdmin;
  stravaAutoToggle.textContent = status.autoImport ? t('Turn off') : t('Turn on');
  return status;
}

async function initStrava() {
  try {
    const status = await refreshStrava();
    // Just came back from Strava's approval screen?
    if (stravaResult === 'error') stravaStatus.textContent = stravaMessage || t('Could not connect to Strava.');
    // Pick up where the last import stopped, and anything new since.
    if (status.connected) importFromStrava({ fit: stravaResult === 'connected' });
    stravaResult = null;
  } catch (err) {
    stravaBox.hidden = true;
  }
}

// Strava's 15-minute rate limit windows reset at :00, :15, :30 and :45.
function resumeAfterRateLimit(total) {
  const now = new Date();
  const next = new Date(now);
  next.setMinutes(Math.floor(now.getMinutes() / 15) * 15 + 15, 30, 0);
  const at = next.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  stravaStatus.textContent = t("Imported {n}. Strava's rate limit was reached: continuing at {time} while this page stays open.", { n: total, time: at });
  clearTimeout(stravaResumeTimer);
  stravaResumeTimer = setTimeout(() => importFromStrava(), next - now);
}

// Imports in batches (one request each) until Strava has nothing new.
// fit: zoom to all tracks afterwards (not for the quiet check on page load).
async function importFromStrava({ fit = false } = {}) {
  if (stravaImporting) return;
  clearTimeout(stravaResumeTimer);
  stravaImporting = true;
  stravaImport.disabled = true;
  let total = 0;
  try {
    for (;;) {
      stravaStatus.textContent = t('Checking Strava… {n} imported so far', { n: total });
      const result = await Store.stravaSync();
      result.tracks.forEach(show);
      total += result.tracks.length;
      render();
      if (result.tracks.length) scheduleTrophies();
      if (result.rateLimited) {
        resumeAfterRateLimit(total);
        return;
      }
      if (result.done) break;
    }
    stravaStatus.textContent = total
      ? tn('Imported {n} new activity from Strava.', 'Imported {n} new activities from Strava.', total)
      : t('Up to date with Strava.');
    if (total && fit) fitAll();
    // Renames on Strava: the newest 200 are checked on each visit.
    refreshStravaNames({ all: false });
  } catch (err) {
    stravaStatus.textContent = t('Strava import stopped after {n}: {message}', { n: total, message: err.message });
    refreshStrava().catch(() => {});
  } finally {
    stravaImporting = false;
    stravaImport.disabled = false;
  }
}

stravaImport.onclick = () => importFromStrava({ fit: true });

// Names and types changed on Strava since import. Strava's webhook would say
// so as it happens, but Cloudflare (or any firewall in front of the site) can
// keep Strava from reaching it, so feets asks instead: the newest 200
// activities on every visit, or all of them (all: true), 200 per request.
let stravaRefreshing = false;

async function refreshStravaNames({ all }) {
  if (stravaRefreshing) return;
  stravaRefreshing = true;
  const button = document.getElementById('strava-refresh');
  button.disabled = true;
  const user = currentUser;
  let before = 0, checked = 0, renamed = 0;
  try {
    for (;;) {
      if (all) stravaStatus.textContent = t('Checking names on Strava… {n} activities so far', { n: checked });
      const result = await Store.stravaRefresh(before);
      if (currentUser !== user) return;
      checked += result.checked;
      for (const { id, name, sport } of result.changed) {
        const entry = loaded.get(id);
        if (!entry) continue;
        Object.assign(entry.track, { name, sport });
        entry.layer.remove();
        entry.layer = buildLayer(entry.track);  // its tooltip shows the name
        renamed++;
      }
      if (result.changed.length) render();  // puts the rebuilt layers back on the map
      if (result.rateLimited) {
        if (all) stravaStatus.textContent = t("Strava's rate limit was reached after {n} activities. Try again in 15 minutes.", { n: checked });
        return;
      }
      before = result.next;
      if (!all || !before) break;
    }
    if (all) {
      stravaStatus.textContent = renamed ? t('Checked {n} activities: {renamed} renamed or retyped.', { n: checked, renamed })
        : t('Checked {n} activities: all names up to date.', { n: checked });
    } else if (renamed) {
      stravaStatus.textContent = tn('Up to date with Strava, and picked up {n} rename.', 'Up to date with Strava, and picked up {n} renames.', renamed);
    }
  } catch (err) {
    if (all) stravaStatus.textContent = t("Couldn't check names: {message}", { message: err.message });
    else console.error('Strava names:', err);
  } finally {
    stravaRefreshing = false;
    button.disabled = false;
  }
}

document.getElementById('strava-refresh').onclick = () => refreshStravaNames({ all: true });

document.getElementById('strava-disconnect').onclick = async () => {
  if (!confirm(t('Disconnect Strava? Tracks you already imported stay in feets.'))) return;
  try {
    clearTimeout(stravaResumeTimer);
    await Store.stravaDisconnect();
    await refreshStrava();
  } catch (err) {
    alert(err.message);
  }
};

stravaAutoToggle.onclick = async () => {
  const turnOn = !stravaAutoImport;
  if (!turnOn && !confirm(t('Turn off automatic import? New activities will then only arrive when someone opens feets.'))) return;
  stravaAutoToggle.disabled = true;
  try {
    await Store.stravaAutoImport(turnOn);
    await refreshStrava();
  } catch (err) {
    alert(err.message);
  } finally {
    stravaAutoToggle.disabled = false;
  }
};

Store.onLoggedOut(signedOut);

authForm.onsubmit = async e => {
  e.preventDefault();
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  const button = document.getElementById('auth-submit');
  button.disabled = true;
  authError.textContent = '';
  try {
    if (authMode === 'change') {
      await Store.changePassword(currentInput.value, password);
      auth.hidden = true;
      authForm.reset();
      alert(t('Your password has been changed.'));
      return;
    }
    let user;
    if (authMode === 'setup') user = await Store.setup(setupInput.value, username, password);
    else if (authMode === 'signup') user = await Store.signup(inviteCode, username, password);
    else if (authMode === 'recover') user = await Store.recover(setupInput.value, username, password);
    else if (authMode === 'reset') user = await Store.resetPassword(resetCode, password);
    else user = await Store.login(username, password);
    await signedIn(user);
  } catch (err) {
    authError.textContent = err.message;
  } finally {
    button.disabled = false;
  }
};

document.getElementById('logout').onclick = async () => {
  // Someone on a view link has no session: "Log in" just drops the link.
  if (currentUser && currentUser.viewLink) {
    location.href = location.pathname;
    return;
  }
  await Store.logout().catch(() => {});
  signedOut();
};

async function invite(viewer) {
  try {
    const code = await Store.createInvite(viewer);
    prompt(
      viewer
        ? t("Send this link to the person you're inviting. They'll see your tracks and areas but can't change, import, download or delete anything. It works once, within 7 days:")
        : t("Send this link to the person you're inviting. It works once, within 7 days:"),
      `${location.origin}${location.pathname}?invite=${code}`
    );
    loadAdmin();
  } catch (err) {
    alert(err.message);
  }
}

// A row in the Account lists: a name with a line of details under it, and
// buttons ([label, onclick, danger?]) beside it, wrapping under it on a
// narrow panel (.row-list in style.css).
function accountRow(name, details, actions) {
  const li = document.createElement('li');
  const text = document.createElement('div');
  text.className = 'row-text';
  text.append(name);
  if (details) {
    const small = document.createElement('small');
    small.textContent = details;
    text.append(small);
  }
  const buttons = document.createElement('div');
  buttons.className = 'row-actions';
  for (const [label, onclick, danger] of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link-button' + (danger ? ' danger' : '');
    button.textContent = label;
    button.onclick = onclick;
    buttons.append(button);
  }
  li.append(text, buttons);
  return li;
}

const linkExpiry = link => (!link.expiresAt ? t('no expiry')
  : link.expiresAt < Date.now() ? t('expired') : t('until {when}', { when: whenText(link.expiresAt) }));

// View links: the map for people without an account, e.g. a running club.
async function loadViewLinks() {
  let links = [];
  try {
    links = await Store.viewLinks();
  } catch {}
  const list = document.getElementById('view-link-list');
  list.hidden = !links.length;
  list.replaceChildren(...links.map(link => accountRow(link.label, linkExpiry(link), [
    [t('Copy link'), () => prompt(t('Anyone with this link can see your map, tracks and routes:'), viewUrl(link.code))],
    [t('Turn off'), async () => {
      if (!confirm(t('Turn off the "{name}" link? Anyone using it will see the login screen instead.', { name: link.label }))) return;
      await Store.deleteViewLink(link.code).catch(err => alert(err.message));
      loadViewLinks();
      loadAdmin();
    }, true],
  ])));
  return links;
}

// --- Admin: every account, view link and unused invite ---
// In Account, for the admin only, loaded when "All accounts and links" is
// opened. Deleting a member deletes everything of theirs (see
// admin_delete_user in api.php), so it asks for their username to be typed.
const adminAccounts = document.getElementById('admin-accounts');
adminAccounts.addEventListener('toggle', () => { if (adminAccounts.open) loadAdmin(); });

const joinedDate = text => new Date(String(text).replace(' ', 'T')).toLocaleDateString(undefined, { dateStyle: 'medium' });

async function loadAdmin() {
  if (!adminAccounts.open || !currentUser || !currentUser.isAdmin) return;
  const box = document.getElementById('admin-list');
  let data;
  try {
    data = await Store.adminOverview();
  } catch (err) {
    box.textContent = err.message;
    return;
  }
  const again = () => loadAdmin().then(loadViewLinks);
  const act = (fn, ...args) => fn(...args).then(again, err => alert(err.message));
  const group = (title, rows, empty) => {
    const h = document.createElement('h3');
    h.textContent = title;
    const list = document.createElement('ul');
    list.className = 'row-list';
    if (rows.length) list.append(...rows);
    else list.append(accountRow(empty, '', []));
    return [h, list];
  };

  const users = data.users.map(u => {
    const kind = u.kind === 'admin' ? t('Admin') : u.kind === 'viewer' ? t('Viewer of {name}', { name: u.owner || t('nobody') }) : t('Member');
    const details = [kind, u.kind === 'viewer' ? '' : `${u.tracks} tracks`, `joined ${joinedDate(u.createdAt)}`, u.signedIn ? 'signed in' : '']
      .filter(Boolean).join(' · ');
    const actions = [];
    if (u.kind !== 'admin') {
      actions.push([t('Reset password'), () => resetLinkFor(u.username)]);
      if (u.signedIn) actions.push([t('Sign out'), () => {
        if (confirm(t('Log {name} out on every device? They can log in again.', { name: u.username }))) act(Store.adminSignOutUser, u.id);
      }]);
      actions.push([t('Delete'), () => {
        if (u.kind === 'viewer') {
          if (confirm(t("Delete the view-only account {name}? They won't be able to log in any more.", { name: u.username }))) act(Store.adminDeleteUser, u.id);
          return;
        }
        const typed = prompt(t("Delete {name} and everything of theirs: {n} tracks, their routes, areas, segments, shapes, trophies, Strava connection and view links. This can't be undone.", { name: u.username, n: u.tracks })
          + '\n\n' + t('Type {name} to delete:', { name: u.username }));
        if (typed === null) return;
        if (typed.trim() !== u.username) {
          alert(t("That isn't the username, so nothing was deleted."));
          return;
        }
        act(Store.adminDeleteUser, u.id);
      }, true]);
    }
    return accountRow(u.username + (u.self ? ' ' + t('(you)') : ''), details, actions);
  });

  const links = data.viewLinks.map(link => accountRow(link.label, t("{name}'s map", { name: link.owner || t('deleted account') }) + ` · ${linkExpiry(link)}`, [
    [t('Copy link'), () => prompt(t('Anyone with this link can see the map, tracks and routes:'), viewUrl(link.code))],
    [t('Turn off'), () => {
      if (confirm(t("Turn off the \"{name}\" link to {owner}'s map? Anyone using it will see the login screen instead.", { name: link.label, owner: link.owner }))) {
        act(Store.adminDeleteViewLink, link.code);
      }
    }, true],
  ]));

  const invites = data.invites.map(inv => accountRow(inv.kind === 'viewer' ? t('Viewer invite') : t('Member invite'), t('made {date}', { date: joinedDate(inv.createdAt) }), [
    [t('Copy link'), () => prompt(t('The invite link. It works once, within 7 days of being made:'), `${location.origin}${location.pathname}?invite=${inv.code}`)],
    [t('Cancel invite'), () => {
      if (confirm(t('Cancel this invite? The link will stop working.'))) act(Store.adminDeleteInvite, inv.code);
    }, true],
  ]));

  box.replaceChildren(
    ...group(t('Accounts'), users, t('No accounts.')),
    ...group(t('View links'), links, t('No view links.')),
    ...group(t('Unused invites'), invites, t('No unused invites.')),
  );
}

const viewUrl = (code, routeId) => `${location.origin}${location.pathname}?view=${code}` + (routeId ? `&route=${routeId}` : '');

// A link's expiry time, e.g. "Oct 24, 2026, 3:15 PM".
const whenText = ms => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// Only the admin picks how long a view link works; everyone else's lasts
// VIEW_LINK_DAYS (the server holds them to it too).
const VIEW_LINK_DAYS = 7;
const picksExpiry = () => Boolean(currentUser && currentUser.isAdmin);

// Asks how long a link should work: a number of days, 0 for until it's
// turned off, or null if cancelled. Not asked unless picksExpiry().
function askExpiry() {
  if (!picksExpiry()) return VIEW_LINK_DAYS;
  const answer = prompt(t('Stop the link working after how many days? Leave blank to keep it until you turn it off.'), '');
  if (answer === null) return null;
  if (!answer.trim()) return 0;
  const days = Number(answer);
  if (Number.isInteger(days) && days >= 1 && days <= 365) return days;
  alert(t('Enter a whole number of days, from 1 to 365.'));
  return null;
}

// Makes a view link, asking for a name unless given one; resolves to
// { code, days }, or null.
async function createViewLink(label = null, days = null) {
  label ??= prompt(picksExpiry()
    ? t("Name this link, e.g. who it's for. Anyone with it can see your map, tracks and routes without logging in, until you turn it off or it expires.")
    : t("Name this link, e.g. who it's for. Anyone with it can see your map, tracks and routes without logging in, for {n} days or until you turn it off.", { n: VIEW_LINK_DAYS }),
    t('Club'));
  if (!label || !label.trim()) return null;
  days ??= askExpiry();
  if (days === null) return null;
  try {
    const link = await Store.createViewLink(label.trim(), days);
    loadViewLinks();
    return link;
  } catch (err) {
    alert(err.message);
    return null;
  }
}

const worksUntil = days => days
  ? tn('It stops working in {n} day ({when})', 'It stops working in {n} days ({when})', days, { when: whenText(Date.now() + days * 86400000) })
  : t('It works until you turn it off under Account');

// --- Virtual races ---
// A race is one of your routes and a few days to run it in. Its page
// (race.html) is open to anyone with the link: they upload a run, the server
// times it from start to finish along the course, and everyone sees the
// leaderboard. Made from a saved route's Race button; listed under Account.

const raceUrl = code => new URL(`race.html?code=${code}`, location.href).href;
const dayText = ms => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
// <input type=date> values, in local time: the day a time is in, and the day's start.
const dateValue = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayStart = value => { const [y, m, d] = value.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };

function raceState(race, now = Date.now()) {
  return now < race.startsAt ? 'upcoming' : now <= race.endsAt ? 'open' : 'finished';
}

const raceStateText = race => ({
  upcoming: t('starts {date}', { date: dayText(race.startsAt) }), open: t('open'), finished: t('finished'),
})[raceState(race)];

async function loadRaces() {
  let races = [];
  try {
    races = await Store.races();
  } catch {}
  const list = document.getElementById('race-list');
  list.hidden = !races.length;
  list.replaceChildren(...races.map(race => {
    const days = `${dayText(race.startsAt)} – ${dayText(race.endsAt)}`;
    const entries = tn('{n} time', '{n} times', race.entries);
    const actions = [
      [t('Open'), () => window.open(raceUrl(race.code), '_blank', 'noopener')],
      [t('Copy link'), () => copyRaceLink(race)],
      [t('Change'), () => raceDialog({ race })],
    ];
    if (raceState(race) === 'open') actions.push([t('End now'), async () => {
      if (!confirm(t("End \"{name}\" now? Runs after this won't count.", { name: race.name }))) return;
      await Store.updateRace(race.id, { endsAt: Date.now() }).catch(err => alert(err.message));
      loadRaces();
    }]);
    actions.push([t('Delete'), async () => {
      if (!confirm(t('Delete the race "{name}" and its {entries}? Its link will stop working.', { name: race.name, entries }))) return;
      await Store.deleteRace(race.id).catch(err => alert(err.message));
      loadRaces();
    }, true]);
    return accountRow(`🏁 ${race.name}`, `${days} · ${raceStateText(race)} · ${km(race.distance)} · ${entries}`, actions);
  }));
}

async function copyRaceLink(race) {
  try {
    await navigator.clipboard.writeText(raceUrl(race.code));
    alert(t('Link to "{name}" copied. Anyone with it can see the leaderboard and enter.', { name: race.name }));
  } catch {
    prompt(t('Anyone with this link can see the leaderboard and enter:'), raceUrl(race.code));
  }
}

// Making a race from a route ({ route }), or changing one ({ race }).
function raceDialog({ route, race }) {
  const dialog = document.getElementById('race-dialog');
  const name = document.getElementById('race-dialog-name');
  const from = document.getElementById('race-dialog-from');
  const to = document.getElementById('race-dialog-to');
  document.getElementById('race-dialog-title').textContent = race ? t('Change the race') : t('Make a virtual race');
  document.getElementById('race-dialog-ok').textContent = race ? t('Save') : t('Make the race');
  document.getElementById('race-dialog-note').textContent = race
    ? t('Times already in stay, even if their runs are now outside the dates.')
    : t("On \"{name}\" ({distance}). Anyone with the race's link can upload a run of it between these days and get a time, from the start to the finish along the route. Only their name and time are kept, not their run.", { name: route.name, distance: km(route.distance) });
  name.value = race ? race.name : route.name;
  from.value = dateValue(race ? race.startsAt : Date.now());
  to.value = dateValue(race ? race.endsAt : Date.now() + 7 * 86400000);
  dialog.returnValue = '';
  dialog.showModal();
  name.select();
  dialog.addEventListener('close', async () => {
    if (dialog.returnValue !== 'ok') return;
    // From the start of the first day to the end of the last.
    const changes = { name: name.value.trim(), startsAt: dayStart(from.value), endsAt: dayStart(to.value) + 86400000 - 1000 };
    try {
      const saved = race ? await Store.updateRace(race.id, changes) : await Store.createRace({ routeId: route.id, ...changes });
      loadRaces();
      if (!race) prompt(t("\"{name}\" is ready. Send this link to whoever's racing:", { name: saved.name }), raceUrl(saved.code));
    } catch (err) {
      alert(err.message);
    }
  }, { once: true });
}

document.getElementById('view-link-create').onclick = async () => {
  const link = await createViewLink();
  if (link) prompt(t('Send this link. {expiry}:', { expiry: worksUntil(link.days) }), viewUrl(link.code));
};

// A link that opens one saved route. With no expiry it uses your newest view
// link that never expires; with one, it gets a view link of its own.
async function shareRoute(r) {
  const days = askExpiry();
  if (days === null) return;
  let links = [];
  try {
    links = await Store.viewLinks();
  } catch {}
  const lasting = links.find(l => !l.expiresAt);
  const link = days ? await createViewLink(t('Route: {name}', { name: r.name }), days)
    : lasting ? { code: lasting.code, days: 0 }
    : confirm(t('Sharing a route needs a view link, which also shows your whole map. Make one?')) && await createViewLink(null, 0);
  if (link) prompt(t('Send this link to open "{name}". {expiry}:', { name: r.name, expiry: worksUntil(link.days) }), viewUrl(link.code, r.id));
}

document.getElementById('invite').onclick = () => invite(false);
document.getElementById('invite-viewer').onclick = () => invite(true);

document.getElementById('change-password').onclick = () => showAuth('change');
document.getElementById('auth-forgot').onclick = () => showAuth('recover');
document.getElementById('auth-cancel').onclick = () => {
  if (authMode === 'change') {
    auth.hidden = true;
    authForm.reset();
  } else {
    showAuth('login');
  }
};

document.getElementById('reset-link').onclick = () => {
  const username = prompt(t('Make a password reset link for which username?'));
  if (username && username.trim()) resetLinkFor(username.trim());
};

async function resetLinkFor(username) {
  try {
    const result = await Store.createResetLink(username);
    prompt(
      t('Send this link to {name}. It works once, within 48 hours, and lets them choose a new password:', { name: result.username }),
      `${location.origin}${location.pathname}?reset=${result.code}`
    );
  } catch (err) {
    alert(err.message);
  }
}

// --- Help ---
// The Help box lists pages in help/; each opens in one window. A page is
// plain HTML: its first heading becomes the window's title, its links to
// other help pages open in the window, and other links in a new tab.
const helpDialog = document.getElementById('help-dialog');
const helpContent = document.getElementById('help-content');
const helpTitle = document.getElementById('help-dialog-title');
const helpBase = new URL('help/', location.href);

async function openHelp(href) {
  const url = new URL(href, location.href);
  helpTitle.textContent = t('Help');
  helpContent.textContent = t('Loading…');
  if (!helpDialog.open) helpDialog.showModal();
  try {
    // The time in the address dodges the host's caching, so an edited page shows up.
    const res = await fetch(`${url.pathname}?t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const heading = doc.body.querySelector('h1, h2');
    if (heading) {
      helpTitle.textContent = heading.textContent;
      heading.remove();
    }
    // Links and images are written relative to the page, not to index.html.
    for (const el of doc.body.querySelectorAll('[href], [src]')) {
      const attr = el.hasAttribute('href') ? 'href' : 'src';
      if (!el.getAttribute(attr).startsWith('#')) el.setAttribute(attr, new URL(el.getAttribute(attr), url).href);
    }
    for (const a of doc.body.querySelectorAll('a[href]')) {
      if (!a.href.startsWith(helpBase.href)) {
        a.target = '_blank';
        a.rel = 'noopener';
      }
    }
    helpContent.replaceChildren(...doc.body.childNodes);
    helpContent.scrollTop = 0;
  } catch (err) {
    helpContent.textContent = t("Couldn't load this help page ({message}).", { message: err.message });
  }
}

document.addEventListener('click', e => {
  const a = e.target.closest('a[href]');
  if (!a || !(a.hasAttribute('data-help') || (helpContent.contains(a) && a.href.startsWith(helpBase.href)))) return;
  e.preventDefault();
  openHelp(a.href);
});
document.getElementById('help-close').onclick = () => helpDialog.close();
// A click on the dimmed backdrop lands on the dialog itself.
helpDialog.addEventListener('click', e => { if (e.target === helpDialog) helpDialog.close(); });
