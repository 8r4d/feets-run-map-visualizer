// The welcome card for a new account, removing stray points from a track, and
// adding GPX/TCX/FIT files by dropping or choosing them.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Welcome ---
// A new account, its tracks loaded and none there, gets a welcome card at the
// top of the sidebar: Strava and GPX buttons, the Getting Started page, and a
// language picker. The boxes that would only be empty are hidden meanwhile
// (.no-tracks in style.css), and "Add tracks" is opened. All of it goes as
// soon as the first track arrives. Not for view-only accounts.
let tracksLoaded = false;  // set once the track list has come from the server
const welcome = document.getElementById('welcome');
{
  const label = document.createElement('label');
  label.className = 'lang-row';
  label.append(t('Language') + ' ', I18n.picker());
  welcome.append(label);
}
document.getElementById('welcome-gpx').onclick = () => fileInput.click();
document.getElementById('welcome-strava-import').onclick = () => importFromStrava({ fit: true });

function updateWelcome() {
  const fresh = tracksLoaded && Boolean(currentUser) && !readOnly() && !loaded.size;
  if (fresh && welcome.hidden) document.getElementById('import-box').open = true;
  welcome.hidden = !fresh;
  document.body.classList.toggle('no-tracks', fresh);
}

// Tracks stored before feets kept pace and elevation get them here, a batch
// per request, after the list has loaded. View-only accounts can't ask; their
// owner's next visit fills them in.
let metricsLeft = 0;

async function backfillMetrics() {
  const user = currentUser;
  metricsLeft = [...loaded.values()].filter(e => e.track.metrics === null).length;
  if (readOnly() || !metricsLeft) {
    metricsLeft = 0;
    return;
  }
  try {
    while (metricsLeft && currentUser === user) {
      const { metrics, remaining } = await Store.trackMetrics();
      for (const [id, m] of Object.entries(metrics)) {
        const entry = loaded.get(Number(id));
        if (entry) entry.track.metrics = m;
      }
      metricsLeft = Object.keys(metrics).length ? remaining : 0;
      renderList();
    }
  } catch (err) {
    console.error('Pace and elevation:', err);
    metricsLeft = 0;
    renderList();
  }
}

function listItem({ track, layer }) {
  const li = document.createElement('li');

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = track.visible;
  checkbox.title = t('Show / hide');
  checkbox.onchange = () => setVisible(track.id, checkbox.checked);

  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.background = trackColor(track);

  const name = document.createElement('div');
  name.className = 'name';
  name.title = t('Zoom to track and show its details');
  const details = [
    track.sport && sportLabel(track.sport),
    track.time && new Date(track.time).toLocaleDateString(),
    formatKm(track.distance),
    speedText(track),
    track.metrics && track.metrics.climb ? climbText(track.metrics.climb) : null,
    notesFor(`track:${track.id}`).length ? `📝 ${notesFor(`track:${track.id}`).length}` : null,
  ];
  name.innerHTML = '<strong></strong><small></small>';
  name.querySelector('strong').textContent = track.name;
  name.querySelector('small').textContent = details.filter(Boolean).join(' · ');
  name.onclick = () => {
    if (!track.visible) setVisible(track.id, true);
    map.fitBounds(layer.getBounds(), { padding: [30, 30] });
    // The popup sits halfway along the longest segment, on the line. It
    // opens once the zoom has finished, or its panning would fight the zoom;
    // the timer covers a map that was already there and doesn't move.
    const seg = track.segments.reduce((a, b) => (b.length > a.length ? b : a), []);
    if (!seg.length || mapMode !== 'tracks') return;
    const half = lineMetres(seg) / 2;
    let i = 1, m = 0, d = 0;
    for (; i < seg.length; i++) {
      d = Planner.distance(...seg[i - 1], ...seg[i]);
      if (m + d >= half) break;
      m += d;
    }
    const a = seg[i - 1], b = seg[Math.min(i, seg.length - 1)], f = d ? (half - m) / d : 0;
    const middle = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    let opened = false;
    const open = () => {
      if (opened) return;
      opened = true;
      map.off('moveend', open);
      trackPopup(track, middle);
    };
    map.once('moveend', open);
    setTimeout(open, 700);
  };

  const solo = document.createElement('button');
  solo.className = 'solo';
  solo.textContent = '◎';
  solo.title = soloId === track.id ? t('Show the other tracks again') : t('Show only this track on the map');
  solo.setAttribute('aria-pressed', String(soloId === track.id));
  solo.onclick = () => {
    soloId = soloId === track.id ? null : track.id;
    if (soloId !== null && mapMode !== 'tracks' && mapMode !== 'heatmap') setMode('tracks');
    render();
    if (soloId !== null) map.fitBounds(layer.getBounds(), { padding: [30, 30] });
  };

  const download = document.createElement('button');
  download.className = 'download';
  download.textContent = '↓';
  download.title = t('Download original GPX');
  download.onclick = () => Store.downloadGpx(track).catch(err => alert(err.message));

  const toRoute = document.createElement('button');
  toRoute.className = 'to-route';
  toRoute.textContent = '⤳';
  toRoute.title = t('Plan a route from this activity');
  toRoute.onclick = () => routeFromTrack(track);

  const fixPoints = document.createElement('button');
  fixPoints.className = 'edit-points';
  fixPoints.textContent = '✎';
  fixPoints.title = t('Remove stray GPS points');
  fixPoints.onclick = () => editPoints(track.id);

  const del = document.createElement('button');
  del.className = 'delete';
  del.textContent = '×';
  del.title = t('Delete');
  del.onclick = () => removeTrack(track.id);

  li.append(checkbox, swatch, name, solo, toRoute, fixPoints, download, del);
  return li;
}

function show(track) {
  loaded.set(track.id, { track, layer: buildLayer(track) });
}

// View-only accounts can show and hide tracks too, but only in their own browser.
const readOnly = () => Boolean(currentUser && currentUser.readOnly);

// Opened with a view link: a page of shared routes and nothing else (see
// signedIn). A function declaration, as setMode runs before currentUser exists.
function publicView() {
  return document.body.classList.contains('public-view');
}

async function setVisible(id, visible) {
  soloId = null;  // ticking a box means the usual tracks again
  const entry = loaded.get(id);
  entry.track.visible = visible;
  render();
  if (!readOnly()) await Store.update(entry.track);
}

async function removeTrack(id) {
  const entry = loaded.get(id);
  if (!confirm(t('Delete "{name}"?', { name: entry.track.name }) + '\n\n' + t("This can't be undone. A track imported from Strava won't be imported again."))) return;
  entry.layer.remove();
  loaded.delete(id);
  if (soloId === id) soloId = null;
  await Store.remove(id);
  render();
  loadXp();  // the server took away what it earned
}

// --- Removing stray points ---
// Shows every point in a track's GPX. Clicking one marks it to go (red) and
// the line redraws without it; clicking it again keeps it. Shift-dragging a
// box marks every point in it. Saving takes the marked points out of the
// stored GPX, and the server works out the track again.
const pointRenderer = L.canvas({ padding: 0.5, tolerance: 6 });

async function editPoints(id) {
  if (pointEdit) endPointEdit();
  if (mapMode !== 'tracks') setMode('tracks');
  map.closePopup();
  let points;
  try {
    points = await Store.trackPoints(id);
  } catch (err) {
    alert(err.message);
    return;
  }
  const entry = loaded.get(id);
  if (!entry) return;
  if (!entry.track.visible) setVisible(id, true);
  const removed = new Set();
  const color = trackColor(entry.track);
  const layer = L.layerGroup().addTo(map);
  const line = L.polyline([], { renderer: pointRenderer, color, weight: 3, opacity: 0.8, interactive: false }).addTo(layer);
  const redraw = () => {
    const segments = [];
    points.forEach(([lat, lon, seg], i) => {
      if (removed.has(i)) return;
      if (!segments.length || segments[segments.length - 1].seg !== seg) segments.push(Object.assign([], { seg }));
      segments[segments.length - 1].push([lat, lon]);
    });
    line.setLatLngs(segments);
    count.textContent = removed.size ? tn('{n} point to remove', '{n} points to remove', removed.size) : '';
    save.disabled = !removed.size;
  };
  const KEEP = { radius: 3, color, weight: 1, fillColor: '#fff', fillOpacity: 1 };
  const REMOVE = { radius: 6, color: '#c00', weight: 2, fillColor: '#c00', fillOpacity: 0.6 };
  // A GPS that gets stuck records the same spot again and again: one marker
  // for all of them, or the ones underneath would be left behind.
  const spots = new Map();  // "lat,lon" -> { indexes, marker }
  points.forEach(([lat, lon], i) => {
    const key = `${lat},${lon}`;
    if (!spots.has(key)) spots.set(key, { latlng: L.latLng(lat, lon), indexes: [] });
    spots.get(key).indexes.push(i);
  });
  const mark = (spot, remove) => {
    for (const i of spot.indexes) remove ? removed.add(i) : removed.delete(i);
    spot.marker.setStyle(remove ? REMOVE : KEEP);
  };
  let boxed = false;  // the click that ends a box isn't a point click
  for (const spot of spots.values()) {
    spot.marker = L.circleMarker(spot.latlng, { renderer: pointRenderer, ...KEEP }).addTo(layer);
    spot.marker.on('click', () => {
      if (boxed) return;
      mark(spot, !removed.has(spot.indexes[0]));
      redraw();
    });
  }

  // Shift-drag: a box in place of the map's own shift-drag zoom. Caught on
  // the way down, before Leaflet's dragging sees it.
  const container = map.getContainer();
  let start = null, box = null;
  const onDown = e => {
    if (!e.shiftKey || e.button !== 0 || e.target.closest('.leaflet-control')) return;
    e.preventDefault();
    e.stopPropagation();
    start = map.mouseEventToLatLng(e);
    box = L.rectangle([start, start], { color: '#c00', weight: 1, dashArray: '4 4', fillOpacity: 0.1, interactive: false }).addTo(layer);
  };
  const onMove = e => { if (start) box.setBounds([start, map.mouseEventToLatLng(e)]); };
  const onUp = () => {
    if (!start) return;
    const bounds = box.getBounds();
    box.remove();
    start = box = null;
    for (const spot of spots.values()) if (bounds.contains(spot.latlng)) mark(spot, true);
    redraw();
    boxed = true;
    setTimeout(() => { boxed = false; });
  };
  container.addEventListener('mousedown', onDown, true);
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  const unlisten = () => {
    container.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  };

  const control = L.control({ position: 'topright' });
  const panel = L.DomUtil.create('div', 'point-edit');
  panel.innerHTML = '<strong></strong><span></span><span class="count"></span><div><button type="button"></button>'
    + '<button class="link-button" type="button"></button></div>';
  panel.querySelector('span').textContent = t('Click stray points to remove them, or again to keep them. Shift-drag a box to remove every point in it.');
  panel.querySelector('strong').textContent = entry.track.name;
  const count = panel.querySelector('.count');
  const [save, cancel] = panel.querySelectorAll('button');
  save.textContent = t('Save');
  cancel.textContent = t('Cancel');
  L.DomEvent.disableClickPropagation(panel);
  L.DomEvent.disableScrollPropagation(panel);
  control.onAdd = () => panel;
  control.addTo(map);
  cancel.onclick = () => endPointEdit();
  save.onclick = async () => {
    save.disabled = true;
    try {
      const track = await Store.removePoints(id, [...removed]);
      Object.assign(entry.track, track);
      entry.layer.remove();
      entry.layer = buildLayer(entry.track);
      profiles.delete(id);
      endPointEdit();
    } catch (err) {
      alert(err.message);
      save.disabled = false;
    }
  };

  pointEdit = { id, layer, control, unlisten };
  redraw();
  syncLayers();  // takes the track's own line off while it's edited
  map.fitBounds(line.getBounds(), { padding: [30, 30] });
}

function endPointEdit() {
  pointEdit.layer.remove();
  pointEdit.control.remove();
  pointEdit.unlisten();
  pointEdit = null;
  render();
}

function fitAll() {
  const bounds = L.latLngBounds([]);
  for (const { track, layer } of loaded.values()) {
    if (onMap(track)) bounds.extend(layer.getBounds());
  }
  if (bounds.isValid()) map.fitBounds(bounds, { padding: [30, 30] });
}

// "Show all" / "Hide all" apply to the tracks matching the filters.
async function setVisibleMatching(visible) {
  const hadSolo = soloId !== null;
  soloId = null;
  const ids = [];
  for (const { track } of loaded.values()) {
    if (matches(track) && track.visible !== visible) {
      track.visible = visible;
      ids.push(track.id);
    }
  }
  if (!ids.length) {
    if (hadSolo) render();
    return;
  }
  render();
  if (!readOnly()) await Store.setVisible(ids, visible).catch(err => alert(err.message));
}

function setFilter(key, value) {
  filters[key] = value;
  try { localStorage.setItem('feets-filters', JSON.stringify(filters)); } catch {}
  listLimit = PAGE;
  render();
}

async function addFiles(files) {
  const errors = [];
  let added = 0;
  for (const file of files) {
    try {
      // FIT and TCX become GPX here, and .gz files are unpacked (see convert.js).
      const { text, name, fileName } = await Convert.read(file);
      const parsed = GPX.parse(text, name);
      const track = {
        ...parsed,
        fileName,
        color: COLORS[(loaded.size + added) % COLORS.length],
        visible: true,
        addedAt: Date.now(),  // as api.php sends it: Unix ms
      };
      Object.assign(track, await Store.add({ ...track, gpx: text }));  // id, metrics and the sport as kept
      show(track);
      added++;
    } catch (err) {
      errors.push(`${file.name}: ${err.message}`);
    }
  }
  render();
  if (added) {
    fitAll();
    scheduleTrophies();
  }
  if (errors.length) alert(t('Some files could not be loaded:') + '\n\n' + errors.join('\n'));
}

// --- Upload wiring ---
const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('file-input');

fileInput.onchange = () => {
  addFiles(Array.from(fileInput.files));
  fileInput.value = '';
};

// Allow dropping anywhere on the page, not just the dropzone.
document.addEventListener('dragover', e => {
  e.preventDefault();
  dropzone.classList.add('over');
  // Show the drop zone if its box is collapsed.
  const box = document.getElementById('import-box');
  if (!box.hidden) box.open = true;
});
document.addEventListener('dragleave', e => {
  if (!e.relatedTarget) dropzone.classList.remove('over');
});
document.addEventListener('drop', e => {
  e.preventDefault();
  dropzone.classList.remove('over');
  if (!auth.hidden || readOnly()) return;
  const files = Array.from(e.dataTransfer.files).filter(f => Convert.ACCEPT.test(f.name));
  if (files.length) addFiles(files);
});

document.getElementById('fit-all').onclick = fitAll;

// Edit mode: delete buttons only appear while it's on. Always starts off.
const editToggle = document.getElementById('edit-toggle');
editToggle.onclick = () => {
  const editing = editToggle.getAttribute('aria-pressed') !== 'true';
  editToggle.setAttribute('aria-pressed', String(editing));
  editToggle.textContent = editing ? t('Done') : t('Edit');
  editToggle.title = editing ? t('Hide the editing buttons') : t('Show the delete, plan-a-route, fix-points and download buttons');
  document.getElementById('track-list').classList.toggle('editing', editing);
};
document.getElementById('show-all').onclick = () => setVisibleMatching(true);
document.getElementById('hide-all').onclick = () => setVisibleMatching(false);
moreButton.onclick = () => {
  listLimit += PAGE;
  renderList();
};

const filterText = document.getElementById('filter-text');
filterText.value = filters.text;
let filterTimer;
filterText.oninput = () => {
  // Wait for a pause in typing: re-filtering redraws thousands of tracks.
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => setFilter('text', filterText.value.trim()), 250);
};
yearSelect.onchange = () => setFilter('year', yearSelect.value);
// Custom dates: each end limits the other's picker, so the range can't run backwards.
const filterFrom = document.getElementById('filter-from');
const filterTo = document.getElementById('filter-to');
const syncDates = () => {
  filterFrom.value = filters.from;
  filterTo.value = filters.to;
  filterFrom.max = filters.to;
  filterTo.min = filters.from;
};
syncDates();
filterFrom.onchange = () => { setFilter('from', filterFrom.value); syncDates(); };
filterTo.onchange = () => { setFilter('to', filterTo.value); syncDates(); };
sportSelect.onchange = () => setFilter('sport', sportSelect.value);
