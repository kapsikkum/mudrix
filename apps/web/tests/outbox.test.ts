import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planParts, type PartFile } from '../src/app/features/timeline/composer/outgoingParts.ts';
import {
  cancelOutgoing,
  clearOutbox,
  getOutbox,
  retryOutgoing,
  sendWithFiles,
} from '../src/app/features/timeline/composer/outbox.ts';
import type { TextMessage } from '../src/app/features/timeline/composer/sendMessageContent.ts';

const text = (body: string): TextMessage => ({
  kind: 'text',
  body,
  html: null,
  mentionedUserIds: [],
  roomMentioned: false,
});
const partFile = (id: string, type: string, caption = ''): PartFile => ({
  id,
  file: new File(['x'], `${id}.bin`, { type }),
  caption,
});

test('text sent with one file is its caption, with several it goes ahead of them', () => {
  const one = planParts([partFile('a', 'application/pdf')], text('hi'), null, false);
  assert.equal(one.length, 1);
  assert.equal(one[0].type === 'file' && one[0].caption, 'hi');

  const two = planParts(
    [partFile('a', 'image/png'), partFile('b', 'image/png')],
    text('hi'),
    null,
    false
  );
  assert.deepEqual(
    two.map((p) => p.type),
    ['text', 'file', 'file']
  );
  assert.ok(two[1].type === 'file' && two[1].extraContent);
});

test('a gallery carries the text, and what cannot be in it follows', () => {
  const parts = planParts(
    [partFile('a', 'image/png'), partFile('b', 'video/mp4'), partFile('c', 'application/pdf')],
    text('hi'),
    null,
    true
  );
  assert.deepEqual(
    parts.map((p) => p.type),
    ['gallery', 'file']
  );
  assert.equal(parts[0].type === 'gallery' && parts[0].text?.body, 'hi');
});

/** A room whose uploads the test finishes by hand */
function fakeRoom() {
  const uploads: { finish: () => void; fail: (e: Error) => void }[] = [];
  const sent: string[] = [];
  let failSends = 0;
  const timeline = {
    uploadFile: () =>
      new Promise((resolve, reject) => {
        const index = uploads.length;
        uploads.push({ finish: () => resolve({ url: `mxc://x/${index}` }), fail: reject });
      }),
    sendUploaded: async (file: { filename: string }) => {
      if (failSends > 0) {
        failSends -= 1;
        throw new Error('no connection');
      }
      sent.push(file.filename);
    },
    sendGallery: async (gallery: { caption: string | null }) => {
      sent.push(`gallery: ${gallery.caption}`);
    },
    sendMessage: async (_kind: string, body: string) => {
      sent.push(body);
    },
  };
  return {
    uploads,
    sent,
    failNextSend: () => {
      failSends = 1;
    },
    getTimeline: async () => timeline as never,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// Node has no FileReader; reading the file is not what is tested here
class FakeReader {
  result: ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  readAsArrayBuffer(file: Blob) {
    void file.arrayBuffer().then((buffer) => {
      this.result = buffer;
      this.onload?.();
    });
  }
  abort() {}
}
(globalThis as { FileReader?: unknown }).FileReader ??= FakeReader;

function send(room: ReturnType<typeof fakeRoom>, key: string, ids: string[], body?: string) {
  let restored = 0;
  const files = ids.map((id) => ({
    ...partFile(`${key}-${id}`, 'application/pdf'),
    previewUrl: '',
    spoiler: false,
  }));
  const message = body ? text(body) : null;
  sendWithFiles(
    { key, text: message, replyTo: null, files },
    planParts(files, message, null, false),
    {
      getTimeline: room.getTimeline,
      myId: '@me:x',
      checkFile: () => {},
      restoreText: () => {
        restored += 1;
      },
    }
  );
  return { restored: () => restored };
}

test('a message shows at once, sends when all its files are up, and then leaves the list', async () => {
  const room = fakeRoom();
  send(room, 'r1', ['a', 'b'], 'hello');
  assert.equal(getOutbox('r1').length, 1);
  await settle();
  room.uploads[0].finish();
  await settle();
  assert.deepEqual(room.sent, []);
  room.uploads[1].finish();
  await settle();
  assert.deepEqual(room.sent, ['hello', 'r1-a.bin', 'r1-b.bin']);
  assert.equal(getOutbox('r1').length, 0);
});

test('cancelling sends nothing and gives the text back', async () => {
  const room = fakeRoom();
  const message = send(room, 'r2', ['a'], 'hello');
  await settle();
  cancelOutgoing(getOutbox('r2')[0].id);
  assert.equal(getOutbox('r2').length, 0);
  assert.equal(message.restored(), 1);
  room.uploads[0].finish();
  await settle();
  assert.deepEqual(room.sent, []);
});

test('a failed upload stays with its reason and can be tried again', async () => {
  const room = fakeRoom();
  send(room, 'r3', ['a']);
  await settle();
  room.uploads[0].fail(new Error('offline'));
  await settle();
  const [failed] = getOutbox('r3');
  assert.equal(failed.phase, 'failed');
  assert.match(failed.error ?? '', /offline/);
  retryOutgoing(failed.id);
  await settle();
  room.uploads[1].finish();
  await settle();
  assert.deepEqual(room.sent, ['r3-a.bin']);
  assert.equal(getOutbox('r3').length, 0);
});

test('another try after a failed send does not repeat what is already out', async () => {
  const room = fakeRoom();
  send(room, 'r4', ['a', 'b'], 'hello');
  await settle();
  room.uploads.forEach((u) => u.finish());
  room.failNextSend();
  await settle();
  assert.deepEqual(room.sent, ['hello']);
  retryOutgoing(getOutbox('r4')[0].id);
  await settle();
  assert.deepEqual(room.sent, ['hello', 'r4-a.bin', 'r4-b.bin']);
});

test('a file that goes on after another failed does not hide the failure', async () => {
  const room = fakeRoom();
  send(room, 'r7', ['a', 'b']);
  await settle();
  room.uploads[0].fail(new Error('offline'));
  await settle();
  room.uploads[1].finish();
  await settle();
  const [failed] = getOutbox('r7');
  assert.equal(failed.phase, 'failed');
  retryOutgoing(failed.id);
  await settle();
  // The one that made it is not uploaded again
  assert.equal(room.uploads.length, 3);
  room.uploads[2].finish();
  await settle();
  assert.deepEqual(room.sent, ['r7-a.bin', 'r7-b.bin']);
});

test('text that went out with a gallery does not come back', async () => {
  const room = fakeRoom();
  const files = [partFile('g1', 'image/png'), partFile('g2', 'application/pdf')].map((f) => ({
    ...f,
    previewUrl: '',
    spoiler: false,
  }));
  let restored = 0;
  sendWithFiles(
    { key: 'r8', text: text('hi'), replyTo: null, files },
    [
      { type: 'gallery', fileIds: ['g1'], text: text('hi'), replyTo: null },
      {
        type: 'file',
        fileId: 'g2',
        caption: '',
        text: null,
        extraContent: null,
        replyTo: null,
      },
    ],
    {
      getTimeline: room.getTimeline,
      myId: '@me:x',
      checkFile: () => {},
      restoreText: () => {
        restored += 1;
      },
    }
  );
  await settle();
  room.uploads.forEach((u) => u.finish());
  room.failNextSend();
  await settle();
  assert.deepEqual(room.sent, ['gallery: hi']);
  cancelOutgoing(getOutbox('r8')[0].id);
  assert.equal(restored, 0);
});

test('a big file does not hold up what is sent after it', async () => {
  const room = fakeRoom();
  send(room, 'r5', ['big']);
  await settle();
  send(room, 'r5', ['small']);
  await settle();
  room.uploads[1].finish();
  await settle();
  assert.deepEqual(room.sent, ['r5-small.bin']);
  assert.equal(getOutbox('r5').length, 1);
  cancelOutgoing(getOutbox('r5')[0].id);
});

test('switching accounts drops what was still uploading', async () => {
  const room = fakeRoom();
  const message = send(room, 'r6', ['a'], 'hello');
  await settle();
  clearOutbox();
  assert.equal(getOutbox('r6').length, 0);
  room.uploads[0].finish();
  await settle();
  assert.deepEqual(room.sent, []);
  assert.equal(message.restored(), 0);
});
