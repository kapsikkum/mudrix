import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appInfoFor, HOMEPAGE_LOGO_URI } from '../src/core/appInfo.ts';
import { publicUrl } from '../src/util/publicUrl.ts';

test('an HTTPS web build registers an absolute same-origin square logo', () => {
  const info = appInfoFor({
    isDesktop: false,
    protocol: 'https:',
    origin: 'https://chat.example',
    homeUrl: 'https://github.com/kapsikkum/mudrix',
  });
  assert.deepEqual(info, {
    name: 'Mudrix',
    clientUri: 'https://chat.example',
    logoUri: new URL(publicUrl('assets/images/logo.svg'), 'https://chat.example').href,
  });
  assert.equal(new URL(info.logoUri).origin, new URL(info.clientUri).origin);
});

test('desktop and local HTTP builds keep the homepage client URI and its same-host logo', () => {
  for (const environment of [
    {
      isDesktop: true,
      protocol: 'https:',
      origin: 'https://tauri.localhost',
      homeUrl: 'https://github.com/kapsikkum/mudrix',
    },
    {
      isDesktop: false,
      protocol: 'http:',
      origin: 'http://localhost:5180',
      homeUrl: 'https://github.com/kapsikkum/mudrix',
    },
  ]) {
    const info = appInfoFor(environment);
    assert.equal(info.clientUri, 'https://github.com/kapsikkum/mudrix');
    assert.equal(info.logoUri, HOMEPAGE_LOGO_URI);
    assert.equal(new URL(info.logoUri).host, new URL(info.clientUri).host);
    assert.equal(new URL(info.logoUri).protocol, 'https:');
  }
});
