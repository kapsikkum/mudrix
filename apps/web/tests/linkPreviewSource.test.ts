import test from 'node:test';
import assert from 'node:assert/strict';
import type { UrlPreview } from '@mudrix/core';
import { attachesLinkPreviews, linkPreviewSource } from '@/util/linkPreviewSource';

const preview = (url: string, title: string | null): UrlPreview => ({
  url,
  title,
  description: null,
  siteName: null,
  imageUrl: null,
  imageSource: null,
  imageWidth: null,
  imageHeight: null,
});

test('attached previews show in every room', () => {
  const attached = [preview('https://a.example', 'A')];
  assert.deepEqual(linkPreviewSource('unencrypted', true, attached, 'https://a.example'), {
    preview: attached[0],
  });
  assert.equal(linkPreviewSource('off', false, attached, 'https://a.example'), null);
});

test('the homeserver is only asked in unencrypted rooms', () => {
  assert.deepEqual(linkPreviewSource('unencrypted', false, null, 'https://a.example'), {
    fetch: 'https://a.example',
  });
  assert.equal(linkPreviewSource('all', true, null, 'https://a.example'), null);
  assert.equal(linkPreviewSource('all', undefined, null, 'https://a.example'), null);
});

test('a removed preview shows nothing, a bare entry asks for one', () => {
  assert.equal(linkPreviewSource('all', false, [], 'https://a.example'), null);
  assert.deepEqual(
    linkPreviewSource('all', false, [preview('https://b.example', null)], 'https://a.example'),
    { fetch: 'https://b.example' }
  );
  assert.equal(
    linkPreviewSource('all', true, [preview('https://b.example', null)], 'https://a.example'),
    null
  );
});

test('previews are attached per setting once encryption is known', () => {
  assert.equal(attachesLinkPreviews('unencrypted', false), true);
  assert.equal(attachesLinkPreviews('unencrypted', true), false);
  assert.equal(attachesLinkPreviews('all', true), true);
  assert.equal(attachesLinkPreviews('all', undefined), false);
  assert.equal(attachesLinkPreviews('off', false), false);
});
