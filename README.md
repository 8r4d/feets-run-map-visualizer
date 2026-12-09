# feets

A small personal web app for viewing GPX tracks on an OpenStreetMap map.
Tracks are stored in MySQL through a single PHP file, `api.php`. Each person
logs in with their own account and sees only their own tracks. New accounts are
created by invitation.

## Deploy to your web host

1. Upload `feets-config.php` **one folder above** your website's public folder,
   if your host lets you. If it doesn't, put it inside the public folder next to
   `api.php`. That's still safe: the web server runs `.php` files instead of
   sending their contents.
2. Upload everything in `public/` into your website folder, or into a subfolder
   such as `feets/`. Every URL is relative, so a subfolder works fine.
3. Open the site. On the very first visit it asks for the `app_password` from
   `feets-config.php`. Enter it, then choose your own username and password.
   That account becomes the admin, and any tracks already in the database are
   assigned to it.

The database tables are created automatically on the first request.

### The site's name and primary sport

Two settings at the top of `feets-config.php` belong to whoever runs the site.
They live only in that file, so they can't be changed from the app:

- `'name'`: the name at the top of the sidebar. It defaults to `feets dashboard`.
- `'sport'`: the primary sport, `run`, `walk` or `cycle`. It defaults to `run`.
  It decides which activities count for trophies, quests, cards, streaks, XP,
  the fog and the stats, and what distances they aim for. On a cycling site
  rides count, runs don't, and targets are about three times longer. Other
  activities still show on the map. Choose it when you set the site up.
  Trophies and cards already earned are kept if you change it later, but from
  then on different activities count. Any other value stops the site with an
  error, so a typo can't quietly count the wrong activities.

## Inviting people

Open **Account & admin** and click **Invite member** (only the admin sees it) to get a link. Each link works once,
within 7 days. The person opens it, chooses a username and password, and gets
their own empty track list.

**Invite viewer**, in the same box, makes a view-only link instead, for showing feets to someone:
- **What they see:** your tracks, heatmap and street areas.
- **What they can do:** pan, zoom, switch modes and use the filters. Showing or
  hiding tracks only affects their own browser.
- **What they can't do:** upload, import from Strava, download, edit, delete,
  add areas or change any setting, including their own password. The server
  refuses those requests, not just the page.

## Sharing without an account

**Share view link**, under **Account**, makes a link that shows your saved
routes to anyone who has it, with no login: for a running club, say.
- **What they see:** a plain map and the list of your saved routes, with the
  newest one open. They can switch between routes and download each as GPX.
  Your shared starting points and landmarks are on the map too, each with its card.
  Nothing else: no tracks, heatmap, street areas, trophies or route editing.
  The server sends a view link nothing but the routes, starting points and landmarks.
- **One route:** in **Planning**, click **Link** next to a saved route to get a
  link that opens straight to that route, with a 7-day view link of its own.
  The admin can instead leave the days blank to reuse their newest view link
  that never expires.
- **How long:** a link works for 7 days. Only the admin can choose a different
  number of days, or keep a link working until it's turned off.
- **Turning it off:** each link is listed under **Account** with **Turn off**.
  Anyone using it then sees the login screen.
- The link holds the access, so anyone it's forwarded to can use it too.
- To show someone your whole map instead, use **Invite viewer**.

When you change any JS or CSS file, raise the `?v=` number on its link in
`index.html`. Otherwise the host may keep serving the old file.

## Street coverage

**Road Fill** shows how much of an area's roads, paths and trails your
tracks cover, for "run every street" projects. On a screen at least 1300 px
wide its panel sits in a bar under the map, as Planning's does.

1. Switch to **Road Fill** and zoom the map to the neighbourhood.
2. Click **Add area** and pick one. Areas come from OpenStreetMap's boundaries.
   In Edmonton, for example, Riverbend is a district and Brander Gardens is a
   neighbourhood inside it. feets fetches the area's streets, which takes from
   a few seconds to a minute.
3. Streets turn green when done, orange when started and red when not run
   yet. Trails are dashed.
4. The panel shows:
   - progress for roads, paths and trails, overall and per neighbourhood,
   - a list of unfinished streets, nearest to the middle of the map first.
     Click one to see it.

Things to know:
- **Which tracks count:** only the tracks on the map. Use the filters, for
  example type = Run, to count only some of them.
- **What counts as a street:**
  - Public roads, footpaths, multi-use paths and trails count.
  - Motorways, alleys, driveways, parking aisles, crossings and private ways
    don't.
  - Neither do sidewalks mapped as separate lines: running the road covers them.
- **When a street counts as run:** a point on a street is visited when a track
  passed within 20 m, going the same way. Crossing a street doesn't count. A
  street is done when 90% of its points are visited.
- **Nearest street wins:** where a path runs right beside a road, only the
  nearest one gets credit.
- **Unrunnable streets:** click a street on the map and choose **Mark
  unrunnable**, or click **Skip** in the to-do list. Use this for a busy road
  with no sidewalk, for example.
  - A named street is marked throughout the area; an unnamed path or trail
    only where you clicked.
  - Marked streets turn grey and dotted, and don't count in the totals or the
    to-do list.
  - They can't take credit from a path running beside them either.
  - Undo it with **Count again** in the "Unrunnable streets" list.
- **Still to run:** the list of unfinished streets starts with the nearest to
  the middle of the map. Tap ⌖ on the map to show where you are, and while that
  dot is in view the list starts from you instead, with how far away each is.
  - Marks are kept when you refresh the area.
  - Motorways and trunk roads (like the Anthony Henday) never count anyway.
- **New streets:** OpenStreetMap changes over time. **Refresh from
  OpenStreetMap** fetches the area again.
- **Where the data comes from:** the browser fetches the data itself, from
  Nominatim (the boundary) and Overpass (the streets). Shared hosting may not
  let PHP wait long enough for Overpass when it's busy, so the server only
  stores the result.

## Passwords

feets doesn't send email, so password resets go through the admin:
- **Change password:** anyone logged in opens **Account**, clicks **Change password**, then enters their
  current password and a new one.
- **Reset someone's password:** the admin clicks **Reset a password** and enters a
  username. That creates a link which works once, within 48 hours. Send it
  to the person, and they choose a new password from it.
- **Admin locked out:** on the login screen, click **Forgot password?** and
  enter the `app_password` from `feets-config.php`, a username and a new
  password. That works for any account.

Every change or reset logs that account out on its other devices.

**Password guessing:** within 15 minutes, a username gets 5 tries and an IP
address 20. Past that, even the right password is refused until 15 minutes
have passed. **Forgot password?** is only limited per IP, so someone guessing
your username can't stop you recovering it, and using it clears that
username's lock. The limits are at the top of `api.php`.

## Strava import (optional)

Each user can connect their own Strava account and import their activities.
Garmin devices can sync to Strava automatically, so this also brings in Garmin
activities.

1. Go to https://www.strava.com/settings/api and create an API application.
   Strava requires the app owner to have a paid subscription.
2. Set **Authorization Callback Domain** to your site's domain, for example
   `feets.example.com`, with no `https://` and no path.
3. Copy the **Client ID** and **Client Secret** into the `strava` section of
   `feets-config.php`, then upload that file again.
4. In feets, click **Connect with Strava** and approve access. The import
   starts by itself.
5. Optional, admin only: under the Strava buttons, click **Turn on** next to
   "Automatic import is off". From then on, Strava tells feets about new,
   edited and deleted activities as they happen, for every connected user.

How it keeps up to date:
- **Page load:** each time someone opens feets, it continues any unfinished
  import and fetches activities added since their last visit. It also checks
  your newest 200 activities for names or types you've changed on Strava.
- **Renaming:** rename runs on Strava, and feets picks the new names up the
  next time you open it. **Refresh names**, next to Import, checks every
  imported activity (one Strava request per 200), for renames older than your
  newest 200. This only covers runs imported from Strava, not uploaded GPX files.
- **Rate limit:** if the import hits Strava's limit, the page waits for the
  next 15-minute window and carries on by itself while the tab is open.
- **Automatic import:** this uses Strava's webhook, which calls
  `strava-webhook.php`. Turning it on fails with "callback URL does not return
  200" if a firewall such as Cloudflare blocks Strava's servers from reaching
  that address. Either let `/strava-webhook.php` through, or leave it off: page
  loads import new activities and pick up renames anyway, just not while
  feets is closed. Strava doesn't sign these calls, so feets checks each
  one with Strava before importing, renaming or deleting anything.
- **If the host can't keep working after replying:** some hosts stop PHP as soon
  as it has replied to Strava. In that case events are stored and handled the
  next time the athlete opens feets.

How the import works:
- **What's imported:** every activity that has GPS. Treadmill runs and manual
  entries are skipped. Each activity is saved with a GPX file built from
  Strava's GPS data, so ↓ download works.
- **Where it resumes:** feets remembers the newest activity it has looked at.
  Each import continues from there, so a track you delete isn't imported again.
- **Rate limit:** Strava allows about 200 requests every 15 minutes, and each
  activity takes one. If a large first import hits the limit, feets stops and
  asks you to click Import again later.
- **Number of people:** Strava's default "single player" mode allows only your
  own account. To let invited users connect theirs too, use Strava's
  self-service upgrade, which allows up to 10 athletes.
- **Disconnecting** cancels feets' access on Strava and keeps the tracks
  already imported. Strava's login tokens are stored in the
  `strava_accounts` table.

## Run locally

```sh
cd ~/Code/feets/public
php -S localhost:8000
```

Open http://localhost:8000. The database has to accept connections from your
computer for this to work. Many shared hosts only allow connections from their
own web servers.

## Tests

```sh
tests/run.sh               # everything
tests/run.sh unit xp       # just the ones that need no server
tests/run.sh api browser   # those files
```

`run.sh` starts a throwaway MariaDB and PHP's built-in server in a temp folder,
runs the tests against a copy of `public/`, and removes it all afterwards. It
never reads `feets-config.php` or touches a real database. It needs `php` (with
`pdo_mysql`), `mariadb` and Node 22 or later (`brew install php mariadb node`);
the browser tests also need Google Chrome or Chromium, and are skipped without
it. There's nothing to `npm install`.

- `tests/unit.test.mjs`: units (km and miles), reading FIT files, and that every
  phrase the page's script shows has a French, Japanese and Chinese translation, in Node.
- `tests/xp.test.mjs`: what earns XP, and levels, in Node.
- `tests/api.test.mjs`: accounts, the password-guessing limits, who can see and
  change what, view links, adding tracks, and the XP ledger.
- `tests/strava.test.mjs`: Strava import against a stand-in for Strava that
  the file runs itself: connecting, importing, the rate limit, token refresh,
  renames, the webhook and disconnecting, with ids past 2^53 and 2^63. `run.sh`
  points the test site at it with `api_base` in its config.
- `tests/browser.test.mjs`: the real page in headless Chrome: logging in,
  adding GPX, FIT and TCX files, XP, miles, dark mode, and opening offline.
  `FEETS_SCREENSHOTS=some/folder tests/run.sh browser` saves pictures of the
  page along the way.
- `tests/fixtures/`: the FIT files were written with Garmin's FIT SDK
  (`@garmin/fitsdk`), so the reader is checked against their encoder, not its
  own; `walk.tcx` is written by hand in Garmin Connect's format.

## Use

- Drag `.gpx`, `.fit` (Garmin, Coros, Wahoo, Suunto…) or `.tcx` files anywhere onto the
  page, or click the drop zone to pick them. Gzipped ones (`.fit.gz`, as in a Strava
  "download your data" archive) work too. FIT and TCX are turned into GPX in the browser
  (`convert.js`), and the GPX is what's kept and downloaded.
- In the track list:
  - tick or untick a track to show or hide it
  - click its name to zoom to it
  - click ↓ to download the original GPX file
  - click × to delete it
- Use the layer control in the top right to switch between the OpenStreetMap, OpenTopoMap and dark
  base maps. Each mode remembers its own (the heatmap starts on the dark one), in this browser.
- **Filters:** search by name, pick a year or an activity type, or combine them.
  - Filters decide what appears in the list and on the map, in both Tracks and Heatmap mode.
  - **Show all** and **Hide all** apply to whatever currently matches.
  - The list shows the newest 100 matches. Click **Show more** for the next 100.

**Notes:** dated entries on activities, saved routes, streets (a named street
as a whole, an unnamed path by its OSM way), neighbourhoods, and map notes
(pins of their own). Open them from the activity or street popup, a route's
actions, or 📝 on a neighbourhood's row; the **Notebook** panel lists, searches
and jumps to them all, and **+ Add a map note** drops a pin. Each note is
private unless ticked **Shared**: view-only accounts then see it, and view
links do on shared routes and map notes (the server filters, in `notes()`).
They're kept in the `notes` table, keyed by `target` (`track:ID`, `route:ID`,
`street:<cat>|<name>`, `way:<id>`, `hood:<name>`, `pin:<key>`).

Routes are stored simplified, to about 3 metres, so that thousands of tracks
load quickly. The original GPX is kept for the ↓ download.

## Files

| File                 | Purpose                                                  |
|----------------------|----------------------------------------------------------|
| `feets-config.php`   | The site's name and primary sport, database credentials, the setup/recovery password, and Strava app keys. Ignored by git. |
| `feets-config.example.php` | The same file with placeholders, kept in git. Copy it to `feets-config.php` to set up a new install. |
| `public/api.php`     | Accounts, logins, invites, tracks and Strava import, all in MySQL. It's the only backend code. |
| `public/index.html`  | Page layout. Loads Leaflet from a CDN.                   |
| `public/app.js`      | The page's script, starting with the map, its modes, filters and the calendar. It continues in the `app-*.js` files below, loaded in order. |
| `public/app-tracks.js` | The welcome card, removing stray points, and adding files. |
| `public/app-streets.js` | Streets mode: street coverage. |
| `public/app-trophies.js` | Trophies, cards and distance goals. |
| `public/app-plan.js` | Plan mode: route planning, tracing a route, starting points and landmarks. |
| `public/app-notes.js` | Notes and the Notebook. |
| `public/app-account.js` | Accounts, login, Strava, admin, virtual races and Help. |
| `public/app-tools.js` | Street maps for places you run, GPS art, ghost races and segments. |
| `public/app-quests.js` | Streaks, weekly quests and XP. |
| `public/app-review.js` | The year in review, and its picture. |
| `public/app-start.js` | Startup, run last. |
| `public/gpx.js`      | Parses GPX tracks, routes and waypoints in the browser, and works out distance. |
| `public/convert.js`  | Turns FIT and TCX files (and gzipped ones) into GPX before they're uploaded. |
| `public/units.js`    | Kilometres or miles: how distances, paces and heights are shown and typed. |
| `public/sw.js`, `public/manifest.json` | Let browsers install feets as an app, and open it offline. See the notes below. |
| `public/icon.svg`, `public/icon-*.png`, `public/apple-touch-icon.png` | The app icon. The PNGs are made from the SVG by `tools/make-icons.sh`. |
| `tests/`             | The tests: see [Tests](#tests). Not uploaded.            |
| `public/store.js`    | Calls `api.php`.                                         |
| `public/osm.js`      | Fetches an area's boundary and streets from OpenStreetMap and prepares them. |
| `public/coverage.js` | Works out which streets the tracks cover.                |
| `public/planner.js`  | Routes planned routes along the areas' streets.          |
| `public/sport.js`    | The primary sport's profile: which activities count and the distances trophies, quests and cards aim for. |
| `public/stats.js`    | The Stats box's sums, and progress towards goals.        |
| `public/achievements.js` | Which trophies are earned.                           |
| `public/xp.js`       | Experience points and levels: what's earned XP.          |
| `public/elevation.js`| Elevation charts, and planned routes' elevation from Open-Meteo. |
| `public/strava-webhook.php` | Address Strava's webhook calls. Passes them on to `api.php`. |
| `public/style.css`   | Styles.                                                  |

## Notes

- **Logins.**
  - Passwords are stored as hashes made with PHP's `password_hash`.
  - A login lasts 30 days. It's kept in the `sessions` table, and the browser holds
    it in an HttpOnly cookie the page's JavaScript can't read.
  - Password guessing is limited: see [Passwords](#passwords).
- **Use HTTPS.** Open the site over `https://` so passwords are encrypted on their
  way to the server.
- **Large files.** Uploads larger than PHP's `post_max_size` (often 8 MB on shared
  hosting) or MySQL's `max_allowed_packet` will fail.
- **Installing as an app.** `sw.js` keeps a copy of the page, its scripts and
  Leaflet, so feets opens without a connection; nothing from `api.php` is kept.
  The page always comes from the server first, so a new upload shows at once,
  and scripts are kept by their `?v=N`, so bumping it still brings in the new
  one. Upload `sw.js` and `manifest.json` before `index.html`, so Cloudflare
  doesn't cache an error for them. Editing `sw.js` itself (say, its `CACHE`
  name) makes browsers install the new one on their next visit.
- **App icon.** `icon.svg` is the source. After changing it, run
  `tools/make-icons.sh` to remake the PNGs (it uses Google Chrome).

## Planning routes

**Planning** draws routes along the streets of your areas, with no outside
routing service.

On a screen at least 1300 px wide, Planning's controls move to a bar under
the map: the route, its elevation, the buttons and your saved routes side by
side. Narrower windows and phones keep them in the sidebar.

1. Switch to **Planning**. The active area's streets are coloured as in Road
   Fill, so you can aim for the red ones. Untick **Show street coverage** for
   a plain map; routes still follow the streets.
2. Click the map to add points. Each one is routed along the streets from the
   last. Drag a point to move it, click it to remove it. **Back to start**
   closes the loop, and **Reverse** turns the route round. Arrows along the line show which way it goes, every
   200 m (further apart when zoomed out).
3. The panel shows the distance, the climb, and how much of it is on streets
   you haven't run yet (counting the tracks on the map, as in Road Fill),
   with an elevation chart below.
4. **Save** keeps the route under a name (a route you opened is saved over);
   **Download GPX** gives a file for a watch, or to import into Strava as a
   route. Saved routes can be renamed from the list, and sorted newest first,
   by name, or by distance.

**Starting points** are the places you park or set off from. Under
**Starting points** in the Plan panel, **+ Add a starting point**, then click
the map; note its parking (including commercial lots), washrooms (including retail ones), lighting, drinking water, a 1-5 star
rating and notes. Each shows as a flag pin in Planning that opens a card: what
you noted, the saved routes starting within 300 m, **Directions** (Google
Maps), and **Start a route here**, which puts a route's first point on the
nearest street (so **Make a loop** starts there too). View links and viewers
see them, unless ticked **Private**.

**Landmarks** (bridges, lookouts, monuments, public art, waterfalls, notable
trees, beaches) work the same way, from **+ Add a landmark**: a name, what it
is, a rating and notes. Their cards list the saved routes passing within 50 m,
and **Add to route** routes on from the last point to it (or starts a route
there). They're kept in the same table as starting points (`starts.kind`).

**Fill with unrun streets** makes the route for you: set a length and press it
for a loop over as many streets you haven't run as fit.
- **Where it starts:** the route's first point if you've placed one, else
  where you are if the ⌖ dot is in view, else the middle of the map.
- **How:** from where it is, it heads for the stretch of unrun street that
  gives the most new street per metre of running (long streets are taken up
  to 400 m at a time), as long as it can still get home in time; then the
  next, until nothing more fits. Getting between them, it prefers streets you
  haven't run and avoids ones it already used. It tries a few ways and keeps
  the one with the most new street.
- **"Unrun"** means not covered by the tracks on the map, as in Road Fill,
  and leaves out streets marked unrunnable.
- The loop is never longer than the length you set, and is often a little
  shorter. The result is an ordinary route: drag or remove points, then save
  or download it.

Things to know:
- Routes only follow streets in areas you've added, and skip streets marked
  unrunnable. Click within 150 m of a street.
- Crossings and sidewalks aren't in the street data, so a street's loose end is
  joined to any other street within 15 m. If two points still can't be
  joined, that part is drawn as a dashed straight line.
- View-only accounts can open saved routes and plan their own, but can't save.
- **Elevation** comes from [Open-Meteo](https://open-meteo.com/en/docs/elevation-api)'s
  free elevation API, a ~90 m terrain model: the browser sends it points along
  the route, so it learns where the route goes. A saved route keeps its
  elevation, so opening one doesn't ask again. The climb shows in the panel
  for the open route, not in the saved routes list. Fine for hills, too coarse to
  see a bridge or an underpass.
- **Open-Meteo's free tier has a daily limit** per internet address, and every
  point looked up counts. So feets snaps points to a ~55 m grid and remembers
  each height in your browser: editing a route, or planning near one you've
  planned before, mostly needs no new lookups. If some heights still can't be
  had (limit reached, offline), they're estimated from the heights either side
  and the climb shows as "≈ … (estimated)". It only says "climb unavailable",
  with the reason, when it has no heights for the route at all.

## Stats

The **Stats** box sums up the tracks matching the filters, so pick a year in
the filters for a time frame (and a type, e.g. Run, to leave out rides):
distance, number of activities and active days, average per activity and per
week, the longest activity, the longest and current streak of days in a row,
the best week (Monday to Sunday) and month, and distance by type.

At the top, a calendar shades each day by distance: the filters' year, or else
the last 12 months. Hover or tap a day to see what you did; click one to zoom
the map to it.

From each track's GPX it also adds moving time, average pace on foot, total
climb, and the fastest 1K, 5K, 10K, half and marathon on foot. Hiding tracks
with their checkboxes doesn't change the stats.

## Pace, time and elevation

`api.php` works these out from each track's GPX when it's added, Strava
imports included. Click a track on the map, or its name in the list, for its
moving and elapsed time, pace (speed for rides), climb, best efforts and an
elevation chart.

- **Older tracks** get them in the background the first time you open feets
  after updating; the track list counts down while it works. View-only accounts
  see them once the owner has opened feets.
- **Moving time** leaves out stops: the time between points where you moved
  slower than 0.5 m/s. GPS wobble under 5 m doesn't count as moving.
- **Best efforts** are the fastest stretch of each distance within a run, by
  the clock, like Strava's.
- **Climb** adds up rises of 3 m or more, after smoothing, so GPS noise doesn't
  add up. Expect it to differ a little from Strava's or your watch's.
- A GPX with no times or elevations (one drawn by hand, say) has none of these.

## Goals

The **Goals** box tracks a distance to cover each week (Monday to Sunday) and/or
each month. Click **Set goals** to choose them; they're saved with your account.

- **Which tracks count:** runs, trail runs, walks, hikes and tracks with no
  type, as for trophies. The filters don't change it.
- It shows how far you are this week or month, what's left, and the days
  remaining, plus a bar for each of the last 8, green where you met the goal.
- Reaching a goal while feets is open pops up a note.

## Trophies

The **Trophies** box (in **Questing** mode) collects milestones as you go: an area at 25, 50 and 75%,
an area or neighbourhood complete, kilometres of unique streets covered,
neighbourhoods finished, total distance, and your first 10K, half marathon and
marathon.

- **Which tracks count:** every run, trail run, walk and hike, plus tracks with
  no type. The filters and checkboxes don't matter here, so hiding tracks
  can't lose or earn a trophy.
- **When they're checked:** when feets opens, and after you add tracks or
  areas or mark streets unrunnable. Tracks Strava imports on its own are
  checked the next time someone opens feets.
- **They're kept:** once earned, a trophy stays, even if a refreshed area adds
  new streets and your coverage drops.
- **Yearly trophies:** from 2026 on, each calendar year has its own set,
  counting only that year's tracks: distance, km of unique streets,
  neighbourhoods finished, and longest run. A neighbourhood counts for a year
  when every street is run again within it. Earlier years don't get these. The box lists
  this year's trophies first, then all-time ones; past years' are kept but
  not shown.
- View-only accounts see the owner's trophies.

## Levels and XP

The **Level** box, in **Questing** mode, shows experience points: a
motivational extra, private to each account (view-only accounts and view
links don't get it). It only counts from here on, so importing years of old
activities doesn't level anyone up:

- **The start:** each account's XP starts the first time it opens feets after
  1.11.0, counted from a day before then, so that day's run still counts
  (`users.xp_since`).
- **Which activities count:** recorded since then, added within 7 days of
  being recorded, and with times (so a planned route saved as GPX doesn't).
  The same activity twice (Strava and a file) counts once.
- **What earns XP:** each activity (10, plus 10 × √km; rides count a third of
  their distance), new streets (10 a km), a new best over 1K, 5K, 10K, half or
  marathon (40; beating every earlier activity, old ones too), a segment best
  (20), a week that keeps the new-streets streak going (25), a quest done (50)
  and a trophy (15, unless one check earns more than 3, which means an
  import).
- **Losing XP:** a quest not done by the end of its week costs 20, and after
  7 days without an activity each day costs more than the last (5, 10, 15…,
  up to 50 a day; `idle` rows in the ledger). Losses never go below the start
  of the current level, so nobody loses a level. An idle day that an activity
  turns up for later (a watch synced late) is taken back.
- **Levels:** level 2 takes 200 XP, and each level after takes 50 more.
- **Where it shows:** in **Questing** mode (fog of war), with the week's quests
  and the trophies: a column over the right of the map, or the panel under it
  on a phone (`placeQuesting` in `app.js`).
- **How it's kept:** `xp.js` works out what's been earned; `api.php` keeps a
  ledger (`xp_events`) with one row per thing, so nothing counts twice and
  every device shows the same. Deleting an activity deletes its rows. The
  points aren't checked beyond being sensible: it's only motivational.
