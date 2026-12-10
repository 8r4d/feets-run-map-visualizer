// Street maps for places you run, GPS art, ghost races and segments.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Street maps for places you run ---
// Now and then, while feets is open, it looks for a place you've run on foot
// a few times that none of your areas covers, and adds the neighbourhood
// there, so it's ready for Streets and Plan. Gently: the server hands out a
// turn at most every 6 hours per account (see area_scan_claim in api.php),
// and a turn adds one area. Places with no usable boundary aren't tried
// again for a month.
// A new account with only a few areas gets turns every few minutes for its
// first hours: the server says when, and the next look is then.
const SCAN_CELL = 0.01;     // degrees: places are ~1 km grid squares
const SCAN_MIN_RUNS = 2;    // runs through a place before it's worth a map
const SCAN_FIRST = 60000;   // ms after logging in before the first look
const SCAN_EVERY = 3600000; // ms between asking for a turn
// Which boundary to add, by OSM admin level: neighbourhood-sized first.
const SCAN_LEVELS = [10, 9, 11, 8, 7];
const SCAN_MAX_KM2 = 50;    // bigger boundaries (a whole city) are left for you to add by hand
const SCAN_TRIES = 8;       // places looked up in a turn, until one gets an area
const SCAN_SAMPLE = 30;     // points of a run tried in each place for one outside every area
let scanTimer = null;
const autoAreas = document.getElementById('auto-areas');

autoAreas.onchange = async () => {
  try {
    await Store.saveAreaScan({ on: autoAreas.checked });
    if (autoAreas.checked) scheduleFindAreas(SCAN_FIRST);
  } catch (err) {
    alert(err.message);
    autoAreas.checked = !autoAreas.checked;
  }
};

function scheduleFindAreas(delay) {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(async () => {
    const again = await findAreas().catch(err => console.error('Finding areas:', err));
    if (currentUser && autoAreas.checked) scheduleFindAreas(again ? Math.min(again * 1000 + 5000, SCAN_EVERY) : SCAN_EVERY);
  }, delay);
}

// The places run most often that no area covers, busiest first: [{ key, lat, lon, runs }].
// A run counts in a place when one of its points there is outside every
// area, and that point is what's looked up: a place on the edge of an area
// you have is mostly the neighbourhood next door. (Judging a place by one
// point missed those whenever that point fell on the mapped side.)
function unmappedPlaces(skip) {
  const places = new Map();
  const outside = (lat, lon) => !areas.some(a => OSM.inArea(a, lat, lon));
  for (const { track } of loaded.values()) {
    if (!Sport.counts(track)) continue;
    const counted = new Set(), tries = new Map();
    for (const seg of track.segments) {
      for (const [lat, lon] of seg) {
        const key = `${Math.floor(lat / SCAN_CELL)},${Math.floor(lon / SCAN_CELL)}`;
        if (counted.has(key) || skip.has(key)) continue;
        const n = tries.get(key) || 0;
        if (n >= SCAN_SAMPLE) continue;
        tries.set(key, n + 1);
        if (!outside(lat, lon)) continue;
        counted.add(key);
        if (!places.has(key)) places.set(key, { key, lat, lon, runs: 0 });
        places.get(key).runs++;
      }
    }
  }
  return [...places.values()].filter(p => p.runs >= SCAN_MIN_RUNS).sort((a, b) => b.runs - a.runs);
}

// How the last turn went, under the checkbox: "Last looked Oct 20, 9:14 am: …".
function showScanResult(last) {
  const note = document.getElementById('auto-areas-note');
  note.hidden = !last;
  if (last) note.textContent = t('Last looked {when}: {result}', { when: whenText(last.at), result: last.text });
}

async function noteScan(text, retry = false) {
  showScanResult({ at: Date.now(), text });
  await Store.saveAreaScan({ result: text, ...(retry ? { retry } : {}) }).catch(() => {});
}

// One turn: the busiest places first, until one gets an area or SCAN_TRIES
// have been looked up. A place whose only boundary is too big, or already one
// of your areas (its edge just missing the spot), is skipped for a month.
// One OpenStreetMap was too busy for is left for next time, and the turn
// carries on with the next place. Resolves to the seconds until the next
// turn, while the account is new. Each turn's outcome is noted
// (showScanResult). One that got nothing because OpenStreetMap was busy is
// given back, so the next try is in an hour, not 6.
async function findAreas() {
  if (!currentUser || readOnly() || !autoAreas.checked) return null;
  const { go, skip, again } = await Store.claimAreaScan();
  if (!go) return again;
  const tooBig = new Set();  // osm ids found too big this turn: no need to fetch them twice
  const skipped = [];
  let busy = null;
  const places = unmappedPlaces(new Set(skip));
  try {
    for (const place of places.slice(0, SCAN_TRIES)) {
      let pick;
      try {
        pick = await areaFor(place, tooBig);
      } catch (err) {
        busy = err;
        continue;
      }
      if (pick) {
        await addFoundArea(place, pick).catch(async err => {
          await noteScan(t("couldn't save {name} ({message}).", { name: pick.built.name, message: err.message }), true);
          throw err;
        });
        await noteScan(t('added {name}.', { name: pick.built.name }));
        return again;
      }
      skipped.push(place.key);
    }
    if (busy && !skipped.length) {
      await noteScan(t('OpenStreetMap was busy, so it will try again in an hour.'), true);
      throw busy;
    }
    await noteScan(!places.length ? t("every place you've been a few times has a street map.")
      : tn('none of the {n} place tried has a neighbourhood-sized boundary.', 'none of the {n} places tried has a neighbourhood-sized boundary.', skipped.length)
        + (busy ? ' ' + t('OpenStreetMap was busy for some, so it will try again in an hour.')
          : places.length > skipped.length ? ' ' + t('More next time.') : ''), Boolean(busy));
  } finally {
    if (skipped.length) await Store.saveAreaScan({ skip: skipped }).catch(() => {});
  }
  return again;
}

// The boundary to add for a place, with its streets fetched: { osmId, built },
// or null if there's none worth adding. Throws if OpenStreetMap is busy.
async function areaFor(place, tooBig) {
  const found = (await OSM.containing(place.lat, place.lon))
    .filter(b => SCAN_LEVELS.includes(b.level) && !tooBig.has(b.osmId))
    .sort((a, b) => SCAN_LEVELS.indexOf(a.level) - SCAN_LEVELS.indexOf(b.level));
  for (const b of found) {
    if (areas.some(a => a.osmId === b.osmId)) return null;
    try {
      return { osmId: b.osmId, built: await OSM.buildArea(b.osmId, () => {}, SCAN_MAX_KM2) };
    } catch (err) {
      if (!/too big|no usable boundary/.test(err.message)) throw err;
      tooBig.add(b.osmId);  // try the next size up, if it's small enough
    }
  }
  return null;
}

async function addFoundArea(place, { osmId, built }) {
  const saved = await Store.saveArea({ osmId, name: built.name, data: built.data });
  applyWayNames(saved);
  areas = [...areas.filter(a => a.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name));
  await syncUnrunnable();
  const showing = streetsChoice;
  fillAreaSelect();
  setActiveArea(showing || saved.id);
  scheduleTrophies();
  toast(t('New street map: {name}', { name: saved.name }), t("Added because you've been there {n} times. See it in Road Fill.", { n: place.runs }));
}

// --- GPS art ---
// Pick a shape and an area, and "Find best fit" tries the shape all over it
// (see Art.fit), routes the best few along the streets, and shows the one
// that matches the shape most closely. "Next fit" steps through the others,
// and "Place on map" puts the shape in the middle of the view instead.
// Nothing else counts: not coverage, hills or doubling back. Once it's on the
// map, the shape has two handles: ✥ moves it and ⟳ turns and resizes it,
// and letting go draws it on the streets again.
const artArea = document.getElementById('art-area');
const artKm = document.getElementById('art-km');
const artFree = document.getElementById('art-free');
const artNext = document.getElementById('art-next');
const artTheme = document.getElementById('art-theme');
const artRigor = document.getElementById('art-rigor');
const ART_ROUTED = 6;      // best placements routed and judged
const ART_THIN = 300;      // metres: drag points on art routes about this far apart
const ART_REACH = 0.65;    // the ⟳ handle sits this far (of the shape's size) above its middle
let artShapeId = 'heart';
// The fits on show: { shape, km, where, g, field, allowed, results: [{ placement,
// legs, straight, outline, fid, metres }], index, shown (see artSignature) }.
let artFits = null;

// The art's length box is in the chosen units too; Art itself works in km.
if (Units.miles) Object.assign(artKm, { value: 5, max: 50 });
for (const [el, key] of [[artArea, 'feets-art-area'], [artKm, Units.miles ? 'feets-art-mi' : 'feets-art-km']]) {
  try { if (localStorage.getItem(key)) el.value = localStorage.getItem(key); } catch {}
  el.addEventListener('change', () => { try { localStorage.setItem(key, el.value); } catch {} });
}
try { artRigor.value = localStorage.getItem('feets-art-rigor') || artRigor.value; } catch {}
try { artFree.checked = localStorage.getItem('feets-art-free') === 'on'; } catch {}
artFree.onchange = () => { try { localStorage.setItem('feets-art-free', artFree.checked ? 'on' : 'off'); } catch {} };
try { artShapeId = localStorage.getItem('feets-art-shape') || artShapeId; } catch {}

// Themes: the season's, unless one was picked: Halloween in October,
// Christmas from mid-November to the end of the year.
function seasonalTheme(date = new Date()) {
  const m = date.getMonth(), d = date.getDate();
  return m === 9 ? 'halloween' : (m === 10 && d >= 15) || m === 11 ? 'christmas' : 'everyday';
}
try { artTheme.value = localStorage.getItem('feets-art-theme') || seasonalTheme(); } catch { artTheme.value = seasonalTheme(); }
artTheme.onchange = () => {
  try { localStorage.setItem('feets-art-theme', artTheme.value); } catch {}
  fillArtShapes();
};

// The shape picker: a button per shape in the theme, with a little drawing of it.
const artShapes = document.getElementById('art-shapes');
function fillArtShapes() {
  const shapes = allArtShapes().filter(s => s.theme === artTheme.value);
  if (shapes.length && !shapes.some(s => s.id === artShapeId)) artShapeId = shapes[0].id;
  showArtMine();
  artShapes.replaceChildren(...shapes.map(shape => {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = t(shape.name);
    button.setAttribute('aria-label', t(shape.name));
    button.innerHTML = Art.icon(shape);
    button.onclick = () => {
      artShapeId = shape.id;
      try { localStorage.setItem('feets-art-shape', shape.id); } catch {}
      for (const b of artShapes.children) b.setAttribute('aria-pressed', String(b === button));
      showArtMine();
    };
    button.setAttribute('aria-pressed', String(shape.id === artShapeId));
    return button;
  }));
}

// Your own shapes ("my shapes"): traced from an SVG in the browser (see
// Art.trace) and kept on the server as just the traced line. View-only
// accounts see their owner's, but can't add or delete any.
let artMine = [];  // Art shapes, with dbId
const allArtShapes = () => [...Art.SHAPES, ...artMine];
const artUpload = document.getElementById('art-upload');
const artDelete = document.getElementById('art-delete');
const artFile = document.getElementById('art-file');

function showArtMine() {
  const mine = artTheme.value === 'mine';
  document.getElementById('art-mine').hidden = !mine;
  document.getElementById('art-mine-hint').hidden = artMine.length > 0;
  artUpload.hidden = readOnly();
  artDelete.hidden = readOnly() || !mine || !artMine.some(s => s.id === artShapeId);
}

const toArtShape = s => Object.assign(Art.makeShape({ id: `mine-${s.id}`, name: s.name, theme: 'mine', points: s.points }), { dbId: s.id });

async function loadArtShapes() {
  try {
    artMine = (await Store.artShapes()).map(toArtShape);
  } catch {
    artMine = [];
  }
  fillArtShapes();
}

artUpload.onclick = () => artFile.click();
artFile.onchange = async () => {
  const file = artFile.files[0];
  artFile.value = '';
  if (!file) return;
  if (file.size > 2e6) {
    planStatus.textContent = t('That SVG is too big: keep it under 2 MB.');
    return;
  }
  let traced;
  try {
    traced = await Art.trace(await file.text());
  } catch (err) {
    planStatus.textContent = t("Couldn't use {name}: {message}.", { name: file.name, message: err.message });
    return;
  }
  const guess = file.name.replace(/\.svg$/i, '').replace(/[-_]+/g, ' ').trim() || t('My shape');
  const name = prompt(t('Name this shape:'), guess);
  if (name === null || !name.trim()) return;
  try {
    const saved = toArtShape(await Store.saveArtShape({ name: name.trim(), points: traced.points }));
    artMine.push(saved);
    artShapeId = saved.id;
    try { localStorage.setItem('feets-art-shape', saved.id); } catch {}
  } catch (err) {
    planStatus.textContent = t("Couldn't save the shape: {message}", { message: err.message });
    return;
  }
  fillArtShapes();
  planStatus.textContent = [
    t('Added {name}.', { name: name.trim() }),
    traced.pieces > 1 && t('Its {n} pieces are joined by short spokes, there and back.', { n: traced.pieces }),
    traced.dropped && tn('{n} small bit was left out.', '{n} small bits were left out.', traced.dropped),
    t('Only its outline is used, so the detail inside is left out.'),
  ].filter(Boolean).join(' ');
};

artDelete.onclick = async () => {
  const shape = artMine.find(s => s.id === artShapeId);
  if (!shape || !confirm(t('Delete the shape "{name}"? Routes made from it are kept.', { name: shape.name }))) return;
  try {
    await Store.deleteArtShape(shape.dbId);
  } catch (err) {
    planStatus.textContent = t("Couldn't delete the shape: {message}", { message: err.message });
    return;
  }
  artMine = artMine.filter(s => s !== shape);
  fillArtShapes();
};

fillArtShapes();

// The art route as drawn, so stepping between fits doesn't ask about losing
// one you haven't changed.
const artSignature = () => `${plan.waypoints.length}:${routePoints(plan).length}:${plan.waypoints.flat().join()}`;

// Legs every few metres become fewer, longer ones, so there's a drag point
// about every ART_THIN metres rather than at every target.
function thinLegs(legs, straight) {
  const out = { waypoints: [legs[0][0]], legs: [], straight: [] };
  let cur = null, curStraight = false;
  legs.forEach((leg, i) => {
    if (cur && (straight[i] || curStraight || lineMetres(cur) >= ART_THIN)) {
      out.legs.push(cur);
      out.straight.push(curStraight);
      out.waypoints.push(cur[cur.length - 1]);
      cur = null;
    }
    cur = cur ? [...cur, ...leg.slice(1)] : [...leg];
    curStraight = straight[i];
  });
  out.legs.push(cur);
  out.straight.push(curStraight);
  out.waypoints.push(cur[cur.length - 1]);
  return out;
}

// A placement drawn on the streets, and how well it matches: a result for artFits.
function routeArt({ g, field, shape, allowed, rigor }, placement) {
  const input = Art.routeInput(g, field, shape, placement, rigor);
  if (input.targets.length < 2) return null;
  const { legs, straight } = Planner.followShape(g, input.targets, input.near, allowed, input.corridor);
  const points = legs.flatMap((leg, i) => (i ? leg.slice(1) : leg));
  return { placement, legs, straight, outline: input.outline, fid: Art.fidelity(field, input, points), metres: lineMetres(points) };
}

function showArtFit(index, { fit = true, adjusted = false } = {}) {
  const { shape, where, results } = artFits;
  const r = results[index];
  const thin = thinLegs(r.legs, r.straight);
  resetPlan();
  const length = Math.round(Units.toUnit(Art.kmFor(shape, r.placement.s) * 1000) * 2) / 2;
  Object.assign(plan, { ...thin, name: `${shape.name}, ${length} ${Units.unit}`, artShape: r.outline, art: r.placement });
  planChanged();
  artFits.index = index;
  artFits.shown = artSignature();
  if (fit) map.fitBounds(L.latLngBounds(r.outline), { padding: [40, 40] });
  artNext.hidden = results.length < 2;
  const which = adjusted ? t('moved by hand') : results.length > 1 ? t('fit {n} of {total}', { n: index + 1, total: results.length }) : t('placed');
  const off = 1 - Art.onStreets(artFits.field, shape, r.placement);
  planStatus.textContent = t('{shape} in {where}, {which}: {distance}, on average {mean} from the shape (95% within {worst}).', {
    shape: shape.name, where, which, distance: km(r.metres), mean: Units.short(r.fid.mean, 1), worst: Units.short(r.fid.worst, 1),
  }) + ' '
    + (off > 0.15 ? t('About {percent}% of the shape is away from the streets of {where}: move it in, or shrink it.', { percent: Math.round(off * 100), where }) + ' ' : '')
    + t('Drag ✥ to move the shape, or ⟳ to turn and resize it.');
}

// Whether it's fine to replace the route on the map without asking.
const mayReplaceForArt = () => (artFits && artFits.shown === artSignature()) || mayDiscard();

// Everything the art needs for the chosen shape, area and length, or null
// (with a message) if it can't be had.
function artSetup() {
  if (artTheme.value === 'mine' && !artMine.length) {
    planStatus.textContent = t('Upload an SVG first, or pick another set of shapes.');
    return null;
  }
  const rigor = Number(artRigor.value);
  const shape = Art.atRigor(allArtShapes().find(s => s.id === artShapeId) || Art.SHAPES[0], rigor);
  const length = Number(artKm.value);
  if (!(length > 0)) return null;
  if (!artArea.value) {
    planStatus.textContent = t('Add an area in Road Fill first: the art is drawn on its streets.');
    return null;
  }
  const g = planGraph();
  const mask = withinMask(g, artArea.value);
  if (!mask) return null;
  if (!mask.field) mask.field = Art.prepare(g, mask.allowed);  // kept with the mask, for the next go
  return { shape, rigor, km: Units.fromUnit(length) / 1000, length, where: mask.name, g, field: mask.field, allowed: mask.allowed };
}

document.getElementById('art-fit').onclick = async () => {
  if (!mayReplaceForArt()) return;
  const setup = artSetup();
  if (!setup) return;
  const { shape, km, length, where, field } = setup;
  const buttons = [...document.querySelectorAll('#art button')];
  buttons.forEach(b => { b.disabled = true; });
  try {
    const fits = await Art.fit(field, shape, { km, free: artFree.checked }, f => {
      planStatus.textContent = t('Fitting the {shape} into {where}… {percent}%', { shape: shape.name.toLowerCase(), where, percent: Math.round(f * 100) });
    });
    if (!fits.length) {
      planStatus.textContent = t('A {length} {shape} is too big for {where}. Try a shorter one, or a bigger area.', { length: `${length} ${Units.unit}`, shape: shape.name.toLowerCase(), where });
      return;
    }
    const results = [];
    for (const [k, placement] of fits.slice(0, ART_ROUTED).entries()) {
      planStatus.textContent = t('Drawing it on the streets… ({n} of {total})', { n: k + 1, total: Math.min(ART_ROUTED, fits.length) });
      await new Promise(r => setTimeout(r));
      const r = routeArt(setup, placement);
      if (r) results.push(r);
    }
    if (!results.length) {
      planStatus.textContent = t("Couldn't draw the {shape} on the streets of {where}.", { shape: shape.name.toLowerCase(), where });
      return;
    }
    results.sort((a, b) => a.fid.mean - b.fid.mean);
    artFits = { ...setup, results, index: 0 };
    showArtFit(0);
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
};

// The shape in the middle of the view, upright, at the chosen length, for
// placing by hand.
document.getElementById('art-place').onclick = () => {
  if (!mayReplaceForArt()) return;
  const setup = artSetup();
  if (!setup) return;
  const c = map.getCenter();
  const [cx, cy] = setup.field.toXY(c.lat, c.lng);
  const r = routeArt(setup, { cx, cy, s: Art.sizeFor(setup.shape, setup.km), rot: 0 });
  if (!r) {
    planStatus.textContent = t("The middle of the map isn't in {where}. Move the map there first, or pick another area.", { where: setup.where });
    return;
  }
  artFits = { ...setup, results: [r], index: 0 };
  showArtFit(0, { fit: false });
};

// Loose to strict (see Art.atRigor): the art on show is drawn again where it
// is, if it hasn't been changed since.
artRigor.onchange = () => {
  try { localStorage.setItem('feets-art-rigor', artRigor.value); } catch {}
  if (!artFits || artFits.shown !== artSignature() || !plan.art) return;
  const rigor = Number(artRigor.value);
  const base = allArtShapes().find(s => s.id === artFits.shape.id);
  if (!base) return;
  const next = { ...artFits, rigor, shape: Art.atRigor(base, rigor) };
  const r = routeArt(next, { ...plan.art });
  if (!r) return;
  artFits = next;
  artFits.results[artFits.index] = r;
  showArtFit(artFits.index, { fit: false });
};

artNext.onclick = () => {
  if (!artFits || !mayReplaceForArt()) return;
  showArtFit((artFits.index + 1) % artFits.results.length);
};

// The ✥ and ⟳ handles on the shape (drawn by drawPlan). Dragging moves the
// faint outline as you go; letting go draws the shape on the streets again.
function drawArtHandles(layer, outlineLine) {
  const placement = plan.art;
  if (!placement || !artFits || artFits.g !== planGraph() || publicView()) return;
  const { field, shape } = artFits;
  const ll = xy => L.latLng(...field.toLatLon(xy));
  const turnAt = p => [p.cx - Math.sin(p.rot * Math.PI / 180) * p.s * ART_REACH, p.cy + Math.cos(p.rot * Math.PI / 180) * p.s * ART_REACH];
  const handle = (cls, title, at) => L.marker(ll(at), {
    draggable: true, title, zIndexOffset: 1000, bubblingMouseEvents: false,
    icon: L.divIcon({ className: `art-handle ${cls}`, iconSize: [26, 26], html: cls === 'move' ? '✥' : '⟳' }),
  }).addTo(layer);
  let next = { ...placement };
  const move = handle('move', t('Drag to move the shape'), [placement.cx, placement.cy]);
  const turn = handle('turn', t('Drag to turn and resize the shape'), turnAt(placement));
  const preview = () => {
    outlineLine.setLatLngs(Art.outline(field, shape, next));
    const size = Units.dist(Art.kmFor(shape, next.s) * 1000);
    planStatus.textContent = (next.rot
      ? t('{shape}: about {distance}, turned {degrees}°.', { shape: shape.name, distance: size, degrees: Math.round(((next.rot % 360) + 540) % 360 - 180) })
      : t('{shape}: about {distance}.', { shape: shape.name, distance: size })) + ' ' + t('Let go to draw it on the streets.');
  };
  move.on('drag', e => {
    [next.cx, next.cy] = field.toXY(e.latlng.lat, e.latlng.lng);
    turn.setLatLng(ll(turnAt(next)));
    preview();
  });
  turn.on('drag', e => {
    const [x, y] = field.toXY(e.latlng.lat, e.latlng.lng);
    next.rot = Math.atan2(y - next.cy, x - next.cx) * 180 / Math.PI - 90;
    next.s = Math.max(100, Math.hypot(x - next.cx, y - next.cy) / ART_REACH);
    preview();
  });
  const done = () => {
    if (!mayReplaceForArt()) {
      drawPlan();  // put the handles back where they were
      return;
    }
    planStatus.textContent = t('Drawing it on the streets…');
    setTimeout(() => {
      const r = routeArt(artFits, { ...next });
      if (!r) {
        planStatus.textContent = t("That's off the streets of the area. Move it back in.");
        drawPlan();
        return;
      }
      artFits.results[artFits.index] = r;
      showArtFit(artFits.index, { fit: false, adjusted: true });
    });
  };
  move.on('dragend', done);
  turn.on('dragend', done);
}

// --- Ghost races ---
// Two activities on the same route, played back together against the clock
// (sped up), so you can see where one pulled ahead. Others that follow
// mostly the same route from about the same start are offered from an
// activity's popup. Times come from the GPX files (Store.trackPoints).
const RACE_NEAR = 40;          // metres: a point this close to the other line is on the same route
const RACE_SAME = 0.8;         // share of each line that must be on the other
const RACE_START = 250;        // metres apart the two starts can be
const RACE_SPEEDS = [30, 60, 120, 240];

// Points every `step` metres along an activity's (simplified) line.
function alongLine(track, step = 40) {
  const out = [];
  for (const seg of track.segments) {
    for (let i = 1; i < seg.length; i++) {
      const d = Planner.distance(...seg[i - 1], ...seg[i]);
      const n = Math.max(1, Math.ceil(d / step));
      for (let k = 0; k < n; k++) out.push([seg[i - 1][0] + (seg[i][0] - seg[i - 1][0]) * k / n, seg[i - 1][1] + (seg[i][1] - seg[i - 1][1]) * k / n]);
    }
  }
  return out;
}

// The share of points that lie within RACE_NEAR of a line's points (a grid lookup).
function shareNear(points, line) {
  const cell = RACE_NEAR;
  const key = ([la, lo]) => `${Math.floor(la * 111320 / cell)},${Math.floor(lo * 111320 * Math.cos(la * Math.PI / 180) / cell)}`;
  const grid = new Map();
  for (const p of line) {
    const k = key(p);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(p);
  }
  let near = 0;
  for (const p of points) {
    const [cy, cx] = key(p).split(',').map(Number);
    let hit = false;
    for (let y = cy - 1; y <= cy + 1 && !hit; y++) for (let x = cx - 1; x <= cx + 1 && !hit; x++) {
      for (const q of grid.get(`${y},${x}`) || []) if (Planner.distance(...p, ...q) <= RACE_NEAR) { hit = true; break; }
    }
    if (hit) near++;
  }
  return points.length ? near / points.length : 0;
}

// Other timed activities that follow the same route as `track`, newest first.
function sameRoute(track) {
  const mine = alongLine(track);
  if (mine.length < 2) return [];
  return [...loaded.values()].map(e => e.track)
    .filter(t => t.id !== track.id && t.metrics && t.metrics.moving && t.segments.length && t.segments[0].length)
    .filter(t => Planner.distance(...t.segments[0][0], ...track.segments[0][0]) <= RACE_START)
    .filter(t => Math.abs(t.distance - track.distance) <= track.distance * 0.25)
    .filter(t => {
      const theirs = alongLine(t);
      return shareNear(mine, theirs) >= RACE_SAME && shareNear(theirs, mine) >= RACE_SAME;
    })
    .sort((a, b) => (b.time || '').localeCompare(a.time || ''));
}

// The popup's race chooser: a button per activity on the same route.
function offerRaces(track, box, popup) {
  const others = sameRoute(track);
  box.querySelectorAll('.race-choices').forEach(el => el.remove());
  const list = document.createElement('div');
  list.className = 'race-choices';
  if (!others.length) {
    list.textContent = t('None of your other activities follow this route from the same start.');
  } else {
    list.append(Object.assign(document.createElement('small'), { textContent: t('Race against:') }));
    for (const other of others.slice(0, 8)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'link-button';
      b.textContent = `${new Date(other.time).toLocaleDateString(undefined, { dateStyle: 'medium' })} · ${clock(other.metrics.elapsed || other.metrics.moving)}`;
      b.onclick = () => {
        map.closePopup(popup);
        startRace(track, other).catch(err => alert(err.message));
      };
      list.append(b);
    }
  }
  box.append(list);
  if (popup.isOpen()) popup.update();
}

// A runner: the activity's points with times, seconds from its start, and
// metres along: { track, t, lat, lon, d, finish }.
async function raceRunner(track) {
  const points = (await Store.trackPoints(track.id)).filter(p => p[3] != null);
  if (points.length < 2) throw new Error(t('"{name}" has no times to race with.', { name: track.name }));
  const t0 = points[0][3];
  const r = { track, t: [], lat: [], lon: [], d: [] };
  let along = 0;
  points.forEach(([la, lo, , time], i) => {
    if (i) along += Planner.distance(r.lat[i - 1], r.lon[i - 1], la, lo);
    r.t.push(time - t0); r.lat.push(la); r.lon.push(lo); r.d.push(along);
  });
  r.finish = r.t[r.t.length - 1];
  return r;
}

// Where a runner is `at` seconds in: { lat, lon, d }.
function runnerAt(r, at) {
  const { t } = r;
  if (at >= r.finish) return { lat: r.lat[t.length - 1], lon: r.lon[t.length - 1], d: r.d[t.length - 1] };
  let lo = 0, hi = t.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= at) lo = mid; else hi = mid; }
  const f = t[hi] > t[lo] ? (at - t[lo]) / (t[hi] - t[lo]) : 0;
  return { lat: r.lat[lo] + (r.lat[hi] - r.lat[lo]) * f, lon: r.lon[lo] + (r.lon[hi] - r.lon[lo]) * f, d: r.d[lo] + (r.d[hi] - r.d[lo]) * f };
}

// When a runner first got `d` metres along (seconds in).
function runnerWhen(r, d) {
  const { d: ds, t } = r;
  if (d >= ds[ds.length - 1]) return r.finish;
  let lo = 0, hi = ds.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ds[mid] <= d) lo = mid; else hi = mid; }
  const f = ds[hi] > ds[lo] ? (d - ds[lo]) / (ds[hi] - ds[lo]) : 0;
  return t[lo] + (t[hi] - t[lo]) * f;
}

const RaceControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd() {
    const bar = L.DomUtil.create('div', 'race-control');
    bar.innerHTML = '<div class="race-buttons"><button type="button" class="race-play">▶</button>'
      + '<button type="button" class="race-speed"></button><button type="button" class="race-close" title="End the race">×</button></div>'
      + '<div class="race-clock"></div><div class="race-gap"></div>';
    L.DomEvent.disableClickPropagation(bar);
    L.DomEvent.disableScrollPropagation(bar);
    const [play, speed, close] = bar.querySelectorAll('button');
    play.onclick = () => toggleRace();
    speed.onclick = () => {
      race.speed = RACE_SPEEDS[(RACE_SPEEDS.indexOf(race.speed) + 1) % RACE_SPEEDS.length];
      showRace();
    };
    close.onclick = () => stopRace();
    this.bar = bar;
    return bar;
  },
});

// "Oct 11", or "Oct 11, 2025" for another year.
const shortDate = track => {
  const d = new Date(track.time);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};

async function startRace(a, b) {
  stopRace();
  if (mapMode !== 'tracks') setMode('tracks');
  const [first, second] = await Promise.all([raceRunner(a), raceRunner(b)]);
  // The newer one leads the colours: orange, with the older as a grey ghost.
  const runners = [first, second].sort((x, y) => (y.track.time || '').localeCompare(x.track.time || ''));
  const layer = L.layerGroup().addTo(map);
  const styles = [{ color: '#ff6d00', cls: 'race-you' }, { color: '#555', cls: 'race-ghost' }];
  runners.forEach((r, i) => {
    r.line = L.polyline(r.lat.map((la, k) => [la, r.lon[k]]), { color: styles[i].color, weight: 4, opacity: 0.45, interactive: false }).addTo(layer);
    r.marker = L.marker([r.lat[0], r.lon[0]], {
      interactive: false, keyboard: false, zIndexOffset: 1000 - i,
      icon: L.divIcon({ className: `race-marker ${styles[i].cls}`, iconSize: [18, 18], html: '' }),
    }).bindTooltip(shortDate(r.track), {
      permanent: true, direction: i ? 'left' : 'right', offset: [i ? -10 : 10, 0], className: `race-label ${styles[i].cls}`,
    }).addTo(layer);
  });
  // Just the race on the map: no activity's own line (an id none has).
  const solo = soloId;
  soloId = -1;
  render();
  const control = new RaceControl().addTo(map);
  race = { runners, layer, control, at: 0, playing: false, speed: 60, solo };
  map.fitBounds(runners[0].line.getBounds(), { padding: [40, 40] });
  showRace();
  toggleRace();
}

function stopRace() {
  if (!race) return;
  cancelAnimationFrame(race.frame);
  race.layer.remove();
  race.control.remove();
  soloId = race.solo;
  race = null;
  render();
}

function toggleRace() {
  if (!race) return;
  const end = Math.max(...race.runners.map(r => r.finish));
  if (!race.playing && race.at >= end) race.at = 0;
  race.playing = !race.playing;
  race.last = performance.now();
  if (race.playing) race.frame = requestAnimationFrame(stepRace);
  showRace();
}

function stepRace(now) {
  if (!race || !race.playing) return;
  race.at += Math.min(now - race.last, 100) / 1000 * race.speed;
  race.last = now;
  const end = Math.max(...race.runners.map(r => r.finish));
  if (race.at >= end) {
    race.at = end;
    race.playing = false;
  }
  showRace();
  if (race.playing) race.frame = requestAnimationFrame(stepRace);
}

// Markers, clock and who's ahead, for the race's time `at`.
function showRace() {
  const { runners, at, control } = race;
  const [you, ghost] = runners;
  const here = runners.map(r => runnerAt(r, at));
  runners.forEach((r, i) => r.marker.setLatLng([here[i].lat, here[i].lon]));
  const bar = control.bar;
  bar.querySelector('.race-play').textContent = race.playing ? '❚❚' : '▶';
  bar.querySelector('.race-speed').textContent = `${race.speed}×`;
  bar.querySelector('.race-clock').textContent = clock(at);
  const [a, b] = [shortDate(you.track), shortDate(ghost.track)];
  let gap;
  if (at >= you.finish && at >= ghost.finish) {
    const diff = Math.round(you.finish - ghost.finish);
    gap = diff === 0 ? t('A dead heat at {time}.', { time: clock(you.finish) })
      : t('{who} was faster by {gap}: {time} against {other}.', { who: diff < 0 ? a : b, gap: clock(Math.abs(diff)), time: clock(you.finish), other: clock(ghost.finish) });
  } else {
    // Ahead by distance now, and by time: how much later the other got that far.
    const lead = here[0].d - here[1].d;
    const [front, back] = lead >= 0 ? [0, 1] : [1, 0];
    const seconds = Math.round((runnerWhen(runners[back], here[front].d) - at));
    const who = front === 0 ? a : b;
    gap = Math.abs(lead) < 5 ? t('Neck and neck.')
      : at < runners[back].finish && seconds > 0 ? t('{who} ahead by {distance} ({time}).', { who, distance: km(Math.abs(lead)), time: clock(seconds) })
        : t('{who} ahead by {distance}.', { who, distance: km(Math.abs(lead)) });
  }
  bar.querySelector('.race-gap').textContent = gap;
}

// --- Segments ---
// Short stretches you time yourself on (see segments.js). Made from an
// activity's popup; the efforts on each are found a little after activities
// change, checking each activity in the primary sport once and keeping what's found on the
// server. A new best gets a note.
const segmentsBox = document.getElementById('segments-box');
let segments = [];     // as from Store.segments()
let segmentTimer = null, segmentRun = 0;
let segmentOpen = null;      // the id of the segment whose efforts are showing
let segmentHighlight = null;

async function loadSegments() {
  if (readOnly()) return;
  try {
    segments = await Store.segments();
  } catch {
    segments = [];
  }
  renderSegments();
}

function scheduleSegments() {
  clearTimeout(segmentTimer);
  segmentTimer = setTimeout(() => updateSegments().catch(err => console.error('Segments:', err)), 2500);
}

// The efforts on a segment by activities still here, fastest first:
// [{ track, start, seconds }].
function segmentEfforts(seg) {
  const out = [];
  for (const [id, list] of Object.entries(seg.efforts)) {
    const entry = loaded.get(Number(id));
    if (!entry) continue;
    for (const [start, seconds] of list) out.push({ track: entry.track, start, seconds });
  }
  return out.sort((a, b) => a.seconds - b.seconds);
}

// Activities not yet checked against each segment are checked now: the ones
// whose line could have done it (Segments.candidate) have their timed points
// fetched, once, and searched.
async function updateSegments() {
  if (!currentUser || readOnly() || !segments.length) return;
  const run = ++segmentRun;
  const tracks = [...loaded.values()].map(e => e.track).filter(t => Sport.counts(t) && t.metrics && t.metrics.moving);
  const timed = new Map();
  for (const seg of segments) {
    const firstLook = !Object.keys(seg.efforts).length;
    const before = segmentEfforts(seg)[0];
    const found = {};
    for (const t of tracks) {
      if (seg.efforts[t.id] !== undefined || !Segments.candidate(seg, t)) continue;
      try {
        if (!timed.has(t.id)) timed.set(t.id, await Store.trackPoints(t.id));
      } catch {
        continue;
      }
      if (run !== segmentRun) return;
      found[t.id] = Segments.efforts(seg, timed.get(t.id));
    }
    if (!Object.keys(found).length) continue;
    Object.assign(seg.efforts, found);
    await Store.saveSegmentEfforts(seg.id, found).catch(() => {});
    const best = segmentEfforts(seg)[0];
    if (!firstLook && best && found[best.track.id] && (!before || best.seconds < before.seconds)) {
      toast('🏅 ' + t('New best on {name}: {time}', { name: seg.name, time: clock(best.seconds) }),
        before ? t('{time} faster than your old best.', { time: clock(before.seconds - best.seconds) }) : t('Your first time on it.'));
    }
    renderSegments();
  }
  awardXp();
}

const paceOn = (seg, seconds) => paceText(seconds / (seg.distance / 1000));

function renderSegments() {
  segmentsBox.hidden = readOnly();
  document.getElementById('segments-count').textContent = segments.length ? `(${segments.length})` : '';
  document.getElementById('segments-hint').hidden = segments.length > 0;
  document.getElementById('segment-list').replaceChildren(...segments.map(seg => {
    const efforts = segmentEfforts(seg);
    const li = document.createElement('li');
    li.className = seg.id === segmentOpen ? 'open' : '';
    li.innerHTML = '<div class="segment-head"><strong></strong><span class="best"></span></div><small></small>';
    li.querySelector('strong').textContent = seg.name;
    li.querySelector('.best').textContent = efforts.length ? clock(efforts[0].seconds) : '–';
    li.querySelector('small').textContent = `${km(seg.distance)} · ` + (efforts.length ? tn('{n} effort', '{n} efforts', efforts.length) : t('no efforts yet'));
    li.querySelector('.segment-head').onclick = () => {
      segmentOpen = segmentOpen === seg.id ? null : seg.id;
      renderSegments();
      if (segmentOpen) showSegment(seg);
    };
    if (seg.id === segmentOpen) li.append(segmentDetail(seg, efforts));
    return li;
  }));
}

// A segment's leaderboard and tools.
function segmentDetail(seg, efforts) {
  const box = document.createElement('div');
  box.className = 'segment-detail';
  const table = document.createElement('ol');
  table.className = 'segment-board';
  table.replaceChildren(...efforts.slice(0, 10).map((e, i) => {
    const row = document.createElement('li');
    row.innerHTML = '<span class="rank"></span><span class="when"></span><span class="time"></span><span class="pace"></span>';
    row.querySelector('.rank').textContent = i === 0 ? '🏅' : `${i + 1}`;
    row.querySelector('.when').textContent = new Date(e.start * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' });
    row.querySelector('.time').textContent = clock(e.seconds);
    row.querySelector('.pace').textContent = paceOn(seg, e.seconds);
    row.title = e.track.name;
    return row;
  }));
  if (!efforts.length) table.append(Object.assign(document.createElement('li'), { textContent: t('None yet: checking your activities…') }));
  const tools = document.createElement('div');
  tools.className = 'segment-tools';
  const button = (text, onclick) => Object.assign(document.createElement('button'), { type: 'button', className: 'link-button', textContent: text, onclick });
  tools.append(
    button(t('Show'), () => showSegment(seg)),
    button(t('Rename'), async () => {
      const name = await askName(t('Rename segment'), seg.name, t('Rename'));
      if (!name) return;
      try {
        Object.assign(seg, { name: (await Store.renameSegment(seg.id, name)).name });
        renderSegments();
      } catch (err) { alert(err.message); }
    }),
    button(t('Delete'), async () => {
      if (!confirm(t('Delete the segment "{name}" and its times?', { name: seg.name }))) return;
      try {
        await Store.deleteSegment(seg.id);
        segments = segments.filter(s => s !== seg);
        renderSegments();
      } catch (err) { alert(err.message); }
    }),
  );
  if (efforts.length > 10) tools.prepend(Object.assign(document.createElement('small'), { textContent: t('Fastest 10 of {total}.', { total: efforts.length }) }));
  box.append(table, tools);
  return box;
}

// The segment in orange on the map, for a few seconds.
function showSegment(seg) {
  if (segmentHighlight) segmentHighlight.remove();
  segmentHighlight = L.polyline(seg.points, { color: '#ff6d00', weight: 8, opacity: 0.8, interactive: false }).addTo(map);
  map.fitBounds(segmentHighlight.getBounds(), { padding: [60, 60], maxZoom: 17 });
  const shown = segmentHighlight;
  setTimeout(() => { shown.remove(); if (segmentHighlight === shown) segmentHighlight = null; }, 6000);
}

// Making a segment: the activity's line in purple; click where it starts,
// then where it ends (again to change the end), and save.
async function startSegmentPick(track) {
  // segments.js is a file of its own: say so if it didn't load (not uploaded, say).
  if (typeof Segments === 'undefined') throw new Error("Segments can't be made: segments.js didn't load. Upload it next to app.js, then reload the page.");
  stopSegmentPick();
  if (race) stopRace();
  if (pointEdit) endPointEdit();
  if (mapMode !== 'tracks') setMode('tracks');
  const timed = (await Store.trackPoints(track.id)).filter(p => p[3] != null);
  if (timed.length < 2) throw new Error(t('"{name}" has no times to make a segment from.', { name: track.name }));
  const layer = L.layerGroup().addTo(map);
  const line = L.polyline(timed.map(p => [p[0], p[1]]), { color: '#8e24aa', weight: 5, opacity: 0.6, interactive: false }).addTo(layer);
  const piece = L.polyline([], { color: '#ff6d00', weight: 8, opacity: 0.9, interactive: false }).addTo(layer);
  const ends = L.layerGroup().addTo(layer);
  const panel = L.DomUtil.create('div', 'point-edit');
  panel.innerHTML = '<strong></strong><span class="step"></span>'
    + '<div><button type="button"></button><button class="link-button" type="button"></button></div>';
  panel.querySelector('strong').textContent = t('Making a segment');
  const step = panel.querySelector('.step');
  const [save, cancel] = panel.querySelectorAll('button');
  save.textContent = t('Save');
  cancel.textContent = t('Cancel');
  L.DomEvent.disableClickPropagation(panel);
  const control = L.control({ position: 'topright' });
  control.onAdd = () => panel;
  control.addTo(map);
  const solo = soloId;
  soloId = -1;  // just this activity's line while picking
  render();
  segmentPick = { track, timed, layer, control, solo, from: null, to: null, cut: null };
  step.textContent = t('Click the purple line where the segment starts.');
  save.disabled = true;

  // The point of the line nearest a click, if the click was near the line.
  const nearest = latlng => {
    let best = -1, bestD = Infinity;
    timed.forEach((p, i) => {
      const d = Planner.distance(latlng.lat, latlng.lng, p[0], p[1]);
      if (d < bestD) { bestD = d; best = i; }
    });
    return bestD <= 80 ? best : -1;
  };
  segmentPick.onClick = e => {
    const i = nearest(e.latlng);
    if (i < 0) {
      step.textContent = t('Click on the purple line, or a little closer to it.');
      return;
    }
    const pick = segmentPick;
    if (pick.from === null) pick.from = i;
    else pick.to = i;
    ends.clearLayers();
    for (const k of [pick.from, pick.to]) {
      if (k !== null) L.circleMarker([timed[k][0], timed[k][1]], { radius: 7, color: '#fff', weight: 2, fillColor: '#ff6d00', fillOpacity: 1, interactive: false }).addTo(ends);
    }
    if (pick.to === null) {
      step.textContent = t('Now click where it ends.');
      return;
    }
    pick.cut = Segments.cut(timed, pick.from, pick.to);
    piece.setLatLngs(pick.cut.points);
    const ok = pick.cut.distance >= Segments.MIN && pick.cut.distance <= Segments.MAX
      && Planner.distance(...pick.cut.points[0], ...pick.cut.points[pick.cut.points.length - 1]) > 2 * Segments.NEAR;
    save.disabled = !ok;
    const time = Math.abs(timed[pick.to][3] - timed[pick.from][3]);
    step.textContent = !ok
      ? (pick.cut.distance < Segments.MIN ? t("That's {distance}: make it at least {min}.", { distance: km(pick.cut.distance), min: km(Segments.MIN) })
        : pick.cut.distance > Segments.MAX ? t("That's {distance}: keep it under {max}.", { distance: km(pick.cut.distance), max: km(Segments.MAX) })
          : t('Its start and end are too close together: a segment can’t be a loop.'))
      : t('{distance}, {time} this time. Save it, or click again to move the end.', { distance: km(pick.cut.distance), time: clock(time) });
  };
  map.on('click', segmentPick.onClick);
  cancel.onclick = () => stopSegmentPick();
  save.onclick = async () => {
    const pick = segmentPick;
    const name = await askName(t('Name this segment'), t('{name} segment', { name: track.name }), t('Save'));
    if (!name) return;
    try {
      const seg = await Store.saveSegment({ name, points: pick.cut.points, distance: pick.cut.distance });
      segments = [...segments, seg].sort((a, b) => a.name.localeCompare(b.name));
      stopSegmentPick();
      segmentOpen = seg.id;
      segmentsBox.open = true;
      renderSegments();
      updateSegments().catch(err => console.error('Segments:', err));
    } catch (err) {
      alert(err.message);
    }
  };
  map.fitBounds(line.getBounds(), { padding: [40, 40] });
}

function stopSegmentPick() {
  if (!segmentPick) return;
  map.off('click', segmentPick.onClick);
  segmentPick.layer.remove();
  segmentPick.control.remove();
  soloId = segmentPick.solo;
  segmentPick = null;
  render();
}

// --- Small charts ---
// SVG helpers for the charts drawn in the page (Year in review, Routes).
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

// Arrow keys through a chart's marks (0 .. count - 1, in date order), for
// keyboards: left and right one at a time, Page Up and Down ten, Home and End
// the ends, and up and down through jump(at, +1 or -1) where a chart has
// another way to go. Focusing it picks `start`. Returns sync(i), to carry on
// from what the pointer picked.
function chartKeys(el, count, select, { start = count - 1, jump = null } = {}) {
  let at = null;
  el.tabIndex = 0;
  el.addEventListener('focus', () => { if (at === null) select(at = start); });
  el.addEventListener('keydown', e => {
    const from = at ?? start;
    let next = { ArrowRight: from + 1, ArrowLeft: from - 1, PageDown: from + 10, PageUp: from - 10, Home: 0, End: count - 1 }[e.key];
    if (next === undefined && jump && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) next = jump(from, e.key === 'ArrowUp' ? 1 : -1);
    if (next === undefined) return;
    e.preventDefault();
    select(at = Math.max(0, Math.min(count - 1, next)));
  });
  return i => { at = i; };
}

// --- Routes ---
// Activities that went the same way (routes.js), for Year in review's
// constellations and an activity's popup. Matching runs over every activity,
// a slice at a time so the page keeps going, once each time they change:
// matchRoutes() starts it (or joins the one under way), freshRoutes() is the
// result if it's up to date.
let routeCache = null;  // { key, match, byId, everyName }
let routeWork = null;   // { key, promise }: matching under way
let routeShown = null;  // { layer, control }: a route's activities on the map

const routeTracks = () => [...loaded.values()].map(e => e.track).filter(x => x.segments && x.segments.length);
const routeKey = tracks => tracks.map(x => x.id).join(',');

function freshRoutes() {
  return routeCache && routeCache.key === routeKey(routeTracks()) ? routeCache.match : null;
}

async function matchRoutes() {
  const tracks = routeTracks();
  const key = routeKey(tracks);
  if (routeCache && routeCache.key === key) return routeCache.match;
  if (routeWork && routeWork.key === key) return routeWork.promise;
  const work = { key };
  work.promise = (async () => {
    // routes.js is a file of its own: without it (not uploaded, say), no routes.
    const match = typeof Routes === 'undefined' ? { routes: [], of: new Map() }
      : await Routes.matchInSteps(tracks, x => (isRide(x) ? 'ride' : 'other'), () => routeWork !== work);
    if (!match) return matchRoutes();  // the activities changed meanwhile: match the new ones
    const everyName = new Map();
    for (const x of tracks) if (x.name) everyName.set(x.name, (everyName.get(x.name) || 0) + 1);
    routeCache = { key, match, byId: new Map(match.routes.map(r => [r.id, r])), everyName };
    if (routeWork === work) routeWork = null;
    return match;
  })();
  routeWork = work;
  return work.promise;
}

// The route an activity is on, if it's been that way more than once (and
// the routes are worked out: see matchRoutes).
function routeOf(track) {
  const match = freshRoutes();
  if (!match) return null;
  const route = match.of.has(track.id) ? routeCache.byId.get(match.of.get(track.id)) : null;
  return route && route.tracks.length > 1 ? route : null;
}

const median = list => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
const trackSpeed = x => (x.metrics && x.metrics.moving && x.distance ? x.distance / x.metrics.moving : null);

// A route's name, from all its activities: theirs, when most of them share
// one that's mostly used on this route and isn't one of Strava's made-up ones
// (so "Parkrun" or "River loop", never "Morning Run"), otherwise its
// distance and whether it comes back to its start.
const STRAVA_NAME = /^(Morning|Afternoon|Evening|Lunch|Night) [A-Z][\w ]*$/;
function routeName(route) {
  const { tracks } = route;
  const names = new Map();
  for (const x of tracks) if (x.name && !STRAVA_NAME.test(x.name)) names.set(x.name, (names.get(x.name) || 0) + 1);
  const [top, count] = [...names].sort((a, b) => b[1] - a[1])[0] || [];
  if (top && count >= tracks.length / 2 && count >= routeCache.everyName.get(top) / 2) return top;
  const metres = median(tracks.map(x => x.distance));
  const ends = tracks.map(x => {
    const pts = x.segments.flat();
    return Planner.distance(pts[0][0], pts[0][1], pts.at(-1)[0], pts.at(-1)[1]);
  });
  return median(ends) < 300 ? t('{distance} loop', { distance: statKm(metres) }) : t('{distance} one way', { distance: statKm(metres) });
}

// Where an activity stands on its route: { route, name, outing (1 = the
// first time), total, rank (1 = fastest, of `timed`), timed, versus (text:
// against the median of the others) }, or null if it's not on one (or the
// routes aren't worked out yet).
function routeStanding(track) {
  const route = routeOf(track);
  if (!route) return null;
  const standing = { route, name: routeName(route), outing: route.tracks.indexOf(track) + 1, total: route.tracks.length };
  const speed = trackSpeed(track);
  const timed = route.tracks.filter(trackSpeed);
  if (speed && timed.length > 1) {
    standing.rank = 1 + timed.filter(x => trackSpeed(x) > speed).length;
    standing.timed = timed.length;
    const usual = median(timed.filter(x => x !== track).map(trackSpeed));
    const ride = isRide(track);
    // Seconds per km for a run or walk, metres per second for a ride; under a
    // few seconds a km (or 0.5 km/h) is about the same.
    const diff = ride ? speed - usual : 1000 / usual - 1000 / speed;
    const text = ride ? Units.speed(Math.abs(diff)) : paceText(Math.abs(diff));
    standing.versus = Math.abs(diff) < (ride ? 0.14 : 3) ? t('about your usual')
      : diff > 0 ? t('{diff} faster than usual', { diff: text }) : t('{diff} slower than usual', { diff: text });
  }
  return standing;
}

// A route's outings as a constellation: a star each, across by date within
// span ([from, to] in ms), up by pace (ranked within these outings), bigger
// for further, joined by a minimum spanning tree, in the route's colour
// (the --route custom property, set by the caller). Pointing at a star, or
// the arrow keys once it has focus, says which outing it was in readout.
// tracks: oldest first.
function constellation(tracks, { span, readout, hint, W = 200, H = 120, PAD = 12 }) {
  const date = d => new Date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const describe = x => [date(x.time), x.name, statKm(x.distance), speedText(x)].filter(Boolean).join(' · ');
  const speeds = tracks.map(trackSpeed).filter(Boolean);
  const lo = Math.min(...speeds), hi = Math.max(...speeds);
  const longest = Math.max(...tracks.map(x => x.distance));
  const [from, to] = span;
  const stars = tracks.map(x => {
    const s = trackSpeed(x);
    const up = s && hi > lo ? (s - lo) / (hi - lo) : 0.5;
    return {
      x: PAD + Math.max(0, Math.min(1, (Date.parse(x.time) - from) / Math.max(1, to - from))) * (W - 2 * PAD),
      y: H - PAD - up * (H - 2 * PAD),
      r: 1.6 + 2.4 * Math.sqrt(x.distance / longest),
      bright: s ? 0.45 + 0.55 * up : 0.35,
      track: x,
    };
  });

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
  // Prim's minimum spanning tree over the stars.
  const joined = new Set([0]);
  while (joined.size < stars.length) {
    let best = null;
    for (const i of joined) {
      for (let j = 0; j < stars.length; j++) {
        if (joined.has(j)) continue;
        const d = Math.hypot(stars[i].x - stars[j].x, stars[i].y - stars[j].y);
        if (!best || d < best.d) best = { i, j, d };
      }
    }
    joined.add(best.j);
    const [a, b] = [stars[best.i], stars[best.j]];
    svg.append(svgEl('line', { x1: a.x.toFixed(1), y1: a.y.toFixed(1), x2: b.x.toFixed(1), y2: b.y.toFixed(1), class: 'route-line' }));
  }
  for (const s of stars) {
    svg.append(svgEl('circle', { cx: s.x.toFixed(1), cy: s.y.toFixed(1), r: s.r.toFixed(1), class: 'route-star', 'fill-opacity': s.bright.toFixed(2) }));
  }
  const mark = svgEl('circle', { class: 'route-mark', r: 6, visibility: 'hidden' });
  svg.append(mark);
  const showStar = s => {
    mark.setAttribute('visibility', s ? 'visible' : 'hidden');
    if (s) {
      mark.setAttribute('cx', s.x.toFixed(1));
      mark.setAttribute('cy', s.y.toFixed(1));
    }
    readout.textContent = s ? describe(s.track) : hint;
  };
  // The stars are in date order already: the keys go through them that way.
  const sync = chartKeys(svg, stars.length, i => showStar(stars[i]));
  const pick = event => {
    const m = svg.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(m.inverse());
    let best = null;
    for (const s of stars) {
      const d = Math.hypot(s.x - p.x, s.y - p.y);
      if (d < 14 && (!best || d < best.d)) best = { s, d };
    }
    showStar(best && best.s);
    if (best) sync(stars.indexOf(best.s));
  };
  svg.addEventListener('pointermove', pick);
  svg.addEventListener('pointerdown', pick);
  svg.addEventListener('pointerleave', () => mark.setAttribute('visibility', 'hidden'));
  return svg;
}

// Faster or slower over these outings (oldest first): the median pace of
// the first half of them against the second, as "5:31 → 5:07 /km" (a speed
// for rides), or '' with fewer than 4 timed.
function paceChange(tracks) {
  const timed = tracks.filter(trackSpeed);
  if (timed.length < 4) return '';
  const half = Math.floor(timed.length / 2);
  const [early, late] = [timed.slice(0, half), timed.slice(-half)].map(list => median(list.map(trackSpeed)));
  return isRide(tracks[0]) ? `${Units.speed(early)} → ${Units.speed(late)}`
    : `${paceText(1000 / early).split(' ')[0]} → ${paceText(1000 / late)}`;
}

// --- Routes you come back to ---
// A panel in the sidebar: every route gone more than once, most often first,
// each with its constellation over all its outings, its pace early against
// lately, and Show on map. Drawn when it's open, again when the activities
// change (render() asks; nothing happens unless they have).
const repeatBox = document.getElementById('repeat-box');
const repeatList = document.getElementById('repeat-list');
const repeatReadout = document.getElementById('repeat-readout');
const repeatMore = document.getElementById('repeat-more');
const REPEAT_PAGE = 10;
let repeatAll = false;   // all of them, not just the first REPEAT_PAGE
let repeatDrawn = null;  // what's drawn: the routes' key and repeatAll

async function renderRepeats() {
  if (repeatBox.hidden || !repeatBox.open) return;
  if (!freshRoutes()) {
    repeatList.replaceChildren(Object.assign(document.createElement('li'), { className: 'hint', textContent: t('Finding your routes…') }));
    repeatDrawn = null;
  }
  let match;
  try {
    match = await matchRoutes();
  } catch {
    return;
  }
  const drawn = `${routeCache.key}|${repeatAll}`;
  if (drawn === repeatDrawn || !repeatBox.open) return;
  repeatDrawn = drawn;
  const last = r => Date.parse(r.tracks.at(-1).time) || 0;
  const routes = match.routes.filter(r => r.tracks.length > 1)
    .sort((a, b) => b.tracks.length - a.tracks.length || last(b) - last(a));
  document.getElementById('repeat-count').textContent = routes.length ? `(${routes.length})` : '';
  const hint = t('Point at a star for its activity.');
  repeatReadout.textContent = routes.length ? hint : '';
  repeatList.replaceChildren(...(routes.length ? [] : [Object.assign(document.createElement('li'), {
    className: 'hint', textContent: t('Go the same way twice to see it here.'),
  })]));
  routes.slice(0, repeatAll ? routes.length : REPEAT_PAGE).forEach((route, n) => {
    const li = document.createElement('li');
    li.className = 'repeat';
    li.style.setProperty('--route', `var(--route-${(n % 6) + 1})`);
    const head = document.createElement('div');
    const name = Object.assign(document.createElement('strong'), { textContent: routeName(route) });
    const show = Object.assign(document.createElement('button'), { type: 'button', className: 'link-button', textContent: t('Show on map') });
    show.onclick = () => showRoute(route, route.tracks, n);
    head.append(name, show);
    const when = route.tracks.at(-1).time
      ? new Date(route.tracks.at(-1).time).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
    const facts = Object.assign(document.createElement('small'), {
      textContent: [tn('{n} outing', '{n} outings', route.tracks.length), when && t('last {date}', { date: when }), paceChange(route.tracks)]
        .filter(Boolean).join(' · '),
    });
    const times = route.tracks.map(x => Date.parse(x.time)).filter(Number.isFinite);
    const span = times.length ? [Math.min(...times), Math.max(Math.max(...times), Math.min(...times) + 1)] : [0, 1];
    const svg = constellation(route.tracks.filter(x => x.time), { span, readout: repeatReadout, hint, H: 56, PAD: 8 });
    svg.setAttribute('aria-label', `${routeName(route)}: ${tn('{n} outing', '{n} outings', route.tracks.length)}. ${t('The arrow keys step through them.')}`);
    li.append(head, facts, svg);
    repeatList.append(li);
  });
  repeatMore.hidden = repeatAll || routes.length <= REPEAT_PAGE;
  repeatMore.textContent = t('Show all {n}', { n: routes.length });
}

repeatBox.addEventListener('toggle', () => renderRepeats());
repeatMore.onclick = () => {
  repeatAll = true;
  renderRepeats();
};

// A route's activities on the map in their own colour (colour: an index into
// --route-1..6), until Done: pointing at one says when it was, clicking it
// opens its popup. tracks: which of them (e.g. a year's); all by default.
function showRoute(route, tracks = route.tracks, colour = 0) {
  hideRoute();
  if (reviewDialog.open) reviewDialog.close();
  if (mapMode !== 'tracks') setMode('tracks');
  const stroke = getComputedStyle(document.documentElement).getPropertyValue(`--route-${(colour % 6) + 1}`).trim() || '#2a7ae2';
  const layer = L.featureGroup().addTo(map);
  for (const x of tracks) {
    const when = x.time ? new Date(x.time).toLocaleDateString(undefined, { dateStyle: 'medium' }) : x.name;
    for (const seg of x.segments) {
      if (seg.length < 2) continue;
      L.polyline(seg, { color: stroke, weight: 5, opacity: 0.6 })
        .bindTooltip([when, speedText(x)].filter(Boolean).join(' · '), { sticky: true })
        .on('click', e => trackPopup(x, e.latlng))
        .addTo(layer);
    }
  }
  map.fitBounds(layer.getBounds(), { padding: [40, 40], maxZoom: 17 });
  const panel = L.DomUtil.create('div', 'point-edit route-shown');
  const title = document.createElement('strong');
  title.textContent = routeName(route);
  title.style.color = stroke;
  const count = document.createElement('span');
  count.textContent = tracks.length === route.tracks.length ? tn('{n} outing', '{n} outings', tracks.length)
    : t('{n} of its {total} outings', { n: tracks.length, total: route.tracks.length });
  const done = document.createElement('button');
  done.type = 'button';
  done.textContent = t('Done');
  done.onclick = hideRoute;
  const row = document.createElement('div');
  row.append(done);
  panel.append(title, count, row);
  L.DomEvent.disableClickPropagation(panel);
  const control = L.control({ position: 'topright' });
  control.onAdd = () => panel;
  control.addTo(map);
  routeShown = { layer, control };
}

function hideRoute() {
  if (!routeShown) return;
  routeShown.layer.remove();
  routeShown.control.remove();
  routeShown = null;
}
