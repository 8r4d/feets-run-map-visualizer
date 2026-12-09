// Notes on activities, routes, streets, neighbourhoods and map pins, and the Notebook.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Notes ---
// Dated entries about things: activities, saved routes, streets,
// neighbourhoods, and map notes (pins of their own, anywhere). Each thing's
// notes open in one dialog, from its popup or list; the Notebook in the
// sidebar lists them all, to search and go back to. Notes are private unless
// ticked Shared: then viewers see them, and view links too on shared routes
// and map notes (the server sends each only what they may see).
let notes = [];  // as from Store.notes(), newest first
let notesOn = null;   // the thing whose notes are open: { target, label, lat, lon }
let editingNote = null;
let placingNote = false;
let notePinLayer = null;
const notesDialog = document.getElementById('notes-dialog');
const notesForm = document.getElementById('notes-form');
const NOTE_KINDS = { track: t('Activity'), route: t('Saved route'), street: t('Street'), way: t('Street'), hood: t('Neighbourhood'), pin: t('Map note') };
const noteKind = target => target.slice(0, target.indexOf(':'));
const notesFor = target => notes.filter(n => n.target === target);
const byNoteDate = (a, b) => b.on.localeCompare(a.on) || b.id - a.id;
let notePins = true;
try { notePins = localStorage.getItem('feets-note-pins') !== 'off'; } catch {}

// A button that opens a thing's notes: "Notes (2)", or "Add a note" when it
// has none. Kept up to date by notesChanged, through data-note-target. Viewers
// only get one when there's something to read.
function notesButton(info, className = 'link-button') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.dataset.noteTarget = info.target;
  button.onclick = () => {
    map.closePopup();
    openNotes(typeof info.get === 'function' ? info.get() : info);
  };
  labelNotesButton(button);
  return button;
}

function labelNotesButton(button) {
  const n = notesFor(button.dataset.noteTarget).length;
  button.textContent = n ? t('Notes ({n})', { n }) : t('Add a note');
  button.hidden = !n && readOnly();
  button.dispatchEvent(new Event('notes-labelled'));  // for a button that shows it more briefly
}

// Where things are, to go back to them from the notebook.
const trackNoteInfo = track => ({ target: `track:${track.id}`, label: track.name, lat: track.segments[0]?.[0]?.[0], lon: track.segments[0]?.[0]?.[1] });
const routeNoteInfo = r => {
  const first = routePoints(r.data)[0] || [];
  return { target: `route:${r.id}`, label: r.name, lat: first[0], lon: first[1] };
};
function hoodNoteInfo(hood) {
  const points = hood.lines.flat();
  const lats = points.map(p => p[0]), lons = points.map(p => p[1]);
  return { target: `hood:${hood.name}`, label: hood.name,
    lat: (Math.min(...lats) + Math.max(...lats)) / 2, lon: (Math.min(...lons) + Math.max(...lons)) / 2 };
}

function openNotes(info) {
  notesOn = info;
  editingNote = null;
  notesForm.reset();
  renderNotes();
  if (!notesDialog.open) notesDialog.showModal();
}

function renderNotes() {
  const on = notesOn;
  const mine = notesFor(on.target);
  const pin = noteKind(on.target) === 'pin';
  const label = mine[0] && pin ? mine[0].label : on.label;
  document.getElementById('notes-title').textContent = label || t('A new map note');
  document.getElementById('notes-kind').textContent = NOTE_KINDS[noteKind(on.target)];
  document.getElementById('notes-rename').hidden = !pin || !mine.length || readOnly();
  document.getElementById('notes-none').hidden = mine.length > 0;
  document.getElementById('notes-list').replaceChildren(...mine.map(n => {
    const li = document.createElement('li');
    li.classList.toggle('editing', editingNote === n);
    li.innerHTML = '<div class="note-head"><time></time><span class="note-shared" hidden></span><span class="actions"></span></div><p></p>';
    li.querySelector('time').textContent = dayText(dayStart(n.on));
    li.querySelector('time').dateTime = n.on;
    const shared = li.querySelector('.note-shared');
    shared.hidden = !n.shared || readOnly();
    shared.textContent = t('Shared');
    li.querySelector('p').textContent = n.text;
    if (!readOnly()) {
      const actions = li.querySelector('.actions');
      const action = (text, onclick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'link-button';
        button.textContent = text;
        button.onclick = onclick;
        actions.append(button);
      };
      action(t('Edit'), () => {
        editingNote = n;
        document.getElementById('notes-text').value = n.text;
        document.getElementById('notes-on').value = n.on;
        document.getElementById('notes-shared').checked = n.shared;
        renderNotes();
        document.getElementById('notes-text').focus();
      });
      action(t('Delete'), () => deleteNote(n));
    }
    return li;
  }));
  // The form: hidden for viewers; a new map note needs a name first.
  notesForm.hidden = readOnly();
  const naming = pin && !mine.length;
  document.getElementById('notes-name-row').hidden = !naming;
  document.getElementById('notes-name').required = naming;
  const date = document.getElementById('notes-on');
  if (!date.value) date.value = dateValue(Date.now());
  document.getElementById('notes-save').textContent = editingNote ? t('Save changes') : t('Add note');
  document.getElementById('notes-cancel-edit').hidden = !editingNote;
}

notesForm.onsubmit = async e => {
  e.preventDefault();
  const on = notesOn;
  const fields = {
    text: document.getElementById('notes-text').value.trim(),
    on: document.getElementById('notes-on').value,
    shared: document.getElementById('notes-shared').checked,
  };
  if (!fields.text) return;
  const pinName = document.getElementById('notes-name').value.trim();
  const label = noteKind(on.target) === 'pin' ? (notesFor(on.target)[0]?.label || pinName) : on.label;
  try {
    const saved = await Store.saveNote(editingNote ? { id: editingNote.id, ...fields }
      : { target: on.target, label, lat: on.lat, lon: on.lon, ...fields });
    notes = [saved, ...notes.filter(n => n.id !== saved.id)].sort(byNoteDate);
    editingNote = null;
    notesForm.reset();
    renderNotes();
    notesChanged();
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('notes-cancel-edit').onclick = () => {
  editingNote = null;
  notesForm.reset();
  renderNotes();
};
document.getElementById('notes-close').onclick = () => notesDialog.close();
notesDialog.onclick = e => { if (e.target === notesDialog) notesDialog.close(); };

document.getElementById('notes-rename').onclick = async () => {
  const on = notesOn;
  const name = await askName(t('Rename this map note'), notesFor(on.target)[0].label, t('Save'));
  if (!name) return;
  try {
    await Store.relabelNotes(on.target, name);
    notes = notes.map(n => (n.target === on.target ? { ...n, label: name } : n));
    notesDialog.open || notesDialog.showModal();  // askName's dialog may have closed it
    renderNotes();
    notesChanged();
  } catch (err) {
    alert(err.message);
  }
};

async function deleteNote(n) {
  if (!confirm(t('Delete this note?'))) return;
  try {
    await Store.deleteNote(n.id);
    notes = notes.filter(o => o.id !== n.id);
    if (editingNote === n) editingNote = null;
    renderNotes();
    notesChanged();
  } catch (err) {
    alert(err.message);
  }
}

// After notes change: the notebook, the map notes' pins, and every notes button showing.
function notesChanged() {
  renderNotebook();
  drawNotePins();
  document.querySelectorAll('[data-note-target]').forEach(labelNotesButton);
  renderList();
}

// Map notes: a pin for each, at the spot it was put, on every mode's map.
function drawNotePins() {
  if (notePinLayer) notePinLayer.remove();
  notePinLayer = null;
  if (!notePins) return;
  const pins = new Map();
  for (const n of notes) if (noteKind(n.target) === 'pin' && n.lat !== null && !pins.has(n.target)) pins.set(n.target, n);
  if (!pins.size) return;
  notePinLayer = L.layerGroup();
  for (const n of pins.values()) {
    L.marker([n.lat, n.lon], {
      title: n.label,
      zIndexOffset: 250,
      icon: L.divIcon({ className: 'note-pin', iconSize: [24, 24], html: '<span>📝</span>' }),
    }).on('click', () => openNotes({ target: n.target, label: n.label, lat: n.lat, lon: n.lon })).addTo(notePinLayer);
  }
  notePinLayer.addTo(map);
}

const notebookPins = document.getElementById('notebook-pins');
notebookPins.checked = notePins;
notebookPins.onchange = () => {
  notePins = notebookPins.checked;
  try { localStorage.setItem('feets-note-pins', notePins ? 'on' : 'off'); } catch {}
  drawNotePins();
};

// The Notebook: every note, newest first, narrowed by the search and the
// kind menu. Clicking one goes to what it's about and opens its notes.
const NOTEBOOK_MAX = 200;
const notebookSearch = document.getElementById('notebook-search');
const notebookKind = document.getElementById('notebook-kind');
notebookSearch.oninput = () => renderNotebook();
notebookKind.onchange = () => renderNotebook();

function renderNotebook() {
  const box = document.getElementById('notebook');
  box.hidden = !currentUser || publicView() || (readOnly() && !notes.length);
  box.querySelector('.count').textContent = notes.length ? `(${notes.length})` : '';
  const words = notebookSearch.value.toLowerCase().split(/\s+/).filter(Boolean);
  const kind = notebookKind.value;
  const found = notes.filter(n => {
    const k = noteKind(n.target);
    if (kind && (kind === 'street' ? k !== 'street' && k !== 'way' : k !== kind)) return false;
    const text = `${n.label} ${n.text}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
  document.getElementById('notebook-list').replaceChildren(...found.slice(0, NOTEBOOK_MAX).map(n => {
    const li = document.createElement('li');
    li.innerHTML = '<button class="link-button name" type="button"></button><small></small><p></p>';
    li.querySelector('.name').textContent = n.label;
    li.querySelector('.name').title = t('Go to it and open its notes');
    li.querySelector('.name').onclick = () => goToNotes(n);
    li.querySelector('small').textContent = `${dayText(dayStart(n.on))} · ${NOTE_KINDS[noteKind(n.target)]}`;
    li.querySelector('p').textContent = n.text.length > 160 ? n.text.slice(0, 160).trimEnd() + '…' : n.text;
    return li;
  }));
  const empty = document.getElementById('notebook-empty');
  empty.textContent = !notes.length
    ? t('Write notes on activities, saved routes, streets and neighbourhoods from their popups, or add a map note anywhere.')
    : found.length > NOTEBOOK_MAX ? t('The newest {n} shown: search to find older ones.', { n: NOTEBOOK_MAX })
      : found.length ? '' : t('No notes match.');
  empty.hidden = !empty.textContent;
  document.getElementById('notebook-add').hidden = readOnly();
}

// Goes to what a note is about (the activity, the route, or the spot) and opens its notes.
function goToNotes(n) {
  const [kind, id] = [noteKind(n.target), Number(n.target.slice(n.target.indexOf(':') + 1))];
  const entry = kind === 'track' && loaded.get(id);
  const route = kind === 'route' && routes.find(r => r.id === id);
  map.invalidateSize();
  if (entry) {
    if (mapMode !== 'tracks' && mapMode !== 'heatmap') setMode('tracks');
    if (!entry.track.visible) setVisible(id, true);
    map.fitBounds(entry.layer.getBounds(), { padding: [30, 30] });
    openNotes(trackNoteInfo(entry.track));
    return;
  }
  if (route) {
    setMode('plan');
    openRoute(route);
    openNotes(routeNoteInfo(route));
    return;
  }
  if (n.lat !== null) map.setView([n.lat, n.lon], Math.max(map.getZoom(), 16));
  openNotes({ target: n.target, label: n.label, lat: n.lat, lon: n.lon });
}

// + Add a map note: the next click on the map puts it there. Esc, or the
// button again, stops.
const notebookAdd = document.getElementById('notebook-add');
function stopPlacingNote() {
  if (!placingNote) return;
  placingNote = false;
  map.getContainer().classList.remove('placing-start');
  notebookAdd.textContent = t('+ Add a map note');
}
notebookAdd.onclick = () => {
  if (placingNote) {
    stopPlacingNote();
    return;
  }
  placingNote = true;
  map.getContainer().classList.add('placing-start');
  notebookAdd.textContent = t('Click the map where it is (Esc to stop)');
};
document.addEventListener('keydown', e => { if (e.key === 'Escape') stopPlacingNote(); });

function placeNote(latlng) {
  stopPlacingNote();
  const key = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => (b % 36).toString(36)).join('');
  openNotes({ target: `pin:${key}`, label: '', lat: latlng.lat, lon: latlng.lng });
  document.getElementById('notes-name').focus();
}

async function loadNotes() {
  try {
    notes = await Store.notes();
  } catch {
    notes = [];
  }
  notesChanged();
}

map.on('click', e => {
  if (placingNote) {
    placeNote(e.latlng);
    return;
  }
  if (placingStart) {
    placeStart(e.latlng);
    return;
  }
  if (!planMode || publicView()) return;
  const p = snapClick(e.latlng);
  if (p) addWaypoint(p);
});

document.getElementById('plan-undo').onclick = () => {
  if (plan.waypoints.length) removeWaypoint(plan.waypoints.length - 1);
};
document.getElementById('plan-loop').onclick = () => addWaypoint([...plan.waypoints[0]]);
// The same route the other way round. The elevation is flipped here rather
// than looked up again; the climb changes, as what went down now goes up.
document.getElementById('plan-reverse').onclick = () => {
  const elevation = planElevation && planElevation.profile;
  plan.waypoints.reverse();
  plan.legs = plan.legs.reverse().map(leg => [...leg].reverse());
  plan.straight.reverse();
  planChanged();
  if (elevation) {
    const total = elevation[elevation.length - 1][0];
    const profile = elevation.map(([d, m]) => [Math.round((total - d) * 1000) / 1000, m]).reverse();
    clearTimeout(elevationTimer);
    elevationRun++;
    planElevation = { ...planElevation, profile, climb: Math.round(Elevation.climb(profile.map(p => p[1]))) };
    renderPlan();
  }
};
document.getElementById('plan-clear').onclick = () => {
  if (mayDiscard()) resetPlan();
};
document.getElementById('plan-gpx').onclick = () => downloadRoute(plan.name || t('feets route'), plan);
// Asks for a name in a small dialog; resolves to the trimmed name, or null if cancelled.
// suggestions: names to offer as you type.
function askName(title, value, okLabel, suggestions = []) {
  const dialog = document.getElementById('name-dialog');
  const input = document.getElementById('name-dialog-input');
  document.getElementById('name-dialog-title').textContent = title;
  document.getElementById('name-dialog-ok').textContent = okLabel;
  document.getElementById('name-dialog-list').replaceChildren(...suggestions.map(name => {
    const option = document.createElement('option');
    option.value = name;
    return option;
  }));
  input.value = value;
  dialog.returnValue = '';
  dialog.showModal();
  input.select();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok' && input.value.trim() ? input.value.trim() : null);
    }, { once: true });
  });
}

async function renameRoute(r) {
  const name = await askName(t('Rename route'), r.name, t('Rename'));
  if (!name || name === r.name) return;
  try {
    const saved = await Store.renameRoute(r.id, name);
    routes = routes.map(o => (o.id === saved.id ? saved : o));
    if (plan.id === saved.id) plan.name = saved.name;
    renderPlan();
  } catch (err) {
    alert(err.message);
  }
}

// "Make a loop": a loop of about the chosen length (see Planner.explore),
// through streets the tracks on the map haven't covered, or with "Through
// streets I haven't run" unticked, over any streets. It starts at
// the route's first point if there is one, else where you are if the ⌖ dot is
// in view, else the middle of the map. The result is an ordinary route to
// edit, save or download.
const exploreKm = document.getElementById('explore-km');
const exploreWithin = document.getElementById('explore-within');
// Its length is in the chosen units (see units.js), and each unit remembers its own.
const EXPLORE_KEY = Units.miles ? 'feets-explore-mi' : 'feets-explore-km';
if (Units.miles) Object.assign(exploreKm, { value: 3, max: 40 });
try { exploreKm.value = localStorage.getItem(EXPLORE_KEY) || exploreKm.value; } catch {}
// Complexity, 1 (a simple loop through a stretch or two) to 5 (as many unrun streets as fit).
const exploreLevel = document.getElementById('explore-level');
try { exploreLevel.value = localStorage.getItem('feets-explore-level') || exploreLevel.value; } catch {}
exploreLevel.onchange = () => {
  try { localStorage.setItem('feets-explore-level', exploreLevel.value); } catch {}
};
// Whether to go for unrun streets, or make a loop over any; and, going for
// unrun ones, whether to favour finishing streets already started.
const exploreUnrun = document.getElementById('explore-unrun');
const exploreFinish = document.getElementById('explore-finish');
try { exploreUnrun.checked = localStorage.getItem('feets-explore-unrun') !== 'off'; } catch {}
try { exploreFinish.checked = localStorage.getItem('feets-explore-finish') === 'on'; } catch {}
const syncFinish = () => { exploreFinish.disabled = !exploreUnrun.checked; };
syncFinish();
exploreUnrun.onchange = () => {
  try { localStorage.setItem('feets-explore-unrun', exploreUnrun.checked ? 'on' : 'off'); } catch {}
  syncFinish();
};
exploreFinish.onchange = () => {
  try { localStorage.setItem('feets-explore-finish', exploreFinish.checked ? 'on' : 'off'); } catch {}
};
// For groups: no dead ends or doubling back (see Planner.explore).
const exploreGroup = document.getElementById('explore-group');
try { exploreGroup.checked = localStorage.getItem('feets-explore-group') === 'on'; } catch {}
exploreGroup.onchange = () => {
  try { localStorage.setItem('feets-explore-group', exploreGroup.checked ? 'on' : 'off'); } catch {}
};
// Kinds of street: any, prefer paths and trails, or roads only (see Planner.explore).
const exploreStreets = document.getElementById('explore-streets');
try { exploreStreets.value = localStorage.getItem('feets-explore-streets') || 'any'; } catch {}
if (exploreStreets.selectedIndex < 0) exploreStreets.value = 'any';
exploreStreets.onchange = () => {
  try { localStorage.setItem('feets-explore-streets', exploreStreets.value); } catch {}
};
// Hills: 'any', 'flat' or 'hilly' (heights come from Elevation.grid).
// Finish: 'start' for a loop, or 'last' to end at the route's last point.
for (const [id, key, fallback] of [['explore-hills', 'feets-explore-hills', 'any'], ['explore-end', 'feets-explore-end', 'start']]) {
  const select = document.getElementById(id);
  try { select.value = localStorage.getItem(key) || fallback; } catch {}
  if (select.selectedIndex < 0) select.value = fallback;
  select.onchange = () => {
    try { localStorage.setItem(key, select.value); } catch {}
  };
}
const exploreHills = document.getElementById('explore-hills');
const exploreEnd = document.getElementById('explore-end');

// Heights of the graph's points for "Hills": a coarse grid looked up around
// the start (and finish), out as far as the route can go. Resolves to a
// Float32Array over the graph's points, or rejects if no heights could be had.
async function routeHeights(g, points, budget) {
  const reach = budget / 2 / 111320;  // degrees of latitude
  const lats = points.map(p => p[0]), lons = points.map(p => p[1]);
  const kx = Math.cos(lats[0] * Math.PI / 180);
  const heightAt = await Elevation.grid(
    Math.min(...lats) - reach, Math.min(...lons) - reach / kx, Math.max(...lats) + reach, Math.max(...lons) + reach / kx);
  const heights = new Float32Array(g.lat.length);
  for (let i = 0; i < heights.length; i++) heights[i] = heightAt(g.lat[i], g.lon[i]);
  return heights;
}

// Stay within: '' for anywhere, 'a:ID' for an area, 'h:ID:N,M,…' for some of
// its neighbourhoods, 'm:ID,ID,…' for any of several areas. The menu picks
// the area, or "several areas", and the ticks under it the neighbourhoods
// (none ticked is the whole area) or the areas. Filled in, and the saved
// choice set, with the areas (see fillAreaSelect).
let withinValue = '';
const withinTicks = document.getElementById('explore-within-ticks');

// A Stay within value's areas, and the neighbourhoods of a single one (null
// for all of it); null for anywhere or an area that's gone. Several areas
// with none ticked yet is { several: true, areas: [] }.
function parseWithin(value) {
  const [kind, id, list] = (value || '').split(':');
  const numbers = text => [...new Set((text || '').split(',').filter(Boolean).map(Number))];
  if (kind === 'm') {
    const ids = numbers(id).map(String);
    return { several: true, areas: areas.filter(a => ids.includes(String(a.id))), hoods: null };
  }
  const area = areas.find(a => String(a.id) === id);
  if (!area || (kind !== 'a' && kind !== 'h')) return null;
  const count = area.data.hoods.length;
  const hoods = kind === 'h' ? numbers(list).filter(i => Number.isInteger(i) && i >= 0 && i < count).sort((a, b) => a - b) : [];
  return { several: false, areas: [area], hoods: hoods.length ? hoods : null };
}

// Where a Stay within value is, for messages: the areas, or the neighbourhoods.
function withinName(value) {
  const w = parseWithin(value);
  if (!w || !w.areas.length) return '';
  const [area] = w.areas;
  const names = w.hoods ? w.hoods.map(i => area.data.hoods[i].name) : w.areas.map(a => a.name);
  if (names.length <= 3) return names.join(', ');
  return w.hoods ? t('{n} neighbourhoods of {area}', { n: names.length, area: area.name }) : t('{n} areas', { n: names.length });
}

// Sets Stay within, and (unless just filling the menu in) remembers it.
function setWithin(value, save = true) {
  const w = parseWithin(value);
  withinValue = !w ? ''
    : w.several ? `m:${w.areas.map(a => a.id).join(',')}`
    : w.hoods ? `h:${w.areas[0].id}:${w.hoods.join(',')}` : `a:${w.areas[0].id}`;
  if (save) try { localStorage.setItem('feets-explore-within', withinValue); } catch {}
  exploreWithin.value = !w ? '' : w.several ? 'm' : `a:${w.areas[0].id}`;
  if (exploreWithin.selectedIndex < 0) exploreWithin.value = '';
  // To tick: every area, or the one area's neighbourhoods.
  const choices = !w ? []
    : w.several ? menuAreas.map(([a, label]) => [a.id, label])
    : w.areas[0].data.hoods.map((h, i) => [i, h.name]);
  const ticked = !w ? [] : w.several ? w.areas.map(a => a.id) : w.hoods || [];
  withinTicks.hidden = !choices.length;
  withinTicks.querySelector('summary').textContent = !w ? ''
    : w.several ? (ticked.length > 1 ? t('{n} areas ticked', { n: ticked.length }) : ticked.length ? t('1 area ticked') : t('Tick the areas to stay in'))
    : ticked.length ? t('Only {n} of its {total} neighbourhoods', { n: ticked.length, total: choices.length })
    : t('All its neighbourhoods');
  fillTicks(withinTicks.querySelector('.tick-list'), choices, ticked);
  summarizeExplore();
}

// "Several areas" starts with the area that was picked, if one was, and opens
// the list to tick more.
exploreWithin.onchange = () => {
  if (exploreWithin.value !== 'm') return setWithin(exploreWithin.value);
  setWithin(`m:${withinValue.startsWith('m:') ? withinValue.slice(2) : withinValue.split(':')[1] || ''}`);
  withinTicks.open = true;
};
withinTicks.addEventListener('change', () => {
  const ticked = tickedIn(withinTicks.querySelector('.tick-list'));
  const [kind, id] = withinValue.split(':');
  setWithin(kind === 'm' ? `m:${ticked}` : ticked ? `h:${id}:${ticked}` : `a:${id}`);
});

// The Options box: remembers whether it was left open, and while closed its
// heading lists the options that aren't at their usual settings.
const exploreOptions = document.getElementById('explore-options');
try { exploreOptions.open = localStorage.getItem('feets-explore-options') === 'open'; } catch {}
exploreOptions.addEventListener('toggle', () => {
  try { localStorage.setItem('feets-explore-options', exploreOptions.open ? 'open' : 'closed'); } catch {}
});

function summarizeExplore() {
  const text = select => select.selectedOptions[0] ? select.selectedOptions[0].text.replace(/^[\s\u00a0\u2013·]+/, '') : '';
  const level = Number(exploreLevel.value);
  const parts = [
    !exploreUnrun.checked && t('any streets'),
    exploreUnrun.checked && exploreFinish.checked && t('finish started'),
    exploreGroup.checked && t('for groups'),
    level !== 3 && (level < 3 ? t('simpler') : t('more thorough')),
    exploreHeading.value !== '' && t('heading {direction}', { direction: text(exploreHeading) }),
    exploreStreets.value !== 'any' && text(exploreStreets),
    exploreHills.value !== 'any' && text(exploreHills),
    exploreEnd.value !== 'start' && t('finish at last point'),
    withinName(withinValue) && t('in {name}', { name: withinName(withinValue) }),
  ].filter(Boolean);
  document.getElementById('explore-summary').textContent = parts.length ? `· ${parts.join(', ')}` : '';
}
document.getElementById('plan-explore').addEventListener('change', summarizeExplore);
document.getElementById('plan-explore').addEventListener('input', summarizeExplore);

// A made route only has points where it joins and leaves each stretch, and
// dragging one reroutes both its legs the shortest way. So each leg gets a
// point about every HANDLE_EVERY metres (none within HANDLE_GAP of a point it
// has): the same route, with handles that each move just a short piece of it.
const HANDLE_EVERY = 400, HANDLE_GAP = 150;

function withHandles(waypoints, legs) {
  const out = { waypoints: [waypoints[0]], legs: [] };
  legs.forEach((leg, i) => {
    const length = lineMetres(leg);
    const pieces = Math.max(1, Math.round(length / HANDLE_EVERY));
    let from = 0, along = 0, next = length / pieces;
    for (let k = 1; k < leg.length - 1; k++) {
      along += Planner.distance(...leg[k - 1], ...leg[k]);
      if (along >= next && along > HANDLE_GAP && length - along > HANDLE_GAP) {
        out.legs.push(leg.slice(from, k + 1));
        out.waypoints.push(leg[k]);
        from = k;
        next += length / pieces;
      }
    }
    out.legs.push(leg.slice(from));
    out.waypoints.push(waypoints[i + 1]);
  });
  return out;
}

// The street points a loop may use with "Stay within" set: a Uint8Array over
// the graph's points, with its name; null for anywhere. Kept until the graph
// or the choice changes.
// (Also used by GPS art, with its own choice of area.)
const withinCache = new WeakMap();  // graph -> Map(value -> mask)
const SCRAP = 0.1;  // a piece under this share of the biggest is a scrap
function withinMask(g, value = withinValue) {
  if (!value) return null;
  if (!withinCache.has(g)) withinCache.set(g, new Map());
  const cached = withinCache.get(g).get(value);
  if (cached) return cached;
  const w = parseWithin(value);
  if (!w || !w.areas.length) return null;
  const [area] = w.areas, { hoods } = w;
  const inside = hoods ? (la, lo) => hoods.some(h => OSM.inHood(area, h, la, lo))
    : (la, lo) => w.areas.some(a => OSM.inArea(a, la, lo));
  const allowed = new Uint8Array(g.lat.length);
  for (let i = 0; i < allowed.length; i++) allowed[i] = inside(g.lat[i], g.lon[i]) ? 1 : 0;
  // Only the biggest connected piece: streets along the edge can leave scraps
  // inside that join nothing else, and a loop can't start from one of those.
  const piece = new Int32Array(allowed.length).fill(-1);
  const sizes = [];
  for (let i = 0; i < allowed.length; i++) {
    if (!allowed[i] || piece[i] >= 0) continue;
    const id = sizes.length, stack = [i];
    piece[i] = id;
    let size = 0;
    while (stack.length) {
      const a = stack.pop();
      size++;
      const edges = g.adj[a];
      for (let k = 0; k < edges.length; k += 3) {
        const b = edges[k];
        if (allowed[b] && piece[b] < 0) {
          piece[b] = id;
          stack.push(b);
        }
      }
    }
    sizes.push(size);
  }
  // Several neighbourhoods or areas apart from each other: each of them that's
  // more than a scrap, so a loop can start in any (and stays in the one it starts in).
  const most = Math.max(...sizes), biggest = sizes.indexOf(most);
  const several = (hoods || w.areas).length > 1;
  const keep = sizes.map((size, k) => k === biggest || (several && size >= most * SCRAP));
  for (let i = 0; i < allowed.length; i++) allowed[i] = allowed[i] && keep[piece[i]] ? 1 : 0;
  const mask = { allowed, name: withinName(value) };
  withinCache.get(g).set(value, mask);
  return mask;
}

// The allowed point nearest to [lat, lon], or -1 if none is.
function nearestAllowed(g, allowed, [la, lo]) {
  let best = -1, bestD = Infinity;
  for (let i = 0; i < allowed.length; i++) {
    if (!allowed[i]) continue;
    const d = Planner.distance(la, lo, g.lat[i], g.lon[i]);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
// Heading: favour streets that lie this way from the start (degrees, '' for any).
const exploreHeading = document.getElementById('explore-heading');
try { exploreHeading.value = localStorage.getItem('feets-explore-heading') || ''; } catch {}
if (exploreHeading.selectedIndex < 0) exploreHeading.value = '';
exploreHeading.onchange = () => {
  try { localStorage.setItem('feets-explore-heading', exploreHeading.value); } catch {}
};
summarizeExplore();

document.getElementById('plan-explore').onsubmit = async e => {
  e.preventDefault();
  const target = Number(exploreKm.value);
  if (!(target > 0)) return;
  try { localStorage.setItem(EXPLORE_KEY, exploreKm.value); } catch {}
  if (!areas.length) {
    planStatus.textContent = t('Add an area in Road Fill first: routes follow its streets.');
    return;
  }
  // Finishing elsewhere: from the route's first point to its last.
  const oneWay = exploreEnd.value === 'last';
  if (oneWay && plan.waypoints.length < 2) {
    planStatus.textContent = t('To finish somewhere else, click the map for a start and then a finish, then Make a loop.');
    return;
  }
  const here = lastFix && map.getBounds().contains(lastFix);
  const [from, where] = plan.waypoints.length ? [plan.waypoints[0], t('the first point')]
    : here ? [[lastFix.lat, lastFix.lng], t('you')] : [[map.getCenter().lat, map.getCenter().lng], t('the middle of the map')];
  const to = oneWay ? plan.waypoints[plan.waypoints.length - 1] : null;
  const g = planGraph();
  const within = withinMask(g);
  let start = Planner.snap(g, from);
  let end = oneWay ? Planner.snap(g, to) : start;
  let startNote = '';
  // Outside "Stay within": from (and to) its nearest point instead.
  if (within && (start < 0 || !within.allowed[start])) {
    start = nearestAllowed(g, within.allowed, from);
    startNote = ' ' + t('It starts from the nearest point in {name}.', { name: within.name });
  }
  if (within && oneWay && (end < 0 || !within.allowed[end])) {
    end = nearestAllowed(g, within.allowed, to);
    startNote += ' ' + t('It finishes at the nearest point in {name}.', { name: within.name });
  }
  if (!oneWay) end = start;
  if (start < 0 || end < 0) {
    planStatus.textContent = within ? t('{name} has no streets to make a loop on.', { name: within.name }) : t("There's no street of your areas near {where}.", { where });
    return;
  }
  // Just a start and a finish to go between isn't a route to lose.
  if (!(oneWay && plan.waypoints.length === 2) && !mayDiscard()) return;
  const button = document.getElementById('explore');
  button.disabled = true;
  // Any streets: the same search, aiming for every street rather than just the unrun ones.
  const unrun = exploreUnrun.checked;
  const looking = unrun ? t('Looking for new streets…') : t('Looking for a loop…');
  planStatus.textContent = looking;
  try {
    // Hills need heights, looked up first; without them it plans anyway.
    let heights = null, hillNote = '';
    if (exploreHills.value !== 'any') {
      planStatus.textContent = t('Looking up hills…');
      try {
        heights = await routeHeights(g, [[g.lat[start], g.lon[start]], [g.lat[end], g.lon[end]]], Units.fromUnit(target));
      } catch (err) {
        hillNote = ' ' + t("Hills weren't taken into account: {message}.", { message: err.message });
      }
      planStatus.textContent = looking;
    }
    const chains = Planner.chains(g, areas, area => {
      const { visited, fraction } = trackCoverage(area);
      return unrun ? { visited, fraction } : { visited: new Uint8Array(visited.length), fraction: new Float64Array(fraction.length) };
    });
    const found = await Planner.explore(g, start, chains, Units.fromUnit(target), (i, n) => {
      planStatus.textContent = `${looking} ` + t('(step {n} of {total})', { n: i, total: n });
    }, Number(exploreLevel.value), exploreHeading.value === '' ? null : Number(exploreHeading.value), {
      allowed: within && within.allowed,
      streets: exploreStreets.value,
      finish: unrun && exploreFinish.checked,
      heights,
      hills: exploreHills.value,
      group: exploreGroup.checked,
      end,
    });
    if (!found) {
      const inside = within ? ' ' + t('inside {name}', { name: within.name }) : '';
      const shape = oneWay ? t('route from {where} to your last point', { where }) : t('loop from {where}', { where });
      const length = `${target} ${Units.unit}`;
      planStatus.textContent = unrun
        ? t('No new streets{inside} fit in a {length} {shape}. Try a longer one, or fewer options.', { inside, length, shape })
        : t('No {length} {shape} fits{inside}. Try a longer one, or fewer options.', { inside, length, shape });
      return;
    }
    resetPlan();
    const handles = withHandles(found.waypoints, found.legs);
    Object.assign(plan, {
      waypoints: handles.waypoints, legs: handles.legs, straight: handles.legs.map(() => false),
      name: (unrun ? t('New streets, {length}') : oneWay ? t('Route, {length}') : t('Loop, {length}')).replace('{length}', `${target} ${Units.unit}`),
    });
    planChanged();
    const way = exploreHeading.value === '' ? '' : ' ' + t('heading {direction}', { direction: exploreHeading.selectedOptions[0].text });
    const what = oneWay ? t('A route{way} from {where} to your last point.', { way, where }) : t('A loop{way} from {where}.', { way, where });
    planStatus.textContent = (found.widened && way
      ? (unrun ? t("There wasn't much new street{way} from {where}, so this goes wider.", { way, where })
        : t("There wasn't much room{way} from {where}, so this goes wider.", { way, where }))
      : what) + startNote + hillNote + ' ' + t('Change it like any route: drag points, or click them to remove them.');
    map.fitBounds(L.latLngBounds(routePoints(plan)), { padding: [40, 40], maxZoom: 17 });
  } finally {
    button.disabled = false;
  }
};

document.getElementById('plan-streets').checked = planStreets;
document.getElementById('plan-streets').onchange = e => {
  planStreets = e.target.checked;
  try { localStorage.setItem('feets-plan-streets', planStreets ? 'on' : 'off'); } catch {}
  syncLayers();
};

// A route you opened is saved over under its name (and stays shared or
// private); a new one asks for a name, and whether it's private. That box
// starts as it was left last time.
const privateBox = document.getElementById('name-dialog-private');
try { privateBox.firstElementChild.checked = localStorage.getItem('feets-route-private') === 'yes'; } catch {}
document.getElementById('plan-save').onclick = async () => {
  let name = plan.name;
  if (!plan.id) {
    privateBox.hidden = false;
    name = await askName(t('Save route'), plan.name || t('Route {date}', { date: new Date().toLocaleDateString() }), t('Save'));
    privateBox.hidden = true;
  }
  if (!name) return;
  const isPrivate = privateBox.firstElementChild.checked;
  try { localStorage.setItem('feets-route-private', isPrivate ? 'yes' : 'no'); } catch {}
  try {
    const saved = await Store.saveRoute({
      id: plan.id, name, distance: lineMetres(routePoints(plan)), ...(plan.id ? {} : { private: isPrivate }),
      data: {
        waypoints: plan.waypoints, legs: plan.legs, straight: plan.straight,
        // Kept with the route if the lookup has finished; otherwise it's looked up when opened.
        ...(planElevation && planElevation.profile ? { elevation: planElevation } : {}),
      },
    });
    routes = [saved, ...routes.filter(r => r.id !== saved.id)];
    Object.assign(plan, { id: saved.id, name: saved.name, dirty: false });
    planStatus.textContent = t('Saved "{name}".', { name: saved.name });
    renderPlan();
  } catch (err) {
    alert(err.message);
  }
};

for (const button of document.querySelectorAll('#mode button')) {
  button.onclick = () => setMode(button.dataset.mode);
}
let startMode = 'tracks';
try {
  const saved = localStorage.getItem('feets-mode');
  if (['heatmap', 'fog', 'streets', 'plan'].includes(saved)) startMode = saved;
} catch {}
setMode(startMode);
