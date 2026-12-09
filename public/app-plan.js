// Plan mode: route planning, tracing a route, and places (starting points
// and landmarks).
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Plan mode: route planning ---
// Click the map to add points; planner.js routes between them along the
// streets of your areas. The active area's streets are coloured by coverage,
// as in Streets mode, so you can aim for the ones you haven't run.
const planStatus = document.getElementById('plan-status');
let routes = [];  // saved, as from Store.routes()
// The route being drawn. waypoints: [[lat, lon]] on streets; legs[i] joins
// waypoints i and i+1, straight[i] when no streets connect them, or 'direct'
// when you made it straight (see legPopup).
// artShape: for GPS art, the shape it was made from ([lat, lon] points), drawn faintly underneath;
// art: its placement, for moving it by hand (see drawArtHandles).
const plan = { id: null, name: '', waypoints: [], legs: [], straight: [], dirty: false, artShape: null, art: null };
let planLayer = null;
let graph = null;
let graphKey = '';
const planBase = new WeakMap();  // prep -> { version, result }: coverage of the tracks on the map

// The street graph, rebuilt when areas or their unrunnable streets change.
function planGraph() {
  const key = areas.map(a => `${a.id}@${a.fetchedAt}:${(a.excluded || []).join('.')}`).join('|');
  if (!graph || key !== graphKey) {
    graph = Planner.build(areas);
    graphKey = key;
  }
  return graph;
}

// The part of the route from a to b: along the streets if they connect, or a
// straight line (drawn dashed) if they don't. avoid: steer off unrunnable
// streets (a route retraced from a run goes where the run went).
function legBetween(a, b, avoid = true) {
  const g = planGraph();
  const from = Planner.snap(g, a), to = Planner.snap(g, b);
  const found = from >= 0 && to >= 0 && Planner.route(g, from, to, avoid);
  return found ? { points: found.points, straight: false } : { points: [a, b], straight: true };
}

// The whole route as one line. Each leg starts where the last one ended, so
// that shared point is dropped. data: the plan, or a saved route's data.
const routePoints = data => (data.legs.length ? data.legs.flatMap((leg, i) => (i ? leg.slice(1) : leg)) : data.waypoints);

function lineMetres(points) {
  let m = 0;
  for (let i = 1; i < points.length; i++) m += Planner.distance(...points[i - 1], ...points[i]);
  return m;
}

// A click's nearest street point, or null (with a message) if there isn't one.
function snapClick(latlng) {
  if (!areas.length) {
    planStatus.textContent = t('Add an area in Road Fill first: routes follow its streets.');
    return null;
  }
  const g = planGraph();
  const i = Planner.snap(g, [latlng.lat, latlng.lng]);
  if (i < 0) {
    planStatus.textContent = t("There's no street of your areas near there. Click closer to one.");
    return null;
  }
  return [g.lat[i], g.lon[i]];
}

function addWaypoint(p) {
  if (plan.waypoints.length) {
    const leg = legBetween(plan.waypoints[plan.waypoints.length - 1], p);
    plan.legs.push(leg.points);
    plan.straight.push(leg.straight);
  }
  plan.waypoints.push(p);
  planChanged();
}

// After a drag: re-routes the legs into and out of point i.
function moveWaypoint(i, latlng) {
  const p = snapClick(latlng);
  if (p) {
    plan.waypoints[i] = p;
    for (const k of [i - 1, i]) {
      if (k < 0 || k >= plan.legs.length) continue;
      if (plan.straight[k] === 'direct') {
        plan.legs[k] = [plan.waypoints[k], plan.waypoints[k + 1]];
        continue;
      }
      const leg = legBetween(plan.waypoints[k], plan.waypoints[k + 1]);
      plan.legs[k] = leg.points;
      plan.straight[k] = leg.straight;
    }
  }
  planChanged();  // redraws, which also puts a point that couldn't move back
}

// Clicking the line: a part that wanders off can be a straight line between
// its two points instead (straight[i] 'direct'), and back again.
function legPopup(i, latlng) {
  const direct = plan.straight[i] === 'direct';
  const box = document.createElement('div');
  box.className = 'street-popup';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = direct ? t('Follow the streets') : t('Straight line here');
  button.onclick = () => {
    map.closePopup();
    const [a, b] = [plan.waypoints[i], plan.waypoints[i + 1]];
    const leg = direct ? legBetween(a, b) : { points: [a, b], straight: 'direct' };
    plan.legs[i] = leg.points;
    plan.straight[i] = leg.straight;
    planChanged();
  };
  box.append(button);
  L.popup().setLatLng(latlng).setContent(box).openOn(map);
}

// Removing the first or last point drops its one leg; removing a middle point
// replaces its two legs with one straight from its neighbours.
function removeWaypoint(i) {
  const last = plan.waypoints.length - 1;
  if (i === 0 || i === last) {
    const k = i === 0 ? 0 : last - 1;
    plan.legs.splice(k, 1);
    plan.straight.splice(k, 1);
  } else {
    const leg = legBetween(plan.waypoints[i - 1], plan.waypoints[i + 1]);
    plan.legs.splice(i - 1, 2, leg.points);
    plan.straight.splice(i - 1, 2, leg.straight);
  }
  plan.waypoints.splice(i, 1);
  planChanged();
}

function planChanged() {
  plan.dirty = true;
  planStatus.textContent = '';
  scheduleElevation();
  drawPlan();
  renderPlan();
}

// The route's elevation, from Elevation.forRoute: { profile, climb,
// estimated }, or 'loading', or { error } if there are no heights at all.
// Looked up after a pause in changes; a saved route keeps its own, so opening
// one needs no lookup unless some of it was estimated.
let planElevation = null;
let elevationTimer = null;
let elevationRun = 0;  // only the newest lookup's answer is used

function scheduleElevation() {
  clearTimeout(elevationTimer);
  const run = ++elevationRun;
  planElevation = plan.waypoints.length > 1 ? 'loading' : null;
  if (!planElevation) return;
  elevationTimer = setTimeout(async () => {
    let result;
    try {
      result = await Elevation.forRoute(routePoints(plan));
    } catch (err) {
      console.error('Elevation:', err);
      result = { error: err.message };
    }
    if (run !== elevationRun) return;
    planElevation = result;
    renderPlan();
  }, 700);
}

// Starts a new, empty route, or (with route) opens a saved one. The saved
// points are copied so editing doesn't change the copy in the routes list.
function resetPlan(route = null) {
  const data = route ? route.data : { waypoints: [], legs: [], straight: [] };
  Object.assign(plan, {
    id: route ? route.id : null,
    name: route ? route.name : '',
    waypoints: data.waypoints.map(p => [...p]),
    legs: data.legs.map(leg => leg.map(p => [...p])),
    straight: [...(data.straight || data.legs.map(() => false))],
    dirty: false,
    artShape: null,
    art: null,
  });
  planStatus.textContent = '';
  if (data.elevation) {
    clearTimeout(elevationTimer);
    elevationRun++;
    planElevation = data.elevation;
    if (data.elevation.estimated) scheduleElevation();  // the missing heights may be available now
  } else {
    scheduleElevation();  // routes saved before elevation existed
  }
  drawPlan();
  renderPlan();
}

// Starts a new route that retraces a run along the streets of your areas (see
// Planner.trace), ready to change and save like one you drew.
// Without streets to follow it says so and stays where it was.
function routeFromTrack(track) {
  if (!areas.length) {
    alert(t('To plan a route from a track, add an area in Road Fill first: routes follow its streets.'));
    return;
  }
  const waypoints = Planner.trace(planGraph(), track.segments.flat());
  if (waypoints.length < 2) {
    alert(t('"{name}" isn\'t on the streets of your areas. Add an area in Road Fill that covers it, then try again.', { name: track.name }));
    return;
  }
  if (!mayDiscard()) return;
  setMode('plan');
  resetPlan();
  for (let i = 1; i < waypoints.length; i++) {
    const leg = legBetween(waypoints[i - 1], waypoints[i], false);
    plan.legs.push(leg.points);
    plan.straight.push(leg.straight);
  }
  plan.waypoints = waypoints;
  plan.name = `${track.name} (copy)`;
  planChanged();
  map.invalidateSize();
  map.fitBounds(L.latLngBounds(routePoints(plan)), { padding: [40, 40], maxZoom: 17 });
}

// Asks before throwing away a route that hasn't been saved.
const mayDiscard = () => !plan.dirty || plan.waypoints.length < 2 || confirm(t('Discard the route you were drawing?'));

// The route line, plus draggable markers for its points: green start, red
// finish, small white ones in between.
function drawPlan() {
  stopTrace();
  traceControl.show(false);  // shown again below if there's a route to trace
  if (planLayer) planLayer.remove();
  planLayer = null;
  if (arrowLayer) arrowLayer.remove();
  arrowLayer = null;
  if (!planMode || !plan.waypoints.length) return;
  planLayer = L.layerGroup();
  if (plan.artShape) {
    const outline = L.polyline(plan.artShape, { color: '#8e24aa', weight: 6, opacity: 0.3, interactive: false }).addTo(planLayer);
    drawArtHandles(planLayer, outline);
  }
  plan.legs.forEach((leg, i) => {
    const line = L.polyline(leg, {
      color: '#1a73e8', weight: 5, opacity: 0.85, dashArray: plan.straight[i] ? '6 8' : null,
      className: 'plan-leg', interactive: !publicView(), bubblingMouseEvents: false,  // not a map click: that adds a point
    }).addTo(planLayer);
    line.on('click', e => legPopup(i, e.latlng));
  });
  const last = plan.waypoints.length - 1;
  plan.waypoints.forEach((p, i) => {
    const kind = i === 0 ? 'start' : i === last ? 'end' : 'via';
    if (publicView() && kind === 'via') return;  // nothing to edit, so just the ends
    const marker = L.marker(p, {
      draggable: !publicView(),
      title: publicView() ? (kind === 'start' ? t('Start') : t('Finish')) : t('Drag to move, click to remove'),
      interactive: !publicView(),
      icon: L.divIcon({ className: `plan-point ${kind}`, iconSize: kind === 'via' ? [12, 12] : [16, 16] }),
      zIndexOffset: kind === 'end' ? 200 : kind === 'start' ? 100 : 0,
    });
    marker.on('dragend', () => moveWaypoint(i, marker.getLatLng()));
    marker.on('click', () => removeWaypoint(i));
    marker.addTo(planLayer);
  });
  planLayer.addTo(map);
  drawArrows();
  traceControl.show(plan.waypoints.length > 1);
}

// Arrows along the route showing which way it goes: every ARROW_EVERY metres,
// or further apart when zoomed out so they stay ARROW_GAP pixels apart.
// Distance markers too, at each km (or mile), or every 2, 5, 10... when
// zoomed out so they stay MARK_GAP pixels apart; none at the finish itself.
// Redrawn on zoom; they ignore clicks, which go to the line or the map.
const ARROW_EVERY = 200, ARROW_GAP = 60, MARK_GAP = 45;
const MARK_STEPS = [1, 2, 5, 10, 20, 50, 100];
let arrowLayer = null;

function drawArrows() {
  if (arrowLayer) arrowLayer.remove();
  arrowLayer = null;
  if (!planLayer || plan.waypoints.length < 2) return;
  const points = routePoints(plan);
  const lat = map.getCenter().lat;
  const metresPerPixel = 40075016 * Math.cos(lat * Math.PI / 180) / 2 ** (map.getZoom() + 8);
  const every = Math.max(ARROW_EVERY, ARROW_GAP * metresPerPixel);
  const step = MARK_STEPS.find(n => n * Units.perUnit >= MARK_GAP * metresPerPixel) || MARK_STEPS[MARK_STEPS.length - 1];
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Planner.distance(...points[i - 1], ...points[i]);
  arrowLayer = L.layerGroup();
  let next = every / 2;  // the first one a little way from the start marker
  let mark = step;       // in km or miles
  let along = 0;
  const at = (a, b, d, m) => [a[0] + (b[0] - a[0]) * (m - along) / d, a[1] + (b[1] - a[1]) * (m - along) / d];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = Planner.distance(...a, ...b);
    // Web Mercator keeps angles, so the compass bearing is the angle on screen.
    const bearing = Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI;
    while (d > 0 && next <= along + d) {
      L.marker(at(a, b, d, next), {
        interactive: false,
        keyboard: false,
        zIndexOffset: -1000,  // under the route's points
        icon: L.divIcon({ className: 'plan-arrow', iconSize: [14, 14], html: `<span style="transform: rotate(${bearing.toFixed(0)}deg)"></span>` }),
      }).addTo(arrowLayer);
      next += every;
    }
    // Skip one that would sit on, or just short of, the finish marker.
    while (d > 0 && Units.fromUnit(mark) <= along + d && Units.fromUnit(mark) < total - MARK_GAP * metresPerPixel / 2) {
      L.marker(at(a, b, d, Units.fromUnit(mark)), {
        interactive: false,
        keyboard: false,
        zIndexOffset: -500,  // over the arrows, under the route's points
        icon: L.divIcon({ className: 'plan-mark', iconSize: [22, 22], html: `<span>${mark}</span>` }),
      }).addTo(arrowLayer);
      mark += step;
    }
    along += d;
  }
  arrowLayer.addTo(map);
}

map.on('zoomend', () => { if (planLayer) drawArrows(); });

// --- Tracing a route ---
// ▶ on the map sends a marker along the route from start to finish, leaving
// a bright trail behind it, so where a route crosses or doubles back on
// itself you can see which way it goes each time. At 1× a route takes about
// TRACE_SECONDS, however long it is; the map follows the marker.
const TRACE_SECONDS = 20;
const TRACE_SPEEDS = [0.5, 1, 2, 4];
let trace = null;  // { points, along, total, at, layer, marker, trail, frame, last, playing }
let traceSpeed = 1;
try { traceSpeed = TRACE_SPEEDS.includes(Number(localStorage.getItem('feets-trace-speed'))) ? Number(localStorage.getItem('feets-trace-speed')) : 1; } catch {}

const TraceControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd() {
    const bar = L.DomUtil.create('div', 'trace-control leaflet-bar');
    bar.innerHTML = '<button type="button" class="trace-play">▶</button>'
      + '<button type="button" class="trace-speed" title="Speed"></button>'
      + '<span class="trace-km"></span>';
    bar.querySelector('.trace-play').title = t('Trace the route from start to finish');
    bar.querySelector('.trace-speed').title = t('Speed');
    L.DomEvent.disableClickPropagation(bar);
    L.DomEvent.disableScrollPropagation(bar);
    [this.play, this.speed] = bar.querySelectorAll('button');
    this.km = bar.querySelector('.trace-km');
    this.play.onclick = () => toggleTrace();
    this.speed.onclick = () => {
      traceSpeed = TRACE_SPEEDS[(TRACE_SPEEDS.indexOf(traceSpeed) + 1) % TRACE_SPEEDS.length];
      try { localStorage.setItem('feets-trace-speed', String(traceSpeed)); } catch {}
      this.update();
    };
    this.bar = bar;
    this.show(false);
    this.update();
    return bar;
  },
  show(on) {
    this.bar.hidden = !on;
  },
  // The buttons and the distance, from the trace's state.
  update() {
    const playing = trace && trace.playing;
    const done = trace && !playing && trace.at >= trace.total;
    this.play.textContent = playing ? '❚❚' : done ? '↺' : '▶';
    this.play.title = (playing ? t('Pause') : done ? t('Trace it again') : trace ? t('Carry on') : t('Trace the route from start to finish'));
    this.speed.textContent = `${traceSpeed === 0.5 ? '½' : traceSpeed}×`;
    this.km.textContent = trace ? `${Units.toUnit(trace.at).toFixed(1)} / ${Units.dist(trace.total)}` : '';
    this.km.hidden = !trace;
  },
});
const traceControl = new TraceControl().addTo(map);

function toggleTrace() {
  if (trace && trace.playing) {
    trace.playing = false;
    cancelAnimationFrame(trace.frame);
    traceControl.update();
    return;
  }
  if (!trace || trace.at >= trace.total) startTrace();
  trace.playing = true;
  trace.last = performance.now();
  trace.frame = requestAnimationFrame(stepTrace);
  traceControl.update();
}

function startTrace() {
  stopTrace();
  const points = routePoints(plan);
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Planner.distance(...points[i - 1], ...points[i]));
  const total = along[along.length - 1];
  const layer = L.layerGroup().addTo(map);
  const trail = L.polyline([points[0]], { color: '#ff6d00', weight: 7, opacity: 0.9, interactive: false }).addTo(layer);
  const marker = L.marker(points[0], {
    interactive: false, keyboard: false, zIndexOffset: 1000,
    icon: L.divIcon({ className: 'trace-marker', iconSize: [22, 22], html: '<span></span>' }),
  }).addTo(layer);
  trace = { points, along, total, at: 0, index: 1, layer, trail, trailPoints: [points[0]], marker, playing: false };
}

function stopTrace() {
  if (!trace) return;
  cancelAnimationFrame(trace.frame);
  trace.layer.remove();
  trace = null;
  traceControl.update();
}

function stepTrace(now) {
  const t = trace;
  if (!t || !t.playing) return;
  const speed = Math.max(t.total / TRACE_SECONDS, 20) * traceSpeed;  // metres per second
  t.at = Math.min(t.total, t.at + speed * Math.min(now - t.last, 100) / 1000);
  t.last = now;
  // Points passed join the trail; the marker sits between two of them.
  while (t.index < t.points.length - 1 && t.along[t.index] <= t.at) t.trailPoints.push(t.points[t.index++]);
  const a = t.points[t.index - 1], b = t.points[t.index];
  const span = t.along[t.index] - t.along[t.index - 1];
  const f = span ? (t.at - t.along[t.index - 1]) / span : 1;
  const here = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  t.trail.setLatLngs([...t.trailPoints, here]);
  t.marker.setLatLng(here);
  const bearing = Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI;
  t.marker.getElement().firstChild.style.transform = `rotate(${bearing.toFixed(0)}deg)`;
  if (!map.getBounds().pad(-0.15).contains(here)) map.panTo(here);
  if (t.at >= t.total) t.playing = false;
  else t.frame = requestAnimationFrame(stepTrace);
  traceControl.update();
}

// Coverage of an area by the tracks on the map. It only changes when they
// do, so it's kept between clicks.
function trackCoverage(area) {
  const prep = Coverage.prepared(area);
  let base = planBase.get(prep);
  if (!base || base.version !== trackVersion) {
    const shown = [...loaded.values()].filter(e => onMap(e.track)).map(e => e.track.segments);
    base = { version: trackVersion, result: Coverage.compute(prep, shown) };
    planBase.set(prep, base);
  }
  return base.result;
}

// Metres of the route on streets the tracks on the map haven't covered.
function newStreetMetres(points) {
  const byWay = new Map();  // areas can overlap, so count each street once
  for (const area of areas) {
    const prep = Coverage.prepared(area);
    for (const [id, m] of Coverage.gain(prep, trackCoverage(area), [[points]])) byWay.set(id, Math.max(byWay.get(id) || 0, m));
  }
  let metres = 0;
  for (const m of byWay.values()) metres += m;
  return metres;
}

// The Plan panel: the route's name, distance and help text, and which buttons work.
function renderPlan() {
  const n = plan.waypoints.length;
  const title = document.getElementById('plan-title');
  title.textContent = (plan.name || t('New route')) + (plan.dirty && n > 1 ? ' ' + t('(not saved)') : '');
  const stats = document.getElementById('plan-stats');
  const e = planElevation;
  const climb = n < 2 || !e ? ''
    : e === 'loading' ? ' · ' + t('climb…')
      : e.error ? ' · ' + t('climb unavailable: {message}', { message: e.error })
        // Some heights filled in from the ones either side (see Elevation.forRoute).
        : e.estimated ? ` · ≈ ${climbText(e.climb)} ` + (e.estimated >= 0.05
          ? t('(estimated, {percent}% of heights missing)', { percent: Math.round(e.estimated * 100) }) : t('(estimated)'))
          : ` · ${climbText(e.climb)}`;
  const chart = document.getElementById('plan-elevation');
  chart.replaceChildren(...(n > 1 && planElevation && planElevation.profile ? [Elevation.chart(planElevation.profile)] : []));
  if (publicView()) {
    stats.textContent = n > 1 ? km(lineMetres(routePoints(plan))) + climb : routes.length ? t('Pick a route below.') : t('No routes shared yet.');
  } else if (n < 2) {
    stats.textContent = !areas.length ? t('Add an area in Road Fill first: routes follow its streets.')
      : n ? t('Now click where to go next.') : t('Click the map to start a route. Each click adds a point, routed along the streets of your areas. Drag a point to move it, click it to remove it. Click the line to make a part of it straight.');
  } else {
    const points = routePoints(plan);
    const metres = lineMetres(points);
    // Street lengths are shared out by their points, so a short route can come out a little over.
    const fresh = Math.min(metres, newStreetMetres(points));
    stats.textContent = `${km(metres)}${climb} · ` + t('{distance} on new streets', { distance: km(fresh) })
      + (plan.straight.some(Boolean) ? '. ' + t('Dashed parts are straight lines.') : '');
  }
  document.getElementById('plan-undo').disabled = !n;
  document.getElementById('plan-loop').disabled = n < 2;
  document.getElementById('plan-reverse').disabled = n < 2;
  document.getElementById('plan-clear').disabled = !n;
  document.getElementById('plan-save').disabled = n < 2;  // view-only accounts don't see it (style.css)
  document.getElementById('plan-gpx').disabled = n < 2;
  renderRouteList();
}

// How the saved routes are listed. `routes` itself stays newest first (last
// changed), as the server sends them. Remembered per browser.
const routeSort = document.getElementById('route-sort');
try { routeSort.value = localStorage.getItem('feets-route-sort') || 'newest'; } catch {}
routeSort.onchange = () => {
  try { localStorage.setItem('feets-route-sort', routeSort.value); } catch {}
  renderRouteList();
};
const ROUTE_ORDERS = {
  newest: () => 0,
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),  // "Loop 2" before "Loop 10"
  shortest: (a, b) => a.distance - b.distance,
  longest: (a, b) => b.distance - a.distance,
};

// Private routes (only ever sent to their owner) first, for convenience, then
// the shared ones. Each gets a heading when there are both.
function renderRouteList() {
  const box = document.getElementById('routes');
  box.hidden = !routes.length;
  box.querySelector('.count').textContent = `(${routes.length})`;
  routeSort.hidden = routes.length < 2;
  const sorted = [...routes].sort(ROUTE_ORDERS[routeSort.value] || ROUTE_ORDERS.newest);
  const shared = sorted.filter(r => !r.private), mine = sorted.filter(r => r.private);
  const head = text => {
    const li = document.createElement('li');
    li.className = 'route-head';
    li.textContent = text;
    return li;
  };
  document.getElementById('route-list').replaceChildren(
    ...(mine.length ? [head(t('Private: only you see these') + ` (${mine.length})`)] : []), ...mine.map(routeItem),
    ...(mine.length && shared.length ? [head(t('Shared') + ` (${shared.length})`)] : []), ...shared.map(routeItem));
}

function routeItem(r) {
  const li = document.createElement('li');
  li.classList.toggle('current', r.id === plan.id);
  // Name and distance, then the actions on a line of their own.
  li.innerHTML = '<button class="link-button name" type="button"></button><small></small>'
    + '<span class="actions"></span>';
  li.querySelector('.name').title = t('Open');
  li.querySelector('.name').textContent = r.name;
  li.querySelector('.name').onclick = () => openRoute(r);
  // Just the distance: not every saved route has its climb stored, so that's
  // only shown in the panel for the route that's open.
  li.querySelector('small').textContent = km(r.distance);
  const actions = li.querySelector('.actions');
  const action = (label, onclick, title) => {
    const button = document.createElement('button');
    button.className = 'link-button';
    button.type = 'button';
    button.textContent = label;
    if (title) button.title = title;
    button.onclick = onclick;
    actions.append(button);
  };
  action(t('GPX'), () => downloadRoute(r.name, r.data));
  actions.append(notesButton({ target: `route:${r.id}`, get: () => routeNoteInfo(r) }));
  if (publicView()) action(t('Share'), () => shareRouteLink(r), t('Send someone a link to this route'));
  if (!readOnly()) {
    // A view link can't see a private route, so there's no link to make.
    if (!r.private) action(t('Link'), () => shareRoute(r), t('A link that opens this route, no login needed'));
    action(t('Race'), () => raceDialog({ route: r }), t('Make a virtual race on this route: anyone with its link can upload a run and get a time'));
    action(t('Rename'), () => renameRoute(r));
    if (r.private) action(t('Make shared'), () => setRoutePrivate(r, false), t('Move to your shared routes, which view links and viewers can see'));
    else action(t('Make private'), () => setRoutePrivate(r, true), t('Keep this route to yourself: view links and viewers stop seeing it'));
    action(t('Delete'), () => deleteRoute(r));
  }
  return li;
}

async function setRoutePrivate(r, isPrivate) {
  try {
    const saved = await Store.setRoutePrivate(r.id, isPrivate);
    routes = [saved, ...routes.filter(o => o.id !== saved.id)];
    planStatus.textContent = isPrivate ? t('"{name}" is private now.', { name: saved.name }) : t('"{name}" is shared now.', { name: saved.name });
    renderRouteList();
  } catch (err) {
    alert(err.message);
  }
}

// Share on a view link: this view link, opening this route. Phones get the
// system share sheet; elsewhere the link is copied, or shown to copy by hand.
async function shareRouteLink(r) {
  const url = viewUrl(viewCode, r.id);
  if (navigator.share) {
    try {
      await navigator.share({ title: r.name, text: t('{name}: {distance} route', { name: r.name, distance: km(r.distance) }), url });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;  // closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    planStatus.textContent = t('Link to "{name}" copied.', { name: r.name });
  } catch {
    prompt(t('Link to "{name}":', { name: r.name }), url);
  }
}

// Clicking a saved route: opens it for editing (or just viewing, on a view
// link) and zooms to it.
function openRoute(r) {
  if (r.id === plan.id && !plan.dirty) return;
  if (!mayDiscard()) return;
  resetPlan(r);
  const points = routePoints(r.data);
  if (points.length) {
    map.invalidateSize();  // the panel may have just changed size (on a phone it sits under the map)
    map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 17 });
  }
}

async function deleteRoute(r) {
  if (!confirm(t('Delete the route "{name}"?', { name: r.name }))) return;
  try {
    await Store.deleteRoute(r.id);
    routes = routes.filter(o => o.id !== r.id);
    if (plan.id === r.id) {
      plan.id = null;  // what's drawn stays, as a new unsaved route
      plan.dirty = true;
    }
    renderPlan();
  } catch (err) {
    alert(err.message);
  }
}

// Saves a route as a .gpx file, built in the browser. Characters that aren't
// allowed in file names are dropped from the name.
function downloadRoute(name, data) {
  const blob = new Blob([Planner.gpx(name, routePoints(data))], { type: 'application/gpx+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (name.replace(/[\\/:*?"<>|]+/g, '').trim() || 'route') + '.gpx';
  a.click();
  URL.revokeObjectURL(a.href);
}

async function loadRoutes() {
  try {
    routes = await Store.routes();
  } catch {
    routes = [];
  }
  renderRouteList();
}

// --- Places: starting points and landmarks ---
// Starting points are the places you park or set off from, each with what's
// there (parking, washrooms, lighting, water); landmarks are things worth
// passing (bridges, lookouts...). Each has a rating and notes. They're on the
// map in Planning (and on view links), where clicking one opens its card: the
// details, the saved routes that start there (or pass by), directions, and
// Start a route here (or Add to route). Private ones, like private routes,
// are only sent to their owner. Both come from Store.starts(), told apart by kind.
let starts = [];  // starting points and landmarks, as from Store.starts(), by name
let startLayer = null;
let placingStart = null;  // picking a place on the map: { kind } for a new one, or the one being moved
let shownStart = null;    // the one whose card is open
const START_NEAR = 300;   // metres: a saved route whose first point is this close starts "here"
const LANDMARK_NEAR = 50; // metres: a saved route this close to a landmark passes it
const startDialog = document.getElementById('start-dialog');
const startEdit = document.getElementById('start-edit');

// What each answer is called on a card. The no/none answers are shown faded.
const START_KINDS = {
  parking: { icon: '🅿️', free: 'Free parking', paid: 'Paid parking', commercial: 'Commercial parking lot', street: 'Street parking', none: 'No parking' },
  washrooms: { icon: '🚻', yes: 'Washrooms', seasonal: 'Washrooms in season', retail: 'Retail washrooms', no: 'No washrooms' },
  lighting: { icon: '💡', lit: 'Well lit', some: 'Partly lit', dark: 'Not lit' },
  water: { icon: '🚰', yes: 'Drinking water', seasonal: 'Water in season', no: 'No drinking water' },
};
const START_LACKS = ['none', 'no', 'dark'];
// What a landmark is: its pin's icon and name. '' (not given) is shown as other.
const LANDMARK_TYPES = {
  bridge: { icon: '🌉', name: 'Bridge' },
  lookout: { icon: '🔭', name: 'Lookout' },
  monument: { icon: '🏛️', name: 'Monument' },
  art: { icon: '🎨', name: 'Public art' },
  waterfall: { icon: '💧', name: 'Waterfall' },
  tree: { icon: '🌳', name: 'Notable tree' },
  beach: { icon: '🏖️', name: 'Beach' },
  other: { icon: '📍', name: 'Landmark' },
};
const landmarkType = s => LANDMARK_TYPES[s.info.type] || LANDMARK_TYPES.other;
const isLandmark = s => s.kind === 'landmark';
const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n);

function drawStarts() {
  if (startLayer) startLayer.remove();
  startLayer = null;
  if (!planMode || !starts.length) return;
  startLayer = L.layerGroup();
  for (const s of starts) {
    // Starting points: a teal pin with a flag. Landmarks: a round badge with their icon.
    const icon = isLandmark(s)
      ? L.divIcon({ className: 'landmark-spot' + (s.private ? ' private' : ''), iconSize: [28, 28], html: `<span>${landmarkType(s).icon}</span>` })
      : L.divIcon({
        className: 'start-spot' + (s.private ? ' private' : ''), iconSize: [26, 32], iconAnchor: [13, 31],
        html: '<svg viewBox="0 0 26 32" aria-hidden="true"><path class="pin" d="M13 31C13 31 2 19 2 12a11 11 0 0 1 22 0c0 7-11 19-11 19z"/>'
          + '<path class="flag" d="M9.5 18V6.5M9.5 7h8l-2 3 2 3h-8"/></svg>',
      });
    L.marker([s.lat, s.lon], {
      title: s.name,
      zIndexOffset: 300,  // over the route's points: clicking one opens its card, not a waypoint
      icon,
    }).on('click', () => openStart(s)).addTo(startLayer);
  }
  startLayer.addTo(map);
}

// The panel's lists: each one's name, with icons for what's there (or what
// it is) and its stars.
function renderStartList() {
  for (const kind of ['start', 'landmark']) {
    const mine = starts.filter(s => (s.kind || 'start') === kind);
    const prefix = kind === 'start' ? 'start' : 'landmark';
    const box = document.getElementById(kind === 'start' ? 'starts' : 'landmarks');
    // Viewers and view links only see a list when there's something in it.
    box.hidden = readOnly() && !mine.length;
    box.querySelector('.count').textContent = mine.length ? `(${mine.length})` : '';
    document.getElementById(`${prefix}-empty`).hidden = mine.length > 0 || readOnly();
    document.getElementById(`${prefix}-add`).hidden = readOnly();
    document.getElementById(`${prefix}-list`).replaceChildren(...mine.map(s => {
      const li = document.createElement('li');
      li.innerHTML = '<button class="link-button name" type="button"></button><small></small>';
      li.querySelector('.name').title = t('Show on the map');
      li.querySelector('.name').textContent = s.name;
      li.querySelector('.name').onclick = () => {
        map.invalidateSize();
        map.setView([s.lat, s.lon], Math.max(map.getZoom(), 15));
        openStart(s);
      };
      const has = isLandmark(s) ? [landmarkType(s).icon]
        : Object.entries(START_KINDS).filter(([k]) => s.info[k] && !START_LACKS.includes(s.info[k])).map(([, k]) => k.icon);
      li.querySelector('small').textContent = [s.private ? t('private') : '', has.join(''), s.info.rating ? stars(s.info.rating) : '']
        .filter(Boolean).join(' · ');
      return li;
    }));
  }
}

// Saved routes whose first point is near a starting point, nearest first.
function routesFrom(s) {
  return routes.map(r => {
    const first = routePoints(r.data)[0];
    return { r, d: first ? Planner.distance(s.lat, s.lon, first[0], first[1]) : Infinity };
  }).filter(o => o.d <= START_NEAR).sort((a, b) => a.d - b.d).map(o => o.r);
}

// Metres from a place to the nearest part of a line, on a flat map around the
// place (plenty for tens of metres).
function metresToLine(s, points) {
  const kx = 111320 * Math.cos(s.lat * Math.PI / 180), ky = 110540;
  const xy = p => [(p[1] - s.lon) * kx, (p[0] - s.lat) * ky];
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const [bx, by] = xy(points[i]);
    if (!i) {
      best = Math.hypot(bx, by);
      continue;
    }
    const [ax, ay] = xy(points[i - 1]);
    const dx = bx - ax, dy = by - ay;
    const f = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
    best = Math.min(best, Math.hypot(ax + dx * f, ay + dy * f));
  }
  return best;
}

// Saved routes that go past a landmark, shortest first.
function routesPast(s) {
  return routes.filter(r => metresToLine(s, routePoints(r.data)) <= LANDMARK_NEAR).sort((a, b) => a.distance - b.distance);
}

// The card, over the map.
function openStart(s) {
  shownStart = s;
  const landmark = isLandmark(s);
  document.getElementById('start-dialog-name').textContent = s.name;
  const rating = document.getElementById('start-dialog-rating');
  rating.hidden = !s.info.rating;
  rating.textContent = stars(s.info.rating);
  rating.title = t('{n} out of 5', { n: s.info.rating });
  document.getElementById('start-dialog-private').hidden = !s.private;
  const line = (icon, text, lacks = false) => {
    const li = document.createElement('li');
    li.classList.toggle('lacks', lacks);
    li.innerHTML = '<span class="icon" aria-hidden="true"></span><span></span>';
    li.firstChild.textContent = icon;
    li.lastChild.textContent = text;
    return li;
  };
  const info = landmark ? [line(landmarkType(s).icon, t(landmarkType(s).name))]
    : Object.entries(START_KINDS).filter(([k]) => s.info[k]).map(([k, kind]) => line(kind.icon, t(kind[s.info[k]]), START_LACKS.includes(s.info[k])));
  const list = document.getElementById('start-dialog-info');
  list.replaceChildren(...info);
  list.hidden = !info.length;
  const notes = document.getElementById('start-dialog-notes');
  notes.textContent = s.info.notes;
  notes.hidden = !s.info.notes;
  document.getElementById('start-dialog-empty').hidden = landmark || Boolean(info.length || s.info.notes || s.info.rating);
  const found = landmark ? routesPast(s) : routesFrom(s);
  const routesBox = document.getElementById('start-dialog-routes');
  routesBox.hidden = !found.length;
  routesBox.querySelector('h3').textContent = landmark ? t('Routes that pass by') : t('Routes from here');
  routesBox.querySelector('ul').replaceChildren(...found.map(r => {
    const li = document.createElement('li');
    li.innerHTML = '<button class="link-button" type="button"></button> <small></small>';
    li.firstChild.textContent = r.name;
    li.firstChild.onclick = () => {
      startDialog.close();
      openRoute(r);
    };
    li.lastChild.textContent = km(r.distance);
    return li;
  }));
  // Viewers can plan a route (not save it); a view link only looks.
  const planButton = document.getElementById('start-dialog-plan');
  planButton.hidden = publicView();
  planButton.textContent = landmark ? t('Add to route') : t('Start a route here');
  planButton.title = landmark ? t('Route on from your last point to the street nearest it, or start a route there')
    : t('A new route from the nearest street: click on from there, or Make a loop');
  document.getElementById('start-dialog-directions').href = `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}`;
  document.getElementById('start-dialog-owner').hidden = readOnly();
  if (!startDialog.open) startDialog.showModal();
}

document.getElementById('start-dialog-close').onclick = () => startDialog.close();
// A click on the backdrop (the dialog itself, outside its card) closes it.
startDialog.onclick = e => { if (e.target === startDialog) startDialog.close(); };
startDialog.addEventListener('close', () => { shownStart = null; });

// From a starting point: a new route from the street nearest it, to carry on
// clicking from, or Make a loop, which starts from a route's first point.
// From a landmark: the route goes on to the street nearest it (or starts there).
document.getElementById('start-dialog-plan').onclick = () => {
  const s = shownStart;
  if (!areas.length) {
    alert(t('Add an area in Road Fill first: routes follow its streets.'));
    return;
  }
  const g = planGraph();
  const i = Planner.snap(g, [s.lat, s.lon]);
  if (i < 0) {
    alert(t("There's no street of your areas within 150 m of {name}. Add an area in Road Fill that covers it.", { name: s.name }));
    return;
  }
  const onto = isLandmark(s) && plan.waypoints.length > 0;
  if (!onto && !mayDiscard()) return;
  startDialog.close();
  if (!onto) resetPlan();
  addWaypoint([g.lat[i], g.lon[i]]);
  planStatus.textContent = onto ? t('The route goes to {name} now.', { name: s.name })
    : t('Starting at {name}. Click where to go next, or Make a loop from here.', { name: s.name });
  if (!onto) map.setView([s.lat, s.lon], Math.max(map.getZoom(), 15));
};

document.getElementById('start-dialog-edit').onclick = () => {
  const s = shownStart;
  startDialog.close();
  editStart(s);
};
document.getElementById('start-dialog-move').onclick = () => {
  const s = shownStart;
  startDialog.close();
  pickStartPlace(s);
};
document.getElementById('start-dialog-delete').onclick = async () => {
  const s = shownStart;
  if (!confirm((isLandmark(s) ? t('Delete the landmark "{name}"?', { name: s.name }) : t('Delete the starting point "{name}"?', { name: s.name })))) return;
  try {
    await Store.deleteStart(s.id);
    startDialog.close();
    starts = starts.filter(o => o.id !== s.id);
    drawStarts();
    renderStartList();
  } catch (err) {
    alert(err.message);
  }
};

// The next click on the map places a new starting point or landmark, or moves
// one. Esc, or the add button again, stops.
function pickStartPlace(what) {
  placingStart = what;
  map.getContainer().classList.add('placing-start');
  planStatus.textContent = what.id ? t('Click the map where {name} should be. Esc to stop.', { name: what.name })
    : isLandmark(what) ? t('Click the map where the landmark is. Esc to stop.')
      : t('Click the map where you park or set off from. Esc to stop.');
}

function stopPlacingStart() {
  if (!placingStart) return;
  placingStart = null;
  map.getContainer().classList.remove('placing-start');
  planStatus.textContent = '';
}

for (const kind of ['start', 'landmark']) {
  document.getElementById(`${kind}-add`).onclick = () => {
    const again = placingStart && !placingStart.id && placingStart.kind === kind;
    stopPlacingStart();
    if (!again) pickStartPlace({ kind });
  };
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') stopPlacingStart(); });

async function placeStart(latlng) {
  const what = placingStart;
  stopPlacingStart();
  const at = { lat: latlng.lat, lon: latlng.lng };
  if (!what.id) editStart({ kind: what.kind, ...at });
  else await saveStart({ ...what, ...at });
}

// Stores a place and puts it in the list, in name order. Returns it, or null.
async function saveStart(s) {
  try {
    const saved = await Store.saveStart({ id: s.id, kind: s.kind || 'start', name: s.name, lat: s.lat, lon: s.lon, private: s.private, info: s.info });
    starts = [...starts.filter(o => o.id !== saved.id), saved]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    drawStarts();
    renderStartList();
    return saved;
  } catch (err) {
    alert(err.message);
    return null;
  }
}

// The form for a new place (just {kind, lat, lon}) or a saved one. A starting
// point has what's there, a landmark what it is. Saving opens its card.
const startStars = document.getElementById('start-edit-stars');
let startRating = 0;
function showStarPicker() {
  startStars.replaceChildren(...[1, 2, 3, 4, 5].map(n => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = n <= startRating ? '★' : '☆';
    button.setAttribute('aria-label', t('{n} out of 5', { n }));
    button.setAttribute('aria-pressed', String(n === startRating));
    button.onclick = () => {
      startRating = n === startRating ? 0 : n;
      showStarPicker();
    };
    return button;
  }));
}

function editStart(s) {
  const info = s.info || {};
  const landmark = isLandmark(s);
  document.getElementById('start-edit-title').textContent = landmark ? (s.id ? t('Edit the landmark') : t('A new landmark'))
    : (s.id ? t('Edit the starting point') : t('A new starting point'));
  const name = document.getElementById('start-edit-name');
  name.value = s.name || '';
  name.placeholder = landmark ? t('e.g. Old rail bridge') : t('e.g. Rec centre, north lot');
  document.getElementById('start-edit-amenities').hidden = landmark;
  document.getElementById('start-edit-type-row').hidden = !landmark;
  document.getElementById('start-edit-type').value = landmark ? info.type || 'other' : 'other';
  for (const k of Object.keys(START_KINDS)) document.getElementById(`start-edit-${k}`).value = info[k] || '';
  document.getElementById('start-edit-notes').value = info.notes || '';
  document.getElementById('start-edit-notes').placeholder = landmark ? t('What to look out for, the best time to see it…')
    : t('Gate hours, which end to park at, the best way out to the trails…');
  document.getElementById('start-edit-private').checked = Boolean(s.private);
  startRating = info.rating || 0;
  showStarPicker();
  startEdit.returnValue = '';
  startEdit.showModal();
  name.focus();
  startEdit.addEventListener('close', async () => {
    if (startEdit.returnValue !== 'ok') return;
    const details = landmark ? { type: document.getElementById('start-edit-type').value }
      : Object.fromEntries(Object.keys(START_KINDS).map(k => [k, document.getElementById(`start-edit-${k}`).value]));
    const changed = {
      ...s,
      name: name.value.trim(),
      private: document.getElementById('start-edit-private').checked,
      info: { ...details, rating: startRating, notes: document.getElementById('start-edit-notes').value.trim() },
    };
    const saved = await saveStart(changed);
    if (saved) openStart(saved);
  }, { once: true });
}

async function loadStarts() {
  try {
    starts = await Store.starts();
  } catch {
    starts = [];
  }
  drawStarts();
  renderStartList();
}
