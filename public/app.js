// The map, its modes (tracks, heatmap, fog, streets, plan), filters, track
// colours, pace and elevation, and the calendar.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// The page in the chosen language (see i18n.js) and units (units.js), with
// pickers for both in Account and on the login screen.
Units.applyToPage();  // first, so the unit words get translated too
I18n.translatePage();
if (Units.miles) {
  document.getElementById('goal-week').previousSibling.textContent = t('Miles per week') + ' ';
  document.getElementById('goal-month').previousSibling.textContent = t('Miles per month') + ' ';
}
for (const at of [document.querySelector('#settings-box .panel-body'), document.querySelector('#auth .credits')]) {
  const row = document.createElement('div');
  row.className = 'lang-row';
  const language = document.createElement('label');
  language.append(t('Language') + ' ', I18n.picker());
  const units = document.createElement('label');
  units.append(t('Units') + ' ', Units.picker());
  row.append(language, units);
  at.prepend(row);
}

const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#9a6324', '#000075', '#808000'];

const map = L.map('map').setView([20, 0], 2);

const baseLayers = {
  'OpenStreetMap': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }),
  'OpenTopoMap': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17,
    attribution: '&copy; OpenStreetMap contributors, SRTM | &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
  }),
  // OpenStreetMap tiles darkened with a CSS filter (see .dark-tiles in style.css).
  'Dark': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    className: 'dark-tiles',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }),
};
let baseLayer = baseLayers['OpenStreetMap'].addTo(map);
// Each mode keeps the base map last picked in it (see baseFor in setMode).
let switchingBase = false;  // true while setMode changes it, so that isn't taken as a pick
map.on('baselayerchange', e => {
  baseLayer = e.layer;
  if (!switchingBase && mapMode && !publicView()) {
    try { localStorage.setItem('feets-base-' + mapMode, e.name); } catch {}
  }
});
L.control.layers(baseLayers).addTo(map);
L.control.scale({ metric: !Units.miles, imperial: Units.miles }).addTo(map);

// Leaflet only notices window resizes; the map also changes size when the
// phone panel folds away (below) or the sidebar's contents change.
new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());

// --- Light / dark ---
// Follows the system until the toggle by the title picks one. Picking the
// system's own theme forgets the choice, so it follows the system again.
// index.html's <head> sets it first, so the page doesn't flash.
const themeToggle = document.getElementById('theme-toggle');
const systemDark = matchMedia('(prefers-color-scheme: dark)');
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  const dark = theme === 'dark';
  themeToggle.textContent = dark ? '☀' : '☾';
  themeToggle.title = dark ? t('Light mode') : t('Dark mode');
  themeToggle.setAttribute('aria-pressed', String(dark));
}
themeToggle.onclick = () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try {
    if (theme === (systemDark.matches ? 'dark' : 'light')) localStorage.removeItem('feets-theme');
    else localStorage.setItem('feets-theme', theme);
  } catch {}
  setTheme(theme);
};
// The light/dark it would be without neon: the one picked, else the system's.
function chosenTheme() {
  let picked = null;
  try { picked = localStorage.getItem('feets-theme'); } catch {}
  return picked || (systemDark.matches ? 'dark' : 'light');
}
systemDark.addEventListener('change', () => {
  if (document.documentElement.dataset.palette !== 'neon') setTheme(chosenTheme());
});

// --- Palettes ---
// Recolour light and dark alike (style.css): classic, a season, "seasonal"
// for whichever season it is (northern, by month) or a holiday's own palette
// around one (palette.js), or neon, which is dark only, so the toggle hides
// with it. Remembered as feets-palette.
const palettePicker = document.getElementById('palette');
function setPalette(choice) {
  const palette = Palette.resolve(choice);
  if (palette) document.documentElement.dataset.palette = palette;
  else delete document.documentElement.dataset.palette;
  palettePicker.value = choice;
  themeToggle.hidden = palette === 'neon';
  setTheme(palette === 'neon' ? 'dark' : chosenTheme());
}
palettePicker.onchange = () => {
  try {
    if (palettePicker.value) localStorage.setItem('feets-palette', palettePicker.value);
    else localStorage.removeItem('feets-palette');
  } catch {}
  setPalette(palettePicker.value);
};
{
  let picked = '';
  try { picked = localStorage.getItem('feets-palette') || ''; } catch {}
  setPalette(picked);
}

// --- Install as an app ---
// sw.js keeps a copy of the page and its scripts so it opens without a
// connection, which (with manifest.json) is what lets browsers install it.
// Where the browser offers that (Chrome, Edge, Android), the About box gets a
// button for it; on an iPhone it's Share → Add to Home Screen.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
const installButton = document.getElementById('install-app');
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  installPrompt = e;
  installButton.hidden = false;
});
installButton.onclick = async () => {
  installButton.hidden = true;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
};
window.addEventListener('appinstalled', () => { installButton.hidden = true; });

// Phones: fold the panel under the map away for a full-screen map. Remembered per browser.
const panelToggle = document.getElementById('panel-toggle');
function setPanelCollapsed(collapsed) {
  document.body.classList.toggle('panel-collapsed', collapsed);
  panelToggle.textContent = collapsed ? t('Show panel') : t('Hide panel');
  panelToggle.setAttribute('aria-expanded', String(!collapsed));
  try { localStorage.setItem('feets-panel', collapsed ? 'collapsed' : 'open'); } catch {}
}
panelToggle.onclick = () => setPanelCollapsed(!document.body.classList.contains('panel-collapsed'));
try { if (localStorage.getItem('feets-panel') === 'collapsed') setPanelCollapsed(true); } catch {}

// --- Locate me ---
// A button under the zoom controls drops a dot where the device is. It only
// asks on a tap (no watching), so pressing it again updates the dot.
// Streets mode's "Still to run" list sorts from it while it's in view.
const youAreHere = L.layerGroup().addTo(map);
let lastFix = null;  // L.LatLng of the dot
const LocateControl = L.Control.extend({
  options: { position: 'topleft' },
  onAdd() {
    const bar = L.DomUtil.create('div', 'leaflet-bar');
    const button = L.DomUtil.create('a', 'locate-button', bar);
    button.href = '#';
    button.role = 'button';
    button.title = t('Show my location');
    button.setAttribute('aria-label', t('Show my location'));
    button.innerHTML = '&#8982;';
    L.DomEvent.disableClickPropagation(bar);
    L.DomEvent.on(button, 'click', e => {
      L.DomEvent.preventDefault(e);
      button.classList.add('locating');
      map.locate({ enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    });
    // Back to home (see setHome): only in the bar while there is one, so the
    // bar's rounded corners stay right.
    const homeButton = L.DomUtil.create('a', 'home-button');
    homeButton.href = '#';
    homeButton.role = 'button';
    homeButton.title = t('Go to home');
    homeButton.setAttribute('aria-label', t('Go to home'));
    homeButton.innerHTML = '&#8962;';
    L.DomEvent.on(homeButton, 'click', e => {
      L.DomEvent.preventDefault(e);
      goHome();
    });
    this.button = button;
    this.homeButton = homeButton;
    return bar;
  },
});
const locateControl = new LocateControl().addTo(map);

// --- Home ---
// Where the map opens, at a set zoom, rather than zoomed out to every track.
// Saved on the account; view-only accounts get their owner's.
let home = null;  // { lat, lon, zoom }

function setHome(value) {
  home = value || null;
  const { button, homeButton } = locateControl;
  if (home) button.after(homeButton);
  else homeButton.remove();
  document.getElementById('home-clear').hidden = !home;
}

function goHome() {
  if (home) map.setView([home.lat, home.lon], home.zoom);
}

document.getElementById('home-set').onclick = async () => {
  const c = map.getCenter().wrap();
  try {
    setHome((await Store.saveHome({ lat: c.lat, lon: c.lng, zoom: map.getZoom() })).home);
    alert(t('Home set: the map will open here.'));
  } catch (err) {
    alert(err.message);
  }
};

document.getElementById('home-clear').onclick = async () => {
  try {
    setHome((await Store.saveHome(null)).home);
  } catch (err) {
    alert(err.message);
  }
};

map.on('locationfound', e => {
  locateControl.button.classList.remove('locating');
  youAreHere.clearLayers();
  L.circle(e.latlng, { radius: e.accuracy, color: '#2a7fff', weight: 1, fillOpacity: 0.1, interactive: false })
    .addTo(youAreHere);
  L.circleMarker(e.latlng, { radius: 7, color: '#fff', weight: 2, fillColor: '#2a7fff', fillOpacity: 1 })
    .bindTooltip(t('You are here (±{accuracy})', { accuracy: Units.short(e.accuracy, 1) }))
    .addTo(youAreHere);
  lastFix = e.latlng;
  // Keep the current zoom if it is already close in; otherwise zoom to street level.
  map.setView(e.latlng, Math.max(map.getZoom(), 16));
  if (streetsMode && coverage) renderTodo();
});

map.on('locationerror', e => {
  locateControl.button.classList.remove('locating');
  alert(e.code === 1 ? t('Location permission was denied.') : t("Couldn't get your location: {message}", { message: e.message }));
});

function setBaseLayer(layer) {
  if (layer === baseLayer) return;
  map.removeLayer(baseLayer);
  map.addLayer(layer); // fires baselayerchange, which updates baseLayer and the layer control
}

// id -> { track, layer }
const loaded = new Map();

// Tracks mode draws on one canvas too: thousands of SVG paths make panning crawl.
const trackRenderer = L.canvas({ padding: 0.5, tolerance: 4 });

// --- Filters ---
// Narrow the list and the map (both modes) to tracks matching a search, year
// and activity type. Saved per browser; the checkboxes are saved on the server.
// The year can instead be 'custom': from and to dates (YYYY-MM-DD, local
// time, both days included), either of them blank for no limit.
const NO_SPORT = '_none';
const filters = { text: '', year: '', sport: '', from: '', to: '' };
try { Object.assign(filters, JSON.parse(localStorage.getItem('feets-filters')) || {}); } catch {}

const yearOf = track => (track.time ? String(new Date(track.time).getFullYear()) : '');
const dayOf = track => {
  if (!track.time) return '';
  const d = new Date(track.time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const customDates = () => filters.year === 'custom';
// The one year the filters are on, if they are, for the stats and calendar.
const oneYear = () => (customDates() ? '' : filters.year);
const inDates = track => {
  if (!filters.from && !filters.to) return true;
  const day = dayOf(track);
  return Boolean(day) && (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
};
// "3 Jan 2025 – 4 Mar 2026", "From 3 Jan 2025", or "All time".
function periodText() {
  if (!customDates()) return filters.year || t('All time');
  const date = s => new Date(`${s}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  if (filters.from && filters.to) return `${date(filters.from)} – ${date(filters.to)}`;
  if (filters.from) return `${t('From')} ${date(filters.from)}`;
  if (filters.to) return `${t('To')} ${date(filters.to)}`;
  return t('All time');
}
const sportLabel = sport => t(sport === NO_SPORT ? 'Other' : sport.replace(/([a-z])([A-Z])/g, '$1 $2'));

function matches(track) {
  return (!filters.text || track.name.toLowerCase().includes(filters.text.toLowerCase()))
    && (customDates() ? inDates(track) : !filters.year || yearOf(track) === filters.year)
    && (!filters.sport || (track.sport || NO_SPORT) === filters.sport);
}

// One track on its own (the ◎ button): just this browser, for now, and the
// tracks' own show/hide settings are left as they were.
let soloId = null;

const onMap = track => (soloId !== null ? track.id === soloId : track.visible && matches(track));

// --- Heatmap ---
// Every visible track is drawn as a faint line on one canvas, so routes you
// repeat stack up and glow brighter.
const HEAT_COLOR = '#ff5a1f';
const heatRenderer = L.canvas({ padding: 0.5 });
let heatLayer = null;
let heatmap = false;
let streetsMode = false;
let planMode = false;
let mapMode = 'tracks';  // tracks, heatmap, fog, streets or plan
let fogMode = false;
let trackVersion = 0;    // bumped whenever the tracks on the map may have changed
// Plan mode can hide the coloured streets (Streets mode always shows them).
let planStreets = true;
let pointEdit = null;    // the track whose stray points are being removed (see editPoints)
let race = null;         // a ghost race on the map (see startRace)
let segmentPick = null;  // making a segment (see startSegmentPick)
try { planStreets = localStorage.getItem('feets-plan-streets') !== 'off'; } catch {}
const showStreets = () => streetsMode || (planMode && planStreets);

// Opacity per line, scaled to how many tracks are shown: where all of them
// overlap, the stacked lines reach ~90% opacity (1 - (1 - a)^n = 0.9).
// Clamped so a lone track isn't harsh and a one-off route never vanishes.
function heatOpacity(n) {
  return Math.min(0.6, Math.max(0.06, 1 - Math.pow(0.1, 1 / Math.max(n, 1))));
}

function drawHeatmap() {
  if (heatLayer) heatLayer.remove();
  heatLayer = L.layerGroup();
  const visible = [...loaded.values()].filter(({ track }) => onMap(track));
  const opacity = heatOpacity(visible.length);
  for (const { track } of visible) {
    for (const seg of track.segments) {
      // A wide, very faint halo plus a thin core line.
      L.polyline(seg, { renderer: heatRenderer, interactive: false, color: HEAT_COLOR, weight: 8, opacity: opacity / 5 }).addTo(heatLayer);
      L.polyline(seg, { renderer: heatRenderer, interactive: false, color: HEAT_COLOR, weight: 2.5, opacity }).addTo(heatLayer);
    }
  }
  heatLayer.addTo(map);
}

// Puts the right layers on the map for the current mode and visibility.
function syncLayers() {
  trackVersion++;
  const showTracks = !heatmap && !fogMode && !streetsMode && !planMode;
  for (const { track, layer } of loaded.values()) {
    if (onMap(track) && showTracks && !(pointEdit && pointEdit.id === track.id)) layer.addTo(map);
    else layer.remove();
  }
  if (heatmap) drawHeatmap();
  else if (heatLayer) heatLayer.remove();
  if (fogMode) fogLayer.addTo(map).redraw();
  else fogLayer.remove();
  // Streets and plan mode: coverage depends on which tracks are on the map.
  if (showStreets()) scheduleCoverage();
  else if (streetLayer) streetLayer.remove();
  // Each canvas renderer is its own <canvas>, and only the top one gets
  // clicks, so one left over from another mode would swallow clicks on the
  // tracks under it. Clicks pass through the ones not in use.
  passClicks(heatRenderer, true);
  passClicks(streetRenderer, !showStreets());
  passClicks(pointRenderer, !pointEdit);
}

function passClicks(renderer, pass) {
  if (renderer._container) renderer._container.style.pointerEvents = pass ? 'none' : '';
}

// --- Fog of war ---
// Fog mode hides the map under a dark layer, cleared fogWidth metres wide
// (the Clearing slider) along every activity in the primary sport on the map (the filters and checkboxes count),
// so the places you've never been stand out as the dark bits. A canvas over
// the view, redrawn when the map stops moving, half a view beyond each edge
// so a pan doesn't show its edge before the redraw.
//
// With "Fog grows back" set, a clearing stays clear for a while after the
// activity, then thins back to fog until it's gone (see FOG_REGROW).
// Each spot is as clear as its most recent visit: the clearings are drawn
// light on dark into a mask, each line as light as it is fresh, keeping the
// lighter where they cross ('lighten'), and the fog is made from the mask.
// Each line is drawn in a few passes, widest and faintest first, for soft edges.
// A patch of fog smaller than FOG_GAP with clearings all round it is cleared
// too, as clear as the least clear clearing around it (see fillFogGaps).
const FOG_WIDTH = 250;    // metres cleared along each activity, unless the Clearing slider says otherwise
let fogWidth = FOG_WIDTH;
try { fogWidth = Number(localStorage.getItem('feets-fog-width')) || FOG_WIDTH; } catch {}
const FOG_COLOR = [16, 20, 31];
const FOG_PAD = 0.5;
const FOG_PASSES = [[1.6, 0.2], [1.3, 0.45], [1, 1]];  // [width, strength]
// "Fog grows back": [days a clearing stays clear, days until it's fog again].
const FOG_REGROW = { month: [7, 30], quarter: [30, 91], half: [61, 182], year: [182, 365] };
const FOG_LEVELS = 20;    // steps of freshness
const FOG_GAP = 20000;    // square metres: enclosed patches of fog smaller than this are cleared
const FOG_EDGE = 128;     // mask pixels darker than this count as fog when looking for gaps

let fogRegrow = '';       // '' (never) or a FOG_REGROW key
try {
  const saved = localStorage.getItem('feets-fog-regrow');
  fogRegrow = saved === 'on' ? 'quarter' : FOG_REGROW[saved] ? saved : '';  // 'on': the old checkbox, now 3 months
} catch {}

// How clear an activity leaves the fog, 0 to 1, by its age.
function fogClearness(track, now = Date.now()) {
  if (!fogRegrow || !track.time) return 1;
  const [fresh, gone] = FOG_REGROW[fogRegrow];
  const days = (now - new Date(track.time).getTime()) / 86400000;
  return Math.max(0, Math.min(1, (gone - days) / (gone - fresh)));
}

// Clears the small patches of fog in the mask (one byte in four, as from
// getImageData) that clearings shut in on every side: patches of fog under
// maxPixels that don't reach the edge, where there might be more fog beyond.
// Each is lightened to the least clear pixel around it, so with "Fog grows
// back" it fades with its clearings. That pixel is read one step further out
// as well, past the anti-aliased edge of the line, to get the line's own value.
const FOG_STEPS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
function fillFogGaps(light, w, h, maxPixels) {
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || light[start * 4] >= FOG_EDGE) continue;
    let head = 0, tail = 0, edge = false, rim = 255;
    seen[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const p = queue[head++];
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      for (const [dx, dy] of FOG_STEPS) {
        const qx = x + dx, qy = y + dy;
        if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
        const q = qy * w + qx;
        if (light[q * 4] >= FOG_EDGE) {
          const rx = qx + dx, ry = qy + dy;
          const beyond = rx < 0 || ry < 0 || rx >= w || ry >= h ? 0 : light[(ry * w + rx) * 4];
          rim = Math.min(rim, Math.max(light[q * 4], beyond));
        } else if (!seen[q]) {
          seen[q] = 1;
          queue[tail++] = q;
        }
      }
    }
    if (edge || tail >= maxPixels) continue;
    for (let i = 0; i < tail; i++) {
      const p = queue[i] * 4;
      if (light[p] < rim) light[p] = rim;
    }
  }
}

const FogLayer = L.Layer.extend({
  initialize() {
    this.opacity = 0.8;
    this.boxes = new WeakMap();  // track -> [south, west, north, east]
  },
  onAdd(m) {
    if (!m.getPane('fog')) {
      const pane = m.createPane('fog');
      pane.style.zIndex = 350;  // over the map, under markers and popups
      pane.style.pointerEvents = 'none';
    }
    this.canvas = L.DomUtil.create('canvas', 'fog-layer leaflet-zoom-hide', m.getPane('fog'));
    this.canvas.style.opacity = this.opacity;
    this.mask = document.createElement('canvas');
    m.on('moveend zoomend resize viewreset', this.redraw, this);
    this.redraw();
  },
  onRemove(m) {
    m.off('moveend zoomend resize viewreset', this.redraw, this);
    this.canvas.remove();
    this.canvas = null;
  },
  setOpacity(opacity) {
    this.opacity = opacity;
    if (this.canvas) this.canvas.style.opacity = opacity;
    return this;
  },
  box(track) {
    if (!this.boxes.has(track)) {
      let [s, w, n, e] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const seg of track.segments) for (const [la, lo] of seg) {
        if (la < s) s = la; if (la > n) n = la; if (lo < w) w = lo; if (lo > e) e = lo;
      }
      this.boxes.set(track, [s, w, n, e]);
    }
    return this.boxes.get(track);
  },
  redraw() {
    if (!this.canvas || !this._map) return this;
    const m = this._map;
    const size = m.getSize();
    const pad = size.multiplyBy(FOG_PAD).round();
    const full = size.add(pad.multiplyBy(2));
    const origin = m.containerPointToLayerPoint(pad.multiplyBy(-1));
    L.DomUtil.setPosition(this.canvas, origin);
    // The fog is soft anyway, so one canvas pixel per screen pixel will do.
    for (const c of [this.canvas, this.mask]) {
      c.width = full.x;
      c.height = full.y;
    }
    this.canvas.style.width = full.x + 'px';
    this.canvas.style.height = full.y + 'px';

    // The activities in view, by how clear they leave the fog.
    const view = L.latLngBounds(m.containerPointToLatLng(pad.multiplyBy(-1)), m.containerPointToLatLng(size.add(pad)));
    const [s, w, n, e] = [view.getSouth(), view.getWest(), view.getNorth(), view.getEast()];
    const levels = new Map();  // level -> lines of points
    const now = Date.now();
    for (const { track } of loaded.values()) {
      if (!onMap(track) || !Sport.counts(track)) continue;
      const level = Math.round(fogClearness(track, now) * FOG_LEVELS);
      if (!level) continue;
      const [ts, tw, tn, te] = this.box(track);
      if (ts > n || tn < s || tw > e || te < w) continue;
      if (!levels.has(level)) levels.set(level, []);
      for (const seg of track.segments) levels.get(level).push(seg.map(p => m.latLngToLayerPoint(p).subtract(origin)));
    }

    // The mask: black, with the clearings drawn in grey to white.
    const metresPerPixel = 40075016.686 * Math.cos(m.getCenter().lat * Math.PI / 180) / 2 ** (m.getZoom() + 8);
    const width = Math.max(2, fogWidth / metresPerPixel);
    const mask = this.mask.getContext('2d');
    mask.globalCompositeOperation = 'source-over';
    mask.fillStyle = '#000';
    mask.fillRect(0, 0, full.x, full.y);
    mask.globalCompositeOperation = 'lighten';
    mask.lineCap = mask.lineJoin = 'round';
    for (const [k, strength] of FOG_PASSES) {
      for (const [level, lines] of levels) {
        const v = Math.round(255 * strength * level / FOG_LEVELS);
        mask.strokeStyle = `rgb(${v},${v},${v})`;
        mask.lineWidth = width * k;
        mask.beginPath();
        for (const line of lines) {
          mask.moveTo(line[0].x, line[0].y);
          for (let i = 1; i < line.length; i++) mask.lineTo(line[i].x, line[i].y);
        }
        mask.stroke();
      }
    }
    // The fog: its colour, as thick as the mask is dark.
    const light = mask.getImageData(0, 0, full.x, full.y).data;
    const gapPixels = FOG_GAP / metresPerPixel ** 2;
    if (gapPixels > 1) fillFogGaps(light, full.x, full.y, gapPixels);
    const ctx = this.canvas.getContext('2d');
    const fog = ctx.createImageData(full.x, full.y);
    const out = fog.data;
    const [r, g, b] = FOG_COLOR;
    for (let i = 0; i < out.length; i += 4) {
      out[i] = r; out[i + 1] = g; out[i + 2] = b;
      out[i + 3] = 255 - light[i];
    }
    ctx.putImageData(fog, 0, 0);
    return this;
  },
});
const fogLayer = new FogLayer();

// --- Mode bar ---
// On a wide screen, the Streets and Plan panels move out of the sidebar into a
// bar under the map, laid out across. The same elements move, so their
// buttons keep working. They stay in the sidebar on phones and windows under
// 1300px (too tight for four columns), and Plan's on a view link, where it's
// all the sidebar shows. A comment marks each one's place in the sidebar.
const modeBar = document.getElementById('mode-bar');
const wideScreen = matchMedia('(min-width: 1300px)');
const barPanels = ['streets-panel', 'plan-panel'].map(id => {
  const panel = document.getElementById(id);
  const home = document.createComment(id);
  panel.before(home);
  return { panel, home };
});

function placePanels() {
  let any = false;
  for (const { panel, home } of barPanels) {
    const out = wideScreen.matches && (panel.id === 'streets-panel' ? streetsMode : planMode && !publicView());
    if (out && panel.parentElement !== modeBar) modeBar.append(panel);
    if (!out && panel.parentElement === modeBar) home.after(panel);
    any ||= out;
  }
  modeBar.hidden = !any;
}
wideScreen.addEventListener('change', placePanels);

// --- Questing ---
// Fog of war, with your level, this week's quests and trophies (the
// questing panel) shown only in this mode: in a column over the right of the
// map, or in the sidebar on a phone, where there's no room beside the map.
const questingPanel = document.getElementById('questing-panel');
const questHud = document.getElementById('quest-hud');
const questHome = document.createComment('questing-panel');
questingPanel.before(questHome);
const notPhone = matchMedia('(min-width: 641px)');
function placeQuesting() {
  questingPanel.hidden = !fogMode || publicView();
  const hud = notPhone.matches && !questingPanel.hidden;
  if (hud && questingPanel.parentElement !== questHud) questHud.append(questingPanel);
  if (!hud && questingPanel.parentElement === questHud) questHome.after(questingPanel);
  questHud.hidden = !hud;
  document.body.classList.toggle('questing-hud', hud);
}
notPhone.addEventListener('change', placeQuesting);
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--mode-bar-height', modeBar.offsetHeight + 'px');
}).observe(modeBar);

// The base map a mode opens on: the one last picked in it, else the dark
// map for the heatmap and the street map for the rest.
function baseFor(mode) {
  let name = null;
  try { name = localStorage.getItem('feets-base-' + mode); } catch {}
  return baseLayers[name] ? name : mode === 'heatmap' ? 'Dark' : 'OpenStreetMap';
}

function setMode(mode) {
  if (pointEdit && mode !== 'tracks') endPointEdit();
  if (race && mode !== 'tracks') stopRace();
  if (segmentPick && mode !== 'tracks') stopSegmentPick();
  const heat = mode === 'heatmap';
  switchingBase = true;
  setBaseLayer(baseLayers[baseFor(mode)]);
  switchingBase = false;
  heatmap = heat;
  fogMode = mode === 'fog';
  streetsMode = mode === 'streets';
  planMode = mode === 'plan';
  mapMode = mode;
  document.getElementById('streets-panel').hidden = !streetsMode;
  document.getElementById('plan-panel').hidden = !planMode;
  placePanels();
  placeQuesting();
  map.getContainer().classList.toggle('planning', planMode);
  for (const button of document.querySelectorAll('#mode button')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
  if (!publicView()) {
    try { localStorage.setItem('feets-mode', mode); } catch {}
  }
  // Plan mode keeps the map unfaded: a faded tile pane kept blanking while panning.
  document.getElementById('fade-control').hidden = planMode;
  fadeInput.value = planMode ? 0 : savedFade(mode);
  applyFade();
  if (!planMode) stopPlacingStart();
  syncLayers();
  drawPlan();
  drawStarts();
  if (planMode) renderPlan();
}

// --- Map fade ---
// Makes the base map partly transparent over a solid background (white for
// tracks, black for the heatmap), so the lines stand out more. Each mode
// remembers its own setting.
const fadeInput = document.getElementById('fade');
const FADE_DEFAULTS = { tracks: 0, heatmap: 30, streets: 50, fog: 80 };

function savedFade(mode) {
  try {
    const value = localStorage.getItem('feets-fade-' + mode);
    if (value !== null) return Number(value);
  } catch {}
  return FADE_DEFAULTS[mode];
}

// In Fog mode the same slider sets how dark the fog is, and the map itself
// isn't faded, so the cleared parts look like the plain map.
function applyFade() {
  document.getElementById('fog-options').hidden = !fogMode;
  const percent = Number(fadeInput.value);
  const container = map.getContainer();
  container.style.setProperty('--map-fade', fogMode ? 0 : percent / 100);
  container.style.setProperty('--fade-color', heatmap ? '#000' : '#fff');
  fogLayer.setOpacity(percent / 100);
  document.getElementById('fade-label').textContent = fogMode ? t('Fog') : t('Fade map');
  document.getElementById('fade-value').textContent = percent + '%';
}

const fogWidthInput = document.getElementById('fog-width');
const showFogWidth = () => { document.getElementById('fog-width-value').textContent = Units.short(fogWidth); };
fogWidthInput.value = fogWidth;
showFogWidth();
fogWidthInput.oninput = () => {
  fogWidth = Number(fogWidthInput.value);
  showFogWidth();
};
// Redrawn when the slider is let go, not at every step of a drag.
fogWidthInput.onchange = () => {
  try { localStorage.setItem('feets-fog-width', String(fogWidth)); } catch {}
  fogLayer.redraw();
};

const fogRegrowSelect = document.getElementById('fog-regrow');
fogRegrowSelect.value = fogRegrow;
fogRegrowSelect.onchange = () => {
  fogRegrow = fogRegrowSelect.value;
  try { localStorage.setItem('feets-fog-regrow', fogRegrow || 'off'); } catch {}
  fogLayer.redraw();
};

fadeInput.oninput = () => {
  applyFade();
  try { localStorage.setItem('feets-fade-' + mapMode, fadeInput.value); } catch {}
};

// --- Track colours ---
// Each track keeps its own colour, but they can all be drawn in one instead.
// Saved per browser.
const ONE_COLORS = [[t('All red'), '#e6194b'], [t('All blue'), '#4363d8'], [t('All green'), '#3cb44b'], [t('All orange'), '#f58231'], [t('All purple'), '#911eb4'], [t('All black'), '#000']];
const trackColorSelect = document.getElementById('track-color');
trackColorSelect.append(...ONE_COLORS.map(([name, color]) => new Option(name, color)));
try { trackColorSelect.value = localStorage.getItem('feets-track-color') || ''; } catch {}
if (trackColorSelect.selectedIndex < 0) trackColorSelect.value = '';
const trackColor = track => trackColorSelect.value || track.color;

trackColorSelect.onchange = () => {
  try { localStorage.setItem('feets-track-color', trackColorSelect.value); } catch {}
  for (const { track, layer } of loaded.values()) layer.setStyle({ color: trackColor(track) });
  renderList();  // the swatches
};

function buildLayer(track) {
  const group = L.featureGroup();
  for (const seg of track.segments) {
    L.polyline(seg, { renderer: trackRenderer, color: trackColor(track), weight: 4, opacity: 0.85 })
      .bindTooltip(track.name, { sticky: true })
      .on('click', e => trackPopup(track, e.latlng))
      .addTo(group);
  }
  for (const wpt of track.waypoints) {
    L.circleMarker(wpt.latlng, { renderer: trackRenderer, radius: 5, color: trackColor(track), fillOpacity: 0.9 })
      .bindPopup(wpt.name || t('Waypoint'))
      .addTo(group);
  }
  return group;
}

// "5.21 km", or "3.24 mi" (see units.js).
function formatKm(m) {
  return Units.dist(m, 2, 10);
}

// --- Pace, time and elevation ---
// api.php works them out from each track's GPX (track.metrics; null until it
// has, see backfillMetrics). Rides get a speed instead of a pace.
const isRide = track => /Ride|Bike|Cycl/i.test(track.sport || '');

// 52:07, or 1:04:09 with hours.
function clock(seconds) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// 42 h 10 min, for totals.
function hours(seconds) {
  const h = Math.floor(seconds / 3600), m = Math.round(seconds / 60) % 60;
  return h ? t('{h} h {m} min', { h: h.toLocaleString(), m }) : t('{m} min', { m });
}

const paceText = secondsPerKm => Units.pace(secondsPerKm, clock);
const climbText = m => `↑ ${Units.height(m)}`;

// "5:12 /km", or "24.3 km/h" for a ride (in miles: /mi, mph); null without times.
function speedText(track) {
  const moving = track.metrics && track.metrics.moving;
  if (!moving || !track.distance) return null;
  return isRide(track) ? Units.speed(track.distance / moving) : paceText(moving / (track.distance / 1000));
}

// Best efforts' names: on a cycling site, just their km (sport.js).
const EFFORT_LABELS = { 1000: '1K', 5000: '5K', 10000: '10K', 21097: t('Half'), 42195: t('Marathon') };
const effortLabel = d => (Sport.current.speed ? Sport.current.efforts[d] : EFFORT_LABELS[d]) || d;

// Profiles are fetched when a popup first needs one: id -> promise of [[km, metres]] or null.
const profiles = new Map();

// Clicking a track: its numbers and an elevation chart.
function trackPopup(track, latlng) {
  const m = track.metrics;
  const box = document.createElement('div');
  box.className = 'track-popup';
  const title = document.createElement('strong');
  title.textContent = track.name;
  const sub = document.createElement('small');
  sub.textContent = [
    track.sport && sportLabel(track.sport),
    track.time && new Date(track.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
  ].filter(Boolean).join(' · ');
  const facts = document.createElement('dl');
  const fact = (label, value) => {
    if (!value) return;
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    facts.append(dt, dd);
  };
  fact(t('Distance'), formatKm(track.distance));
  if (m) {
    fact(t('Moving'), m.moving && clock(m.moving));
    // Elapsed only when stops made a real difference.
    fact(t('Elapsed'), m.elapsed && m.moving && m.elapsed - m.moving >= 60 && clock(m.elapsed));
    fact(isRide(track) ? t('Speed') : t('Pace'), speedText(track));
    fact(t('Climb'), m.climb !== null && m.climb !== undefined && climbText(m.climb));
    if (!isRide(track)) {
      const efforts = Object.entries(m.efforts || {}).map(([d, s]) => `${effortLabel(d)} ${clock(s)}`);
      fact(t('Best'), efforts.join(' · '));
    }
  }
  box.append(title, sub, facts);
  const note = document.createElement('small');
  if (!m) note.textContent = t('Pace and elevation are still being worked out.');
  else if (!m.moving && m.climb === null) note.textContent = t('This GPX has no times or elevations.');
  if (note.textContent) box.append(note);

  const chart = document.createElement('div');
  chart.className = 'chart';
  box.append(chart);
  if (m && m.climb !== null && m.climb !== undefined) {
    if (!profiles.has(track.id)) profiles.set(track.id, Store.profile(track.id).catch(() => null));
    profiles.get(track.id).then(profile => {
      if (!profile || profile.length < 2) return;
      chart.append(Elevation.chart(profile));
      if (popup.isOpen()) popup.update();  // it's taller now: re-pan so it all shows
    });
  }
  // Its route, if it's been this way before or since (app-tools.js): straight
  // away when the routes are worked out, otherwise once they are.
  const onRoute = document.createElement('div');
  onRoute.className = 'track-route';
  const showStanding = () => {
    const standing = routeStanding(track);
    if (!standing) return;
    const rows = document.createElement('dl');
    const row = (label, value) => {
      rows.append(Object.assign(document.createElement('dt'), { textContent: label }),
        Object.assign(document.createElement('dd'), { textContent: value }));
    };
    row(t('Route'), standing.name);
    row(t('Outing'), t('{n} of {total}', { n: standing.outing, total: standing.total }));
    if (standing.rank) {
      row(isRide(track) ? t('Speed rank') : t('Pace rank'),
        [t('#{rank} of {total}', { rank: standing.rank, total: standing.timed }), standing.versus].join(' · '));
    }
    const all = document.createElement('button');
    all.className = 'link-button';
    all.type = 'button';
    all.textContent = t('Show all {n} on the map', { n: standing.total });
    all.onclick = () => {
      map.closePopup(popup);
      showRoute(standing.route);
    };
    onRoute.replaceChildren(rows, all);
  };
  box.append(onRoute);
  if (freshRoutes()) showStanding();
  else {
    matchRoutes().then(() => {
      if (!popup.isOpen() || !onRoute.isConnected) return;
      showStanding();
      popup.update();
    }).catch(() => {});
  }
  box.append(notesButton(trackNoteInfo(track)));
  const toRoute = document.createElement('button');
  toRoute.className = 'link-button';
  toRoute.type = 'button';
  toRoute.textContent = t('Create route from this activity');
  toRoute.onclick = () => {
    map.closePopup(popup);
    routeFromTrack(track);
  };
  box.append(toRoute);
  if (!readOnly() && m && m.moving) {
    const race = document.createElement('button');
    race.className = 'link-button';
    race.type = 'button';
    race.textContent = t('Race a past run');
    race.onclick = () => offerRaces(track, box, popup);
    const segment = document.createElement('button');
    segment.className = 'link-button';
    segment.type = 'button';
    segment.textContent = t('Make a segment');
    segment.title = t('Pick a stretch of this activity to time yourself on');
    segment.onclick = () => {
      map.closePopup(popup);
      startSegmentPick(track).catch(err => alert(err.message));
    };
    box.append(race, segment);
  }
  if (!readOnly()) {
    const fix = document.createElement('button');
    fix.className = 'link-button';
    fix.type = 'button';
    fix.textContent = t('Remove stray points');
    fix.onclick = () => {
      map.closePopup(popup);
      editPoints(track.id);
    };
    box.append(fix);
  }
  const popup = L.popup({ maxWidth: 300, minWidth: 240 }).setLatLng(latlng).setContent(box).openOn(map);
}

// The list shows the newest matching tracks, PAGE at a time.
const PAGE = 100;
let listLimit = PAGE;
const yearSelect = document.getElementById('filter-year');
const sportSelect = document.getElementById('filter-sport');
const moreButton = document.getElementById('more');

// Rebuilds a filter menu when the set of values changes. Drops a saved choice
// that no longer exists (once tracks have loaded).
function fillSelect(select, values, allLabel, labelOf, key) {
  const signature = values.join('|');
  if (select.dataset.signature !== signature) {
    select.dataset.signature = signature;
    select.replaceChildren(new Option(allLabel, ''), ...values.map(v => new Option(labelOf(v), v)));
  }
  if (filters[key] && !values.includes(filters[key]) && loaded.size) filters[key] = '';
  select.value = filters[key];
}

function render() {
  renderList();
  syncLayers();
  renderRepeats();  // the Routes panel, if it's open and the activities changed (app-tools.js)
}

// --- Stats ---
// Totals for the tracks matching the filters, so the Year filter sets the
// time frame. stats.js does the sums.
const statKm = m => Units.dist(m, 1, 100);

// --- Calendar ---
// A small calendar per month, each day shaded by the distance covered: the
// filters' year, or else the last 12 months. Hovering or tapping a day says
// what was done; clicking one with activities zooms the map to them.
// Days under `to` km (or miles) get `color`: one blue, light to dark,
// reversed in the dark theme (--cal-N in style.css).
const CAL_BINS = (Units.miles ? [3, 6, 12] : [5, 10, 20]).map((to, i, tos) => ({
  to, color: `var(--cal-${i + 1})`, label: i ? `${tos[i - 1]}–${to}` : `<${to}`,
})).concat({ to: Infinity, color: 'var(--cal-4)', label: `${Units.miles ? 12 : 20}+` });
const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const calColor = metres => CAL_BINS.find(b => Units.toUnit(metres) < b.to).color;

function renderCalendar(tracks) {
  const box = document.getElementById('calendar');
  const byDay = new Map();  // dayKey -> { metres, tracks }
  for (const t of tracks) {
    if (!t.time) continue;
    const key = dayKey(new Date(t.time));
    const day = byDay.get(key) || { metres: 0, tracks: [] };
    day.metres += t.distance;
    day.tracks.push(t);
    byDay.set(key, day);
  }
  const now = new Date();
  // A year, or custom dates' first 12 months (or last 12, with just an end), or else the last 12 months.
  const day = s => new Date(`${s}T00:00`);
  const first = oneYear() ? new Date(Number(oneYear()), 0, 1)
    : customDates() && filters.from ? new Date(day(filters.from).getFullYear(), day(filters.from).getMonth(), 1)
      : customDates() && filters.to ? new Date(day(filters.to).getFullYear(), day(filters.to).getMonth() - 11, 1)
        : new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const readout = document.createElement('small');
  readout.className = 'calendar-readout';
  const idle = oneYear() || (customDates() && (filters.from || filters.to) ? periodText() : t('Last 12 months'));
  readout.textContent = idle;
  const describe = (date, day) => date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
    + (!day ? t(': nothing') : ` · ${statKm(day.metres)} · ${day.tracks.length === 1 ? day.tracks[0].name : tn('{n} activity', '{n} activities', day.tracks.length)}`);

  const months = document.createElement('div');
  months.className = 'calendar-months';
  for (let m = 0; m < 12; m++) {
    const start = new Date(first.getFullYear(), first.getMonth() + m, 1);
    const block = document.createElement('div');
    block.className = 'calendar-month';
    const name = document.createElement('span');
    name.textContent = start.toLocaleDateString(undefined, { month: 'short' }) + (start.getMonth() === 0 && !oneYear() ? ` ${start.getFullYear()}` : '');
    const grid = document.createElement('div');
    grid.className = 'calendar-grid';
    // Weeks start on Monday: blank cells before the 1st.
    for (let i = 0; i < (start.getDay() + 6) % 7; i++) grid.append(document.createElement('i'));
    let active = 0, metres = 0;
    for (const date = new Date(start); date.getMonth() === start.getMonth(); date.setDate(date.getDate() + 1)) {
      const day = byDay.get(dayKey(date));
      const cell = document.createElement('span');
      if (date > today) cell.className = 'future';
      else if (day) {
        cell.style.background = calColor(day.metres);
        active++;
        metres += day.metres;
      }
      const text = describe(date, day);
      cell.title = text;
      cell.onpointerenter = () => { readout.textContent = text; };
      if (day) {
        cell.classList.add('active');
        cell.onclick = () => {
          readout.textContent = text;
          const bounds = L.latLngBounds([]);
          for (const t of day.tracks) {
            const entry = loaded.get(t.id);
            if (entry && onMap(t)) bounds.extend(entry.layer.getBounds());
          }
          if (bounds.isValid()) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 });
        };
      }
      grid.append(cell);
    }
    block.setAttribute('aria-label', `${start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}: `
      + tn('{n} active day, {distance}', '{n} active days, {distance}', active, { distance: statKm(metres) }));
    block.append(name, grid);
    months.append(block);
  }
  months.onpointerleave = () => { readout.textContent = idle; };

  const legend = document.createElement('div');
  legend.className = 'calendar-legend';
  legend.innerHTML = '<span class="none"></span>0' + CAL_BINS.map(b => `<span style="background:${b.color}"></span>${b.label}`).join('') + ' ' + Units.unit;
  box.replaceChildren(months, readout, legend);
}

function renderStats(tracks) {
  renderCalendar(tracks);
  const s = Stats.summarize(tracks);
  const period = [periodText(), filters.sport && sportLabel(filters.sport), filters.text && `"${filters.text}"`]
    .filter(Boolean).join(' · ');
  document.getElementById('stats-summary').textContent = `${period} · ${statKm(s.metres)}`;
  // Dates from stats.js are midnight UTC; show the year only when it isn't the filter's.
  const date = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: oneYear() ? undefined : 'numeric', timeZone: 'UTC' });
  // Each row: a label, a main value, and smaller detail lines under it.
  const rows = [];
  const row = (label, value, ...details) => rows.push([label, value, details.filter(Boolean)]);
  if (!s.count) {
    row(t('Activities'), t('None for these filters'));
  } else {
    row(t('Distance'), statKm(s.metres));
    row(t('Activities'), s.count.toLocaleString(), s.activeDays && tn('on {n} day', 'on {n} days', s.activeDays));
    row(t('Average'), t('{distance} each', { distance: statKm(s.average) }), s.weeklyAverage !== null && t('{distance} a week', { distance: statKm(s.weeklyAverage) }));
    if (s.moving) row(t('Time'), hours(s.moving.seconds), tn('moving, over {n} activity with times', 'moving, over {n} activities with times', s.moving.count));
    const average = Sport.current.onWhat === 'by bike' ? t('average by bike') : t('average on foot');
    if (s.pace && Sport.current.speed) row(t('Speed'), Units.speed(1000 / s.pace), average);
    else if (s.pace) row(t('Pace'), paceText(s.pace), average);
    if (s.climb) {
      const most = s.climb.most;
      row(t('Climb'), Units.height(s.climb.metres), most.metrics.climb && t('most: {climb}, {name}', { climb: Units.height(most.metrics.climb), name: most.name }));
    }
    if (s.fastest.length) {
      const [first, ...others] = s.fastest.map(f => `${effortLabel(f.metres)} ${clock(f.seconds)}`
        + (f.track.time ? ` · ${new Date(f.track.time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: oneYear() ? undefined : 'numeric' })}` : ''));
      row(t('Fastest'), first, ...others);
    }
    const longestTrack = s.longestTrack;
    row(t('Longest'), statKm(longestTrack.distance), [longestTrack.name, longestTrack.time && new Date(longestTrack.time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: oneYear() ? undefined : 'numeric' })].filter(Boolean).join(' · '));
    const { longest, current } = s.streaks;
    if (longest.days) row(t('Longest streak'), tn('{n} day', '{n} days', longest.days), longest.days > 1 ? `${date(longest.start)} – ${date(longest.end)}` : date(longest.start));
    if (current) row(t('Current streak'), tn('{n} day', '{n} days', current), t('through today or yesterday'));
    if (s.bestWeek) row(t('Best week'), statKm(s.bestWeek.metres), t('week of {date}', { date: date(s.bestWeek.start) }));
    if (s.bestMonth) {
      const [y, m] = s.bestMonth.month.split('-').map(Number);
      row(t('Best month'), statKm(s.bestMonth.metres), new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: oneYear() ? undefined : 'numeric', timeZone: 'UTC' }));
    }
    if (s.byType.length > 1) {
      const [first, ...others] = s.byType.map(x => `${x.sport ? sportLabel(x.sport) : t('Other')} ${statKm(x.metres)} (${x.count})`);
      row(t('By type'), first, ...others);
    }
  }
  document.getElementById('stats-list').replaceChildren(...rows.flatMap(([label, value, details]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    for (const text of details) {
      const small = document.createElement('small');
      small.textContent = text;
      dd.append(small);
    }
    return [dt, dd];
  }));
}

function renderList() {
  const all = [...loaded.values()];
  const years = [...new Set(all.map(e => yearOf(e.track)).filter(Boolean))].sort().reverse();
  const sports = [...new Set(all.map(e => e.track.sport || NO_SPORT))]
    .sort((a, b) => (a === NO_SPORT) - (b === NO_SPORT) || a.localeCompare(b));
  fillSelect(yearSelect, [...years, 'custom'], t('All years'), y => (y === 'custom' ? t('Custom dates') : y), 'year');
  document.getElementById('filter-dates').hidden = !customDates();
  fillSelect(sportSelect, sports, t('All types'), sportLabel, 'sport');

  const matching = all
    .filter(e => matches(e.track))
    .sort((a, b) => (b.track.time || '').localeCompare(a.track.time || '') || b.track.id - a.track.id);
  const shown = all.filter(e => onMap(e.track));
  const km = shown.reduce((sum, e) => sum + e.track.distance, 0);

  document.getElementById('track-list').replaceChildren(...matching.slice(0, listLimit).map(listItem));
  moreButton.hidden = matching.length <= listLimit;
  moreButton.textContent = t('Show more ({n} more)', { n: matching.length - listLimit });

  const filtered = filters.text || (customDates() ? filters.from || filters.to : filters.year) || filters.sport;
  renderStats(matching.map(e => e.track));

  document.getElementById('summary').textContent = !all.length
    ? t('No tracks yet.')
    : (filtered ? t('{n} of {total} tracks', { n: matching.length, total: all.length }) : tn('{n} track', '{n} tracks', all.length))
      + ' · ' + t('{n} on map', { n: shown.length }) + ` · ${formatKm(km)}`
      + (metricsLeft ? ' · ' + t('working out pace and climb, {n} to go', { n: metricsLeft }) : '');
  renderGoals();
  updateWelcome();
  updateReviewNudge();
}
