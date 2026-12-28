import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDropDeduplicator, droppedFiles, hasDraggedFiles } from '../src/util/fileDrop.ts';

function file(name: string): File {
  return { name } as File;
}

function transfer({
  types = [],
  items = [],
  files = [],
  data = {},
}: {
  types?: string[];
  items?: DataTransferItem[];
  files?: File[];
  data?: Record<string, string>;
}): DataTransfer {
  return {
    types,
    items,
    files,
    getData: (type: string) => data[type] ?? '',
  } as unknown as DataTransfer;
}

function item(contents: File | null, directory = false): DataTransferItem {
  return {
    kind: 'file',
    getAsFile: () => contents,
    webkitGetAsEntry: () => ({ isDirectory: directory, isFile: !directory }),
  } as unknown as DataTransferItem;
}

test('only a drag coming with files counts as a file drop', () => {
  assert.equal(hasDraggedFiles(transfer({ types: ['Files'] })), true);
  assert.equal(hasDraggedFiles(transfer({ types: ['text/plain', 'text/html'] })), false);
  assert.equal(hasDraggedFiles(transfer({ items: [item(file('a.png'))] })), true);
  assert.equal(hasDraggedFiles(null), false);
});

test('a drop hands over every file it carries', () => {
  const files = droppedFiles(
    transfer({
      types: ['Files'],
      items: [item(file('a.png')), item(file('b.mp4'))],
    })
  );
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.png', 'b.mp4']
  );
});

test('folders are skipped, like the picker cannot choose one', () => {
  const files = droppedFiles(
    transfer({
      types: ['Files'],
      items: [item(file('a.png')), item(file('folder'), true)],
    })
  );
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.png']
  );
  assert.deepEqual(droppedFiles(transfer({ items: [item(file('folder'), true)] })), []);
});

test('a webview without items still reports its files', () => {
  const files = droppedFiles(transfer({ files: [file('a.png'), file('b.zip')] }));
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.png', 'b.zip']
  );
});

test('nothing to drop is no files at all', () => {
  assert.deepEqual(droppedFiles(null), []);
  assert.deepEqual(droppedFiles(transfer({})), []);
});

test('a folder listed among the files is left out by its directory entry', () => {
  const files = droppedFiles(
    transfer({
      types: ['Files'],
      items: [item(file('a.png')), item(file('folder'), true)],
      files: [file('a.png'), file('folder')],
    })
  );
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.png']
  );
  // Folder-only: no File is handed over, so none can be attached on a fallback path.
  assert.deepEqual(
    droppedFiles(
      transfer({
        types: ['Files'],
        items: [item(file('folder'), true)],
        files: [file('folder')],
      })
    ),
    []
  );
});

test('DOM drop plus native drop of the same gesture attaches once, native winning', () => {
  const dedup = createDropDeduplicator();
  dedup.nativeEnter();
  // The DOM drop lands first but is held, not emitted/consumed.
  assert.equal(dedup.domDrop([file('a.png')], 1000), 'hold');
  dedup.nativeDrop();
  const emit = dedup.nativeResolved([file('a.png')], 1200);
  assert.deepEqual(
    emit?.map((f) => f.name),
    ['a.png']
  );
  // A late DOM copy of the same drop is a duplicate, not a second attachment.
  assert.equal(dedup.domDrop([file('a.png')], 1300), 'ignore');
});

test('native drop first, then the DOM copy, still attaches once', () => {
  const dedup = createDropDeduplicator();
  dedup.nativeEnter();
  dedup.nativeDrop();
  assert.equal(dedup.domDrop([file('a.png')], 1010), 'hold');
  assert.deepEqual(
    dedup.nativeResolved([file('a.png')], 1100)?.map((f) => f.name),
    ['a.png']
  );
});

test('a DOM drop the native source never announces emits immediately (fallback)', () => {
  const dedup = createDropDeduplicator();
  assert.equal(dedup.domDrop([file('a.png')], 1000), 'emit');
  // The native copy arriving inside the duplicate window is dropped.
  dedup.nativeDrop();
  assert.equal(dedup.nativeResolved([file('a.png')], 1100), null);
});

test('a folder-only native result discards the held DOM files', () => {
  const dedup = createDropDeduplicator();
  dedup.nativeEnter();
  assert.equal(dedup.domDrop([file('a.png')], 1000), 'hold');
  dedup.nativeDrop();
  // The shell filtered the folder(s) out: nothing is emitted, held files included.
  assert.equal(dedup.nativeResolved([], 1100), null);
  assert.equal(dedup.nativeFailed(1200), null);
});

test('a failed native read falls back to the held DOM files exactly once', () => {
  const dedup = createDropDeduplicator();
  dedup.nativeEnter();
  assert.equal(dedup.domDrop([file('a.png')], 1000), 'hold');
  dedup.nativeDrop();
  assert.deepEqual(
    dedup.nativeFailed(1100)?.map((f) => f.name),
    ['a.png']
  );
  assert.equal(dedup.nativeFailed(1200), null);
});

test('a cancelled native drag leaves the next DOM drop emitting', () => {
  const dedup = createDropDeduplicator();
  dedup.nativeEnter();
  dedup.nativeLeave();
  assert.equal(dedup.domDrop([file('a.png')], 1000), 'emit');
});

test('a webview that lists file items without contents still hands over its files', () => {
  const files = droppedFiles(
    transfer({
      types: ['Files'],
      items: [item(null)],
      files: [file('a.png')],
    })
  );
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.png']
  );
});
