import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextMenuLink, externalLinkHref } from '../src/util/linkContextMenu.ts';

test('only http, https and mailto links are handed out', () => {
  assert.equal(externalLinkHref('https://example.org/a?b=1'), 'https://example.org/a?b=1');
  assert.equal(externalLinkHref('mailto:a@example.org'), 'mailto:a@example.org');
  assert.equal(externalLinkHref('tel:+123'), null);
  assert.equal(externalLinkHref('chat.mudrix.desktop://room'), null);
  assert.equal(externalLinkHref('/relative/path'), null);
  assert.equal(externalLinkHref('//example.org/protocol-relative'), null);
});

test('a right-clicked external link is offered, other targets are left alone', () => {
  const external = (href: string) => externalLinkHref(href) !== null;
  const onLink = (link: { href: string; isContentEditable?: boolean } | null) => ({
    closest: (selector: string) => (selector === 'a[href]' ? link : null),
  });

  const link = { href: 'https://example.org' };
  assert.equal(contextMenuLink(onLink(link), external), link);
  // Not a link at all: the message menu (or the browser's, on the web) keeps the click
  assert.equal(contextMenuLink(onLink(null), external), null);
  assert.equal(contextMenuLink(null, external), null);
  assert.equal(contextMenuLink({}, external), null);
  // A link being edited in the composer keeps the composer's own menu
  assert.equal(contextMenuLink(onLink({ ...link, isContentEditable: true }), external), null);
  // A scheme the system may not open is not taken over either
  assert.equal(contextMenuLink(onLink({ href: 'tel:+123' }), external), null);
});
