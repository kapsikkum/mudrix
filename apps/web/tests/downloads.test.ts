import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  startDownload,
  type DownloadItem,
  type DownloadJob,
} from '../src/app/features/downloads/downloads.ts';

function list() {
  let items: DownloadItem[] = [];
  return {
    get items() {
      return items;
    },
    set: (update: (items: DownloadItem[]) => DownloadItem[]) => {
      items = update(items);
    },
  };
}

type Context = Parameters<DownloadJob['run']>[0];

/** A job the test ends itself */
function manualJob(key: string) {
  let context!: Context;
  let finish!: (path: string | null) => void;
  let fail!: (error: Error) => void;
  let runs = 0;
  const job: DownloadJob = {
    key,
    name: 'cat.mp4',
    size: 200,
    run: (c) => {
      context = c;
      runs += 1;
      return new Promise((resolve, reject) => {
        finish = (path) => resolve({ name: 'cat.mp4', path });
        fail = reject;
      });
    },
  };
  return {
    job,
    get context() {
      return context;
    },
    get runs() {
      return runs;
    },
    finish: (path: string | null) => finish(path),
    fail: (error: Error) => fail(error),
  };
}

test('a download shows its progress and where it was saved', async () => {
  const downloads = list();
  const manual = manualJob('progress');
  const done = startDownload(manual.job, downloads.set);
  assert.equal(downloads.items[0].state, 'running');
  assert.equal(downloads.items[0].total, 200);

  manual.context.onProgress({ received: 50, total: null });
  assert.equal(downloads.items[0].received, 50);
  assert.equal(downloads.items[0].total, 200);

  manual.finish('/home/me/Downloads/cat.mp4');
  await done;
  assert.equal(downloads.items[0].state, 'done');
  assert.equal(downloads.items[0].path, '/home/me/Downloads/cat.mp4');
});

test('clicking twice saves one file', async () => {
  const downloads = list();
  const manual = manualJob('twice');
  const first = startDownload(manual.job, downloads.set);
  void startDownload(manual.job, downloads.set);
  assert.equal(downloads.items.length, 1);
  assert.equal(manual.runs, 1);
  manual.finish(null);
  await first;
});

test('cancelling removes the entry and is not a failure', async () => {
  const downloads = list();
  const manual = manualJob('cancel');
  const done = startDownload(manual.job, downloads.set);
  downloads.items[0].cancel();
  assert.equal(manual.context.signal.aborted, true);
  assert.equal(downloads.items.length, 0);
  manual.fail(new Error('cancelled'));
  await done;
  assert.equal(downloads.items.length, 0);
});

test('a file that was written before the cancel arrived is still shown', async () => {
  const downloads = list();
  const manual = manualJob('late');
  const done = startDownload(manual.job, downloads.set);
  downloads.items[0].cancel();
  manual.finish('/home/me/Downloads/cat.mp4');
  await done;
  assert.equal(downloads.items[0].state, 'done');
});

test('a failed download can be tried again', async () => {
  const downloads = list();
  const manual = manualJob('retry');
  const done = startDownload(manual.job, downloads.set);
  manual.fail(new Error('no space left'));
  await done;
  assert.equal(downloads.items[0].state, 'failed');
  downloads.items[0].retry();
  assert.equal(manual.runs, 2);
  assert.equal(downloads.items.length, 1);
  assert.equal(downloads.items[0].state, 'running');
  manual.finish(null);
});

test('a quick one stays out of the list in a browser, a failure never does', async () => {
  const downloads = list();
  const quick = manualJob('quick');
  const done = startDownload(quick.job, downloads.set, 10_000);
  quick.finish(null);
  await done;
  assert.equal(downloads.items.length, 0);

  const broken = manualJob('broken');
  const failed = startDownload(broken.job, downloads.set, 10_000);
  broken.fail(new Error('offline'));
  await failed;
  assert.equal(downloads.items[0].state, 'failed');
});
