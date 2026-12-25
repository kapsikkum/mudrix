// The front page works without this. It fills in the newest release's files, offers the one for this
// computer first, and switches the theme preview.
(function () {
  var RELEASE = 'https://api.github.com/repos/kapsikkum/mudrix/releases/latest';
  var FILES = {
    windows: /setup\.exe$/i,
    mac: /\.dmg$/i,
    appimage: /\.AppImage$/i,
    deb: /\.deb$/i,
    rpm: /\.rpm$/i,
    android: /\.apk$/i,
    ios: /\.ipa$/i,
  };
  var NAMES = {
    windows: 'Windows',
    mac: 'macOS',
    linux: 'Linux',
    android: 'Android',
    ios: 'iPhone and iPad',
  };

  function platform() {
    var ua = navigator.userAgent;
    if (/Android/.test(ua)) return 'android';
    if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
    if (/Windows/.test(ua)) return 'windows';
    if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? 'ios' : 'mac';
    if (/Linux|X11/.test(ua)) return 'linux';
    return null;
  }

  var here = platform();
  var download = document.querySelector('[data-download]');
  if (here) {
    download.textContent = 'Download for ' + NAMES[here];
    var row = document.querySelector('[data-platform="' + here + '"]');
    row.classList.add('here');
    row.parentNode.insertBefore(row, row.parentNode.children[1]);
  }

  fetch(RELEASE, { headers: { Accept: 'application/vnd.github+json' } })
    .then(function (res) {
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    })
    .then(function (release) {
      Object.keys(FILES).forEach(function (key) {
        var file = release.assets.find(function (asset) {
          return FILES[key].test(asset.name);
        });
        if (!file) return;
        var link = document.querySelector('[data-asset="' + key + '"]');
        link.href = file.browser_download_url;
        link.title = Math.round(file.size / 1e6) + ' MB';
        // Linux and iOS need a choice or a few more steps, so their button leads to the list
        if (key === here && key !== 'ios') download.href = file.browser_download_url;
      });
      var version = document.querySelector('[data-version]');
      var date = new Date(release.published_at).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
      version.firstChild.data =
        'Version ' + release.tag_name.replace(/^v/, '') + ', ' + date + '. All files are on the ';
    })
    .catch(function () {
      // Offline or rate limited: the links lead to the release page
    });

  var preview = document.getElementById('preview');
  document.querySelector('.picker').addEventListener('change', function (event) {
    preview.dataset.theme = event.target.value;
  });

  try {
    // Servers know the web app by the address it had when it registered. It has moved from here to
    // app/, so it has to register again for new sign-ins.
    if (!localStorage.getItem('mudrix.moved')) {
      Object.keys(localStorage).forEach(function (key) {
        if (key.indexOf('wz_oidc_client_id_http') === 0) localStorage.removeItem(key);
      });
      localStorage.setItem('mudrix.moved', '1');
    }
    if (localStorage.getItem('mudrix.accounts')) {
      document.querySelectorAll('[data-open]').forEach(function (link) {
        link.textContent = 'Open Mudrix';
      });
    }
  } catch (error) {
    // Storage is blocked: nobody is signed in here
  }
})();
