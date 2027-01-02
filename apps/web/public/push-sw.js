// Shows the notifications a homeserver pushes to this browser (MSC4174) while no tab of Mudrix is
// open. It is a worker of its own, next to sw.js, because a browser ties a push subscription to one
// server's key: accounts on different servers each need a registration (see client/webPush.ts).
//
// A push holds the IDs of a room and an event, never the message. This worker has no keys and no
// access token, so what it shows comes from what the page stored for it.
const BASE = new URL('./', self.location.href).href;
const DB_NAME = 'mudrix-push';
const STORE = 'accounts';
const ANSWER_MS = 1000;
/** Shorter after a click: browsers soon stop letting it open a window (Firefox after a second) */
const CLICK_ANSWER_MS = 500;
const TAB_NOTIFICATION_MS = 5000;
const POLL_MS = 250;
const BURST_MS = 1000;

/** When each tag was last shown, for as long as the browser keeps this worker running */
const shownAt = new Map();

function readAccounts() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: 'userId' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const all = db.transaction(STORE).objectStore(STORE).getAll();
      all.onsuccess = () => resolve(all.result);
      all.onerror = () => reject(all.error);
      all.transaction.oncomplete = () => db.close();
    };
  });
}

/** The same tag as the app's own notifications (util/notificationTag.ts): reading the room closes it */
function roomTag(userId, roomId) {
  return `room:${userId}|${roomId}`;
}

/** Servers send the push gateway's fields at the top or under `notification` */
function parsePush(data) {
  if (!data || typeof data !== 'object') return null;
  if (typeof data.ack_token === 'string') {
    return { ack: { appId: data.app_id, ackToken: data.ack_token } };
  }
  const nested = data.notification;
  const fields = nested && typeof nested === 'object' ? nested : data;
  const payload = fields.devices?.[0]?.data?.default_payload;
  const text = (value) => (typeof value === 'string' && value !== '' ? value : undefined);
  // Sygnal's event_id_only pushes call the count `unread_count`, and some send it as a string
  const rawUnread = fields.counts?.unread ?? fields.unread ?? fields.unread_count;
  const unread =
    typeof rawUnread === 'number'
      ? rawUnread
      : typeof rawUnread === 'string' && rawUnread.trim() !== ''
        ? Number(rawUnread)
        : undefined;
  return {
    roomId: text(fields.room_id),
    eventId: text(fields.event_id),
    userId: text(data.user_id) ?? text(fields.user_id) ?? text(payload?.user_id),
    unread: Number.isFinite(unread) ? unread : undefined,
  };
}

async function appWindows() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return windows.filter((client) => client.url.startsWith(BASE));
}

/** Null when the window doesn't answer: it is still starting, frozen, or not signed in */
function ask(client, message, wait = ANSWER_MS) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (answer) => {
      clearTimeout(timer);
      port1.close();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(null), wait);
    port1.onmessage = (event) => finish(event.data);
    client.postMessage(message, [port2]);
  });
}

/** The window whose sync already brings this account's messages, and notifies about them itself */
async function liveWindow(userId) {
  const windows = await appWindows();
  const answers = await Promise.all(
    windows.map((client) => ask(client, { type: 'pushLive', userId }))
  );
  return windows.find((_, i) => answers[i] === true) ?? null;
}

/** Browsers want a push to end with a notification on screen, so wait for the one the tab shows */
async function waitForTabNotification(tag) {
  const end = Date.now() + TAB_NOTIFICATION_MS;
  while (Date.now() < end) {
    if ((await self.registration.getNotifications({ tag })).length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function closeAccountNotifications(userId) {
  for (const notification of await self.registration.getNotifications()) {
    if (notification.tag.startsWith(roomTag(userId, ''))) notification.close();
  }
}

async function onPush(data) {
  const push = parsePush(data);
  if (!push) return;
  if (push.ack) {
    // Only a signed-in tab can answer the server. Without one, the next start registers again.
    for (const client of await appWindows()) client.postMessage({ type: 'pushAck', ...push.ack });
    return;
  }

  const accounts = await readAccounts().catch(() => null);
  if (!accounts) {
    await self.registration.showNotification('Mudrix', { data: { url: BASE } });
    return;
  }
  const account = push.userId
    ? accounts.find((a) => a.userId === push.userId)
    : accounts.length === 1
      ? accounts[0]
      : null;
  // Signed out or switched off here, while the push was on its way
  if (!account) return;
  const { userId } = account;

  // Nothing is unread any more: the account was read here or on another device, so even an event
  // push that raced with the read needs no notification and clears what is up.
  if (push.unread === 0) {
    await closeAccountNotifications(userId);
    return;
  }
  // Only a new unread count. The pusher asks not to get these, and there is nothing to show.
  if (!push.roomId || !push.eventId) return;

  const tag = roomTag(userId, push.roomId);
  const tab = await liveWindow(userId);
  if (tab) {
    if (tab.visibilityState !== 'visible') await waitForTabNotification(tag);
    return;
  }

  // Messages arriving together notify once. Some desktops (KDE Plasma) take an equal notification
  // that follows too soon for a flood, and remove both.
  if (Date.now() - (shownAt.get(tag) ?? 0) < BURST_MS) return;
  shownAt.set(tag, Date.now());

  // An unknown room may be an invite, so neither "message" nor a link into the room would be right
  const room = Object.hasOwn(account.rooms, push.roomId) ? account.rooms[push.roomId] : undefined;
  const text = room ? account.texts.message : account.texts.activity;
  await self.registration.showNotification(room?.name || 'Mudrix', {
    body: accounts.length > 1 ? `${text}\n${userId}` : text,
    icon: account.icon,
    tag,
    silent: account.silent,
    // A second message in the room replaces the first notification, and should be heard too
    renotify: !account.silent,
    data: {
      url: room ? `${BASE}${room.direct ? 'dm' : 'r'}/${encodeURIComponent(push.roomId)}` : BASE,
      userId,
    },
  });
}

async function onClick({ url = BASE, userId } = {}) {
  // The app's own notifications, shown through this worker, carry a path
  let target;
  try {
    target = new URL(url, BASE);
  } catch {
    target = new URL(BASE);
  }
  // A notification is only ever a way into Mudrix itself
  if (target.origin !== new URL(BASE).origin) target = new URL(BASE);
  const message = { type: 'pushOpen', url: target.href, userId };
  const windows = await appWindows();
  const answers = await Promise.all(windows.map((client) => ask(client, message, CLICK_ANSWER_MS)));
  const taker = windows.find((_, i) => answers[i] === true);
  if (taker) {
    await taker.focus();
    return;
  }
  if (userId) target.searchParams.set('account', userId);
  await self.clients.openWindow(target.href);
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('push', (event) => {
  let data = null;
  try {
    data = event.data?.json();
  } catch {
    // not from a homeserver
  }
  event.waitUntil(onPush(data));
});

self.addEventListener('pushsubscriptionchange', (event) => {
  // The page makes the new subscription: only it can tell the homeserver. Without an open tab,
  // that happens at the next start.
  event.waitUntil(
    appWindows().then((windows) =>
      windows.forEach((client) => client.postMessage({ type: 'pushChanged' }))
    )
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(onClick(event.notification.data ?? undefined));
});
