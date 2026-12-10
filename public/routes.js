// Routes: activities that went the same way, grouped, so a route you keep
// coming back to can be seen as one thing (Year in review's constellations).
//
// Each activity's line is sampled every STEP metres and snapped to a grid of
// CELL-metre squares; the squares it touches are its footprint. Activities
// are taken oldest first. Each joins the route whose first activity's
// footprint overlaps its own most, if that overlap is at least SAME;
// otherwise it starts a new route. The overlap is the share of both
// footprints' squares that the other one passes through or beside (in one of
// the 8 squares round it): a street that runs along a grid line flips from
// square to square with GPS wobble, so exact squares (plain Jaccard) would
// split one route in two. Being that forgiving, SAME is high: half a loop, or
// a loop with a long detour, isn't the loop. Comparing with a route's first activity, not everything it's
// gathered, keeps a route from creeping street by street into another one.
// Direction doesn't matter, so an out-and-back and its reverse are one
// route. Rides and everything else are matched separately.
const Routes = (() => {
  const CELL = 100;   // metres
  const STEP = 25;    // metres between samples, well under CELL so no square is skipped
  const SAME = 0.8;
  const MIN_CELLS = 5;  // a footprint this small (a few hundred metres) is no route

  // The squares a track's segments pass through, as "x,y" keys. Squares are
  // CELL metres north-south; east-west, longitude is scaled for the whole
  // degree of latitude the point is in, so any two tracks through the same
  // place put it in the same square (the grid just jumps at each degree).
  const key = (x, y) => `${x},${y}`;
  const KY = 111320;
  const kx = lat => KY * Math.cos((Math.floor(lat) + 0.5) * Math.PI / 180);
  function footprint(segments) {
    const cells = new Set();
    for (const seg of segments) {
      if (!seg.length) continue;
      const add = (lat, lon) => cells.add(key(Math.floor(lon * kx(lat) / CELL), Math.floor(lat * KY / CELL)));
      add(seg[0][0], seg[0][1]);
      for (let i = 1; i < seg.length; i++) {
        const [lat1, lon1] = seg[i - 1], [lat2, lon2] = seg[i];
        const metres = Math.hypot((lon2 - lon1) * kx(lat1), (lat2 - lat1) * KY);
        const steps = Math.max(1, Math.ceil(metres / STEP));
        for (let s = 1; s <= steps; s++) add(lat1 + (lat2 - lat1) * s / steps, lon1 + (lon2 - lon1) * s / steps);
      }
    }
    return cells;
  }

  // The share of a's and b's squares in or beside the other's: 1 for the same way.
  function overlap(a, b) {
    const near = (c, other) => {
      const [x, y] = c.split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (other.has(key(x + dx, y + dy))) return true;
      return false;
    };
    let hits = 0;
    for (const c of a) if (near(c, b)) hits++;
    for (const c of b) if (near(c, a)) hits++;
    return hits / (a.size + b.size);
  }

  // Matching, one track at a time: add(track) each, oldest first, then
  // result(). Shared by match() and matchInSteps().
  function matcher(kind) {
    const routes = [];
    const of = new Map();
    const byCell = new Map();  // cell -> routes whose first footprint has it, to find candidates fast
    function add(track) {
      const cells = footprint(track.segments || []);
      if (cells.size < MIN_CELLS) return;
      const k = kind(track);
      // Only routes sharing a square can match; of those, the best overlap.
      const candidates = new Set();
      for (const c of cells) for (const r of byCell.get(c) || []) candidates.add(r);
      let best = null, bestScore = SAME;
      for (const r of candidates) {
        if (r.kind !== k) continue;
        // The overlap is at most 2 small / (small + big), so it can't reach
        // SAME unless the sizes are close enough.
        if (Math.min(r.cells.size, cells.size) * (2 - SAME) < SAME * Math.max(r.cells.size, cells.size)) continue;
        const score = overlap(r.cells, cells);
        if (score >= bestScore) { best = r; bestScore = score; }
      }
      if (!best) {
        best = { id: routes.length, kind: k, cells, tracks: [] };
        routes.push(best);
        for (const c of cells) {
          if (!byCell.has(c)) byCell.set(c, []);
          byCell.get(c).push(best);
        }
      }
      best.tracks.push(track);
      of.set(track.id, best.id);
    }
    const result = () => ({ routes: routes.map(r => ({ id: r.id, tracks: r.tracks })), of });
    return { add, result };
  }

  const oldestFirst = tracks => [...tracks].sort((a, b) => (a.time ? Date.parse(a.time) : Infinity) - (b.time ? Date.parse(b.time) : Infinity));

  // tracks: [{ id, time, segments, sport }]. kind(track): what must match
  // too (e.g. ride or not). Returns { routes: [{ id, tracks (oldest first) }],
  // of: Map track id -> route id }. Tracks with no time go last; tracks with
  // too small a footprint get no route.
  function match(tracks, kind = () => '') {
    const m = matcher(kind);
    for (const track of oldestFirst(tracks)) m.add(track);
    return m.result();
  }

  // match(), a slice at a time: after each SLICE milliseconds it waits for the
  // page to have a turn, so thousands of activities never freeze it.
  // Resolves to match()'s result, or null if stopped() says to give up.
  const SLICE = 12;
  async function matchInSteps(tracks, kind = () => '', stopped = () => false) {
    const m = matcher(kind);
    let until = performance.now() + SLICE;
    for (const track of oldestFirst(tracks)) {
      if (performance.now() > until) {
        await new Promise(resolve => setTimeout(resolve));
        if (stopped()) return null;
        until = performance.now() + SLICE;
      }
      m.add(track);
    }
    return m.result();
  }

  return { match, matchInSteps, footprint, overlap, CELL, SAME };
})();
