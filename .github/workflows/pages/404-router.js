// GitHub Pages has one 404.html per site, but the site holds two apps: the stable client under app/
// and the next build under next/. A deep link (/app/r/!room, /next/r/!room) has no file, so this
// loads the index.html of the app the path belongs to and lets its router take over. Links from
// before the client moved to app/ (/r/!room) are sent on to it. It is an external file because the
// client's policy does not allow inline scripts.
(function () {
  var root = '__BASE__';
  var path = location.pathname;
  var app = [root + 'app/', root + 'next/'].filter(function (base) {
    return path.indexOf(base) === 0;
  })[0];
  if (!app) {
    if (/^(r|dm|space|auth)\//.test(path.slice(root.length))) {
      location.replace(root + 'app/' + path.slice(root.length) + location.search + location.hash);
    } else {
      location.replace(root);
    }
    return;
  }
  fetch(app + 'index.html', { credentials: 'same-origin' })
    .then(function (res) {
      if (!res.ok) throw new Error(String(res.status));
      return res.text();
    })
    .then(function (html) {
      document.open();
      document.write(html);
      document.close();
    })
    .catch(function () {
      // No such app to load (say next/ was never deployed): go to the site's front page.
      location.replace(root);
    });
})();
