// Trophies, cards and distance goals.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Achievements ---
// achievements.js decides what's earned. Here they're checked after tracks or
// areas change, announced, and listed in the Trophies box.
const trophyBox = document.getElementById('trophies-box');
let trophies = [];  // as from Store.achievements()
let trophyTimer = null;
let trophyCheck = Promise.resolve();  // checks run one after another, never two at once

async function loadTrophies() {
  try {
    trophies = await Store.achievements();
  } catch {
    trophies = [];
  }
  renderTrophies();
}

// Waits for a pause in changes: a Strava import adds tracks in batches.
function scheduleTrophies() {
  if (!currentUser || readOnly()) return;
  scheduleQuests();
  scheduleSegments();
  clearTimeout(trophyTimer);
  trophyTimer = setTimeout(() => {
    trophyCheck = trophyCheck.then(checkTrophies).then(checkCards).catch(err => console.error('Achievements:', err));
  }, 1500);
}

// Works out every trophy currently earned, saves the new ones (the server
// ignores codes it already has) and announces them.
async function checkTrophies() {
  const known = new Set(trophies.map(a => a.code));
  const fresh = Achievements.evaluate([...loaded.values()].map(e => e.track), areas)
    .filter(a => !known.has(a.code));
  if (!fresh.length) return;
  trophies = await Store.addAchievements(fresh);
  renderTrophies();
  if (known.size) await awardXp(Xp.trophyEvents(fresh));
  // The first check finds everything already run; one note is enough for that.
  if (!known.size && fresh.length > 3) {
    toast(`🏆 ${fresh.length} trophies from your past activities`, 'See them under Trophies.');
  } else {
    fresh.slice(0, 3).forEach(a => toast(`🏆 ${a.title}`, a.detail));
    if (fresh.length > 3) toast(`🏆 ${fresh.length - 3} more`, 'See them under Trophies.');
  }
}

// --- Cards ---
// Sets to collect in Questing (see cards.js): found by running, checked with
// the trophies, or turned over by finishing quests (updateQuests). Kept for
// the account, not this browser, so they're private like XP: view-only
// accounts don't get them. Like XP, only from here on: only activities that
// earn XP from cardsSince (recorded after it, added within a week of that;
// see Xp.counts) find cards, so importing old runs finds none.
const cardsBox = document.getElementById('cards-box');
let cards = [];  // as from Store.cards()
let cardsSince = null;  // Unix ms, or null until loaded
let cardsLookedBack = true;  // the one-time look back for past travels is done (see lookBack)

async function loadCards() {
  if (readOnly()) return;
  try {
    ({ since: cardsSince, lookedBack: cardsLookedBack, cards } = await Store.cards());
  } catch {
    cards = [];
    cardsSince = null;
  }
  renderCards();
}

const ownedCards = () => new Map(cards.map(c => [c.code, c]));

// The cards your activities have found that aren't kept yet.
async function checkCards() {
  if (!currentUser || readOnly() || cardsSince === null) return;
  const owned = ownedCards();
  const counted = [...loaded.values()].map(e => e.track).filter(Sport.counts);
  const tracks = counted.filter(t => Xp.counts(t, cardsSince));
  const places = await runPlaces(tracks);
  const fresh = Cards.evaluate(tracks, areas, { home: homeBase(counted), places }).filter(c => !owned.has(c.code));
  await saveCards(fresh);
  if (!fresh.length) renderCards();  // areas may have changed: a new one's neighbourhoods
}

// Where home is, for Globetrotter and runs' local times: the middle of the
// ~5 km square most runs start in, else the map's home. [lat, lon] or null.
function homeBase(tracks) {
  const squares = new Map();
  for (const t of tracks) {
    const at = t.segments.find(g => g.length)?.[0];
    if (!at) continue;
    const key = `${Math.round(at[0] / 0.05)},${Math.round(at[1] / 0.05)}`;
    const sq = squares.get(key) || { n: 0, lat: 0, lon: 0 };
    sq.n++; sq.lat += at[0]; sq.lon += at[1];
    squares.set(key, sq);
  }
  const best = [...squares.values()].sort((a, b) => b.n - a.n)[0];
  return best ? [best.lat / best.n, best.lon / best.n] : home ? [home.lat, home.lon] : null;
}

// The country and town each run started in, for Passport and Places:
// Map(track id -> { cc, country, town }). Looked up from OpenStreetMap
// (OSM.place) once per ~5 km square and kept in this browser; at most
// PLACE_LOOKUPS new squares a check, a second apart, as OSM asks.
const PLACE_LOOKUPS = 10;
let placeCache = {};
try { placeCache = JSON.parse(localStorage.getItem('feets-places')) || {}; } catch {}
// limit: new squares to look up this time; progress(done, of) as it goes.
// Resolves to the map, with .complete false if some runs were left for later.
async function runPlaces(tracks, { limit = PLACE_LOOKUPS, progress = () => {} } = {}) {
  const out = new Map();
  const squareOf = t => {
    const at = t.segments.find(g => g.length)?.[0];
    return at ? { at, key: `${Math.round(at[0] / 0.05)},${Math.round(at[1] / 0.05)}` } : null;
  };
  const missing = new Set(tracks.map(squareOf).filter(sq => sq && !(sq.key in placeCache)).map(sq => sq.key));
  let asked = 0, busy = false;
  out.complete = true;
  for (const t of tracks) {
    const sq = squareOf(t);
    if (!sq) continue;
    if (!(sq.key in placeCache)) {
      if (busy || asked >= limit) { out.complete = false; continue; }  // the rest next time
      if (asked++) await new Promise(r => setTimeout(r, 1100));
      progress(asked, Math.min(limit, missing.size));
      try {
        placeCache[sq.key] = await OSM.place(sq.at[0], sq.at[1]);
      } catch (err) {
        console.error('Places:', err);
        busy = true;  // no more asking this time, but runs from squares already known still count
        out.complete = false;
        continue;
      }
      try { localStorage.setItem('feets-places', JSON.stringify(placeCache)); } catch {}
    }
    if (placeCache[sq.key]) out.set(t.id, placeCache[sq.key]);
  }
  return out;
}

// The one-time look back for past travels: Passport stamps and Places from
// every activity, even ones before cards started (the one exception). Each
// new ~5 km square is looked up a second apart, so it can take a minute or
// two. If OpenStreetMap is busy partway, what's found is kept and it can be
// finished later; only a complete look back is marked done.
async function lookBack(button) {
  if (!confirm('Look through all your past activities for the countries and towns you ran in, and add them to Passport '
    + "and Places? This can only be done once, and it may take a minute or two. Nothing else is added from the past.")) return;
  button.disabled = true;
  try {
    const tracks = [...loaded.values()].map(e => e.track).filter(Sport.counts);
    const places = await runPlaces(tracks, { limit: Infinity, progress: (n, of) => { button.textContent = `Looking up place ${n} of ${of}…`; } });
    const owned = ownedCards();
    const fresh = Cards.travels(tracks, places).filter(c => !owned.has(c.code));
    await saveCards(fresh);
    if (!places.complete) {
      alert(`OpenStreetMap stopped answering partway, so ${fresh.length ? `the ${fresh.length} found so far are added and ` : ''}`
        + 'you can look back again later for the rest.');
      return;
    }
    ({ since: cardsSince, lookedBack: cardsLookedBack, cards } = await Store.cardsLookedBack());
    toast(fresh.length ? `🛂 ${fresh.length} from past travels` : '🛂 No new places in your past activities',
      fresh.length ? 'In Passport and Places.' : 'Everywhere you ran is already in Passport and Places.');
  } catch (err) {
    alert(`Couldn't look back: ${err.message}`);
  } finally {
    renderCards();
  }
}

// Keeps new cards, says so, and gives the trophy for any set they complete.
async function saveCards(fresh) {
  if (!fresh.length) return;
  const knownTrophies = new Set(trophies.map(a => a.code));
  ({ since: cardsSince, lookedBack: cardsLookedBack, cards } = await Store.addCards(fresh));
  renderCards();
  const sets = Cards.sets(ownedCards(), areas);
  for (const c of fresh.slice(0, 3)) {
    const set = sets.find(st => st.cards.some(k => k.code === c.code || `${k.code}:gold` === c.code));
    const card = set && set.cards.find(k => k.code === c.code || `${k.code}:gold` === c.code);
    if (!card) continue;
    const tally = set.kind === 'open' ? `${set.cards.length - 1} so far`
      : `${set.cards.filter(k => k.owned).length}/${set.cards.length}${set.yearly ? ` in ${new Date().getFullYear()}` : ''}`;
    const again = card.years && card.years.length > 1 ? ` (${card.years.length} years now)` : '';
    toast(`🃏 ${c.code.endsWith(':gold') ? 'Gold card' : 'New card'}: ${card.icon} ${card.name}${again}`, `${set.name} ${tally} · ${c.detail}`);
  }
  if (fresh.length > 3) toast(`🃏 ${fresh.length - 3} more cards`, 'See them under Cards, in Questing.');
  const done = Cards.setTrophies(sets).filter(a => !knownTrophies.has(a.code));
  if (!done.length) return;
  trophies = await Store.addAchievements(done);
  renderTrophies();
  await awardXp(Xp.trophyEvents(done));
  for (const a of done.slice(0, 3)) toast(`🏆 ${a.title} complete`, a.detail);
}

// The sets in Cards: one row each, opening to show its cards. Cards not
// found yet show what finds them.
const openSets = new Set();  // set ids opened, kept while the page is
function renderCards() {
  cardsBox.hidden = readOnly();
  const sets = Cards.sets(ownedCards(), areas);
  const month = new Date().getMonth();
  const now = Cards.questSet(new Set(cards.map(c => c.code)));
  const year = new Date().getFullYear();
  // In each group: legends, this month's season, evergreen sets, then the
  // other seasons from next month round; found sets as cards.js lists them.
  const rank = st => (st.boss ? 0 : st.month === month ? 1 : st.month === undefined ? 2 : 3 + (st.month - month + 12) % 12);
  const groups = [
    ['From quests', st => st.kind === 'quest' && (st.month === undefined || st.month === month)],
    ['Other seasons', st => st.kind === 'quest' && st.month !== undefined && st.month !== month],
    [`Found by running in ${year}`, st => st.kind === 'found'],
    ['Travels', st => st.kind === 'open'],
    [`Neighbourhoods in ${year}`, st => st.kind === 'hood'],
  ];
  const items = [];
  for (const [title, belongs] of groups) {
    const list = sets.filter(belongs).sort((a, b) => rank(a) - rank(b));
    if (!list.length) continue;
    const h = document.createElement('h3');
    h.className = 'card-group';
    h.textContent = title;
    items.push(h);
    for (const set of list) {
      const have = set.cards.filter(c => c.owned).length;
      const earlier = set.yearly ? set.cards.reduce((n, c) => n + c.years.filter(y => y < year).length, 0) : 0;
      const box = document.createElement('details');
      box.className = 'card-set';
      box.style.setProperty('--set', set.color);
      box.open = openSets.has(set.id);
      box.ontoggle = () => (box.open ? openSets.add(set.id) : openSets.delete(set.id));
      const complete = set.kind !== 'open' && set.cards.every(c => (set.kind === 'hood' ? c.gold : c.owned));
      box.innerHTML = '<summary><span class="set-icon"></span><span class="set-name"></span><small></small>'
        + '<span class="bar"><span></span></span></summary><div class="card-grid"></div>';
      box.querySelector('.set-icon').textContent = set.icon;
      box.querySelector('.set-name').textContent = set.name;
      box.querySelector('small').textContent = set.kind === 'open' ? `${have} so far` : (complete ? '✓ ' : '') + `${have}/${set.cards.length}`
        + (earlier ? ` · ${earlier} before` : '')
        + (set.month !== undefined && set.month !== month && have < set.cards.length ? ` · ${new Date(2026, set.month, 1).toLocaleString(undefined, { month: 'short' })} only` : '')
        + (set.boss ? ' · bosses' : set.expedition ? ' · expeditions' : '')
        + (now && now.id === set.id ? ' · now' : '');
      box.querySelector('.bar span').style.width = set.kind === 'open' ? '100%' : `${(have / set.cards.length * 100).toFixed(1)}%`;
      box.querySelector('.card-grid').append(...set.cards.map(c => {
        // A yearly card found in an earlier year but not yet this one shows faded, with its years.
        const past = !c.owned && c.years && c.years.length > 0;
        const el = document.createElement('div');
        el.className = 'card' + (c.owned ? '' : past ? ' past' : ' missing') + (c.gold ? ' gold' : '') + (set.boss ? ' legend' : '');
        el.innerHTML = '<span class="card-icon"></span><strong></strong><small></small><span class="editions"></span>';
        el.querySelector('.card-icon').textContent = c.owned || past ? c.icon : '?';
        el.querySelector('strong').textContent = c.owned || past || set.kind === 'hood' ? c.name : '';
        // A quest card face down says nothing more than the note under the sets.
        el.querySelector('small').textContent = past ? `Found ${c.years.join(', ')}. ${c.hint}.`
          : c.owned ? c.detail : set.kind === 'quest' && !set.boss && !set.expedition ? '' : c.hint;
        el.querySelector('.editions').textContent = c.owned && c.years && c.years.length > 1 ? `×${c.years.length}` : '';
        el.title = c.owned ? `${c.name}: ${c.detail}` + (c.years && c.years.length > 1 ? ` (found in ${c.years.join(', ')})` : '')
          : past ? `${c.name}: found in ${c.years.join(', ')}. ${c.hint} in ${year} for this year's.` : c.hint;
        return el;
      }));
      items.push(box);
    }
    if (title === 'Travels' && !cardsLookedBack) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'link-button look-back';
      button.textContent = 'Look back for past travels (once)';
      button.title = 'Add the countries and towns from all your past activities to Passport and Places. Only once.';
      button.onclick = () => lookBack(button);
      items.push(button);
    }
  }
  document.getElementById('card-sets').replaceChildren(...items);
  // Everything found, every year: it only ever goes up.
  document.getElementById('cards-count').textContent = `${cards.length} found`;
  document.getElementById('cards-note').textContent = (now
    ? `Each quest you finish turns over a ${now.icon} ${now.name} card.`
    : 'Every quest set you can collect now is complete: next month brings a new season.')
    + " Expeditions turn over their own themes, and beating the month's boss its legend. Running sets start again every January, and last year's cards stay.";
}

// Shows this year's trophies, then all-time ones. Earlier years' are kept on
// the server but not listed.
function renderTrophies() {
  const year = new Date().getFullYear();
  const groups = [[year, []], [null, []]];
  for (const a of [...trophies].reverse()) {  // newest first
    const group = groups.find(([y]) => y === Achievements.yearOfCode(a.code));
    if (group) group[1].push(a);
  }
  const shown = groups[0][1].length + groups[1][1].length;
  document.getElementById('trophy-count').textContent = shown ? String(shown) : '';
  const list = document.getElementById('trophy-list');
  if (!shown) {
    const empty = document.createElement('li');
    empty.className = 'trophy-empty';
    empty.textContent = 'None yet. Add a street area and go explore it.';
    list.replaceChildren(empty);
    return;
  }
  const items = [];
  for (const [y, group] of groups) {
    if (!group.length) continue;
    const heading = document.createElement('li');
    heading.className = 'trophy-group';
    heading.textContent = y ? String(y) : 'All time';
    items.push(heading);
    for (const a of group) {
      const li = document.createElement('li');
      li.innerHTML = '<strong></strong><time></time><small></small>';
      // The heading already says which year.
      li.querySelector('strong').textContent = y ? a.title.replace(/^\d{4}: /, '') : a.title;
      li.querySelector('small').textContent = a.detail || '';
      li.querySelector('time').textContent = new Date(a.earnedAt.replace(' ', 'T')).toLocaleDateString();
      items.push(li);
    }
  }
  list.replaceChildren(...items);
}

// A note in the corner of the map that goes away by itself, or when clicked.
function toast(title, detail) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = '<strong></strong><small></small>';
  el.querySelector('strong').textContent = title;
  el.querySelector('small').textContent = detail || '';
  el.onclick = () => el.remove();
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 8000);
}

// --- Goals ---
// A distance to cover each week and/or month, in the primary sport. Stats.goal does the
// sums; the goals themselves are saved on the server, so they follow you
// between devices. Reaching one while the page is open gets a note.
const GOAL_PERIODS = { week: { label: 'Week', every: 'week' }, month: { label: 'Month', every: 'month' } };
let goals = { week: null, month: null };
let goalsMet = {};  // period -> whether it was met at the last render, to notice reaching it

async function loadGoals() {
  try {
    goals = await Store.goals();
  } catch {
    goals = { week: null, month: null };
  }
  goalsMet = {};
  renderGoals();
}

function renderGoals() {
  const box = document.getElementById('goals-box');
  if (box.hidden) return;
  const tracks = [...loaded.values()].map(e => e.track);
  const rows = [];
  const summary = [];
  for (const [period, { label, every }] of Object.entries(GOAL_PERIODS)) {
    const target = goals[period] && goals[period] * 1000;
    if (!target) continue;
    const g = Stats.goal(tracks, period);
    const share = g.metres / target;
    const met = share >= 1;
    if (goalsMet[period] === false && met && loaded.size) {
      toast(`🎯 ${label}ly goal reached`, `${statKm(g.metres)} this ${every}`);
    }
    goalsMet[period] = met;
    summary.push(met ? `${label} ✓` : `${label} ${Math.round(share * 100)}%`);

    const row = document.createElement('div');
    row.className = 'progress goal';
    row.classList.toggle('met', met);
    row.innerHTML = '<span class="progress-label"></span><span class="bar"><span></span></span><strong></strong><small></small>';
    row.querySelector('.progress-label').textContent = label;
    row.querySelector('.bar span').style.width = Math.min(100, share * 100).toFixed(1) + '%';
    row.querySelector('strong').textContent = Math.round(share * 100) + '%';
    const daysLeft = g.daysLeft === 1 ? 'last day' : `${g.daysLeft} days left`;
    row.querySelector('small').textContent = met
      ? `${statKm(g.metres)} of ${statKm(target)}: done 🎉`
      : `${statKm(g.metres)} of ${statKm(target)} · ${statKm(target - g.metres)} to go · ${daysLeft}`;

    // The ones before: a bar each, full height at the goal, green if it was met.
    const history = document.createElement('div');
    history.className = 'goal-history';
    const hit = g.history.filter(h => h.metres >= target).length;
    const top = Math.max(target, ...g.history.map(h => h.metres));
    for (const h of g.history) {
      const bar = document.createElement('span');
      bar.classList.toggle('met', h.metres >= target);
      bar.style.height = Math.max(4, (h.metres / top) * 100) + '%';
      bar.title = `${period === 'week' ? 'Week of ' + h.start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        : h.start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}: ${statKm(h.metres)}`;
      history.append(bar);
    }
    const line = document.createElement('div');
    line.className = 'goal-past';
    const text = document.createElement('small');
    text.textContent = `Met ${hit} of last ${g.history.length}`;
    text.title = `Goal met in ${hit} of the last ${g.history.length} ${every}s`;
    line.append(history, text);
    rows.push(row, line);
  }
  if (!rows.length) {
    const empty = document.createElement('small');
    empty.className = 'hint';
    empty.textContent = readOnly() ? 'No goals set.' : 'No goals yet. Set a distance to cover each week or month.';
    rows.push(empty);
  }
  document.getElementById('goals-progress').replaceChildren(...rows);
  document.getElementById('goals-summary').textContent = summary.join(' · ');
}

const goalsForm = document.getElementById('goals-form');
document.getElementById('goals-edit').onclick = () => {
  // Saved in km; shown, and typed, in the chosen units.
  const shown = kmGoal => (kmGoal ? Math.round(Units.toUnit(kmGoal * 1000) * 10) / 10 : '');
  document.getElementById('goal-week').value = shown(goals.week);
  document.getElementById('goal-month').value = shown(goals.month);
  goalsForm.hidden = false;
  document.getElementById('goals-edit').hidden = true;
  document.getElementById('goal-week').focus();
};
const closeGoalsForm = () => {
  goalsForm.hidden = true;
  document.getElementById('goals-edit').hidden = false;
};
document.getElementById('goals-cancel').onclick = closeGoalsForm;
goalsForm.onsubmit = async e => {
  e.preventDefault();
  try {
    goals = await Store.saveGoals({
      week: Units.fromUnit(Number(document.getElementById('goal-week').value)) / 1000 || null,
      month: Units.fromUnit(Number(document.getElementById('goal-month').value)) / 1000 || null,
    });
    goalsMet = {};  // a new target isn't "reaching" it
    closeGoalsForm();
    renderGoals();
  } catch (err) {
    alert(err.message);
  }
};
