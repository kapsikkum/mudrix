import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followReplaced } from '../src/app/features/space/upgrade/followReplaced.ts';
import { errorCodeOf, upgradeWarning } from '../src/app/features/space/upgrade/upgradeText.ts';

const t = (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;
const plain = { version: '11', recommended: true, permanentOwner: false };

test('what is kept per space follows it to the new one', () => {
  const replaced = [['!old:x', '!new:x']] as const;
  assert.deepEqual(followReplaced({ home: '!room:x', '!old:x': 'overview' }, replaced), {
    home: '!room:x',
    '!new:x': 'overview',
  });
  assert.deepEqual(followReplaced(['!old:x:!sub:x', '!sub:x'], replaced), [
    '!new:x:!sub:x',
    '!sub:x',
  ]);
  assert.equal(followReplaced('!old:x', replaced), '!new:x');
});

test('a value without an upgraded space is left as it is', () => {
  const value = { home: '!room:x' };
  assert.equal(followReplaced(value, [['!old:x', '!new:x']]), value);
  assert.equal(followReplaced(null, [['!old:x', '!new:x']]), null);
  assert.equal(followReplaced(undefined, [['!old:x', '!new:x']]), undefined);
});

test('the warning only names consequences that apply', () => {
  assert.equal(upgradeWarning(t, { members: 0, outOfReach: [] }, plain), 'space.upgrade.confirm');
  assert.equal(
    upgradeWarning(t, { members: 3, outOfReach: ['A', 'B'] }, { ...plain, permanentOwner: true }),
    [
      'space.upgrade.confirm',
      'space.upgrade.confirmMembers',
      'space.upgrade.confirmOwner',
      'space.upgrade.confirmOutOfReach {"names":"A, B"}',
    ].join('\n\n')
  );
});

test('only errors from the core have a code', () => {
  assert.equal(
    errorCodeOf(Object.assign(new Error('x'), { code: 'spaceUpgradeRunning' })),
    'spaceUpgradeRunning'
  );
  assert.equal(errorCodeOf(new Error('x')), null);
  assert.equal(errorCodeOf(null), null);
});
