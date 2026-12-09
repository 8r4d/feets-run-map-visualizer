// Streaks, weekly quests, experience points and where quests go.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Streaks and weekly quests ---
// See quests.js. Worked out again a little after activities or areas change,
// with every activity in the primary sport (whatever the filters say). This week's quests
// are made the first time feets is open in a new week, and saved, so every
// device shows the same ones; finishing one gets a note.
const questsBox = document.getElementById('quests-box');
let questTimer = null, questRun = 0;
let questState = null;   // { week, quests, done, completed, limits, yearly… }, as saved
let questLimitsChanged = false;  // set by setQuestLimits: quests not done are made again
let questLocalShare = null;      // how much inside the limits is covered (Quests.localShare)

function scheduleQuests() {
  clearTimeout(questTimer);
  questTimer = setTimeout(() => updateQuests().catch(err => console.error('Quests:', err)), 2000);
}

async function updateQuests() {
  if (!currentUser || readOnly()) return;
  const run = ++questRun;
  const tracks = [...loaded.values()].map(e => e.track).filter(Sport.counts);
  const firsts = await Quests.firsts(tracks, areas);
  if (run !== questRun) return;
  // Coverage with every activity in the primary sport, worked out once per area per update.
  const coverage = new Map();
  const coverageFor = area => {
    if (!coverage.has(area)) coverage.set(area, Coverage.compute(Coverage.prepared(area), tracks.map(t => t.segments)));
    return coverage.get(area);
  };
  if (!questState) questState = await Store.quests().catch(() => null);
  const week = Quests.weekId(new Date());
  const near = questCentre;
  const limits = () => questState.limits || null;
  let dirty = false;  // questState changed: saved once, near the end
  if (questState) questState.shields = questState.shields || { held: 0, used: [], earned: [] };
  if (!questState || questState.week !== week) {
    // Last week's quests not done cost a little XP (if XP was counting then).
    const old = questState;
    if (old && xpState && old.week >= Quests.weekId(new Date(xpState.since))) {
      xpPending.push(...Xp.missedEvents(old.quests.filter(q => !old.done.includes(q.id)), Quests.title));
    }
    // The weeks gone by without new street use up streak shields, if there's a streak to keep.
    const shields = old ? { ...old.shields } : { held: 0, used: [], earned: [] };
    const used = old && shields.held ? Quests.useShields(firsts, shields.held, shields.used, old.week, week) : [];
    if (used.length) {
      shields.held -= used.length;
      shields.used = [...shields.used, ...used];
      toast('🛡️ ' + tn('A streak shield kept your streak going', '{n} streak shields kept your streak going', used.length),
        tn('No new streets the week of {weeks}.', 'No new streets the weeks of {weeks}.', used.length, { weeks: used.join(', ') })
          + ' ' + t('{n} left.', { n: shields.held }));
    }
    const kept = old ? old.limits || null : null;
    questState = { ...Quests.make(areas, coverageFor, firsts, near(), new Date(), kept), done: [], completed: old ? old.completed : 0,
      boss: old ? old.boss : null, bossDone: old ? old.bossDone : false, shields,
      expedition: old ? old.expedition || null : null, expeditionAt: old ? old.expeditionAt || 0 : 0,
      expeditionLast: old ? old.expeditionLast || null : null, expeditions: old ? old.expeditions || 0 : 0,
      limits: kept, yearly: old ? old.yearly || null : null, yearlyDone: old ? Boolean(old.yearlyDone) : false };
    dirty = true;
  }
  // A boss for each month.
  if (!questState.boss || questState.boss.month !== Quests.monthId(new Date())) {
    questState.boss = Quests.makeBoss(areas, coverageFor, firsts, tracks, near(), new Date(), limits());
    questState.bossDone = false;
    dirty = true;
  }
  // The quest limits changed (see setQuestLimits): this week's neighbourhood
  // and street quests not done yet, and a boss in a neighbourhood not beaten,
  // are made again inside them; the yearly quest, if not done, outside them.
  if (questLimitsChanged) {
    questLimitsChanged = false;
    const fresh = Quests.make(areas, coverageFor, firsts, near(), new Date(), limits()).quests;
    const was = questState.quests;
    questState.quests = ['area', 'street', 'any'].flatMap(kind => {
      const q = was.find(x => x.kind === kind), made = fresh.find(x => x.kind === kind);
      if (q && (kind === 'any' || questState.done.includes(q.id))) return [q];
      return made ? [made] : [];
    });
    if (questState.boss.kind === 'area' && !questState.bossDone) {
      questState.boss = { ...Quests.makeBoss(areas, coverageFor, firsts, tracks, near(), new Date(), limits()), since: questState.boss.since };
    }
    if (!questState.yearlyDone) questState.yearly = null;
    dirty = true;
  }
  // One made before long runs were capped comes down to the cap.
  if (questState.boss.kind === 'long' && questState.boss.target > Sport.current.bossLong.max) {
    questState.boss.target = Sport.current.bossLong.max;
    dirty = true;
  }
  // A street marked off-limits since the quests were made: swap in another
  // (make() leaves off-limits streets out), or drop it if there's none.
  if (questState.quests.some(q => !questState.done.includes(q.id) && Quests.offLimits(q, areas))) {
    const fresh = Quests.make(areas, coverageFor, firsts, near(), new Date(), limits()).quests;
    questState.quests = questState.quests.flatMap(q => {
      if (questState.done.includes(q.id) || !Quests.offLimits(q, areas)) return [q];
      const other = fresh.find(f => f.kind === q.kind);
      return other ? [{ ...other, id: q.id }] : [];
    });
    await Store.saveQuests(questState).catch(() => {});
  }
  const progress = questState.quests.map(q => Quests.progress(q, areas, coverageFor, firsts));
  const finished = questState.quests.filter((q, i) => progress[i].done && !questState.done.includes(q.id));
  if (finished.length) {
    questState.done.push(...finished.map(q => q.id));
    questState.completed += finished.length;
    await Store.saveQuests(questState).catch(() => {});
    dirty = false;
    for (const q of finished) toast(t('Quest done: {title}', { title: Quests.title(q) }), tn('{n} quest done in all.', '{n} quests done in all.', questState.completed));
    // Each turns over a card.
    const owned = new Set(cards.map(c => c.code));
    const turned = [];
    for (const q of finished) {
      const card = Cards.pack(q, owned, Quests.title(q));
      if (!card) break;
      owned.add(card.code);
      turned.push(card);
    }
    await saveCards(turned).catch(err => console.error('Cards:', err));
  }
  // Every quest of the week done: a streak shield, while there's room for one.
  const { shields } = questState;
  if (questState.quests.length >= 2 && questState.quests.every(q => questState.done.includes(q.id)) && !shields.earned.includes(week)) {
    shields.earned.push(week);
    if (shields.held < Quests.SHIELD_MAX) {
      shields.held++;
      toast('🛡️ ' + t('Streak shield earned'), t('Every quest done this week. If a week goes by without new streets, it keeps your streak going.'));
    } else {
      toast('🛡️ ' + t('Every quest done'), t('You already hold {n} streak shields, the most you can.', { n: Quests.SHIELD_MAX }));
    }
    dirty = true;
  }
  // The boss: a legend card and a lot of XP.
  const bossProgress = Quests.bossProgress(questState.boss, areas, firsts, tracks);
  let bossXp = [];
  if (bossProgress.done && !questState.bossDone) {
    questState.bossDone = true;
    dirty = true;
    const title = Quests.bossTitle(questState.boss);
    toast('👑 ' + t('Boss beaten: {title}', { title }), t('Its legend card is yours, and {xp} XP.', { xp: Xp.POINTS.boss }));
    await saveCards([Cards.legendCard(questState.boss, title)]).catch(err => console.error('Cards:', err));
    bossXp = Xp.bossEvents(questState.boss, title);
  }
  // The expedition: one on the go whenever there's a theme left, the next as
  // soon as one's done (or a day after one's given up).
  const themesLeft = () => Cards.expeditionThemes(new Set(cards.map(c => c.code)));
  if (!questState.expedition && Date.now() >= (questState.expeditionAt || 0)) {
    questState.expedition = Quests.makeExpedition(themesLeft(), areas, questState.expeditionLast);
    if (questState.expedition) dirty = true;
  }
  let expeditionXp = [];
  let expeditionProgress = questState.expedition && Quests.expeditionProgress(questState.expedition, tracks, areas, firsts);
  if (expeditionProgress && expeditionProgress.done) {
    const exp = questState.expedition;
    const theme = Cards.expeditionTheme(exp.theme);
    const title = `${theme.name}: ${Quests.expeditionTask(exp)}`;
    const card = Cards.expeditionCard(exp, new Set(cards.map(c => c.code)), title);
    toast(`${theme.icon} ` + t('Expedition done: {title}', { title }), t('A {theme} card and {xp} XP. The next one is under the boss.', { theme: theme.name, xp: Xp.POINTS.quest }));
    if (card) await saveCards([card]).catch(err => console.error('Cards:', err));
    expeditionXp = Xp.expeditionEvents(exp, title);
    questState.expeditions = (questState.expeditions || 0) + 1;
    questState.expeditionLast = exp.theme;
    questState.expedition = Quests.makeExpedition(themesLeft(), areas, exp.theme);
    expeditionProgress = questState.expedition && Quests.expeditionProgress(questState.expedition, tracks, areas, firsts);
    dirty = true;
  }
  // The yearly quest further afield: one a year while it's ticked and there
  // are limits, with a card and a boss's XP.
  const year = new Date().getFullYear();
  if (questState.yearly && questState.yearly.year !== year) {
    questState.yearly = null;
    questState.yearlyDone = false;
    dirty = true;
  }
  const wantYearly = Quests.limited(limits()) && limits().yearly;
  if (wantYearly && !questState.yearly) {
    questState.yearly = Quests.makeYearly(areas, coverageFor, limits(), near());
    if (questState.yearly) dirty = true;
  }
  let yearlyXp = [];
  const yearlyProgress = wantYearly && questState.yearly ? Quests.yearlyProgress(questState.yearly, areas, firsts) : null;
  if (yearlyProgress && yearlyProgress.done && !questState.yearlyDone) {
    questState.yearlyDone = true;
    dirty = true;
    const title = Quests.yearlyTitle(questState.yearly);
    const card = Cards.pack(questState.yearly, new Set(cards.map(c => c.code)), title);
    toast('🗺️ ' + t('Yearly quest done: {title}', { title }), (card ? t('A card and {xp} XP.', { xp: Xp.POINTS.boss }) : t('{xp} XP.', { xp: Xp.POINTS.boss }))
      + ' ' + t('The next one comes in January.'));
    if (card) await saveCards([card]).catch(err => console.error('Cards:', err));
    yearlyXp = Xp.yearlyEvents(questState.yearly, title);
  }
  questLocalShare = Quests.localShare(areas, coverageFor, limits(), near());
  if (dirty) await Store.saveQuests(questState).catch(() => {});
  renderExpedition(expeditionProgress);
  renderYearly(yearlyProgress);
  renderQuests(Quests.streak(firsts, new Date(), shields.used), progress, bossProgress);
  xpFirsts = firsts;
  await awardStreakTrophies(firsts);
  await awardXp([...Xp.questEvents(finished, Quests.title), ...bossXp, ...expeditionXp, ...yearlyXp]);
}

// Where quests start looking, and the limits are measured from: home; else
// where the map was when the limits were set; else where you are, or the map.
function questCentre() {
  const c = map.getCenter();
  const fixed = questState && questState.limits && questState.limits.centre;
  return home ? [home.lat, home.lon] : fixed || (lastFix ? [lastFix.lat, lastFix.lng] : [c.lat, c.lng]);
}

// Streak trophies (see Quests.streakTrophies), saved and announced like the
// others (see checkTrophies).
async function awardStreakTrophies(firsts) {
  const known = new Set(trophies.map(a => a.code));
  const fresh = Quests.streakTrophies(firsts, questState ? questState.shields.used : []).filter(a => !known.has(a.code));
  if (!fresh.length) return;
  trophies = await Store.addAchievements(fresh);
  if (known.size) xpPending.push(...Xp.trophyEvents(fresh));
  renderTrophies();
  if (fresh.length > 3) toast('🏆 ' + t('{n} streak trophies', { n: fresh.length }), t('See them under Trophies.'));
  else fresh.forEach(a => toast(`🏆 ${a.title}`, a.detail));
}

// --- Experience points ---
// Xp (xp.js) says what's earned XP, from activities recorded from the day XP
// started (xpState.since), and what's lost it (quests missed, days without an
// activity); the server keeps the ledger. Checked after quests and segments
// update, since they work out what Xp needs, and when quests or trophies are
// won. Private: only the account itself sees it.
const xpBox = document.getElementById('xp-box');
let xpState = null;     // { since, total, recent, refs }, as from Store.xp()
let xpFirsts = null;    // the last Quests.firsts, for the new streets each activity covered
let xpPending = [];     // events won before xpState was loaded, or while a check ran
let xpCheck = Promise.resolve();

async function loadXp() {
  if (!currentUser || readOnly()) return;
  try {
    xpState = await Store.xp();
  } catch {
    xpState = null;
  }
  renderXp();
}

// Saves whatever's newly earned, and says so.
function awardXp(extra = []) {
  xpPending.push(...extra);
  xpCheck = xpCheck.then(async () => {
    if (!xpState || readOnly()) return;
    const known = new Set(xpState.refs);
    const tracks = [...loaded.values()].map(e => e.track);
    const idle = Xp.idleEvents({ since: xpState.since, tracks });
    // Idle days kept before an activity from then turned up: take them back.
    const idleNow = new Set(idle.map(e => e.ref));
    const retract = xpState.refs.filter(ref => ref.startsWith('idle:') && !idleNow.has(ref));
    const fresh = [...Xp.events({
      since: xpState.since,
      tracks,
      primary: Sport.counts,
      firsts: xpFirsts,
      segments,
      weekId: Quests.weekId,
      streakMin: Quests.STREAK_MIN,
    }), ...xpPending, ...idle].filter(e => !known.has(e.ref));
    xpPending = [];
    if (!fresh.length && !retract.length) return;
    const events = Xp.floor(xpState.total + lostTo(retract), fresh);  // the total once they're taken back
    const before = Xp.level(xpState.total).level;
    xpState = await Store.addXp(events, retract);
    renderXp();
    const added = events.filter(e => xpState.added.includes(e.ref));
    const sum = list => list.reduce((total, e) => total + e.points, 0);
    const more = list => (list.length > 1 ? ' ' + t('and {n} more', { n: list.length - 1 }) : '');
    const gains = added.filter(e => e.points > 0), losses = added.filter(e => e.points < 0);
    const now = Xp.level(xpState.total).level;
    if (gains.length) {
      if (now > before) toast('⬆️ ' + t('Level {n}', { n: now }), `+${sum(gains)} XP: ${gains[0].detail}${more(gains)}`);
      else toast(`+${sum(gains)} XP`, `${gains[0].detail}${more(gains)}`);
    }
    if (losses.length) toast(`−${-sum(losses)} XP`, `${losses[losses.length - 1].detail}${more(losses)}`);
  }).catch(err => console.error('XP:', err));
  return xpCheck;
}

// What some idle days in the ledger took away.
const lostTo = refs => -refs.reduce((sum, ref) => sum + (xpState.idle[ref] || 0), 0);

function renderXp() {
  xpBox.hidden = !xpState;
  if (!xpState) return;
  const { level, into, need } = Xp.level(xpState.total);
  document.getElementById('xp-level').textContent = level;
  xpBox.querySelector('.xp-bar span').style.width = `${(into / need * 100).toFixed(1)}%`;
  document.getElementById('xp-progress').textContent =
    t('{n} of {need} XP to level {level}', { n: into, need, level: level + 1 }) + ' · ' + t('{n} XP in all', { n: xpState.total.toLocaleString() });
  document.getElementById('xp-recent').replaceChildren(...xpState.recent.map(e => {
    const li = document.createElement('li');
    li.innerHTML = '<span></span><strong></strong>';
    li.className = e.points < 0 ? 'lost' : '';
    li.querySelector('span').textContent = e.detail || e.kind;
    li.querySelector('strong').textContent = e.points < 0 ? `−${-e.points}` : `+${e.points}`;
    return li;
  }));
  const since = new Date(xpState.since).toLocaleDateString(undefined, { dateStyle: 'medium' });
  document.getElementById('xp-note').textContent = xpState.recent.length
    ? t('Counting since {date}. A missed quest, or a week without an activity, costs a little, but never a level.', { date: since })
    : t("XP counts from {date}: activities you record from then on, the new streets and bests in them, quests and trophies. Older activities you add don't earn any.", { date: since });
}

function renderQuests(streak, progress, bossProgress) {
  questsBox.hidden = false;
  renderBoss(bossProgress);
  // The streak, as a card like the quests: this week's new street towards keeping it going.
  const s = document.getElementById('streak');
  const weeks = n => tn('{n} week', '{n} weeks', n);
  const held = questState.shields.held;
  const min = Quests.STREAK_MIN;
  s.classList.toggle('done', streak.counted);
  s.querySelector('strong').textContent = streak.current ? t('Streak: {weeks}', { weeks: weeks(streak.current) }) : t('Start a streak');
  s.querySelector('.qc-task').textContent = streak.counted
    ? t('This week counts: {distance} of new street', { distance: Quests.kmText(streak.thisWeek) })
    : streak.current ? t('Cover {distance} of new street this week to keep it going', { distance: Quests.kmText(min) })
      : t('Cover {distance} of new street this week', { distance: Quests.kmText(min) });
  s.querySelector('.bar span').style.width = `${Math.min(100, streak.thisWeek / min * 100).toFixed(1)}%`;
  s.querySelector('small').textContent = [
    streak.best ? t('Best {weeks}', { weeks: weeks(streak.best) }) : t('New streets every week makes a streak'),
    held ? `🛡️×${held} ` + (streak.current && !streak.counted ? tn('shield if this week misses', 'shields if this week misses', held) : tn('shield', 'shields', held))
      : t('Finish every quest for a 🛡️ shield'),
  ].join(' · ');
  s.title = t('Streak shields: {n} of {max}. Finish every quest in a week to earn one; a week without new streets uses one up and your streak carries on.', { n: held, max: Quests.SHIELD_MAX });
  const done = progress.filter(p => p.done).length;
  document.getElementById('quests-summary').textContent = t('{n} of {total} this week', { n: done, total: progress.length }) + (streak.current ? ` · 🔥 ${streak.current}` : '')
    + (held ? ` · 🛡️${held}` : '');
  // Each a card like the boss and the expedition: what it is, how far along, and what it's worth.
  const packSet = Cards.questSet(new Set(cards.map(c => c.code)));
  const reward = ' · 🃏 ' + (packSet ? t('a {name} card', { name: packSet.name }) : t('a card')) + ` + ${Xp.POINTS.quest} XP`;
  const QUEST_ICONS = { area: '🏘️', street: '🛣️', any: '🧭' };
  document.getElementById('quest-list').replaceChildren(...questState.quests.map((q, i) => {
    const p = progress[i];
    const li = document.createElement('li');
    li.className = 'quest-card' + (p.done ? ' done' : '');
    li.innerHTML = '<span class="qc-icon"></span><div class="qc-body">'
      + '<div class="quest-title"><strong></strong><button class="link-button" type="button"></button></div>'
      + '<div class="bar"><span></span></div><small></small></div>';
    li.querySelector('.qc-icon').textContent = QUEST_ICONS[q.kind] || '🧭';
    li.querySelector('strong').textContent = (p.done ? '✓ ' : '') + Quests.title(q);
    li.querySelector('.bar span').style.width = `${Math.min(100, p.have / Math.max(1, p.of) * 100).toFixed(1)}%`;
    li.querySelector('small').textContent = p.done ? t('Done this week')
      : (q.kind === 'street' ? t('{distance} to go', { distance: Quests.kmText(p.of - p.have) })
        : t('{have} of {target}', { have: Quests.kmText(p.have), target: Quests.kmText(p.of) })) + reward;
    const plan = li.querySelector('button');
    plan.textContent = t('Plan it');
    plan.hidden = p.done;
    plan.onclick = () => planQuest(q);
    return li;
  }));
  document.getElementById('quests-note').textContent = t('New quests every Monday, and finish them all for a streak shield. {n} done in all.', { n: questState.completed })
    + (areas.length ? '' : ' ' + t('Add a street area in Road Fill for more kinds of quest.'));
  renderQuestLimits();
}

// --- Where quests go ---
// The quest limits (see Quests.limited), saved with the quests so every
// device keeps to them. Changing them makes the quests not done yet again.
const questRange = document.getElementById('quest-range');
const questHoods = document.getElementById('quest-hoods');
const questYearly = document.getElementById('quest-yearly');

function renderQuestLimits() {
  const l = questState.limits || { mode: 'any' };
  const on = Quests.limited(l);
  // Distances from home, in the chosen units, and the saved one if it's another.
  const ranges = (Units.miles ? [0.5, 1, 2, 3, 5, 8] : [1, 2, 3, 5, 8, 12]).map(n => Math.round(Units.fromUnit(n)));
  if (l.mode === 'range' && l.range && !ranges.includes(l.range)) ranges.push(l.range);
  ranges.sort((a, b) => a - b);
  questRange.replaceChildren(new Option(t('anywhere'), 'any'),
    ...ranges.map(m => new Option(t('{distance} of home', { distance: Quests.kmText(m) }), `range:${m}`)),
    ...(areas.length ? [new Option(t('neighbourhoods I tick'), 'hoods')] : []));
  questRange.value = l.mode === 'range' ? `range:${l.range}` : l.mode === 'hoods' && areas.length ? 'hoods' : 'any';
  // Each area's neighbourhoods, or the area itself when it has none.
  const choices = menuAreas.flatMap(([a]) => (a.data.hoods.length
    ? a.data.hoods.map((h, i) => [Quests.hoodKey(a.id, i), `${h.name} (${a.name})`])
    : [[Quests.hoodKey(a.id, -1), a.name]]));
  const ticked = l.mode === 'hoods' ? l.hoods || [] : [];
  questHoods.hidden = l.mode !== 'hoods';
  questHoods.querySelector('summary').textContent = ticked.length
    ? tn('{n} neighbourhood ticked', '{n} neighbourhoods ticked', ticked.length) : t('Tick the neighbourhoods to quest in');
  fillTicks(questHoods.querySelector('.tick-list'), choices, ticked);
  questYearly.checked = Boolean(l.yearly);
  questYearly.disabled = !on;
  document.getElementById('quest-limits-summary').textContent = !on ? t('anywhere')
    : l.mode === 'range' ? t('within {distance} of home', { distance: Quests.kmText(l.range) })
    : tn('{n} neighbourhood', '{n} neighbourhoods', ticked.length);
  // How full close to home is getting, and what's left to quest in.
  const notes = [];
  if (!on) notes.push(t('Neighbourhood and street quests can be anywhere you have a street area.'));
  else {
    if (questLocalShare !== null) notes.push(t('Inside them is {percent}% covered.', { percent: Math.round(questLocalShare * 100) }));
    const local = questState.quests.some(q => q.kind === 'area' || q.kind === 'street');
    if (!local) notes.push(t("This week there's no neighbourhood or street left inside them to quest in: widen them, or tick the yearly quest."));
    else if (!l.yearly && questLocalShare >= 0.75) notes.push(t("It's filling up: a yearly quest further afield fills in the gaps beyond."));
    if (l.mode === 'range' && !home) notes.push(t('With no home set (under Account), home is where the map was when you picked this.'));
  }
  document.getElementById('quest-limits-note').textContent = notes.join(' ');
}

// Changes the limits, makes the quests again to keep to them, and saves.
function setQuestLimits(changes) {
  if (!questState) return;
  const l = { mode: 'any', range: 0, hoods: [], centre: null, yearly: false, ...questState.limits, ...changes };
  if (changes.mode === 'range' && !home) {
    const c = map.getCenter();
    l.centre = [Math.round(c.lat * 1e5) / 1e5, Math.round(c.lng * 1e5) / 1e5];
  }
  questState.limits = l;
  questLimitsChanged = true;
  renderQuestLimits();
  updateQuests().catch(err => console.error('Quests:', err));
}

questRange.onchange = () => {
  const [mode, range] = questRange.value.split(':');
  setQuestLimits(mode === 'range' ? { mode, range: Number(range) } : { mode });
  if (mode === 'hoods') questHoods.open = true;
};
questHoods.addEventListener('change', () => {
  setQuestLimits({ hoods: tickedIn(questHoods.querySelector('.tick-list')).split(',').filter(Boolean) });
});
questYearly.onchange = () => setQuestLimits({ yearly: questYearly.checked });

// This year's quest further afield, above the week's: while there is one.
function renderYearly(p) {
  const box = document.getElementById('yearly');
  const y = questState.yearly;
  box.hidden = !y || !p;
  if (box.hidden) return;
  const done = questState.yearlyDone;
  const daysLeft = Math.max(0, Math.ceil((new Date(y.year + 1, 0, 1) - Date.now()) / 86400000));
  box.classList.toggle('done', done);
  box.querySelector('strong').textContent = (done ? '✓ ' : '') + t('Further afield: {where}', { where: y.where });
  box.querySelector('.qc-task').textContent = Quests.yearlyTitle(y);
  box.querySelector('.bar span').style.width = `${Math.min(100, p.have / Math.max(1, p.of) * 100).toFixed(1)}%`;
  box.querySelector('small').textContent = done ? t('Done! A new one in January.')
    : t('{have} of {target}', { have: Quests.kmText(p.have), target: Quests.kmText(p.of) }) + ' · ' + tn('{n} day left', '{n} days left', daysLeft)
      + ' · 🃏 ' + t('a card') + ` + ${Xp.POINTS.boss} XP`;
  const plan = box.querySelector('button');
  plan.hidden = done;
  plan.onclick = () => planQuest(y);
}

// The expedition on the go, under the boss: or when the next arrives, after one was given up.
let expeditionTimer = null;
function renderExpedition(p) {
  const box = document.getElementById('expedition');
  const exp = questState.expedition;
  const waiting = !exp && (questState.expeditionAt || 0) > Date.now();
  box.hidden = !exp && !waiting;
  clearTimeout(expeditionTimer);
  if (waiting) {
    // The next one turns up on the next check after it's due.
    const wait = questState.expeditionAt - Date.now();
    if (wait < 86400000 + 60000) expeditionTimer = setTimeout(scheduleQuests, wait + 1000);
    const hours = Math.max(1, Math.round(wait / 3600000));
    box.querySelector('.qc-icon').textContent = '🧳';
    box.querySelector('strong').textContent = t('Next expedition');
    box.querySelector('.qc-task').textContent = tn('Arrives in about {n} hour.', 'Arrives in about {n} hours.', hours);
    box.querySelector('.bar').hidden = true;
    box.querySelector('small').textContent = '';
    box.querySelector('button').hidden = true;
    return;
  }
  if (box.hidden) return;
  const theme = Cards.expeditionTheme(exp.theme);
  const amount = n => (p.km ? Quests.kmText(n) : exp.theme === 'peaks' ? `${Math.round(n)} m` : String(Math.round(n)));
  box.style.setProperty('--accent', theme.color);
  box.querySelector('.qc-icon').textContent = theme.icon;
  box.querySelector('strong').textContent = t('{theme} expedition', { theme: theme.name });
  box.querySelector('.qc-task').textContent = Quests.expeditionTask(exp);
  box.querySelector('.bar').hidden = false;
  box.querySelector('.bar span').style.width = `${Math.min(100, p.have / Math.max(1, p.of) * 100).toFixed(1)}%`;
  box.querySelector('small').textContent = t('{have} of {target}', { have: amount(p.have), target: amount(p.of) }) + ' · ' + t('no deadline')
    + ' · 🃏 ' + t('a {name} card', { name: theme.name }) + ` + ${Xp.POINTS.quest} XP`;
  const giveUp = box.querySelector('button');
  giveUp.hidden = false;
  giveUp.onclick = async () => {
    if (!confirm(t('Give up the {theme} expedition? Nothing is lost, and a new one arrives in a day.', { theme: theme.name }))) return;
    questState.expeditionLast = exp.theme;
    questState.expedition = null;
    questState.expeditionAt = Date.now() + 86400000;
    await Store.saveQuests(questState).catch(err => alert(err.message));
    renderExpedition(null);
  };
}

// This month's boss, above the week's quests.
function renderBoss(p) {
  const box = document.getElementById('boss');
  const boss = questState.boss;
  box.hidden = !boss || !p;
  if (box.hidden) return;
  const legend = Cards.legend(Number(boss.month.slice(5)) - 1);
  const [y, m] = boss.month.split('-').map(Number);
  const daysLeft = Math.max(0, Math.ceil((new Date(y, m, 1) - Date.now()) / 86400000));
  box.classList.toggle('done', questState.bossDone);
  box.querySelector('.qc-icon').textContent = legend.icon;
  box.querySelector('strong').textContent = (questState.bossDone ? '✓ ' : '') + legend.name;
  box.querySelector('.qc-task').textContent = Quests.bossTitle(boss).replace(/^.*?: /, '');
  box.querySelector('.bar span').style.width = `${Math.min(100, p.have / Math.max(1, p.of) * 100).toFixed(1)}%`;
  box.querySelector('small').textContent = questState.bossDone
    ? t('Beaten! Its legend card is in Cards. A new boss on the 1st.')
    : (boss.kind === 'long' ? t('Longest this month: {distance}', { distance: p.have ? Quests.kmText(p.have) : t('none yet') })
      : t('{have} of {target}', { have: Quests.kmText(p.have), target: Quests.kmText(p.of) }))
      + ' · ' + tn('{n} day left', '{n} days left', daysLeft) + ' · 🃏 ' + t('legend card') + ` + ${Xp.POINTS.boss} XP`;
  const plan = box.querySelector('button');
  plan.hidden = questState.bossDone;
  plan.onclick = () => {
    if (boss.kind === 'long') {
      setMode('plan');
      exploreKm.value = Math.round(Units.toUnit(boss.target) * 2) / 2;
      planStatus.textContent = t('Make a loop is set to {length}. Make a loop to plan one long enough to beat {name}.', { length: `${exploreKm.value} ${Units.unit}`, name: legend.name });
    } else {
      planQuest(boss);
    }
  };
}

// "Plan it": Plan mode, set up for the quest.
let questHighlight = null;
function planQuest(q) {
  setMode('plan');
  exploreUnrun.checked = true;
  exploreUnrun.dispatchEvent(new Event('change'));
  if (q.kind === 'area') {
    setWithin(q.hood >= 0 ? `h:${q.areaId}:${q.hood}` : `a:${q.areaId}`);
    if (q.place) map.setView(q.place, 15);
    planStatus.textContent = t('Make a loop is set to stay in {name}. Pick a length and Make a loop.', { name: withinName(withinValue) });
  } else if (q.kind === 'street') {
    const area = areas.find(a => a.id === q.areaId);
    const lines = area ? area.data.streets.filter(s => s.name === q.name && s.cat === q.cat && s.hood === q.hood).flatMap(s => s.runs) : [];
    if (lines.length) {
      if (questHighlight) questHighlight.remove();
      questHighlight = L.polyline(lines, { color: '#ff6d00', weight: 8, opacity: 0.7, interactive: false }).addTo(map);
      setTimeout(() => { if (questHighlight) { questHighlight.remove(); questHighlight = null; } }, 8000);
      map.fitBounds(questHighlight.getBounds(), { padding: [60, 60], maxZoom: 17 });
    }
    planStatus.textContent = t("{name} is in orange. Click the map to plan a route along it, or tick Finish streets I've started and Make a loop from nearby.", { name: q.name });
  } else {
    planStatus.textContent = t("Make a loop is set to go through streets you haven't covered. Pick a length and Make a loop.");
  }
}
