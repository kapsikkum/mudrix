import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPermissionGate,
  mediaPermissions,
  type AppPermission,
  type PermissionChoices,
} from '@/util/permissionGate';

function setup(start: Partial<PermissionChoices>, answer = true) {
  let choices: PermissionChoices = {
    microphone: 'ask',
    camera: 'ask',
    location: 'ask',
    ...start,
  };
  const asked: AppPermission[][] = [];
  const gate = createPermissionGate({
    read: async () => choices,
    save: async (patch) => {
      choices = { ...choices, ...patch };
    },
    ask: async (permissions) => {
      asked.push(permissions);
      return answer;
    },
  });
  return { gate, asked, choices: () => choices };
}

test('asks once and remembers that it is allowed', async () => {
  const { gate, asked, choices } = setup({});
  assert.equal(await gate(['microphone']), true);
  assert.equal(await gate(['microphone']), true);
  assert.deepEqual(asked, [['microphone']]);
  assert.equal(choices().microphone, 'allow');
  assert.equal(choices().camera, 'ask');
});

test('two requests at once put one question', async () => {
  const { gate, asked } = setup({});
  assert.deepEqual(await Promise.all([gate(['microphone']), gate(['microphone'])]), [true, true]);
  assert.equal(asked.length, 1);
});

test('"Not now" is not remembered', async () => {
  const { gate, asked, choices } = setup({}, false);
  assert.equal(await gate(['camera']), false);
  assert.equal(await gate(['camera']), false);
  assert.equal(asked.length, 2);
  assert.equal(choices().camera, 'ask');
});

test('a blocked one is refused without a question', async () => {
  const { gate, asked } = setup({ microphone: 'block' });
  assert.equal(await gate(['microphone', 'camera']), false);
  assert.equal(asked.length, 0);
});

test('asks only about what has no answer yet', async () => {
  const { gate, asked } = setup({ microphone: 'allow' });
  assert.equal(await gate(['microphone', 'camera']), true);
  assert.deepEqual(asked, [['camera']]);
});

test('a failure does not hold up the next request', async () => {
  let fail = true;
  const gate = createPermissionGate({
    read: async () => {
      if (fail) throw new Error('gone');
      return { microphone: 'allow', camera: 'allow', location: 'allow' };
    },
    save: async () => {},
    ask: async () => true,
  });
  await assert.rejects(gate(['microphone']));
  fail = false;
  assert.equal(await gate(['microphone']), true);
});

test('reads what a call to getUserMedia uses', () => {
  assert.deepEqual(mediaPermissions({ audio: true }), ['microphone']);
  assert.deepEqual(mediaPermissions({ audio: { channelCount: 1 }, video: true }), [
    'microphone',
    'camera',
  ]);
  assert.deepEqual(mediaPermissions({ audio: false, video: true }), ['camera']);
});
