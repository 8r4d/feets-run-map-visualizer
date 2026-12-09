// Startup: runs last, once every other app-*.js file has loaded.
//
// Part of the page's script, split across app.js and the app-*.js files
// (loaded in order by index.html). They share one global scope, so each can
// use what the others declare, except while loading: code that runs at the
// top level can only call functions from this file or the ones before it.

// --- Startup ---
// The site's name, primary sport (see sport.js) and Overpass servers (see
// osm.js), from feets-config.php.
// The name only replaces the page title when it isn't the usual one, so a
// site that hasn't set one looks as it always did.
function useSite(site) {
  if (!site) return;
  Sport.use(site.sport);
  OSM.useServers(site.overpass);
  document.getElementById('site-name').textContent = t(site.name);
  if (site.name !== 'feets dashboard') document.title = site.name;
}

(async () => {
  // A password reset link comes first, even if this browser is logged in as someone else.
  if (resetCode) {
    try {
      const { username } = await Store.resetInfo(resetCode);
      showAuth('reset', { username });
      return;
    } catch (err) {
      history.replaceState(null, '', location.pathname);
      showAuth('login');
      authError.textContent = err.message;
      return;
    }
  }
  try {
    const { user, needsSetup, viewLinkOff, site } = await Store.me();
    useSite(site);
    if (user) {
      await signedIn(user);
    } else {
      if (viewLinkOff) Store.setViewCode('');
      showAuth(needsSetup ? 'setup' : inviteCode ? 'signup' : 'login');
      if (viewLinkOff) authError.textContent = t('That view link has been turned off or has expired. Log in, or ask for a new link.');
    }
  } catch (err) {
    document.getElementById('summary').textContent = t('Could not reach the server: {message}', { message: err.message });
  }
})();
