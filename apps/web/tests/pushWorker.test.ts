import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { roomNotificationTag } from '../src/util/notificationTag.ts';

const SOURCE = readFileSync(new URL('../public/push-sw.js', import.meta.url), 'utf8');
const BASE = 'https://chat.example/app/';
const ROOM = '!team:x';

interface Shown {
  title: string;
  tag: string;
  body?: string;
  silent?: boolean;
  renotify?: boolean;
  data?: { url?: string; userId?: string };
  close(): void;
}

interface Tab {
  url: string;
  visibilityState: string;
  answer: (message: Record<string, unknown>) => unknown;
  messages: Record<string, unknown>[];
  focused: boolean;
}

const account = (userId: string, extra = {}) => ({
  userId,
  texts: { message: 'New message', activity: 'New activity' },
  silent: false,
  icon: 'icon.svg',
  rooms: { [ROOM]: { name: 'Team', direct: false }, '!dm:x': { name: 'Sam', direct: true } },
  ...extra,
});

const tab = (answer: Tab['answer'], extra: Partial<Tab> = {}): Tab => ({
  url: `${BASE}r/x`,
  visibilityState: 'hidden',
  messages: [],
  focused: false,
  answer,
  ...extra,
});

function worker(accounts: unknown[] | null, tabs: Tab[] = []) {
  let shown: Shown[] = [];
  const opened: string[] = [];
  const handlers = new Map<string, (event: Record<string, unknown>) => void>();
  const registration = {
    getNotifications: async ({ tag }: { tag?: string } = {}) =>
      shown.filter((n) => tag === undefined || n.tag === tag),
    showNotification: async (title: string, options: Partial<Shown>) => {
      shown = shown.filter((n) => !options.tag || n.tag !== options.tag);
      const notification: Shown = {
        tag: '',
        ...options,
        title,
        close: () => {
          shown = shown.filter((n) => n !== notification);
        },
      };
      shown.push(notification);
    },
  };
  const clients = {
    matchAll: async () =>
      tabs.map((t) => ({
        url: t.url,
        visibilityState: t.visibilityState,
        focus: async () => {
          t.focused = true;
        },
        postMessage: (message: Record<string, unknown>, ports?: MessagePort[]) => {
          t.messages.push(message);
          const answer = t.answer(message);
          if (answer !== undefined) ports?.[0]?.postMessage(answer);
          else ports?.[0]?.close();
        },
      })),
    openWindow: async (url: string) => {
      opened.push(url);
    },
  };
  const context = createContext({
    self: {
      location: { href: `${BASE}push-sw.js` },
      registration,
      clients,
      skipWaiting: () => {},
      addEventListener: (type: string, handler: (event: Record<string, unknown>) => void) =>
        handlers.set(type, handler),
    },
    URL,
    MessageChannel,
    setTimeout,
    clearTimeout,
  });
  runInContext(SOURCE, context);
  (context as { readAccounts: unknown }).readAccounts = async () => {
    if (!accounts) throw new Error('blocked');
    return accounts;
  };
  const fire = async (type: string, event: Record<string, unknown>) => {
    let work: unknown;
    handlers.get(type)?.({ ...event, waitUntil: (promise: unknown) => (work = promise) });
    await work;
  };
  return {
    opened,
    shown: () => shown,
    push: (data: unknown) => fire('push', { data: { json: () => data } }),
    fire,
  };
}

const message = (roomId = ROOM, userId = '@me:x') => ({
  event_id: '$1',
  room_id: roomId,
  user_id: userId,
  devices: [],
});

test('a push names the room from what the page stored, under the tag reading it closes', async () => {
  const w = worker([account('@me:x')]);
  await w.push(message());
  const [shown, ...rest] = w.shown();
  assert.equal(rest.length, 0);
  assert.equal(shown.title, 'Team');
  assert.equal(shown.body, 'New message');
  assert.equal(shown.tag, roomNotificationTag(ROOM, '@me:x'));
  assert.equal(shown.renotify, true);
  assert.equal(shown.data?.url, `${BASE}r/${encodeURIComponent(ROOM)}`);
});

test('a direct chat opens as one, and sounds follow the app setting', async () => {
  const w = worker([account('@me:x', { silent: true })]);
  await w.push(message('!dm:x'));
  assert.equal(w.shown()[0].data?.url, `${BASE}dm/${encodeURIComponent('!dm:x')}`);
  assert.equal(w.shown()[0].silent, true);
  assert.equal(w.shown()[0].renotify, false);
});

test('an unknown room is not called a message and not linked', async () => {
  const w = worker([account('@me:x')]);
  await w.push(message('!invite:x'));
  assert.equal(w.shown()[0].title, 'Mudrix');
  assert.equal(w.shown()[0].body, 'New activity');
  assert.equal(w.shown()[0].data?.url, BASE);
});

test('the push finds its account in every shape servers send', async () => {
  const shapes = [
    message(),
    { user_id: '@me:x', notification: { event_id: '$1', room_id: ROOM } },
    {
      notification: {
        event_id: '$1',
        room_id: ROOM,
        devices: [{ data: { default_payload: { user_id: '@me:x' } } }],
      },
    },
  ];
  for (const shape of shapes) {
    const w = worker([account('@other:x'), account('@me:x')]);
    await w.push(shape);
    assert.equal(w.shown()[0].body, 'New message\n@me:x');
  }
});

test('a signed-out account and an unnamed one among several show nothing', async () => {
  const w = worker([account('@a:x'), account('@b:x')]);
  await w.push(message(ROOM, '@gone:x'));
  await w.push({ event_id: '$1', room_id: ROOM });
  assert.equal(w.shown().length, 0);
});

test('a count without an event shows nothing, and zero closes what the account has up', async () => {
  const w = worker([account('@me:x'), account('@other:x')]);
  await w.push({ user_id: '@me:x', counts: { unread: 2 }, unread: 2 });
  assert.equal(w.shown().length, 0);
  await w.push(message());
  await w.push(message(ROOM, '@other:x'));
  assert.equal(w.shown().length, 2);
  await w.push({ user_id: '@me:x', counts: { unread: 0 } });
  assert.deepEqual(
    w.shown().map((n) => n.data?.userId),
    ['@other:x']
  );
});

test('an event push already read elsewhere clears its account and shows nothing', async () => {
  const w = worker([account('@me:x'), account('@other:x')]);
  await w.push(message());
  await w.push(message(ROOM, '@other:x'));
  await w.push({ user_id: '@me:x', room_id: ROOM, event_id: '$2', counts: { unread: 0 } });
  assert.deepEqual(
    w.shown().map((n) => n.data?.userId),
    ['@other:x']
  );
});

test("Sygnal's unread_count, as text too, clears what a read left up", async () => {
  const w = worker([account('@me:x')]);
  await w.push(message());
  assert.equal(w.shown().length, 1);
  await w.push({ user_id: '@me:x', room_id: ROOM, event_id: '$2', unread_count: '0' });
  assert.equal(w.shown().length, 0);
  await w.push({ user_id: '@me:x', room_id: '!dm:x', event_id: '$3', unread_count: '2' });
  assert.equal(w.shown().length, 1);
});

test('a room id like __proto__ is still an unknown room and not linked', async () => {
  const w = worker([account('@me:x')]);
  await w.push(message('__proto__'));
  assert.equal(w.shown()[0].title, 'Mudrix');
  assert.equal(w.shown()[0].body, 'New activity');
  assert.equal(w.shown()[0].data?.url, BASE);
});

test('messages arriving together notify once', async () => {
  const w = worker([account('@me:x')]);
  await w.push(message());
  const [first] = w.shown();
  await w.push(message());
  assert.equal(w.shown().length, 1);
  assert.equal(w.shown()[0], first);
});

test('a visible tab of the account keeps its worker quiet, other tabs do not', async () => {
  const live = tab((m) => m.type === 'pushLive' && m.userId === '@me:x', {
    visibilityState: 'visible',
  });
  const quiet = worker([account('@me:x')], [live]);
  await quiet.push(message());
  assert.equal(quiet.shown().length, 0);

  const otherAccount = worker([account('@me:x')], [tab(() => false)]);
  await otherAccount.push(message());
  assert.equal(otherAccount.shown().length, 1);

  const otherApp = tab(() => true, { url: 'https://chat.example/other/' });
  const elsewhere = worker([account('@me:x')], [otherApp]);
  await elsewhere.push(message());
  assert.equal(elsewhere.shown().length, 1);
  assert.equal(otherApp.messages.length, 0);
});

test('the check of a new pusher goes to the tabs and shows nothing', async () => {
  const open = tab(() => undefined);
  const w = worker([account('@me:x')], [open]);
  await w.push({ app_id: 'chat.mudrix.web', ack_token: 'secret' });
  // The worker's objects are of another realm, which a strict comparison minds
  assert.deepEqual(
    { ...open.messages[0] },
    {
      type: 'pushAck',
      appId: 'chat.mudrix.web',
      ackToken: 'secret',
    }
  );
  assert.equal(w.shown().length, 0);
});

test('without its database the worker still says that something came', async () => {
  const w = worker(null);
  await w.push(message());
  assert.equal(w.shown()[0].title, 'Mudrix');
});

test('a click uses the tab that takes it, else opens a window for the account', async () => {
  const data = { url: `${BASE}r/!a`, userId: '@me:x' };
  const notification = { data, close: () => {} };

  const refuses = tab(() => false);
  const takes = tab(() => true);
  const w = worker([], [refuses, takes]);
  await w.fire('notificationclick', { notification });
  assert.equal(refuses.focused, false);
  assert.equal(takes.focused, true);
  assert.deepEqual({ ...takes.messages[0] }, { type: 'pushOpen', ...data });
  assert.equal(w.opened.length, 0);

  const closed = worker([]);
  await closed.fire('notificationclick', { notification });
  assert.deepEqual(closed.opened, [`${BASE}r/!a?account=%40me%3Ax`]);
});

test("a click on the app's own notification, which carries a path, finds its tab too", async () => {
  const open = tab((m) => URL.canParse(m.url as string));
  const w = worker([], [open]);
  const data = { url: '/app/r/!a?thread=$1', userId: '@me:x' };
  await w.fire('notificationclick', { notification: { data, close: () => {} } });
  assert.equal(open.messages[0].url, `${BASE}r/!a?thread=$1`);
  assert.equal(open.focused, true);
  assert.equal(w.opened.length, 0);
});

test('a click only ever opens Mudrix, never another site a notification names', async () => {
  const w = worker([]);
  await w.fire('notificationclick', {
    notification: { data: { url: 'https://elsewhere.example/', userId: '@me:x' }, close: () => {} },
  });
  assert.deepEqual(w.opened, [`${BASE}?account=%40me%3Ax`]);
});
