// Streets mode: street coverage of your areas.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Streets mode: street coverage ---
// Pick an OSM area (e.g. a neighbourhood); its roads, paths and trails are
// coloured by how much of each the tracks on the map have covered.
// osm.js fetches areas, coverage.js does the matching.
const STREET_COLORS = { done: '#2e9e44', started: '#f0a020', todo: '#d64545', unrunnable: '#8a8a8a' };
const CAT_LABELS = { road: t('Roads'), path: t('Paths'), trail: t('Trails') };
const CAT_NAMES = { road: t('road'), path: t('path'), trail: t('trail') };
// What a street with no name is called.
const UNNAMED = { road: t('Unnamed road'), path: t('Unnamed path'), trail: t('Unnamed trail') };
// The box for naming one, or renaming it.
const NAME_THIS = { road: t('Name this road'), path: t('Name this path'), trail: t('Name this trail') };
const RENAME_THIS = { road: t('Rename this road'), path: t('Rename this path'), trail: t('Rename this trail') };
const TODO_LIMIT = 30;
const streetRenderer = L.canvas({ padding: 0.5, tolerance: 5 });
const areaSelect = document.getElementById('area-select');
const areaStatus = document.getElementById('area-status');
let areas = [];
let menuAreas = [];      // [area, its label in the menus], in menu order (see fillAreaSelect)
let activeArea = null;   // { area, prep }
let coverage = null;     // { result, summary }
// Several areas, coloured in together with no totals: [{ area, prep }],
// biggest first, and their coverage { results, tracks }.
let severalAreas = null;
let severalCoverage = null;
let streetsChoice = '';  // what Streets shows: an area's id, or 'm:ID,ID,…' for several
let streetLayer = null;
let streetLines = new Map();  // the active area's street index -> its lines on the map
let highlightLayer = null;
let coverageTimer = null;

const areaKind = level => (level <= 8 ? 'district' : level === 9 ? 'community' : level === 10 ? 'neighbourhood' : 'sub-area');
const km = m => Units.short(m);  // "450 m", "3.2 km", "12 km"; in miles "350 ft", "2.1 mi"
const streetColor = f => (Coverage.isDone(f) ? STREET_COLORS.done : f > 0.05 ? STREET_COLORS.started : STREET_COLORS.todo);

// Coloured instead by when each street was finished (see Coverage.history):
// one hue, darker the more recent; not finished in light grey. Remembered per browser.
const WHEN_COLORS = { month: '#0b2e6f', year: '#2163c9', before: '#5c97e6', not: '#c4c4c4' };
let colourBy = 'done';
try { if (localStorage.getItem('feets-street-colour') === 'when') colourBy = 'when'; } catch {}
const colourRow = document.getElementById('street-colour-row');
const colourSelect = document.getElementById('street-colour');
colourSelect.value = colourBy;
colourSelect.onchange = () => {
  colourBy = colourSelect.value;
  try { localStorage.setItem('feets-street-colour', colourBy); } catch {}
  updateCoverage();
};

// month, year or before for a finished time (null: an activity with no date,
// so before the dated ones); not for undefined, never finished.
function whenBucket(at, now = new Date()) {
  if (at === undefined) return 'not';
  if (at === null) return 'before';
  const d = new Date(at);
  if (d.getFullYear() !== now.getFullYear()) return 'before';
  return d.getMonth() === now.getMonth() ? 'month' : 'year';
}

// The activities on the map, oldest first, for Coverage.history.
const shownActivities = () => [...loaded.values()].filter(e => onMap(e.track))
  .map(e => ({ id: e.track.id, time: e.track.time ? Date.parse(e.track.time) : null, segments: e.track.segments }))
  .sort((a, b) => (a.time ?? -Infinity) - (b.time ?? -Infinity));

const finishedDate = at => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const escapeHtml = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function groupLabel(g) {
  return g.name || UNNAMED[g.cat];
}

function hoodName(index) {
  return index >= 0 && activeArea ? activeArea.area.data.hoods[index].name : '';
}

// The neighbourhoods ticked under "By neighbourhood", per area id: the
// coverage, the to-do list and the map count only those. None ticked counts
// the whole area.
let hoodPicks = {};
try { hoodPicks = JSON.parse(localStorage.getItem('feets-hood-picks')) || {}; } catch {}

// The active area's ticked neighbourhoods as a Set of indices, or null for all.
function pickedHoods() {
  if (!activeArea) return null;
  const count = activeArea.area.data.hoods.length;
  const picked = (hoodPicks[activeArea.area.id] || []).filter(i => i < count);
  return picked.length ? new Set(picked) : null;
}

function setPickedHoods(indices) {
  const id = activeArea.area.id;
  if (indices.length) hoodPicks[id] = indices;
  else delete hoodPicks[id];
  try { localStorage.setItem('feets-hood-picks', JSON.stringify(hoodPicks)); } catch {}
  if (coverage && showStreets()) drawStreets();
  renderCoverage();
}

async function loadAreas() {
  try {
    [areas, wayNames] = await Promise.all([Store.areas(), Store.wayNames().catch(() => ({}))]);
    areas.forEach(applyWayNames);
  } catch (err) {
    areas = [];
    areaStatus.textContent = t('Could not load areas: {message}', { message: err.message });
  }
  await syncUnrunnable();
  let saved = '';
  try { saved = localStorage.getItem('feets-area') || ''; } catch {}
  fillAreaSelect();
  setActiveArea(saved.startsWith('m:') || areas.some(a => String(a.id) === saved) ? saved : areas[0] ? String(areas[0].id) : '');
}

// Your names for OSM ways that have none: { way id: name }. They go in as
// the street's name, so a named path is grouped, listed, quested and counted
// for trophies like any named street. OSM's own name (osmName) always wins.
let wayNames = {};

function applyWayNames(area) {
  for (const s of area.data.streets) {
    if (s.osmName === undefined) s.osmName = s.name;
    s.name = s.osmName || wayNames[s.id] || '';
  }
}

// Names a way that OSM has no name for, or takes the name off (name ''). A
// way you've named already is renamed along with every other way with that
// name, in every area, so a path drawn as several OSM ways keeps one name.
async function nameWay(w, name) {
  const s = activeArea.area.data.streets[w];
  const old = !s.osmName && s.name;
  const ways = old
    ? [...new Set(areas.flatMap(a => a.data.streets.filter(o => !o.osmName && o.name === old && o.cat === s.cat).map(o => o.id)))]
    : [s.id];
  map.closePopup();
  try {
    wayNames = await Store.saveWayNames(ways, name);
  } catch (err) {
    alert(t("Couldn't save the name: {message}", { message: err.message }));
    return;
  }
  areas.forEach(applyWayNames);
  // A street quest on the old name follows it.
  if (old && questState && questState.quests.some(q => q.kind === 'street' && q.name === old && q.cat === s.cat)) {
    for (const q of questState.quests) {
      if (q.kind !== 'street' || q.name !== old || q.cat !== s.cat) continue;
      q.name = name || old;
      q.title = t('Finish {name}', { name: q.name });
    }
    Store.saveQuests(questState).catch(() => {});
  }
  scheduleCoverage();
  scheduleTrophies();
  scheduleQuests();
}

// Streets marked unrunnable in one area but not in another that has them too
// (marked before areas were kept in step, or an area added since) get marked
// there as well: unrunnable anywhere is unrunnable everywhere.
async function syncUnrunnable() {
  if (readOnly() || areas.length < 2) return;
  const marked = new Set(areas.flatMap(a => a.excluded || []));
  for (const a of areas) {
    const have = new Set(a.excluded || []);
    const missing = [...new Set(a.data.streets.map(s => s.id))].filter(id => marked.has(id) && !have.has(id));
    if (!missing.length) continue;
    try {
      a.excluded = (await Store.excludeWays(a.id, missing, true)).excluded;
    } catch (err) {
      console.error('Unrunnable streets:', err);
    }
  }
}

function clearAreas() {
  areas = [];
  setActiveArea('');
}

// Areas in the menu: each one under the smallest other area it sits inside,
// with a dash per level, e.g. a neighbourhood under its city. Areas don't
// record their parent, so it's worked out from where their streets are.
const NEST_SAMPLES = 24;   // street points of an area tested against the others
const NEST_INSIDE = 0.8;   // the share of them that must be inside a parent

function areaParents() {
  const box = a => {
    const b = { s: Infinity, w: Infinity, n: -Infinity, e: -Infinity };
    for (const line of a.data.boundary) for (const [lat, lon] of line) {
      b.s = Math.min(b.s, lat); b.n = Math.max(b.n, lat); b.w = Math.min(b.w, lon); b.e = Math.max(b.e, lon);
    }
    b.size = (b.n - b.s) * (b.e - b.w);
    return b;
  };
  const boxes = new Map(areas.map(a => [a, box(a)]));
  const samples = a => {
    const points = a.data.streets.flatMap(s => s.runs.map(r => r[Math.floor(r.length / 2)]));
    const step = Math.max(1, Math.floor(points.length / NEST_SAMPLES));
    return points.filter((_, i) => i % step === 0).slice(0, NEST_SAMPLES);
  };
  const parent = new Map();
  for (const child of areas) {
    const points = samples(child);
    if (!points.length) continue;
    let best = null;
    for (const a of areas) {
      if (a === child || boxes.get(a).size <= boxes.get(child).size) continue;
      const inside = points.filter(([lat, lon]) => OSM.inArea(a, lat, lon)).length;
      if (inside >= points.length * NEST_INSIDE && (!best || boxes.get(a).size < boxes.get(best).size)) best = a;
    }
    if (best) parent.set(child, best);
  }
  return parent;
}

// Fills a list of boxes to tick: choices are [value, label]. Rebuilt only
// when the choices change, so a click keeps its place; ticked is a list of values.
function fillTicks(list, choices, ticked) {
  const key = choices.map(c => c.join('=')).join('|');
  if (list.dataset.for !== key) {
    list.dataset.for = key;
    list.replaceChildren(...choices.map(([value, label]) => {
      const row = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = value;
      row.append(box, ` ${label}`);
      return row;
    }));
  }
  const on = ticked.map(String);
  list.querySelectorAll('input').forEach(box => { box.checked = on.includes(box.value); });
}

// The ticked values in a list from fillTicks, joined with commas.
const tickedIn = list => [...list.querySelectorAll('input:checked')].map(c => c.value).join(',');

function fillAreaSelect() {
  const parent = areaParents();
  const nested = [];  // [area, depth], in menu order
  const add = (a, depth) => {
    nested.push([a, depth]);
    for (const child of areas) if (parent.get(child) === a) add(child, depth + 1);
  };
  for (const a of areas) if (!parent.has(a)) add(a, 0);  // areas is sorted by name
  const label = (a, depth) => `${'\u2013 '.repeat(depth)}${a.name}`;
  menuAreas = nested.map(([a, depth]) => [a, label(a, depth)]);
  // Streets: one area, or several to colour in together.
  areaSelect.replaceChildren(new Option(areas.length ? t('Choose an area…') : t('No areas yet: add one'), ''),
    ...menuAreas.map(([a, text]) => new Option(text, String(a.id))),
    ...(areas.length > 1 ? [new Option(t('several areas…'), 'm')] : []));
  // Plan's "Stay within": each area, with its neighbourhoods to tick below
  // (see setWithin). The saved choice wins: the menu was empty when the page
  // first set it.
  exploreWithin.replaceChildren(new Option(t('anywhere'), ''),
    ...menuAreas.map(([a, text]) => new Option(text, `a:${a.id}`)),
    ...(areas.length > 1 ? [new Option(t('several areas…'), 'm')] : []));
  let within = withinValue;
  try { within = localStorage.getItem('feets-explore-within') ?? within; } catch {}
  withinTicks.querySelector('.tick-list').dataset.for = '';  // names may have changed
  setWithin(within, false);
  // GPS art's area: each area and each neighbourhood in it; somewhere has to be picked.
  const artValue = artArea.value || (() => { try { return localStorage.getItem('feets-art-area'); } catch { return null; } })();
  artArea.replaceChildren(...nested.flatMap(([a, depth]) => [
    new Option(label(a, depth), `a:${a.id}`),
    ...a.data.hoods.map((h, i) => new Option(`\u00a0\u00a0\u00a0· ${h.name}`, `h:${a.id}:${i}`)),
  ]));
  if (artValue) artArea.value = artValue;
  if (artArea.selectedIndex < 0 && artArea.options.length) artArea.selectedIndex = 0;
}

// Shows an area in Streets (by id), or several: 'm:ID,ID,…'.
function setActiveArea(id) {
  const value = String(id ?? '');
  const several = value.startsWith('m:');
  const ids = several ? value.slice(2).split(',') : [];
  const picked = areas.filter(a => ids.includes(String(a.id)));
  const area = several ? null : areas.find(a => String(a.id) === value);
  streetsChoice = several ? `m:${picked.map(a => a.id).join(',')}` : area ? String(area.id) : '';
  areaSelect.value = several ? 'm' : streetsChoice;
  if (areaSelect.selectedIndex < 0) areaSelect.value = '';
  try { localStorage.setItem('feets-area', streetsChoice); } catch {}
  activeArea = area ? { area, prep: Coverage.prepared(area) } : null;
  severalAreas = several
    ? picked.map(a => ({ area: a, prep: Coverage.prepared(a) })).sort((x, y) => y.area.data.streets.length - x.area.data.streets.length)
    : null;
  coverage = severalCoverage = null;
  document.getElementById('area-tools').hidden = !area;
  // The areas to tick, with several.
  const ticks = document.getElementById('area-ticks');
  ticks.hidden = !several;
  if (several) {
    ticks.querySelector('summary').textContent = picked.length > 1 ? t('{n} areas ticked', { n: picked.length })
      : picked.length ? t('1 area ticked') : t('Tick the areas to show');
    fillTicks(ticks.querySelector('.tick-list'), menuAreas.map(([a, text]) => [a.id, text]), picked.map(a => a.id));
  }
  if (!area && !picked.length) {
    if (streetLayer) streetLayer.remove();
    streetLayer = null;
    renderCoverage();
  }
  scheduleCoverage();
}

// Recomputing redraws every street, so wait for a pause in changes.
function scheduleCoverage(delay = 200) {
  clearTimeout(coverageTimer);
  coverageTimer = setTimeout(updateCoverage, delay);
}

function updateCoverage() {
  if (!showStreets() || !(activeArea || (severalAreas && severalAreas.length))) {
    if (streetLayer) streetLayer.remove();
    if (streetsMode) renderCoverage();
    return;
  }
  // Kept until the area's off-limits streets change (see Coverage.prepared).
  if (activeArea) activeArea.prep = Coverage.prepared(activeArea.area);
  if (severalAreas) for (const m of severalAreas) m.prep = Coverage.prepared(m.area);
  const shown = [...loaded.values()].filter(e => onMap(e.track));
  if (severalAreas) {
    const segments = shown.map(e => e.track.segments);
    severalCoverage = { results: severalAreas.map(m => Coverage.compute(m.prep, segments)), tracks: shown.length };
    if (colourBy === 'when') {
      const activities = shownActivities();
      severalCoverage.histories = severalAreas.map(m => Coverage.history(m.prep, activities));
    }
    drawStreets();
    renderCoverage();
    return;
  }
  const result = Coverage.compute(activeArea.prep, shown.map(e => e.track.segments));
  const summary = Coverage.summarize(activeArea.prep, result);
  coverage = { result, summary, tracks: shown.length, history: Coverage.history(activeArea.prep, shownActivities(), summary.groups) };
  drawStreets();
  renderCoverage();
}

// The streets coloured by coverage: the area's, or with several, each one's
// (a street in two of them drawn once), with no clicking to mark it off-limits.
function drawStreets() {
  if (streetLayer) streetLayer.remove();
  streetLayer = L.layerGroup();
  const sets = severalAreas
    ? severalAreas.map((m, i) => ({ ...m, fraction: severalCoverage.results[i].fraction, when: severalCoverage.histories && severalCoverage.histories[i].ways }))
    : [{ ...activeArea, fraction: coverage.result.fraction, when: coverage.history.ways }];
  const byWhen = colourBy === 'when';
  const picked = severalAreas ? null : pickedHoods();
  streetLines = new Map();
  const drawn = new Set();  // with several: the street pieces drawn so far
  for (const { area, prep, fraction, when } of sets) {
    const { data } = area;
    if (!severalAreas) {
      for (const hood of data.hoods) {
        for (const line of hood.lines) {
          L.polyline(line, { renderer: streetRenderer, color: '#777', weight: 1, opacity: 0.6, interactive: false }).addTo(streetLayer);
        }
      }
    }
    for (const line of data.boundary) {
      L.polyline(line, { renderer: streetRenderer, color: '#333', weight: 2.5, dashArray: '8 6', interactive: false }).addTo(streetLayer);
    }
    data.streets.forEach((s, w) => {
      const f = fraction[w];
      const unrunnable = prep.excluded[w];
      const faded = picked && !picked.has(s.hood);  // outside the ticked neighbourhoods
      const bucket = byWhen && when ? whenBucket(when[w].at) : null;
      const style = unrunnable
        ? { renderer: streetRenderer, color: STREET_COLORS.unrunnable, weight: 3, opacity: faded ? 0.3 : 0.8, dashArray: '2 6' }
        : {
          renderer: streetRenderer,
          color: bucket ? WHEN_COLORS[bucket] : streetColor(f),
          // By when: the newest a little thicker, the unfinished thinner, so it's not colour alone.
          weight: (s.cat === 'road' ? 4 : 3) + (bucket === 'month' ? 1.5 : bucket === 'not' ? -1 : 0),
          opacity: faded ? 0.25 : 0.9,
          dashArray: s.cat === 'trail' ? '4 5' : null,
        };
      // Escaped: Leaflet shows a tooltip string as HTML, and names can be typed in (see nameWay).
      const tip = `${escapeHtml(s.name || UNNAMED[s.cat])} · ` + (unrunnable ? t('off-limits')
        : bucket && when[w].at ? escapeHtml(t('finished {date}', { date: finishedDate(when[w].at) }))
          : bucket === 'not' ? `${Math.round(f * 100)}% · ` + t('not finished') : Math.round(f * 100) + '%');
      for (const run of s.runs) {
        if (severalAreas) {
          const key = `${s.id}:${run[0]}:${run[run.length - 1]}`;
          if (drawn.has(key)) continue;
          drawn.add(key);
        }
        const line = L.polyline(run, style).bindTooltip(tip, { sticky: true });
        if (!severalAreas) {
          line.on('click', e => { if (!planMode) streetPopup(w, e.latlng); });  // plan mode: map click adds a point
          if (!streetLines.has(w)) streetLines.set(w, []);
          streetLines.get(w).push(line);
        }
        line.addTo(streetLayer);
      }
    });
  }
  streetLayer.addTo(map);
}

function progressRow(label, totals) {
  const share = totals.len ? totals.covered / totals.len : 0;
  const row = document.createElement('div');
  row.className = 'progress';
  row.innerHTML = '<span class="progress-label"></span><span class="bar"><span></span></span><strong></strong><small></small>';
  row.querySelector('.progress-label').textContent = label;
  row.querySelector('.bar span').style.width = (share * 100).toFixed(1) + '%';
  row.querySelector('strong').textContent = Math.round(share * 100) + '%';
  row.querySelector('small').textContent =
    t('{covered} of {length}', { covered: km(totals.covered), length: km(totals.len) }) + ' · '
    + tn('{done} of {n} street done', '{done} of {n} streets done', totals.streets, { done: totals.done });
  return row;
}

function coverageLegend() {
  const legend = document.createElement('div');
  legend.className = 'legend';
  if (colourBy === 'when') {
    const keys = [['month', t('this month')], ['year', t('earlier this year')], ['before', t('before that')], ['not', t('not finished')]];
    legend.append(...keys.map(([key, label]) => {
      const span = document.createElement('span');
      span.style.setProperty('--c', WHEN_COLORS[key]);
      span.textContent = label;
      return span;
    }));
    const dashed = document.createElement('span');
    dashed.className = 'dashed';
    dashed.textContent = t('trail');
    legend.append(dashed);
    return legend;
  }
  legend.innerHTML = `<span style="--c:${STREET_COLORS.done}"></span><span style="--c:${STREET_COLORS.started}"></span>`
    + `<span style="--c:${STREET_COLORS.todo}"></span><span class="dashed"></span><span class="dotted"></span>`;
  const words = [t('done'), t('started'), t('not yet'), t('trail'), t('off-limits')];
  legend.querySelectorAll('span').forEach((span, i) => { span.textContent = words[i]; });
  return legend;
}

function renderCoverage() {
  const box = document.getElementById('coverage');
  const hoodBox = document.getElementById('hood-coverage');
  if (!activeArea || !coverage) {
    hoodBox.hidden = true;
    document.getElementById('todo').hidden = true;
    document.getElementById('finished').hidden = true;
    document.getElementById('unrunnable').hidden = true;
    // Several areas: just the colours, no totals.
    if (severalCoverage) {
      const note = document.createElement('small');
      note.className = 'coverage-note';
      note.textContent = t('Colours only, for the tracks on the map. Pick one area for its totals and the streets still to cover.');
      colourRow.hidden = false;
      box.replaceChildren(coverageLegend(), colourRow, note);
    } else {
      box.replaceChildren();
    }
    return;
  }
  const { summary, tracks } = coverage;
  const cats = ['road', 'path', 'trail'].filter(c => summary.total[c].len > 0);
  const hoods = activeArea.area.data.hoods;
  const picked = pickedHoods();
  // With neighbourhoods ticked, the bars add up just those.
  let total = summary.total;
  if (picked) {
    total = {};
    for (const c of cats) {
      total[c] = { len: 0, covered: 0, streets: 0, done: 0 };
      for (const i of picked) for (const k in total[c]) total[c][k] += summary.byHood[i][c][k];
    }
  }
  const pickNote = document.createElement('div');
  pickNote.className = 'hood-pick-note';
  if (picked) {
    const names = [...picked].sort((a, b) => a - b).map(i => hoods[i].name);
    pickNote.textContent = t('Counting only {names}.', { names: names.join(', ') }) + ' ';
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'link-button';
    all.textContent = t('Count all');
    all.onclick = () => setPickedHoods([]);
    pickNote.append(all);
  }
  const legend = coverageLegend();
  const note = document.createElement('small');
  note.className = 'coverage-note';
  note.textContent = tn('Counting the {n} track on the map.', 'Counting the {n} tracks on the map.', tracks)
    + ' ' + t('Use the filters below to count only some, e.g. one activity type.')
    + (readOnly() ? '' : ' ' + t('Click a street to mark it off-limits.'));
  box.replaceChildren(...(picked ? [pickNote] : []),
    ...cats.filter(c => total[c].len > 0).map(c => progressRow(CAT_LABELS[c], total[c])), legend, colourRow, note);
  colourRow.hidden = false;

  hoodBox.hidden = !hoods.length;
  hoodBox.querySelector('.count').textContent = picked ? t('({n} ticked)', { n: picked.size }) : '';
  const head = '<tr><th></th>' + cats.map(c => `<th>${CAT_LABELS[c]}</th>`).join('') + '<th></th></tr>';
  const rows = hoods.map((h, i) => {
    const cells = cats.map(c => {
      const t = summary.byHood[i][c];
      return `<td>${t.len ? Math.round((t.covered / t.len) * 100) + '%' : '–'}</td>`;
    });
    return `<tr><th><label><input type="checkbox" data-hood="${i}"${picked && picked.has(i) ? ' checked' : ''}> <span></span></label></th>${cells.join('')}<td class="hood-notes"></td></tr>`;
  });
  const table = hoodBox.querySelector('table');
  table.innerHTML = head + rows.join('');
  table.querySelectorAll('tr + tr th span').forEach((span, i) => { span.textContent = hoods[i].name; });
  // Each neighbourhood's notes, from a small button at the end of its row.
  table.querySelectorAll('.hood-notes').forEach((cell, i) => {
    const button = notesButton({ target: `hood:${hoods[i].name}`, get: () => hoodNoteInfo(hoods[i]) });
    const label = () => {
      const n = notesFor(button.dataset.noteTarget).length;
      button.title = button.textContent;
      button.textContent = n ? `📝${n}` : '📝';
    };
    label();
    button.addEventListener('notes-labelled', label);
    cell.append(button);
  });
  table.onchange = () => setPickedHoods([...table.querySelectorAll('input:checked')].map(c => Number(c.dataset.hood)));
  renderUnrunnable();
  renderTodo();
  renderFinished();
}

// The streets finished, newest first, each with the activity that finished it
// (see Coverage.history). The count is this month's.
const FINISHED_LIMIT = 30;
function renderFinished() {
  const box = document.getElementById('finished');
  if (!coverage || !coverage.history) { box.hidden = true; return; }
  const picked = pickedHoods();
  const now = new Date();
  const finished = coverage.summary.groups
    .map((g, i) => ({ g, ...coverage.history.groups[i] }))
    .filter(x => x.g.done && x.at !== undefined && (!picked || picked.has(x.g.hood)))
    .sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
  box.hidden = !finished.length;
  const thisMonth = finished.filter(x => whenBucket(x.at, now) === 'month').length;
  box.querySelector('.count').textContent = thisMonth ? t('({n} this month)', { n: thisMonth }) : `(${finished.length})`;
  if (!box.open) return;
  document.getElementById('finished-list').replaceChildren(...finished.slice(0, FINISHED_LIMIT).map(({ g, at, by }) => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="swatch"></span><div class="name"><strong></strong><small></small></div>';
    li.querySelector('.swatch').style.background = WHEN_COLORS[whenBucket(at, now)];
    li.querySelector('strong').textContent = groupLabel(g);
    const activity = loaded.get(by);
    li.querySelector('small').textContent = [at ? finishedDate(at) : t('no date'), activity && activity.track.name, hoodName(g.hood)]
      .filter(Boolean).join(' · ');
    li.title = t('Show on map');
    li.onclick = () => showGroup(g);
    return li;
  }));
}

// The streets marked unrunnable, each with a way to count it again.
function renderUnrunnable() {
  const box = document.getElementById('unrunnable');
  const { streets } = activeArea.area.data;
  const marked = new Map();
  streets.forEach((s, w) => {
    if (!activeArea.prep.excluded[w]) return;
    const key = s.name ? `${s.cat}|${s.name}` : `#${s.id}`;
    if (!marked.has(key)) marked.set(key, { label: s.name || UNNAMED[s.cat], cat: s.cat, ways: [], len: 0 });
    marked.get(key).ways.push(w);
    marked.get(key).len += s.len;
  });
  box.hidden = !marked.size;
  box.querySelector('.count').textContent = `(${marked.size})`;
  box.querySelector('ul').replaceChildren(...[...marked.values()].map(m => {
    const li = document.createElement('li');
    const name = document.createElement('button');
    name.className = 'link-button name';
    name.textContent = m.label;
    name.title = t('Show on map');
    name.onclick = () => showGroup(m);
    const info = document.createElement('small');
    info.textContent = `${CAT_NAMES[m.cat]} · ${km(m.len)}`;
    li.append(name, info);
    if (!readOnly()) {
      const again = document.createElement('button');
      again.className = 'link-button again';
      again.textContent = t('Count again');
      again.onclick = () => {
        li.remove();  // the list catches up after the recount
        setUnrunnable(m.ways[0], false);
      };
      li.append(again);
    }
    return li;
  }));
}

// Clicking a street: what it is, and (unless view-only) a way to mark it
// unrunnable or count it again.
function streetPopup(w, latlng) {
  const s = activeArea.area.data.streets[w];
  const unrunnable = (activeArea.area.excluded || []).includes(s.id);  // up to date before the recount
  const box = document.createElement('div');
  box.className = 'street-popup';
  const title = document.createElement('strong');
  title.textContent = s.name || UNNAMED[s.cat];
  const info = document.createElement('div');
  info.textContent = unrunnable
    ? t('Marked off-limits')
    : `${CAT_NAMES[s.cat]} · ` + t('{percent}% covered', { percent: Math.round(coverage.result.fraction[w] * 100) });
  box.append(title, info);
  // When it was finished, and by which activity.
  const done = coverage.history && coverage.history.ways[w];
  if (!unrunnable && done && done.at !== undefined) {
    const by = loaded.get(done.by);
    const when = document.createElement('small');
    when.className = 'street-finished';
    when.textContent = done.at === null ? t('Finished by {name}', { name: by ? by.track.name : '?' })
      : t('Finished {date} by {name}', { date: finishedDate(done.at), name: by ? by.track.name : '?' });
    box.append(when);
  }
  // A named street's notes are about all of it (as off-limits is); an unnamed path's about just that piece.
  const notesAbout = notesButton({ target: s.name ? `street:${s.cat}|${s.name}` : `way:${s.id}`,
    label: s.name || UNNAMED[s.cat], lat: latlng.lat, lon: latlng.lng });
  box.append(notesAbout);
  if (!readOnly()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = unrunnable ? t('Count it again') : t('Mark off-limits');
    if (s.name) button.title = t('Applies to all of {name} in this area', { name: s.name });
    button.onclick = () => setUnrunnable(w, !unrunnable);
    box.append(button);
  }
  // OSM has no name for it: name it yourself (or rename it, or take the name off).
  if (!readOnly() && !s.osmName) {
    const rename = document.createElement('button');
    rename.type = 'button';
    rename.textContent = s.name ? t('Rename') : t('Name it');
    if (s.name) rename.title = t("Renames every {kind} you've called {name}", { kind: CAT_NAMES[s.cat], name: s.name });
    rename.onclick = async () => {
      map.closePopup();
      // Names you've given others of its kind, to pick for the next piece of the same path.
      const yours = [...new Set(areas.flatMap(a => a.data.streets.filter(o => !o.osmName && o.name && o.cat === s.cat).map(o => o.name)))];
      const name = await askName((s.name ? RENAME_THIS : NAME_THIS)[s.cat], s.name, t('Save'),
        yours.sort((a, b) => a.localeCompare(b)));
      if (name && name !== s.name) nameWay(w, name);
    };
    box.append(rename);
    if (s.name) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'link-button';
      clear.textContent = t('Remove the name');
      clear.onclick = () => nameWay(w, '');
      box.append(clear);
    }
  }
  L.popup().setLatLng(latlng).setContent(box).openOn(map);
}

// Marks a street unrunnable, or counts it again. A named street changes
// everywhere in the area (a big road often crosses several neighbourhoods);
// an unnamed path or trail just where it is.
// A street is marked in every area that has it (the same OSM ways), so an
// area and its sub-areas agree.
// It greys out (or comes back) on the map at once. The saving, the recount
// and the trophy check wait for a pause, so marking a few dozen paths in a
// row (all of a zoo, say) stays quick: they're saved together, one request
// per area.
const UNRUNNABLE_PAUSE = 3000;  // ms
const unrunnableSaves = new Map();  // area id -> { area, on: Set of way ids, off: Set }
let unrunnableTimer = null;

function setUnrunnable(w, unrunnable) {
  const { area } = activeArea;
  const s = area.data.streets[w];
  const ways = new Set(s.name
    ? area.data.streets.filter(o => o.name === s.name && o.cat === s.cat).map(o => o.id)
    : [s.id]);
  for (const a of areas) {
    const here = a === area ? [...ways] : a.data.streets.filter(o => ways.has(o.id)).map(o => o.id);
    if (!here.length) continue;
    const excluded = new Set(a.excluded || []);
    for (const id of here) unrunnable ? excluded.add(id) : excluded.delete(id);
    a.excluded = [...excluded];
    if (!unrunnableSaves.has(a.id)) unrunnableSaves.set(a.id, { area: a, on: new Set(), off: new Set() });
    const save = unrunnableSaves.get(a.id);
    for (const id of here) {
      (unrunnable ? save.on : save.off).add(id);
      (unrunnable ? save.off : save.on).delete(id);
    }
  }
  map.closePopup();
  // On the map now; the totals and lists once the recount runs.
  area.data.streets.forEach((o, k) => {
    if (!ways.has(o.id) || !streetLines.has(k)) return;
    for (const line of streetLines.get(k)) {
      line.setStyle(unrunnable
        ? { color: STREET_COLORS.unrunnable, weight: 3, opacity: 0.8, dashArray: '2 6' }
        : { color: streetColor(coverage ? coverage.result.fraction[k] : 0), weight: o.cat === 'road' ? 4 : 3, opacity: 0.9, dashArray: o.cat === 'trail' ? '4 5' : null });
    }
  });
  clearTimeout(unrunnableTimer);
  unrunnableTimer = setTimeout(saveUnrunnable, UNRUNNABLE_PAUSE);
  scheduleCoverage(UNRUNNABLE_PAUSE);  // re-indexes the area without (or with) them, then recounts
}

// Sends the off-limits changes made since the last save, every area at once.
// If one fails, the areas are loaded again, so the map shows what was saved.
async function saveUnrunnable() {
  const saves = [...unrunnableSaves.values()];
  unrunnableSaves.clear();
  try {
    await Promise.all(saves.flatMap(({ area, on, off }) => [
      on.size && Store.excludeWays(area.id, [...on], true),
      off.size && Store.excludeWays(area.id, [...off], false),
    ].filter(Boolean)));
    scheduleTrophies();
  } catch (err) {
    alert(t("Couldn't save the off-limits streets: {message}", { message: err.message }));
    const showing = streetsChoice;
    await loadAreas();
    setActiveArea(showing);
  }
}

// Changes still to be saved when leaving: send them, and ask to stay a moment.
window.addEventListener('beforeunload', e => {
  if (!unrunnableSaves.size) return;
  clearTimeout(unrunnableTimer);
  saveUnrunnable();
  e.preventDefault();
  e.returnValue = '';
});

// Unfinished streets, nearest first: to you, if "Show my location" put a dot
// on the map that's still in view, otherwise to the middle of the map.
function renderTodo() {
  const list = document.getElementById('todo-list');
  const todo = document.getElementById('todo');
  if (!coverage) { todo.hidden = true; return; }
  const here = lastFix && map.getBounds().contains(lastFix) ? lastFix : null;
  const centre = here || map.getCenter();
  todo.querySelector('.hint').textContent = here
    ? t('Nearest to you first')
    : t('Nearest to the middle of the map first. Tap ⌖ on the map to sort from where you are.');
  const { data } = activeArea.area;
  const picked = pickedHoods();
  const unfinished = coverage.summary.groups.filter(g => !g.done && (!picked || picked.has(g.hood)));
  todo.hidden = !unfinished.length;
  todo.querySelector('.count').textContent = `(${unfinished.length})`;
  if (!todo.open) return;  // sorting by distance can wait until it's opened
  const items = unfinished
    .map(g => {
      let best = Infinity;
      for (const w of g.ways) for (const run of data.streets[w].runs) {
        for (let i = 0; i < run.length; i += 4) best = Math.min(best, centre.distanceTo(run[i]));
      }
      return { g, distance: best };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, TODO_LIMIT);
  list.replaceChildren(...items.map(({ g, distance }) => {
    const li = document.createElement('li');
    const share = g.len ? g.covered / g.len : 0;
    li.innerHTML = '<span class="swatch"></span><div class="name"><strong></strong><small></small></div>'
      + '<button class="link-button skip" type="button"></button>';
    li.querySelector('.skip').title = t('Mark off-limits');
    li.querySelector('.skip').textContent = t('Skip');
    li.querySelector('.skip').onclick = e => {
      e.stopPropagation();
      li.remove();  // the list catches up after the recount
      setUnrunnable(g.ways[0], true);
    };
    li.querySelector('.swatch').style.background = streetColor(share);
    li.querySelector('strong').textContent = groupLabel(g);
    li.querySelector('small').textContent = [
      CAT_NAMES[g.cat], hoodName(g.hood), `${Math.round(share * 100)}%`, t('{distance} left', { distance: km(g.len - g.covered) }),
      here && t('{distance} away', { distance: km(distance) }),
    ].filter(Boolean).join(' · ');
    li.title = t('Show on map');
    li.onclick = () => showGroup(g);
    return li;
  }));
}

// Zooms to a street and flashes it.
function showGroup(g) {
  const { data } = activeArea.area;
  const lines = g.ways.flatMap(w => data.streets[w].runs);
  if (highlightLayer) highlightLayer.remove();
  highlightLayer = L.layerGroup(lines.map(line =>
    L.polyline(line, { renderer: streetRenderer, color: '#1a73e8', weight: 9, opacity: 0.55, interactive: false })
  )).addTo(map);
  map.fitBounds(L.latLngBounds(lines.flat()), { padding: [60, 60], maxZoom: 17 });
  setTimeout(() => { if (highlightLayer) highlightLayer.remove(); }, 4000);
}

map.on('moveend', () => { if (streetsMode && coverage) renderTodo(); });

// The "Still to run", "Unrunnable streets" and "Saved routes" boxes remember
// whether they're open.
for (const id of ['todo', 'finished', 'unrunnable', 'routes', 'stats-box', 'goals-box', 'repeat-box']) {
  const box = document.getElementById(id);
  try {
    const saved = localStorage.getItem(`feets-${id}-open`);
    if (saved) box.open = saved === 'yes';
  } catch {}
  box.addEventListener('toggle', () => {
    try { localStorage.setItem(`feets-${id}-open`, box.open ? 'yes' : 'no'); } catch {}
    if (id === 'todo' && box.open && streetsMode && coverage) renderTodo();
    if (id === 'finished' && box.open && streetsMode && coverage) renderFinished();
  });
}

areaSelect.onchange = () => {
  // "Several areas" starts with the area that was showing, and opens the list to tick more.
  if (areaSelect.value === 'm') {
    setActiveArea(`m:${streetsChoice.startsWith('m:') ? streetsChoice.slice(2) : streetsChoice}`);
    document.getElementById('area-ticks').open = true;
    return;
  }
  setActiveArea(areaSelect.value);
  if (activeArea) map.fitBounds(L.latLngBounds(activeArea.area.data.boundary.flat()), { padding: [20, 20] });
};

document.getElementById('area-ticks').addEventListener('change', e => {
  const before = severalAreas ? severalAreas.map(m => m.area) : [];
  setActiveArea(`m:${tickedIn(e.currentTarget.querySelector('.tick-list'))}`);
  // Fit the map to an area just ticked.
  const added = severalAreas.find(m => !before.includes(m.area));
  if (added) map.fitBounds(L.latLngBounds(severalAreas.flatMap(m => m.area.data.boundary.flat())), { padding: [20, 20] });
});

// Adding an area: list the OSM boundaries around the current view, then
// fetch the chosen one's streets and save it.
document.getElementById('area-add').onclick = async () => {
  if (map.getZoom() < 12) {
    areaStatus.textContent = t('Zoom in to the area you want first, then click Add area.');
    return;
  }
  const b = map.getBounds();
  areaStatus.textContent = t('Looking up areas here…');
  try {
    const all = await OSM.candidates(b.getSouth(), b.getWest(), b.getNorth(), b.getEast());
    // Ones you already have aren't offered: "Refresh from OpenStreetMap" fetches those again.
    const found = all.filter(c => !areas.some(a => a.osmId === c.osmId));
    if (!found.length) {
      areaStatus.textContent = all.length ? t('You already have every area OpenStreetMap has here. Move the map to find more.')
        : t('OpenStreetMap has no neighbourhood boundaries here.');
      return;
    }
    // Grouped by kind, nearest first: the bigger kinds come first because
    // they include their neighbourhoods.
    const groups = new Map();
    for (const c of found) {
      const kind = areaKind(c.level);
      if (!groups.has(kind)) groups.set(kind, []);
      if (groups.get(kind).length < 8) groups.get(kind).push(c);
    }
    const order = ['district', 'community', 'neighbourhood', 'sub-area'];
    document.getElementById('area-candidates').replaceChildren(...order.filter(k => groups.has(k)).map(kind => {
      const group = document.createElement('optgroup');
      group.label = { district: t('Districts'), community: t('Communities'), neighbourhood: t('Neighbourhoods'), 'sub-area': t('Sub-areas') }[kind];
      group.append(...groups.get(kind).map(c => new Option(c.name, String(c.osmId))));
      return group;
    }));
    // Preselect the nearest neighbourhood-sized area, or else the nearest of any kind.
    const best = found.find(c => areaKind(c.level) === 'neighbourhood') || found[0];
    document.getElementById('area-candidates').value = String(best.osmId);
    document.getElementById('area-picker').hidden = false;
    areaStatus.textContent = t('Pick one. Bigger areas include their neighbourhoods.');
  } catch (err) {
    areaStatus.textContent = err.message;
  }
};

document.getElementById('area-cancel').onclick = () => {
  document.getElementById('area-picker').hidden = true;
  areaStatus.textContent = '';
};

async function fetchAndSaveArea(osmId) {
  const buttons = ['area-add', 'area-confirm', 'area-refresh'].map(id => document.getElementById(id));
  buttons.forEach(b => { b.disabled = true; });
  try {
    const built = await OSM.buildArea(osmId, message => { areaStatus.textContent = message; });
    areaStatus.textContent = t('Saving…');
    const saved = await Store.saveArea({ osmId, name: built.name, data: built.data });
    applyWayNames(saved);
    areas = [...areas.filter(a => a.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name));
    await syncUnrunnable();
    fillAreaSelect();
    setActiveArea(saved.id);
    scheduleTrophies();
    document.getElementById('area-picker').hidden = true;
    map.fitBounds(L.latLngBounds(saved.data.boundary.flat()), { padding: [20, 20] });
    areaStatus.textContent = t('{name}: {n} streets, paths and trails.', { name: saved.name, n: saved.data.streets.length });
  } catch (err) {
    areaStatus.textContent = err.message;
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

document.getElementById('area-confirm').onclick = () =>
  fetchAndSaveArea(Number(document.getElementById('area-candidates').value));

document.getElementById('area-refresh').onclick = () => {
  if (activeArea) fetchAndSaveArea(activeArea.area.osmId);
};

document.getElementById('area-remove').onclick = async () => {
  if (!activeArea || !confirm(t("Remove {name}? Your tracks aren't affected.", { name: activeArea.area.name }))) return;
  try {
    await Store.deleteArea(activeArea.area.id);
    areas = areas.filter(a => a.id !== activeArea.area.id);
    fillAreaSelect();
    setActiveArea(areas[0] ? areas[0].id : '');
    areaStatus.textContent = '';
  } catch (err) {
    alert(err.message);
  }
};
