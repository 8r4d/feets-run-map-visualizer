// The year in review: a year's running, exploring and game in one window,
// with a picture of it to save or share.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Year in review ---
// Opened from Stats, and from a card at the top of the sidebar in December and
// January. Everything comes from what's loaded already, except the year's XP
// ledger (api.php's xp_year). New streets are worked out by comparing every
// area's coverage before the year with its coverage at the end of it.
const reviewDialog = document.getElementById('review-dialog');
const reviewContent = document.getElementById('review-content');
const reviewYear = document.getElementById('review-year');
const reviewNudge = document.getElementById('review-nudge');
let reviewToken = 0;     // bumped on each render, so a slow one that's been replaced stops
let reviewShown = null;  // the numbers on show, for the picture

const trackYear = track => (track.time ? new Date(track.time).getFullYear() : null);
const sameYear = (stamp, year) => typeof stamp === 'string' && stamp.slice(0, 4) === String(year);

// The years with activities, newest first.
function reviewYears() {
  return [...new Set([...loaded.values()].map(e => trackYear(e.track)).filter(Boolean))].sort((a, b) => b - a);
}

// The year to show first: last year during January, otherwise this one.
function reviewDefaultYear(now = new Date()) {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

async function openReview(year = reviewDefaultYear()) {
  const years = reviewYears();
  if (!years.length) return;
  if (!years.includes(year)) year = years[0];
  reviewYear.replaceChildren(...years.map(y => new Option(String(y), String(y))));
  reviewYear.value = String(year);
  if (!reviewDialog.open) reviewDialog.showModal();
  await renderReview(year);
}

reviewYear.onchange = () => renderReview(Number(reviewYear.value));
document.getElementById('review-close').onclick = () => reviewDialog.close();
reviewDialog.addEventListener('click', e => { if (e.target === reviewDialog) reviewDialog.close(); });
reviewDialog.addEventListener('close', () => { reviewToken++; });
document.getElementById('review-open').onclick = () => openReview();

// --- Working it out ---

// Distance, time and records from Stats, and the year's months.
function reviewRunning(year) {
  const all = [...loaded.values()].map(e => e.track);
  const tracks = all.filter(t => trackYear(t) === year);
  const before = all.filter(t => trackYear(t) && trackYear(t) < year);
  const s = Stats.summarize(tracks, new Date(year, 11, 31, 12));
  const earlier = Stats.summarize(before, new Date(year - 1, 11, 31, 12));
  const months = Array.from({ length: 12 }, () => ({ metres: 0, count: 0 }));
  for (const t of tracks) {
    if (!t.time) continue;
    const m = months[new Date(t.time).getMonth()];
    m.metres += t.distance;
    m.count++;
  }
  // A best effort is a personal best if nothing before the year beat it.
  const fastest = s.fastest.map(f => {
    const old = earlier.fastest.find(e => e.metres === f.metres);
    return { ...f, pb: !old || f.seconds < old.seconds };
  });
  return { tracks, stats: s, months, fastest };
}

// Streets first run that year, across every area: per street, the most any
// one area says it gained (areas can overlap). Also the streets and
// neighbourhoods finished that year. Works area by area, giving the page a
// moment between, and gives up (null) if a newer render has started.
async function reviewExploring(year, token) {
  const counted = [...loaded.values()].map(e => e.track).filter(t => trackYear(t) && Sport.counts(t));
  const before = counted.filter(t => trackYear(t) < year).map(t => t.segments);
  const through = counted.filter(t => trackYear(t) <= year).map(t => t.segments);
  const gained = new Map();  // way id -> metres
  const doneBefore = new Set(), doneAfter = new Set();  // street keys
  const hoodsBefore = new Set(), hoodsAfter = new Set();
  const streetKey = g => (g.name ? `${g.cat}|${g.name}` : `way:${g.ways.join(',')}`);
  for (const area of areas) {
    await new Promise(resolve => setTimeout(resolve));
    if (token !== reviewToken) return null;
    const prep = Coverage.prepared(area);
    const was = Coverage.compute(prep, before);
    const now = Coverage.compute(prep, through);
    area.data.streets.forEach((s, w) => {
      if (prep.excluded[w]) return;
      const metres = Math.max(0, now.fraction[w] - was.fraction[w]) * s.len;
      if (metres > 0) gained.set(s.id, Math.max(gained.get(s.id) || 0, metres));
    });
    for (const [result, streets, hoods] of [[was, doneBefore, hoodsBefore], [now, doneAfter, hoodsAfter]]) {
      const sum = Coverage.summarize(prep, result);
      for (const g of sum.groups) if (g.done) streets.add(streetKey(g));
      sum.byHood.forEach((tallies, i) => {
        const all = Object.values(tallies).reduce((n, c) => n + c.streets, 0);
        const done = Object.values(tallies).reduce((n, c) => n + c.done, 0);
        if (all > 0 && done === all) hoods.add(area.data.hoods[i].name);
      });
    }
  }
  return {
    metres: [...gained.values()].reduce((a, b) => a + b, 0),
    streets: [...doneAfter].filter(k => !doneBefore.has(k)).length,
    hoods: [...hoodsAfter].filter(h => !hoodsBefore.has(h)).sort(),
  };
}

// Cards, trophies and the XP ledger. Null for view-only accounts, which see
// none of it.
async function reviewGame(year) {
  if (readOnly()) return null;
  const found = cards.filter(c => sameYear(c.earnedAt, year));
  const won = trophies.filter(a => (Achievements.yearOfCode(a.code) || Number(String(a.earnedAt).slice(0, 4))) === year);
  let xp = null;
  try {
    xp = await Store.xpYear(year);
  } catch {}
  if (!found.length && !won.length && !(xp && (xp.gained || xp.quests))) return null;
  return {
    cards: found.filter(c => !/^[pt]:/.test(c.code)).length,
    countries: found.filter(c => c.code.startsWith('p:')).map(c => c.code.slice(2)),
    towns: found.filter(c => c.code.startsWith('t:')).length,
    trophies: won,
    xp,
  };
}

// --- Drawing it ---

const reviewEl = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};

function reviewSection(title, ...children) {
  const section = reviewEl('section', 'review-section');
  section.append(reviewEl('h3', '', title), ...children);
  return section;
}

// Big numbers in a grid: [[value, label], ...].
function reviewTiles(tiles) {
  const grid = reviewEl('div', 'review-tiles');
  for (const [value, label] of tiles) {
    if (value === null || value === undefined) continue;
    const tile = reviewEl('div', 'review-tile');
    tile.append(reviewEl('strong', '', value), reviewEl('span', '', label));
    grid.append(tile);
  }
  return grid;
}

// Distance per month as bars, the best month labelled; pointing at a month
// says what it was, as the calendar does.
function reviewMonths(months, year) {
  const box = reviewEl('div', 'review-months');
  const chart = reviewEl('div', 'review-bars');
  chart.setAttribute('role', 'img');
  const top = Math.max(...months.map(m => m.metres));
  const name = (i, style) => new Date(year, i, 1).toLocaleDateString(undefined, { month: style });
  const describe = (m, i) => `${name(i, 'long')}: ${statKm(m.metres)} · ${tn('{n} activity', '{n} activities', m.count)}`;
  const readout = reviewEl('small', 'review-readout', t('Point at a month for its distance.'));
  months.forEach((m, i) => {
    const col = reviewEl('div', 'review-bar');
    const bar = reviewEl('span');
    bar.style.height = top ? `${Math.max(m.metres ? 2 : 0, (m.metres / top) * 100)}%` : '0';
    if (m.metres === top && top > 0) {
      col.classList.add('best');
      col.append(reviewEl('em', '', statKm(m.metres)));
    }
    col.append(bar, reviewEl('small', '', name(i, 'narrow')));
    col.title = describe(m, i);
    col.onpointerenter = () => { readout.textContent = describe(m, i); };
    chart.append(col);
  });
  chart.setAttribute('aria-label', months.map(describe).join('; '));
  box.append(chart, readout);
  return box;
}

// The year as a ring: each activity a short bar out from its year's circle,
// at its day (the top is 1 January, going clockwise). Bar length is distance
// (square-rooted, so one long day doesn't flatten the rest), colour is pace
// from slow (light) to fast (strong), ranked against activities of the same
// kind, so rides don't make every run look slow. The year shown is the outer
// ring, with up to RING_YEARS - 1 earlier years inside it, oldest innermost.
// Pointing at (or tapping) a bar says what it was.
const RING_YEARS = 4;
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

// Where everything in the ring goes, in a SIZE-square box, for the page
// (reviewRing, as SVG) and the picture (drawRing): null without activities.
function ringLayout(year) {
  const years = reviewYears().filter(y => y <= year).sort((a, b) => a - b).slice(-RING_YEARS);
  const tracks = [...loaded.values()].map(e => e.track)
    .filter(t => t.distance > 0 && years.includes(trackYear(t)));
  if (!tracks.length) return null;

  // Pace as a share from slowest (0) to fastest (1) of its kind; none without times.
  const speed = t => (t.metrics && t.metrics.moving ? t.distance / t.metrics.moving : null);
  const share = new Map();
  for (const ride of [true, false]) {
    const kind = tracks.filter(t => isRide(t) === ride && speed(t)).sort((a, b) => speed(a) - speed(b));
    kind.forEach((t, i) => share.set(t, kind.length > 1 ? i / (kind.length - 1) : 0.5));
  }

  const SIZE = 400, C = SIZE / 2, OUTER = 172, INNER = 64, GAP = 14;  // GAP: degrees left at the top for the years
  const band = (OUTER - INNER) / years.length;
  const base = i => OUTER - (years.length - i) * band;  // ring i's circle, oldest (0) innermost
  const longest = Math.max(...tracks.map(t => t.distance));
  const dayOf = date => (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 1)) / 864e5;
  const daysIn = y => (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 864e5;
  // Degrees clockwise from the top for a (fractional) day of year y.
  const angle = (day, y) => GAP / 2 + (day / daysIn(y)) * (360 - GAP);
  const point = (deg, r) => {
    const a = (deg - 90) * Math.PI / 180;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
  };

  const months = Array.from({ length: 12 }, (_, m) => {
    const start = angle(dayOf(new Date(year, m, 1)), year);
    return {
      spoke: [point(start, base(0) - 2), point(start, OUTER + 4)],
      at: point(angle(dayOf(new Date(year, m, 15)), year), OUTER + 16),
      text: new Date(year, m, 1).toLocaleDateString(undefined, { month: 'narrow' }),
    };
  });
  const rings = years.map((y, i) => ({ year: y, r: base(i), at: [C, C - base(i) - Math.min(band, 24) / 2] }));
  // The bars, longest first, so a short one on the same day still shows.
  const bars = [...tracks].sort((a, b) => b.distance - a.distance).map(t => {
    const ring = years.indexOf(trackYear(t));
    const deg = angle(dayOf(new Date(t.time)) + 0.5, trackYear(t));
    const length = Math.max(2, Math.sqrt(t.distance / longest) * (band - 6));
    return { t, ring, deg, share: share.get(t), from: point(deg, base(ring) + 2), to: point(deg, base(ring) + 2 + length) };
  });
  return { year, years, SIZE, C, band, base, months, rings, bars };
}

function reviewRing(year) {
  const box = reviewEl('div', 'review-ring');
  const layout = ringLayout(year);
  if (!layout) return box;
  const { years, SIZE, C, band, base, months, rings, bars } = layout;
  const fixed = n => n.toFixed(1);
  const line = ([x1, y1], [x2, y2], cls) => svgEl('line', { x1: fixed(x1), y1: fixed(y1), x2: fixed(x2), y2: fixed(y2), class: cls });
  const text = ([x, y], cls, content) => {
    const el = svgEl('text', { x: fixed(x), y: fixed(y), class: cls });
    el.textContent = content;
    return el;
  };

  const svg = svgEl('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, role: 'img' });
  for (const m of months) svg.append(line(...m.spoke, 'ring-spoke'), text(m.at, 'ring-month', m.text));
  for (const r of rings) {
    svg.append(svgEl('circle', { cx: C, cy: C, r: r.r, class: 'ring-base' }),
      text(r.at, r.year === year ? 'ring-year shown' : 'ring-year', String(r.year)));
  }
  for (const b of bars) {
    const el = line(b.from, b.to, 'ring-bar');
    el.style.stroke = b.share === undefined ? 'var(--border-strong)'
      : `color-mix(in srgb, var(--cal-4) ${Math.round(15 + b.share * 85)}%, var(--cal-1))`;
    svg.append(el);
  }
  const mark = svgEl('line', { class: 'ring-mark', visibility: 'hidden' });
  svg.append(mark);

  const date = d => new Date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const describe = t => [date(t.time), t.name, statKm(t.distance), speedText(t)].filter(Boolean).join(' · ');
  const hint = t('Point at a bar for its activity.');
  const readout = reviewEl('small', 'review-readout', hint);
  readout.setAttribute('aria-live', 'polite');
  svg.setAttribute('aria-label', t('Every activity from {from} to {to} around the year, one ring a year, the earliest inside.',
    { from: years[0], to: years.at(-1) }) + ' ' + t('The arrow keys step through them.'));

  const show = b => {
    if (!b) {
      mark.setAttribute('visibility', 'hidden');
      readout.textContent = hint;
      return;
    }
    const { from: [x1, y1], to: [x2, y2] } = b;
    for (const [k, v] of Object.entries({ x1, y1, x2, y2 })) mark.setAttribute(k, fixed(v));
    mark.setAttribute('visibility', 'visible');
    readout.textContent = describe(b.t);
  };
  // Keys: left and right by date, up and down to the nearest day a ring out or in.
  const order = [...bars].sort((a, b) => Date.parse(a.t.time) - Date.parse(b.t.time));
  const shownYear = order.filter(b => trackYear(b.t) === year);
  const sync = chartKeys(svg, order.length, i => show(order[i]), {
    start: order.indexOf(shownYear.at(-1) || order.at(-1)),
    jump: (i, dir) => {
      const from = order[i];
      let best = null;
      for (const b of order) {
        if (b.ring !== from.ring + dir) continue;
        if (!best || Math.abs(b.deg - from.deg) < Math.abs(best.deg - from.deg)) best = b;
      }
      return best ? order.indexOf(best) : i;
    },
  });

  // The bar nearest the pointer: its ring from the distance out, its day
  // from the angle, within a few days.
  function pick(event) {
    const m = svg.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(m.inverse());
    const r = Math.hypot(p.x - C, p.y - C);
    const ring = Math.floor((r - base(0)) / band);
    const deg = (Math.atan2(p.y - C, p.x - C) * 180 / Math.PI + 450) % 360;
    let best = null;
    for (const b of bars) {
      if (b.ring !== ring) continue;
      const off = Math.abs(b.deg - deg);
      if (off < 4 && (!best || off < best.off || (off === best.off && b.t.distance > best.b.t.distance))) best = { b, off };
    }
    show(best && best.b);
    if (best) sync(order.indexOf(best.b));
  }
  svg.addEventListener('pointermove', pick);
  svg.addEventListener('pointerdown', pick);

  const key = reviewEl('div', 'review-ring-key');
  key.append(reviewEl('span', '', t('slower')), reviewEl('i'), reviewEl('span', '', t('faster')),
    reviewEl('span', 'review-ring-length', t('longer bar: further')));
  box.append(svg, key, readout);
  return box;
}

// --- Fingerprints ---
// Up to FINGERPRINTS outings of the main sport (which ones: FINGERPRINT_PICKS,
// remembered in this browser), each a small glyph of SHAPE_BINS bars across
// it (api.php's track_shapes): a bar's height is the elevation there above
// the run's lowest point, on one scale for all of them so a hilly run stands
// taller than a flat one, and its colour is the pace along that stretch,
// ranked against every stretch shown, slow (light) to fast (strong). Where
// the file has heart rates, a lower one is drawn fainter (ranked the same
// way); without them, bars are solid. Shapes are fetched once each and kept. The page draws them as SVG, the picture
// (drawPrints) on a canvas, both from fingerprintLayout().
const FINGERPRINTS = 12;
const shapeCache = new Map();  // track id -> bins or null
const FINGERPRINT_PICKS = {
  monthly: () => t("Each month's longest"),
  longest: () => t('The longest'),
  fastest: () => t('The fastest'),
  hilliest: () => t('The hilliest'),
};
function fingerprintPick() {
  let pick = null;
  try { pick = localStorage.getItem('feets-prints'); } catch {}
  return FINGERPRINT_PICKS[pick] ? pick : 'monthly';
}

// The outings to draw, oldest first.
function fingerprintTracks(year, pick = fingerprintPick()) {
  const all = [...loaded.values()].map(e => e.track)
    .filter(x => trackYear(x) === year && Sport.counts(x) && x.distance);
  let chosen;
  if (pick === 'monthly') {
    const best = new Map();  // month -> longest
    for (const x of all) {
      const m = new Date(x.time).getMonth();
      if (!best.has(m) || x.distance > best.get(m).distance) best.set(m, x);
    }
    chosen = [...best.values()];
  } else {
    // Fastest: of outings of a kilometre or more, so a dash to the shop isn't it.
    const score = {
      longest: x => x.distance,
      fastest: x => (x.distance >= 1000 ? trackSpeed(x) : null),
      hilliest: x => (x.metrics && x.metrics.climb > 0 ? x.metrics.climb : null),
    }[pick];
    chosen = all.filter(x => score(x)).sort((a, b) => score(b) - score(a)).slice(0, FINGERPRINTS);
  }
  return chosen.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

// The glyphs for tracks, their shapes fetched first: [{ track, bars: [{
// height (0-1, above the floor), pace (0-1, slow to fast, or null), effort
// (0-1, heart rate low to high, or null) }] }], leaving out any without a
// shape. Rejects if the shapes can't be fetched.
async function fingerprintLayout(tracks) {
  const missing = tracks.filter(x => !shapeCache.has(x.id)).map(x => x.id);
  if (missing.length) {
    const shapes = await Store.shapes(missing);
    for (const id of missing) shapeCache.set(id, shapes[id] || null);
  }
  const shown = tracks.map(x => ({ track: x, bins: shapeCache.get(x.id) })).filter(f => f.bins);
  // One elevation scale for all; pace ranked over every stretch.
  const rise = f => {
    const e = f.bins.map(b => b[0]).filter(v => v !== null);
    return e.length ? Math.max(...e) - Math.min(...e) : 0;
  };
  const tallest = Math.max(20, ...shown.map(rise));  // metres: under this, a run is drawn as flat as it is
  const speeds = [];
  for (const f of shown) {
    const stretch = f.track.distance / f.bins.length;
    f.speeds = f.bins.map(b => (b[1] ? stretch / b[1] : null));
    for (const v of f.speeds) if (v) speeds.push(v);
  }
  // Where v falls among sorted values, 0 (lowest) to 1 (highest).
  const ranker = sorted => v => {
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < v) lo = mid + 1; else hi = mid;
    }
    return sorted.length > 1 ? lo / (sorted.length - 1) : 0.5;
  };
  const rank = ranker(speeds.sort((a, b) => a - b));
  const effort = ranker(shown.flatMap(f => f.bins.map(b => b[2]).filter(Boolean)).sort((a, b) => a - b));
  return shown.map(f => {
    const e = f.bins.map(b => b[0]);
    const known = e.filter(v => v !== null);
    const low = known.length ? Math.min(...known) : 0;
    return {
      track: f.track,
      // A stretch without an elevation takes its neighbour's.
      bars: f.bins.map((b, i) => ({
        height: ((e[i] ?? e[i - 1] ?? e[i + 1] ?? low) - low) / tallest,
        pace: f.speeds[i] ? rank(f.speeds[i]) : null,
        effort: b[2] ? effort(b[2]) : null,
      })),
    };
  });
}

// A glyph's label: its month for each month's longest, otherwise its day.
const fingerprintLabel = (x, pick) => new Date(x.time).toLocaleDateString(undefined,
  pick === 'monthly' ? { month: 'short' } : { month: 'short', day: 'numeric' });

// A bar's opacity for its heart rate's place (0-1): never so faint it's lost.
const printOpacity = effort => 0.45 + 0.55 * effort;

async function reviewFingerprints(section, year, token) {
  const pick = fingerprintPick();
  // Which outings: a menu beside the heading, kept through redraws.
  let picker = section.querySelector('.review-pick');
  if (!picker) {
    picker = reviewEl('select', 'review-pick');
    picker.setAttribute('aria-label', t('Which outings'));
    for (const [value, label] of Object.entries(FINGERPRINT_PICKS)) picker.append(new Option(label(), value));
    picker.onchange = () => {
      try { localStorage.setItem('feets-prints', picker.value); } catch {}
      section.replaceChildren(section.firstChild, picker, reviewEl('p', 'review-wait', t('Drawing…')));
      reviewFingerprints(section, year, reviewToken);
    };
  }
  picker.value = pick;
  const tracks = fingerprintTracks(year, pick);
  if (!fingerprintTracks(year, 'monthly').length) {
    section.remove();
    return;
  }
  let shown;
  try {
    shown = await fingerprintLayout(tracks);
  } catch {
    if (token === reviewToken) section.remove();
    return;
  }
  if (token !== reviewToken || fingerprintPick() !== pick) return;

  const W = 56, H = 40, BAR = 1.4, FLOOR = 3;
  const hint = t('Point at a fingerprint for its activity.');
  const readout = reviewEl('small', 'review-readout', hint);
  readout.setAttribute('aria-live', 'polite');
  const date = d => new Date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const grid = reviewEl('div', 'review-prints');
  for (const f of shown) {
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
    const step = W / f.bars.length;
    f.bars.forEach((b, i) => {
      const h = FLOOR + b.height * (H - FLOOR - 1);
      const bar = svgEl('rect', { x: (i * step + (step - BAR) / 2).toFixed(2), y: (H - h).toFixed(2), width: BAR, height: h.toFixed(2), rx: 0.6, class: 'print-bar' });
      bar.style.fill = b.pace !== null ? `color-mix(in srgb, var(--cal-4) ${Math.round(15 + b.pace * 85)}%, var(--cal-1))` : 'var(--border-strong)';
      if (b.effort !== null) bar.style.opacity = printOpacity(b.effort).toFixed(2);
      svg.append(bar);
    });
    const x = f.track;
    const describe = [date(x.time), x.name, statKm(x.distance), speedText(x), x.metrics && x.metrics.climb ? climbText(x.metrics.climb) : null].filter(Boolean).join(' · ');
    svg.setAttribute('aria-label', describe);
    const cell = reviewEl('figure', 'review-print');
    cell.tabIndex = 0;
    cell.append(svg, reviewEl('figcaption', '', fingerprintLabel(x, pick)));
    const show = () => {
      grid.querySelectorAll('.review-print.picked').forEach(el => el.classList.remove('picked'));
      cell.classList.add('picked');
      readout.textContent = describe;
    };
    cell.addEventListener('pointerenter', show);
    cell.addEventListener('pointerdown', show);
    cell.addEventListener('focus', show);
    cell.addEventListener('keydown', e => {
      const next = { ArrowRight: cell.nextElementSibling, ArrowLeft: cell.previousElementSibling,
        Home: grid.firstElementChild, End: grid.lastElementChild }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      if (next) next.focus();
    });
    grid.append(cell);
  }
  const hearts = shown.some(f => f.bars.some(b => b.effort !== null));
  section.replaceChildren(section.firstChild, picker,
    shown.length ? grid : reviewEl('p', 'review-note', t('None of these this year.')),
    reviewEl('p', 'review-note', t('Each is an outing: its shape is the hills, its colour the pace along the way.')
      + (hearts ? ' ' + t('Fainter: a lower heart rate.') : '')),
    shown.length ? readout : '');
}

// Fingerprints on a canvas, for the picture: up to 12 in a grid filling the
// box { x, y, w, h }, labelled, in the picture's orange (pace from dim to bright).
function drawPrints(ctx, shown, box, pick) {
  const cols = 4, rows = Math.max(1, Math.ceil(shown.length / cols));
  const cellW = box.w / cols, cellH = box.h / Math.max(3, rows);
  const glyphW = cellW * 0.84, glyphH = cellH * 0.62;
  const font = px => `500 ${px}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  shown.forEach((f, n) => {
    const x0 = box.x + (n % cols) * cellW + (cellW - glyphW) / 2;
    const base = box.y + Math.floor(n / cols) * cellH + glyphH + cellH * 0.08;
    const step = glyphW / f.bars.length, bar = step * 0.62;
    f.bars.forEach((b, i) => {
      const h = glyphH * (0.06 + b.height * 0.94);
      if (b.pace === null) ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
      else {
        const dim = [110, 70, 30], bright = [255, 214, 150];
        ctx.fillStyle = `rgb(${dim.map((d, k) => Math.round(d + (bright[k] - d) * b.pace)).join(', ')})`;
      }
      ctx.globalAlpha = b.effort !== null ? printOpacity(b.effort) : 1;
      ctx.beginPath();
      ctx.roundRect(x0 + i * step + (step - bar) / 2, base - h, bar, h, bar / 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    });
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.font = font(Math.round(cellH * 0.1));
    ctx.fillText(fingerprintLabel(f.track, pick), x0 + glyphW / 2, base + cellH * 0.16);
  });
  ctx.restore();
}

// --- Routes you came back to ---
// Constellations: the year's most repeated routes (routes.js), one small
// panel each, every activity on it a star. Across is the date in the year,
// up is faster (ranked within the route), a bigger star went further, and
// lines (a minimum spanning tree) join each route's stars. Matching runs over
// every activity, not just the year's, so a route is the same one every year.
const ROUTE_PANELS = 6;
const ROUTE_MIN = 3;  // times in the year before a route is drawn
async function reviewRoutes(section, year, token) {
  const box = reviewEl('div', 'review-routes');
  let match;
  try {
    match = await matchRoutes();
  } catch {
    if (token === reviewToken) section.remove();
    return;
  }
  if (token !== reviewToken) return;
  section.replaceChildren(section.firstChild, box);
  const { routes } = match;
  const shown = routes
    .map(route => ({ route, tracks: route.tracks.filter(x => trackYear(x) === year) }))
    .filter(x => x.tracks.length >= ROUTE_MIN)
    .sort((a, b) => b.tracks.length - a.tracks.length)
    .slice(0, ROUTE_PANELS);
  if (!shown.length) {
    box.append(reviewEl('p', 'review-note', t('Go the same way three times in a year to see it here.')));
    return;
  }

  const hint = t('Point at a star for its activity.');
  const readout = reviewEl('small', 'review-readout', hint);
  readout.setAttribute('aria-live', 'polite');
  const date = d => new Date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const describe = x => [date(x.time), x.name, statKm(x.distance), speedText(x)].filter(Boolean).join(' · ');
  const W = 200, H = 120, PAD = 12;
  const yearStart = Date.UTC(year, 0, 1), yearLength = Date.UTC(year + 1, 0, 1) - yearStart;
  const grid = reviewEl('div', 'review-route-grid');

  shown.forEach(({ route, tracks }, n) => {
    const speed = x => (x.metrics && x.metrics.moving ? x.distance / x.metrics.moving : null);
    const speeds = tracks.map(speed).filter(Boolean);
    const lo = Math.min(...speeds), hi = Math.max(...speeds);
    const longest = Math.max(...tracks.map(x => x.distance));
    const stars = tracks.map(x => {
      const s = speed(x);
      const up = s && hi > lo ? (s - lo) / (hi - lo) : 0.5;
      return {
        x: PAD + ((Date.parse(x.time) - yearStart) / yearLength) * (W - 2 * PAD),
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

    // Faster or slower over the year: the median pace of its first half of
    // outings against its second half.
    const timed = tracks.filter(speed);
    let change = '';
    if (timed.length >= 4) {
      const half = Math.floor(timed.length / 2);
      const [early, late] = [timed.slice(0, half), timed.slice(-half)].map(list => median(list.map(speed)));
      // "5:31 → 5:07 /km", the unit once.
      change = isRide(tracks[0]) ? `${Units.speed(early)} → ${Units.speed(late)}`
        : `${paceText(1000 / early).split(' ')[0]} → ${paceText(1000 / late)}`;
    }
    const name = routeName(route);
    svg.setAttribute('aria-label', `${name}: ${tn('{n} outing', '{n} outings', tracks.length)}. ${t('The arrow keys step through them.')}`);
    const panel = reviewEl('figure', 'review-route');
    panel.style.setProperty('--route', `var(--route-${(n % 6) + 1})`);
    const caption = reviewEl('figcaption');
    const show = reviewEl('button', 'link-button', t('Show on map'));
    show.type = 'button';
    show.onclick = () => showRoute(route, tracks, n);
    caption.append(reviewEl('strong', '', name),
      reviewEl('small', '', [tn('{n} outing', '{n} outings', tracks.length), change].filter(Boolean).join(' · ')), show);
    panel.append(caption, svg);
    grid.append(panel);
  });

  box.append(grid,
    reviewEl('p', 'review-note', t('Each star is an outing: across is the date, higher is faster, bigger went further.')),
    readout);
}

// The ring on a canvas, for the picture: its layout scaled into a square of
// side size at (x, y). Always on the dark, in the picture's orange: pace from
// dim (slower) to bright (faster).
function drawRing(ctx, layout, x, y, size) {
  const k = size / layout.SIZE;
  const at = ([px, py]) => [x + px * k, y + py * k];
  const font = (px, weight = 500) => `${weight} ${Math.round(px * k)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const stroke = (a, b, style, width) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = width * k;
    ctx.beginPath();
    ctx.moveTo(...at(a));
    ctx.lineTo(...at(b));
    ctx.stroke();
  };
  const mix = s => {
    const dim = [110, 70, 30], bright = [255, 214, 150];
    return `rgb(${dim.map((d, i) => Math.round(d + (bright[i] - d) * s)).join(', ')})`;
  };
  ctx.save();
  ctx.lineCap = 'round';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.setLineDash([2 * k, 3 * k]);
  for (const m of layout.months) stroke(...m.spoke, 'rgba(255, 255, 255, 0.14)', 0.6);
  ctx.setLineDash([]);
  for (const r of layout.rings) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 0.6 * k;
    ctx.beginPath();
    ctx.arc(...at([layout.C, layout.C]), r.r * k, 0, 2 * Math.PI);
    ctx.stroke();
  }
  for (const b of layout.bars) stroke(b.from, b.to, b.share === undefined ? 'rgba(255, 255, 255, 0.3)' : mix(b.share), 1.7);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.font = font(11);
  for (const m of layout.months) ctx.fillText(m.text, ...at(m.at));
  for (const r of layout.rings) {
    const shown = r.year === layout.year;
    ctx.font = font(shown ? 10 : 9, shown ? 700 : 500);
    ctx.fillStyle = shown ? '#ffffff' : 'rgba(255, 255, 255, 0.55)';
    ctx.strokeStyle = '#0f1115';  // a halo, so the bars beside it don't run into it
    ctx.lineWidth = 3 * k;
    ctx.strokeText(String(r.year), ...at(r.at));
    ctx.fillText(String(r.year), ...at(r.at));
  }
  ctx.restore();
}

// Where the year's activities were: groups of activities starting within
// CLUSTER_KM of each other, the most distance first. A year at home with a
// trip abroad is two groups, so neither shrinks to a dot beside the other.
const CLUSTER_KM = 60;
function yearClusters(tracks) {
  const clusters = [];
  const sorted = tracks.filter(t => t.segments.some(g => g.length)).sort((a, b) => b.distance - a.distance);
  for (const t of sorted) {
    const [lat, lon] = t.segments.find(g => g.length)[0];
    const near = clusters.find(c => Math.hypot((c.lat - lat) * 111, (c.lon - lon) * 111 * Math.cos(lat * Math.PI / 180)) < CLUSTER_KM);
    if (near) {
      near.tracks.push(t);
      near.metres += t.distance;
    } else {
      clusters.push({ lat, lon, tracks: [t], metres: t.distance });
    }
  }
  return clusters.sort((a, b) => b.metres - a.metres);
}

// A group's flag, if feets has looked up where one of its runs started.
function clusterFlag(cluster) {
  for (const t of cluster.tracks) {
    const sq = placeSquare(t);
    const place = sq && placeCache[sq.key];
    if (place && place.cc) return Cards.flag(place.cc);
  }
  return '';
}

// Draws tracks as glowing lines into the box { x, y, w, h } of ctx, framed on
// the middle of their points (so a stray start or GPS jump doesn't shrink the rest).
function drawLines(ctx, tracks, box, { pad = 24, width = 2, color = '255, 170, 60' } = {}) {
  const points = tracks.flatMap(t => t.segments.flat());
  if (!points.length) return;
  const sorted = k => points.map(p => p[k]).sort((a, b) => a - b);
  const lats = sorted(0), lons = sorted(1);
  const at = (list, q) => list[Math.min(list.length - 1, Math.floor(q * list.length))];
  const [s, n, w, e] = [at(lats, 0.02), at(lats, 0.98), at(lons, 0.02), at(lons, 0.98)];
  const kx = Math.cos(((s + n) / 2) * Math.PI / 180);
  // Never zoomed in past a few hundred metres.
  const spanX = Math.max((e - w) * kx, 0.004), spanY = Math.max(n - s, 0.004);
  const scale = Math.min((box.w - 2 * pad) / spanX, (box.h - 2 * pad) / spanY);
  const cx = (w + e) / 2, cy = (s + n) / 2;
  const x = lon => box.x + box.w / 2 + (lon - cx) * kx * scale;
  const y = lat => box.y + box.h / 2 - (lat - cy) * scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const [alpha, lineWidth] of [[0.08, width * 4], [0.6, width]]) {
    ctx.strokeStyle = `rgba(${color}, ${alpha})`;
    ctx.lineWidth = lineWidth;
    for (const t of tracks) {
      for (const seg of t.segments) {
        if (seg.length < 2) continue;
        ctx.beginPath();
        seg.forEach(([lat, lon], i) => (i ? ctx.lineTo(x(lon), y(lat)) : ctx.moveTo(x(lon), y(lat))));
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

// The year's lines on a canvas: where most of the distance was, filling it,
// and up to two other places in small panels in the bottom corner.
function drawYearLines(canvas, tracks, { pad = 24, width = 2 } = {}) {
  const ctx = canvas.getContext('2d');
  const [home, ...away] = yearClusters(tracks);
  if (!home) return;
  drawLines(ctx, home.tracks, { x: 0, y: 0, w: canvas.width, h: canvas.height }, { pad, width });
  const size = Math.round(Math.min(canvas.height * 0.34, canvas.width * 0.24));
  const gap = Math.round(size * 0.08);
  away.slice(0, 2).forEach((c, i) => {
    const box = { x: canvas.width - (size + gap) * (i + 1), y: canvas.height - size - gap, w: size, h: size };
    ctx.fillStyle = 'rgba(8, 9, 12, 0.85)';
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
    drawLines(ctx, c.tracks, box, { pad: Math.round(size * 0.12), width: Math.max(1, width * 0.8) });
    const flag = clusterFlag(c);
    if (flag) {
      ctx.font = `${Math.round(size * 0.14)}px system-ui, sans-serif`;
      ctx.fillText(flag, box.x + gap * 0.8, box.y + gap * 0.8 + size * 0.12);
    }
  });
}

async function renderReview(year) {
  const token = ++reviewToken;
  const run = reviewRunning(year);
  const s = run.stats;
  document.getElementById('review-title').textContent = t('Your {year} in feets', { year });
  reviewShown = { year, run, exploring: null, game: null };

  const lines = reviewEl('canvas', 'review-lines');
  lines.width = 900;
  lines.height = 420;
  drawYearLines(lines, run.tracks, { width: 1.6 });

  const headline = reviewTiles([
    [statKm(s.metres), t('distance')],
    [s.count.toLocaleString(), tn('activity', 'activities', s.count)],
    [s.activeDays.toLocaleString(), tn('active day', 'active days', s.activeDays)],
    [s.moving ? hours(s.moving.seconds) : null, t('moving')],
    [s.climb ? Units.height(s.climb.metres) : null, t('climbed')],
    [s.streaks.longest.days > 1 ? tn('{n} day', '{n} days', s.streaks.longest.days) : null, t('longest run of days')],
  ]);

  const records = reviewEl('ul', 'review-list');
  const item = (label, value, note) => {
    const li = reviewEl('li');
    li.append(reviewEl('span', '', label), reviewEl('strong', '', value));
    if (note) li.append(reviewEl('small', '', note));
    records.append(li);
  };
  const date = d => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (s.longestTrack) item(t('Longest'), statKm(s.longestTrack.distance), [s.longestTrack.name, s.longestTrack.time && date(s.longestTrack.time)].filter(Boolean).join(' · '));
  if (s.bestWeek) item(t('Best week'), statKm(s.bestWeek.metres), t('week of {date}', { date: s.bestWeek.start.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }) }));
  if (s.bestMonth) item(t('Best month'), statKm(s.bestMonth.metres), new Date(year, Number(s.bestMonth.month.slice(5)) - 1, 1).toLocaleDateString(undefined, { month: 'long' }));
  for (const f of run.fastest) item(effortLabel(f.metres), clock(f.seconds), (f.pb ? '🏅 ' + t('personal best') + ' · ' : '') + date(f.track.time));
  for (const x of s.byType.length > 1 ? s.byType : []) item(x.sport ? sportLabel(x.sport) : t('Other'), statKm(x.metres), tn('{n} activity', '{n} activities', x.count));

  const exploring = reviewSection(t('Exploring'), areas.length ? reviewEl('p', 'review-wait', t('Working out your new streets…'))
    : reviewEl('p', 'review-note', t('Add an area in Road Fill to see your new streets here.')));
  const game = reviewSection(t('The game'), reviewEl('p', 'review-wait', t('Counting…')));
  const prints = reviewSection(t('Fingerprints'), reviewEl('p', 'review-wait', t('Drawing…')));
  const routesSection = reviewSection(t('Routes you came back to'), reviewEl('p', 'review-wait', t('Finding your routes…')));
  if (readOnly()) game.remove();

  reviewContent.replaceChildren(
    lines,
    headline,
    reviewSection(t('Month by month'), reviewMonths(run.months, year)),
    reviewSection(t('Around the year'), reviewRing(year)),
    routesSection,
    prints,
    reviewSection(t('Records'), records),
    exploring,
    game,
  );
  reviewContent.scrollTop = 0;

  const [explored, played] = await Promise.all([areas.length ? reviewExploring(year, token) : null, reviewGame(year),
    reviewFingerprints(prints, year, token), reviewRoutes(routesSection, year, token)]);
  if (token !== reviewToken) return;
  reviewShown.exploring = explored;
  reviewShown.game = played;
  if (explored) {
    const hoods = explored.hoods.length ? reviewEl('p', 'review-note', t('Finished: {names}', { names: explored.hoods.join(', ') })) : '';
    exploring.replaceChildren(exploring.firstChild, reviewTiles([
      [statKm(explored.metres), t('of new street')],
      [explored.streets.toLocaleString(), tn('street finished', 'streets finished', explored.streets)],
      [explored.hoods.length.toLocaleString(), tn('neighbourhood finished', 'neighbourhoods finished', explored.hoods.length)],
    ]), hoods);
  } else if (areas.length) {
    exploring.remove();
  }
  if (played) {
    const x = played.xp;
    const levels = x && Xp.level(x.end).level - Xp.level(x.before).level;
    const tiles = reviewTiles([
      [x && x.gained ? `+${x.gained.toLocaleString()}` : null, t('XP earned')],
      [x && levels > 0 ? `${Xp.level(x.before).level} → ${Xp.level(x.end).level}` : null, t('level')],
      [x && x.quests ? x.quests.toLocaleString() : null, tn('quest done', 'quests done', x ? x.quests : 0)],
      [x && x.bosses ? x.bosses.toLocaleString() : null, tn('boss beaten', 'bosses beaten', x ? x.bosses : 0)],
      [x && x.expeditions ? x.expeditions.toLocaleString() : null, tn('expedition', 'expeditions', x ? x.expeditions : 0)],
      [x && x.streakWeeks ? x.streakWeeks.toLocaleString() : null, tn('week with new streets', 'weeks with new streets', x ? x.streakWeeks : 0)],
      [played.cards ? played.cards.toLocaleString() : null, tn('card found', 'cards found', played.cards)],
      [played.trophies.length ? played.trophies.length.toLocaleString() : null, tn('trophy', 'trophies', played.trophies.length)],
    ]);
    const notes = [];
    if (played.countries.length || played.towns) {
      notes.push(reviewEl('p', 'review-note', [
        played.countries.length && `${played.countries.map(Cards.flag).join(' ')} ${tn('{n} new country', '{n} new countries', played.countries.length)}`,
        played.towns && tn('{n} new town', '{n} new towns', played.towns),
      ].filter(Boolean).join(' · ')));
    }
    if (played.trophies.length) {
      notes.push(reviewEl('p', 'review-note', played.trophies.slice(0, 6).map(a => `🏆 ${a.title}`).join(' · ')
        + (played.trophies.length > 6 ? ' ' + t('and {n} more', { n: played.trophies.length - 6 }) : '')));
    }
    game.replaceChildren(game.firstChild, tiles, ...notes);
  } else {
    game.remove();
  }
}

// --- The picture ---
// A portrait PNG of the year, of one of PICTURE_KINDS (picked beside Save
// image, remembered in this browser): its lines and ring, the ring alone, or
// its fingerprints, each with the year and its biggest numbers. Always dark,
// whatever the page's theme, so it looks the same wherever it goes.
const PICTURE_KINDS = {
  map: () => t('Map and ring'),
  ring: () => t('Ring'),
  prints: () => t('Fingerprints'),
};
const reviewPictureKind = document.getElementById('review-picture');
for (const [value, label] of Object.entries(PICTURE_KINDS)) reviewPictureKind.append(new Option(label(), value));
try { if (PICTURE_KINDS[localStorage.getItem('feets-picture')]) reviewPictureKind.value = localStorage.getItem('feets-picture'); } catch {}
reviewPictureKind.onchange = () => {
  try { localStorage.setItem('feets-picture', reviewPictureKind.value); } catch {}
};

const pictureFont = (size, weight = 600) => `${weight} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;

// The year's biggest numbers, as [[value, label], ...].
function pictureNumbers() {
  const { run, exploring, game } = reviewShown;
  const s = run.stats;
  return [
    [statKm(s.metres), t('distance')],
    [s.count.toLocaleString(), tn('activity', 'activities', s.count)],
    exploring && exploring.metres ? [statKm(exploring.metres), t('of new street')] : [s.activeDays.toLocaleString(), tn('active day', 'active days', s.activeDays)],
    game && game.xp && game.xp.gained ? [`+${game.xp.gained.toLocaleString()}`, t('XP earned')] : s.climb ? [Units.height(s.climb.metres), t('climbed')] : null,
  ].filter(Boolean);
}

// Under a picture's art, from `top` down: the year, "in feets" beside it,
// and the numbers two by two.
function drawYearBlock(ctx, year, top) {
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = pictureFont(96, 800);
  ctx.fillText(String(year), 72, top + 90);
  const yearWidth = ctx.measureText(String(year)).width;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.font = pictureFont(36, 500);
  ctx.fillText(t('in feets'), 72 + yearWidth + 24, top + 90);
  pictureNumbers().forEach(([value, label], i) => {
    const x = 72 + (i % 2) * 480, y = top + 180 + Math.floor(i / 2) * 110;
    ctx.fillStyle = '#ffb347';
    ctx.font = pictureFont(56, 800);
    ctx.fillText(value, x, y);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.font = pictureFont(28, 500);
    ctx.fillText(label, x, y + 38);
  });
}

async function reviewPicture(kind = reviewPictureKind.value) {
  const { year, run } = reviewShown;
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const sky = ctx.createLinearGradient(0, 0, 0, canvas.height);
  sky.addColorStop(0, '#14161c');
  sky.addColorStop(1, '#0b0c10');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const ring = ringLayout(year);

  if (kind === 'ring' && ring) {
    drawRing(ctx, ring, 90, 30, 900);
    drawYearBlock(ctx, year, 930);
  } else if (kind === 'prints') {
    const pick = fingerprintPick();
    let shown = [];
    try { shown = await fingerprintLayout(fingerprintTracks(year, pick)); } catch {}
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.font = pictureFont(32, 600);
    ctx.textAlign = 'left';
    ctx.fillText(FINGERPRINT_PICKS[pick](), 72, 96);
    drawPrints(ctx, shown, { x: 52, y: 140, w: 976, h: 780 }, pick);
    drawYearBlock(ctx, year, 930);
  } else {
    // The lines filling the top; the ring bottom right; the year and its
    // numbers, one above the other, bottom left.
    const art = document.createElement('canvas');
    art.width = 1080;
    art.height = 760;
    drawYearLines(art, run.tracks, { pad: 60, width: 2.4 });
    ctx.drawImage(art, 0, 40);
    if (ring) drawRing(ctx, ring, 540, 800, 520);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffffff';
    ctx.font = pictureFont(96, 800);
    ctx.fillText(String(year), 72, 900);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.font = pictureFont(36, 500);
    ctx.fillText(t('in feets'), 72, 950);
    pictureNumbers().forEach(([value, label], i) => {
      const y = 1040 + i * 74;
      ctx.fillStyle = '#ffb347';
      ctx.font = pictureFont(48, 800);
      ctx.fillText(value, 72, y);
      const width = ctx.measureText(value).width;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.font = pictureFont(26, 500);
      ctx.fillText(label, 72 + width + 14, y);
    });
  }
  // The site's own name, from feets-config.php (see app-start.js), when it has one.
  if (document.title && document.title !== 'feets') {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = pictureFont(26, 500);
    ctx.fillText(document.title, 1008, 1320);
  }
  return canvas;
}

document.getElementById('review-image').onclick = async () => {
  if (!reviewShown) return;
  const canvas = await reviewPicture();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return;
  const file = new File([blob], `feets-${reviewShown.year}-${reviewPictureKind.value}.png`, { type: 'image/png' });
  // Phones: the share sheet. Elsewhere, a download.
  if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ files: [file], title: t('Your {year} in feets', { year: reviewShown.year }) });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// --- The card in December and January ---
// At the top of the sidebar, once there are activities that year, until it's
// opened or put away (remembered per year, in this browser).
function updateReviewNudge(now = new Date()) {
  const month = now.getMonth();
  const year = month === 0 ? now.getFullYear() - 1 : now.getFullYear();
  let dismissed = null;
  try { dismissed = localStorage.getItem('feets-review-seen'); } catch {}
  const show = (month === 11 || month === 0) && Boolean(currentUser) && !publicView()
    && dismissed !== String(year) && reviewYears().includes(year);
  reviewNudge.hidden = !show;
  if (show) document.getElementById('review-nudge-title').textContent = t('Your {year} in feets', { year });
}

const forgetNudge = () => {
  try { localStorage.setItem('feets-review-seen', String(reviewDefaultYear())); } catch {}
  reviewNudge.hidden = true;
};
document.getElementById('review-nudge-open').onclick = () => {
  forgetNudge();
  openReview();
};
document.getElementById('review-nudge-close').onclick = forgetNudge;
