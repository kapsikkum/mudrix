import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PersonalPackUnreadable,
  addCosmetic,
  changePersonalPack,
  checkCosmeticFile,
  removeCosmetic,
  renameCosmetic,
  replaceEmoji,
  type PersonalPack,
} from '../src/util/personalPack.ts';

const PACK: PersonalPack = {
  'org.example.extra': 1,
  pack: { display_name: 'Mine', usage: ['sticker'], avatar_url: 'mxc://s/icon' },
  images: {
    wave: { url: 'mxc://s/wave', 'org.example.note': 'keep' },
    crown: { url: 'mxc://s/crown', usage: ['profile_decoration'], body: 'Crown', info: { w: 1 } },
  },
};
const file = { url: 'mxc://s/new', fileName: 'Gold Crown.gif', mimetype: 'image/gif' };
const imagesOf = (pack: PersonalPack) => pack.images as Record<string, Record<string, unknown>>;

test('an upload keeps the pack and everything in it', () => {
  const next = addCosmetic(PACK, 'effect', file);
  assert.deepEqual(next, {
    ...PACK,
    images: {
      ...imagesOf(PACK),
      gold_crown: {
        url: 'mxc://s/new',
        usage: ['profile_effect'],
        body: 'Gold Crown',
        mimetype: 'image/gif',
      },
    },
  });
});

test('the first upload makes a pack for emoji and stickers', () => {
  const next = addCosmetic(null, 'nameplate', { ...file, fileName: '名札.png' });
  assert.deepEqual(next.pack, { display_name: 'personal', usage: ['emoticon', 'sticker'] });
  assert.deepEqual(Object.keys(imagesOf(next)), ['nameplate']);
});

test('a name that is taken gets a number', () => {
  const next = addCosmetic(PACK, 'decoration', { ...file, fileName: 'crown.png' });
  assert.deepEqual(Object.keys(imagesOf(next)), ['wave', 'crown', 'crown_1']);
});

test('renaming changes only the name', () => {
  const next = renameCosmetic(PACK, 'mxc://s/crown', 'Tiara');
  assert.deepEqual(imagesOf(next).crown, { ...imagesOf(PACK).crown, body: 'Tiara' });
  assert.deepEqual(imagesOf(next).wave, imagesOf(PACK).wave);
});

test('deleting takes out that cosmetic and nothing else', () => {
  const next = removeCosmetic(PACK, 'mxc://s/crown');
  assert.deepEqual(next, { ...PACK, images: { wave: imagesOf(PACK).wave } });
});

test('a sticker with the same picture survives deleting the cosmetic', () => {
  const pack = { ...PACK, images: { ...imagesOf(PACK), same: { url: 'mxc://s/crown' } } };
  assert.deepEqual(Object.keys(imagesOf(removeCosmetic(pack, 'mxc://s/crown'))), ['wave', 'same']);
});

test('editing the emoji leaves cosmetics, the icon and unknown fields', () => {
  const next = replaceEmoji(PACK, {
    displayName: 'Ours',
    usage: ['emoticon'],
    avatarUrl: 'mxc://s/icon2',
    images: { crown: { url: 'mxc://s/emoji', usage: ['emoticon'] } },
  });
  assert.equal(next['org.example.extra'], 1);
  assert.deepEqual(next.pack, {
    display_name: 'Ours',
    usage: ['emoticon'],
    avatar_url: 'mxc://s/icon2',
  });
  assert.equal(imagesOf(next).crown_1.url, 'mxc://s/crown');
  assert.deepEqual(imagesOf(next).crown_1.usage, ['profile_decoration']);
  assert.equal('wave' in imagesOf(next), false);
});

test('clearing the pack icon takes it out, and empty fields are not written', () => {
  const next = replaceEmoji(PACK, {
    displayName: 'Mine',
    usage: ['sticker'],
    images: { wave: { url: 'mxc://s/wave', usage: [], info: undefined } },
  });
  assert.deepEqual(next.pack, { display_name: 'Mine', usage: ['sticker'] });
  assert.deepEqual(imagesOf(next).wave, imagesOf(PACK).wave);
});

test('files are told apart by their bytes', () => {
  const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  assert.deepEqual(checkCosmeticFile('effect', bytes('\x89PNG\r\n')), { mimetype: 'image/png' });
  assert.deepEqual(checkCosmeticFile('effect', bytes('GIF89a')), { mimetype: 'image/gif' });
  assert.deepEqual(checkCosmeticFile('effect', bytes('RIFF1234WEBP')), { mimetype: 'image/webp' });
  assert.deepEqual(checkCosmeticFile('effect', bytes('\xff\xd8\xff')), { problem: 'unsupported' });
  const big = new Uint8Array(12 * 1024 * 1024);
  big.set(bytes('GIF89a'));
  assert.deepEqual(checkCosmeticFile('decoration', big), { problem: 'tooLarge' });
  assert.deepEqual(checkCosmeticFile('effect', big), { mimetype: 'image/gif' });
});

function account(stored: PersonalPack | null) {
  const state = { stored, failing: false, writes: 0 };
  return Object.assign(state, {
    accountData: async () => {
      if (state.failing) throw new Error('offline');
      return state.stored as never;
    },
    setAccountData: async (_type: string, content: unknown) => {
      await new Promise((resolve) => setTimeout(resolve, 2));
      state.stored = content as PersonalPack;
      state.writes += 1;
    },
  });
}

test('a pack that cannot be read is not overwritten', async () => {
  const client = account(PACK);
  client.failing = true;
  await assert.rejects(
    changePersonalPack(client, (pack) => addCosmetic(pack, 'effect', file)),
    PersonalPackUnreadable
  );
  assert.equal(client.writes, 0);
  client.failing = false;
  await changePersonalPack(client, (pack) => addCosmetic(pack, 'effect', file));
  assert.deepEqual(Object.keys(imagesOf(client.stored!)), ['wave', 'crown', 'gold_crown']);
});

test('something that is not a pack is not overwritten either', async () => {
  const client = account({ images: 'odd' });
  await assert.rejects(
    changePersonalPack(client, (pack) => addCosmetic(pack, 'effect', file)),
    PersonalPackUnreadable
  );
  assert.equal(client.writes, 0);
});

test('two uploads at once both stay', async () => {
  const client = account(null);
  await Promise.all(
    ['a.png', 'b.png'].map((fileName) =>
      changePersonalPack(client, (pack) => addCosmetic(pack, 'effect', { ...file, fileName }))
    )
  );
  assert.deepEqual(Object.keys(imagesOf(client.stored!)), ['a', 'b']);
});
