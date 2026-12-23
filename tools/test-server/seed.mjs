#!/usr/bin/env node
/**
 * Fills the test homeserver (up.mjs) with accounts, profiles, cosmetics, rooms, history and the
 * fixtures the parity checks in README.md use. Run once on fresh data; `npm run test-server:reset`
 * starts over.
 *
 *   node tools/test-server/seed.mjs        (or `npm run test-server:seed`)
 *
 * Every account's password is PASSWORD below - an obvious test value, not a secret. Sign in to
 * Mudrix with the homeserver URL from `.generated/env.json` and e.g. `ash` / PASSWORD.
 * Room keys for participants.mjs and the fixtures are written to `.generated/seed.json`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const generated = joinPath(here, '.generated');
let env;
try {
  env = JSON.parse(readFileSync(joinPath(generated, 'env.json'), 'utf8'));
} catch {
  console.error('No .generated/env.json. Start the stack first: npm run test-server');
  process.exit(1);
}
// Deliberately obvious: this server is a throwaway that only listens on this machine.
const PASSWORD = 'mudrix-test-password';
const NS = 'io.github.kapsikkum.mudrix';
/** The name earlier Mudrix versions wrote; set too, so an old build of the app shows the same profile. */
const LEGACY_NS = 'chat.mudrix';
/** How many rooms the R10 space fixture gets (a big space must not feel slow to expand). */
const SPACE_ROOMS = Number(process.env.MUDRIX_SEED_SPACE_ROOMS ?? 40);
/** S4's search phrase, and how many fixture messages contain it (two server pages of 30). */
const S4_SEARCH_TERM = 'parity needle';
const S4_SEARCH_MATCHES = 36;
/** S8's room image pack: its state key, display name, and the art it carries. */
const S8_PACK_KEY = 'parity-art';
const S8_PACK_NAME = 'Parity Art Pack';
/** Width of the zero-padded `m.space.child` order ("01".."40"), so string order is room order. */
const ORDER_WIDTH = Math.max(2, String(SPACE_ROOMS).length);
/** The state event that tags each fixture room with its name, so a re-run finds it again. */
const FIXTURE_STATE = `${NS}.test.fixture`;
const HS = env.homeserver;

// ── tiny PNG writer, for generated avatars ──
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A 256px avatar: a diagonal gradient between two colours with a soft glow in one corner. */
function avatarPng([r1, g1, b1], [r2, g2, b2], seed) {
  const size = 256;
  const raw = Buffer.alloc(size * (size * 3 + 1));
  const gx = 60 + ((seed * 53) % 140);
  const gy = 60 + ((seed * 97) % 140);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x += 1) {
      const t = (x + y) / (2 * size);
      const d = Math.hypot(x - gx, y - gy) / size;
      const glow = Math.max(0, 0.45 - d) * 1.6;
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = Math.min(255, r1 + (r2 - r1) * t + 255 * glow * 0.5);
      raw[o + 1] = Math.min(255, g1 + (g2 - g1) * t + 255 * glow * 0.5);
      raw[o + 2] = Math.min(255, b1 + (b2 - b1) * t + 255 * glow * 0.5);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ── Matrix client-server helpers ──
async function api(token, method, path, body, { raw, contentType } = {}) {
  const res = await fetch(`${HS}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': contentType ?? 'application/json' } : {}),
    },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = new Error(`${method} ${path}: ${res.status} ${text}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function register(username) {
  try {
    const first = await api(null, 'POST', '/_matrix/client/v3/register', {
      username,
      password: PASSWORD,
      inhibit_login: false,
    }).catch((e) => {
      if (e.status === 401) return e.body;
      throw e;
    });
    if (first.access_token) return first;
    return await api(null, 'POST', '/_matrix/client/v3/register', {
      username,
      password: PASSWORD,
      auth: {
        // Synapse (synapse.mjs) registers without a token
        ...(env.registrationToken
          ? { type: 'm.login.registration_token', token: env.registrationToken }
          : { type: 'm.login.dummy' }),
        session: first.session,
      },
    });
  } catch (e) {
    if (e.body?.errcode !== 'M_USER_IN_USE') throw e;
    return api(null, 'POST', '/_matrix/client/v3/login', {
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: username },
      password: PASSWORD,
      initial_device_display_name: 'test seed',
    });
  }
}

let txn = 0;
const enc = encodeURIComponent;
const send = (u, roomId, content, type = 'm.room.message') =>
  api(
    u.token,
    'PUT',
    `/_matrix/client/v3/rooms/${enc(roomId)}/send/${type}/seed${Date.now()}${(txn += 1)}`,
    content
  );
const text = (u, roomId, body, html, mentions) =>
  send(u, roomId, {
    msgtype: 'm.text',
    body,
    ...(html ? { format: 'org.matrix.custom.html', formatted_body: html } : {}),
    ...(mentions ? { 'm.mentions': { user_ids: mentions } } : {}),
  });
const join = (u, roomId) => api(u.token, 'POST', `/_matrix/client/v3/join/${enc(roomId)}`, {});
const leave = (u, roomId) =>
  api(u.token, 'POST', `/_matrix/client/v3/rooms/${enc(roomId)}/leave`, {});

/** Moves the account's read receipt and read marker to `eventId`. */
async function readUpTo(u, roomId, eventId) {
  await api(u.token, 'POST', `/_matrix/client/v3/rooms/${enc(roomId)}/read_markers`, {
    'm.fully_read': eventId,
    'm.read': eventId,
  });
}

/** Writes a room state event, replacing whatever the room had under that type and key. */
const setState = (u, roomId, type, stateKey, content) =>
  api(
    u.token,
    'PUT',
    `/_matrix/client/v3/rooms/${enc(roomId)}/state/${enc(type)}/${enc(stateKey)}`,
    content
  );

/** Uploads bytes and returns the `mxc://` URL they got. */
const upload = async (u, bytes, filename, contentType) => {
  const { content_uri: mxc } = await api(
    u.token,
    'POST',
    `/_matrix/media/v3/upload?filename=${enc(filename)}`,
    bytes,
    { raw: true, contentType }
  );
  return mxc;
};

/** A text message replying to `eventId`: clients draw the quoted preview from the relation. */
const reply = (u, roomId, eventId, body) =>
  send(u, roomId, {
    msgtype: 'm.text',
    body,
    'm.relates_to': { 'm.in_reply_to': { event_id: eventId } },
  });

/** A reply inside the thread on `rootId` (MSC3440), with the reply fallback clients expect. */
const threadReply = (u, roomId, rootId, body, mentions) =>
  send(u, roomId, {
    msgtype: 'm.text',
    body,
    ...(mentions ? { 'm.mentions': { user_ids: mentions } } : {}),
    'm.relates_to': {
      rel_type: 'm.thread',
      event_id: rootId,
      is_falling_back: true,
      'm.in_reply_to': { event_id: rootId },
    },
  });

const react = (u, roomId, eventId, key) =>
  send(
    u,
    roomId,
    { 'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key } },
    'm.reaction'
  );

/** An `m.image` message: `png` is the file itself. */
const image = async (u, roomId, png, filename) => {
  const url = await upload(u, png, filename, 'image/png');
  return send(u, roomId, {
    msgtype: 'm.image',
    body: filename,
    url,
    info: { mimetype: 'image/png', w: 256, h: 256, size: png.length },
  });
};

/**
 * Subscribes an account to a room's image pack, in both account data names clients read, so the
 * pack's cosmetic art is offered in Settings > Cosmetics.
 */
async function subscribePack(u, roomId, stateKey) {
  for (const type of ['im.ponies.emote_rooms', 'm.image_pack.rooms']) {
    const current = await api(
      u.token,
      'GET',
      `/_matrix/client/v3/user/${enc(u.id)}/account_data/${enc(type)}`
    ).catch(() => ({}));
    const rooms = { ...(current.rooms ?? {}) };
    rooms[roomId] = { ...(rooms[roomId] ?? {}), [stateKey]: {} };
    await api(u.token, 'PUT', `/_matrix/client/v3/user/${enc(u.id)}/account_data/${enc(type)}`, {
      ...current,
      rooms,
    });
  }
}

/**
 * Makes every message in a room notify, through a per-room push rule (an "all messages" room).
 * The N4 fixtures need a notification count that does not come from a mention; a plain message
 * in a public room does not notify on its own. Non-fatal: the run prints the counts it got.
 */
async function notifyEverything(u, roomId, ruleId) {
  await api(u.token, 'PUT', `/_matrix/client/v3/pushrules/global/override/${enc(ruleId)}`, {
    conditions: [{ kind: 'event_match', key: 'room_id', pattern: roomId }],
    actions: ['notify'],
    enabled: true,
  }).catch((e) => console.warn(`  ${u.user}: could not add push rule for ${roomId}: ${e.message}`));
}

async function profilePrefix() {
  const versions = await api(null, 'GET', '/_matrix/client/versions');
  const stable =
    versions.versions?.includes('v1.16') || versions.unstable_features?.['uk.tcpip.msc4133.stable'];
  return stable ? '/_matrix/client/v3' : '/_matrix/client/unstable/uk.tcpip.msc4133';
}

// ── the cast ──
const PEOPLE = [
  {
    user: 'ash',
    name: 'Ash',
    colours: [
      [94, 53, 177],
      [233, 30, 99],
    ],
    decoration: 'crown',
    nameplate: 'aurora',
    status: { emoji: '🎧', text: 'Listening to lo-fi' },
    bio: 'Testing Mudrix so you do not have to.',
    pronouns: 'they/them',
  },
  {
    user: 'juno',
    name: 'Juno',
    colours: [
      [0, 150, 136],
      [3, 169, 244],
    ],
    decoration: 'cat-ears',
    nameplate: 'sunset',
  },
  // No avatar: shows the mud mound placeholder.
  { user: 'theo', name: 'Theo', decoration: 'headphones' },
  {
    user: 'mira',
    name: 'Mira',
    colours: [
      [255, 152, 0],
      [244, 67, 54],
    ],
    decoration: 'halo',
    nameplate: 'ocean-waves',
  },
  {
    user: 'wren',
    name: 'Wren',
    colours: [
      [76, 175, 80],
      [205, 220, 57],
    ],
  },
  {
    user: 'sable',
    name: 'Sable',
    colours: [
      [33, 33, 33],
      [121, 85, 72],
    ],
    decoration: 'flame',
    nameplate: 'starry-night',
  },
];

const users = {};
const sessions = {};
const prefix = await profilePrefix();
for (const [i, p] of PEOPLE.entries()) {
  const login = await register(p.user);
  const u = { ...p, token: login.access_token, id: login.user_id };
  users[p.user] = u;
  sessions[p.user] = {
    user_id: login.user_id,
    access_token: login.access_token,
    device_id: login.device_id,
  };
  await api(u.token, 'PUT', `/_matrix/client/v3/profile/${enc(u.id)}/displayname`, {
    displayname: p.name,
  });
  if (p.colours) {
    const png = avatarPng(p.colours[0], p.colours[1], i + 1);
    const { content_uri: mxc } = await api(
      u.token,
      'POST',
      '/_matrix/media/v3/upload?filename=avatar.png',
      png,
      { raw: true, contentType: 'image/png' }
    );
    await api(u.token, 'PUT', `/_matrix/client/v3/profile/${enc(u.id)}/avatar_url`, {
      avatar_url: mxc,
    });
  }
  // Extended profile (MSC4133). Mudrix's own fields carry the current namespace and the one old
  // builds read; m.biography and m.pronouns are plain spec keys.
  const namespaced = {
    is_user: true,
    ...(p.decoration ? { avatar_decoration: p.decoration } : {}),
    ...(p.nameplate ? { nameplate: p.nameplate } : {}),
    ...(p.status ? { status: p.status } : {}),
  };
  const plain = {
    ...(p.bio ? { 'm.biography': [{ body: p.bio, mimetype: 'text/plain' }] } : {}),
    ...(p.pronouns ? { 'm.pronouns': [{ summary: p.pronouns, language: 'en' }] } : {}),
  };
  for (const [key, value] of Object.entries(namespaced)) {
    for (const ns of [NS, LEGACY_NS]) {
      await api(u.token, 'PUT', `${prefix}/profile/${enc(u.id)}/${enc(`${ns}.${key}`)}`, {
        [`${ns}.${key}`]: value,
      }).catch((e) => console.warn(`  ${p.user}: could not set ${ns}.${key}: ${e.message}`));
    }
  }
  for (const [key, value] of Object.entries(plain)) {
    await api(u.token, 'PUT', `${prefix}/profile/${enc(u.id)}/${enc(key)}`, {
      [key]: value,
    }).catch((e) => console.warn(`  ${p.user}: could not set ${key}: ${e.message}`));
  }
  console.log(`user ${u.id}`);
}

const { ash, juno, theo, mira, wren, sable } = users;
// Written before the rooms so the bots (and tools/parity) can sign in even if a later step fails.
writeFileSync(joinPath(generated, 'sessions.json'), `${JSON.stringify(sessions, null, 2)}\n`);
const marker = await api(
  ash.token,
  'GET',
  `/_matrix/client/v3/user/${enc(ash.id)}/account_data/${NS}.test.seeded`
).catch(() => null);
if (marker?.done) {
  console.log('Rooms were already seeded; run `npm run test-server:reset` to start over.');
  writeFileSync(joinPath(generated, 'sessions.json'), `${JSON.stringify(sessions, null, 2)}\n`);
  process.exit(0);
}

/** Fixture rooms from an earlier, interrupted run; they are reused and get nothing new. */
const existing = await findFixtures(ash);
if (existing.size > 0) console.log(`Reusing ${existing.size} fixture room(s) from an earlier run.`);
/** Rooms this run created (by room id). Rooms it found from an earlier run get no new messages. */
const created = new Set();

const fixtureTag = (key) => ({ type: FIXTURE_STATE, state_key: '', content: { key } });

async function joinedRoomIds(u) {
  const { joined_rooms: ids } = await api(u.token, 'GET', '/_matrix/client/v3/joined_rooms');
  return ids;
}

/** The fixture rooms `u` is in, by key. A room without the tag was not made by this seed. */
async function findFixtures(u) {
  const found = new Map();
  for (const roomId of await joinedRoomIds(u)) {
    const tag = await api(
      u.token,
      'GET',
      `/_matrix/client/v3/rooms/${enc(roomId)}/state/${enc(FIXTURE_STATE)}/`
    ).catch((e) => {
      if (e.status === 404) return null;
      throw e;
    });
    if (tag?.key) found.set(tag.key, roomId);
  }
  return found;
}

async function makeRoom(owner, key, body) {
  const { room_id: roomId } = await api(owner.token, 'POST', '/_matrix/client/v3/createRoom', {
    ...body,
    initial_state: [...(body.initial_state ?? []), fixtureTag(key)],
  });
  created.add(roomId);
  return roomId;
}

async function dm(a, b) {
  const key = `dm with ${b.user}`;
  if (existing.has(key)) return existing.get(key);
  // A DM with this person made some other way (or before the tags) is reused, not doubled.
  const direct = await api(
    a.token,
    'GET',
    `/_matrix/client/v3/user/${enc(a.id)}/account_data/m.direct`
  ).catch(() => ({}));
  const joinedIds = new Set(await joinedRoomIds(a));
  const reuse = (direct[b.id] ?? []).find((id) => joinedIds.has(id));
  if (reuse) return reuse;
  const roomId = await makeRoom(a, key, {
    preset: 'trusted_private_chat',
    is_direct: true,
    invite: [b.id],
  });
  await join(b, roomId);
  for (const [me, other] of [
    [a, b],
    [b, a],
  ]) {
    const current = await api(
      me.token,
      'GET',
      `/_matrix/client/v3/user/${enc(me.id)}/account_data/m.direct`
    ).catch(() => ({}));
    current[other.id] = [...(current[other.id] ?? []), roomId];
    await api(
      me.token,
      'PUT',
      `/_matrix/client/v3/user/${enc(me.id)}/account_data/m.direct`,
      current
    );
  }
  return roomId;
}

async function room(owner, name, members, extra = {}) {
  if (existing.has(name)) return existing.get(name);
  const roomId = await makeRoom(owner, name, {
    preset: 'public_chat',
    name,
    // Like Element: anyone in the room may join its calls.
    power_level_content_override: {
      events: { 'org.matrix.msc3401.call.member': 0, 'org.matrix.msc3401.call': 0 },
    },
    ...extra,
  });
  for (const m of members) if (m !== owner) await join(m, roomId);
  return roomId;
}

/** `order` is 1-based; written zero-padded so that string order matches room order. */
async function spaceChild(owner, spaceId, childId, order) {
  await api(
    owner.token,
    'PUT',
    `/_matrix/client/v3/rooms/${enc(spaceId)}/state/m.space.child/${enc(childId)}`,
    {
      via: [env.serverName],
      suggested: true,
      order: String(order).padStart(ORDER_WIDTH, '0'),
    }
  );
}

// ── DMs and group rooms (README screenshots, calls, rich timeline) ──
const dmJuno = await dm(ash, juno);
if (created.has(dmJuno)) {
  await text(juno, dmJuno, 'are we still on for tonight?');
  await text(ash, dmJuno, 'yes! bringing snacks 🍿');
  const q = await text(juno, dmJuno, 'perfect, I will set up the call');
  await send(
    ash,
    dmJuno,
    { 'm.relates_to': { rel_type: 'm.annotation', event_id: q.event_id, key: '💜' } },
    'm.reaction'
  );
}

const dmTheo = await dm(ash, theo);
if (created.has(dmTheo)) {
  await text(theo, dmTheo, 'did you see the new sound packs?');
  await text(ash, dmTheo, 'the NES one is so good');
}

const everyone = [juno, theo, mira, wren, sable];
const general = await room(ash, 'general', everyone, { topic: 'Say hi 👋' });
const art = await room(ash, 'art-dump', everyone, { topic: 'Show us what you made' });
const voice = await room(ash, 'Hangout', everyone, {
  creation_content: { type: 'org.matrix.msc3417.call' },
  initial_state: [{ type: 'org.matrix.msc3401.call', state_key: '', content: {} }],
});
const space = await room(ash, 'Mud Club', everyone, {
  creation_content: { type: 'm.space' },
  topic: 'A test space for Mudrix',
});
for (const [i, child] of [general, art, voice].entries()) {
  await spaceChild(ash, space, child, i + 1);
}

if (created.has(general)) {
  const chat = [
    [mira, 'morning everyone ☀️'],
    [wren, 'morning! who is around for a call later?'],
    [sable, 'me, after 6'],
    [juno, 'same. testing the new call layout'],
    [theo, 'my avatar is still a mud blob 😅'],
    [ash, 'it suits you'],
    [
      mira,
      '```js\nconsole.log("hello from Mudrix");\n```',
      '<pre><code class="language-js">console.log("hello from Mudrix");\n</code></pre>',
    ],
    [wren, 'see you in Hangout at 6 then'],
  ];
  let last;
  for (const [who, body, html] of chat) last = await text(who, general, body, html);
  for (const [who, key] of [
    [ash, '👍'],
    [juno, '👍'],
    [sable, '🎉'],
  ]) {
    await send(
      who,
      general,
      { 'm.relates_to': { rel_type: 'm.annotation', event_id: last.event_id, key } },
      'm.reaction'
    );
  }
}
if (created.has(art)) {
  await text(sable, art, 'new wallpaper, thoughts?');
  await text(mira, art, 'the colours 😍');
}

// ── R8: what counts as a direct message ──
/** A DM whose other member left: the m.direct entry stays, so it must still read as a DM. */
const dmLeft = await dm(ash, sable);
if (created.has(dmLeft)) {
  await text(sable, dmLeft, 'goodnight!');
  await leave(sable, dmLeft);
}
/** A named two-person room that was never a DM: no is_direct, no m.direct entry. */
const pairNamed = await room(ash, 'Two people, not a DM', [juno]);
/** An unnamed two-person room: the old JavaScript client guessed "DM", the core does not. */
const unnamedKey = 'unnamed two-person room';
const pairUnnamed =
  existing.get(unnamedKey) ?? (await makeRoom(ash, unnamedKey, { preset: 'public_chat' }));
if (created.has(pairUnnamed)) await join(juno, pairUnnamed);

// ── N4: unread and mention counts ──
// Each fixture room starts with a message ash has already read, so the counts below are exactly
// the messages that follow it. "ash" is the viewer in the README scenarios.
const n4 = {};

const unread = await room(ash, 'n4 unread (3 messages)', [juno]);
if (created.has(unread)) {
  await notifyEverything(ash, unread, 'mudrix-n4-unread');
  const anchor = await text(ash, unread, 'read up to here');
  await readUpTo(ash, unread, anchor.event_id);
  for (const body of ['one', 'two', 'three']) await text(juno, unread, body);
}
n4.unread = unread;

const mention = await room(ash, 'n4 mention', [juno, wren]);
if (created.has(mention)) {
  await notifyEverything(ash, mention, 'mudrix-n4-mention');
  const anchor = await text(ash, mention, 'read up to here');
  await readUpTo(ash, mention, anchor.event_id);
  await text(juno, mention, 'the build is green again');
  await text(juno, mention, `${ash.id} can you look at the badge?`, undefined, [ash.id]);
  await text(wren, mention, 'and at the spacing?');
}
n4.mention = mention;

const thread = await room(ash, 'n4 thread', [juno]);
if (created.has(thread)) {
  await notifyEverything(ash, thread, 'mudrix-n4-thread');
  const anchor = await text(ash, thread, 'thread root');
  await readUpTo(ash, thread, anchor.event_id);
  await send(
    juno,
    thread,
    {
      msgtype: 'm.text',
      body: 'a reply in the thread',
      'm.relates_to': {
        rel_type: 'm.thread',
        event_id: anchor.event_id,
        is_falling_back: true,
        'm.in_reply_to': { event_id: anchor.event_id },
      },
    },
    'm.room.message'
  );
  await send(
    juno,
    thread,
    {
      msgtype: 'm.text',
      body: `${ash.id} and one that mentions you`,
      'm.mentions': { user_ids: [ash.id] },
      'm.relates_to': {
        rel_type: 'm.thread',
        event_id: anchor.event_id,
        is_falling_back: true,
        'm.in_reply_to': { event_id: anchor.event_id },
      },
    },
    'm.room.message'
  );
}
n4.thread = thread;

/** Membership and call events after the read marker: none of them may count as unread. */
const quiet = await room(ash, 'n4 quiet (join/leave/call only)', [juno]);
if (created.has(quiet)) {
  await text(juno, quiet, 'nothing to see here');
  const quietAnchor = await text(ash, quiet, 'read up to here');
  await readUpTo(ash, quiet, quietAnchor.event_id);
  await leave(juno, quiet);
  await join(juno, quiet);
  // The same state key shape the clients use for a call membership (MSC3401, legacy `_` prefix).
  const callStateKey = `_${juno.id}_${sessions.juno.device_id}_m.call`;
  await api(
    juno.token,
    'PUT',
    `/_matrix/client/v3/rooms/${enc(quiet)}/state/org.matrix.msc3401.call.member/${enc(callStateKey)}`,
    {
      application: 'm.call',
      call_id: '',
      scope: 'm.room',
      device_id: sessions.juno.device_id,
      foci_preferred: [],
      created_ts: Date.now(),
    }
  );
  await api(
    juno.token,
    'PUT',
    `/_matrix/client/v3/rooms/${enc(quiet)}/state/org.matrix.msc3401.call.member/${enc(callStateKey)}`,
    {}
  );
}
n4.quiet = quiet;

/** Everything read: the "mark unread" half of the scenario starts from a zero badge here. */
const readDemo = await room(ash, 'n4 read (mark unread from here)', [juno]);
if (created.has(readDemo)) {
  await notifyEverything(ash, readDemo, 'mudrix-n4-read');
  const readAnchor = await text(juno, readDemo, 'all caught up');
  await readUpTo(ash, readDemo, readAnchor.event_id);
}
n4.read = readDemo;

// ── S1-S8: fixtures for the feature scenarios (README "Feature scenarios") ──
// "ash" is the viewer in every scenario; "juno" is the account the steps drive from a second
// client. Rooms start with no unread of their own unless the scenario says otherwise.

// S1: replies, edits, deletions and reactions.
const s1Chat = await room(ash, 's1 chat', [juno], { topic: 'Replies, edits and reactions' });
if (created.has(s1Chat)) {
  await text(juno, s1Chat, 'welcome to S1: reply, edit me, then delete me');
  const replyTarget = await text(ash, s1Chat, 'this message has a reply under it');
  await reply(juno, s1Chat, replyTarget.event_id, 'a reply with a quoted preview');
  const oneReaction = await text(juno, s1Chat, 'one reaction on this line shows no number');
  await react(ash, s1Chat, oneReaction.event_id, '👍');
  const twoReactions = await text(juno, s1Chat, 'two reactions on this line show a count');
  await react(ash, s1Chat, twoReactions.event_id, '🎉');
  await react(juno, s1Chat, twoReactions.event_id, '🎉');
  const last = await text(ash, s1Chat, 'edit this line during the scenario');
  await readUpTo(ash, s1Chat, last.event_id);
}

// S2: a thread on a root ash has read; its replies must not badge the room.
const s2Thread = await room(ash, 's2 thread', [juno], { topic: 'Threads and the Inbox' });
if (created.has(s2Thread)) {
  await notifyEverything(ash, s2Thread, 'mudrix-s2-thread');
  const root = await text(ash, s2Thread, 'thread root: what should the thread test cover?');
  await readUpTo(ash, s2Thread, root.event_id);
  await threadReply(juno, s2Thread, root.event_id, 'first reply from Juno');
  await threadReply(juno, s2Thread, root.event_id, `${ash.id} second reply, with a mention`, [
    ash.id,
  ]);
}

// S3: uploads land here; one image and a line to read first.
const s3Media = await room(ash, 's3 media', [juno], { topic: 'Images, video, files and voice' });
if (created.has(s3Media)) {
  await image(juno, s3Media, avatarPng([255, 87, 34], [255, 193, 7], 21), 'parity-photo.png');
  const last = await text(
    juno,
    s3Media,
    'upload an image, a video or file, then a voice message below'
  );
  await readUpTo(ash, s3Media, last.event_id);
}

// S4: many matches for one phrase, so a room search has two server pages.
const s4Search = await room(ash, 's4 search', [juno], { topic: 'Search paging fixture' });
if (created.has(s4Search)) {
  for (let i = 1; i <= S4_SEARCH_MATCHES - 1; i += 1) {
    await text(juno, s4Search, `${S4_SEARCH_TERM} ${String(i).padStart(2, '0')}`);
  }
  const last = await text(ash, s4Search, `${S4_SEARCH_TERM} from ash, the newest match`);
  await readUpTo(ash, s4Search, last.event_id);
}

// S5: one room mention, one plain message, and one unread thread on a read root.
const s5Inbox = await room(ash, 's5 inbox', [juno, wren], { topic: 'Mentions and threads' });
if (created.has(s5Inbox)) {
  await notifyEverything(ash, s5Inbox, 'mudrix-s5-inbox');
  const root = await text(ash, s5Inbox, 'thread root for the Inbox');
  await readUpTo(ash, s5Inbox, root.event_id);
  await text(wren, s5Inbox, 'a plain message after the read marker');
  await text(juno, s5Inbox, `${ash.id} this mention belongs in Mentions`, undefined, [ash.id]);
  await threadReply(juno, s5Inbox, root.event_id, 'a thread reply after the marker');
  await threadReply(juno, s5Inbox, root.event_id, `${ash.id} and a thread mention`, [ash.id]);
}

// S6: the scenario sends the messages, so the room starts read and quiet.
const s6Notify = await room(ash, 's6 notifications', [juno], { topic: 'Notification fixtures' });
if (created.has(s6Notify)) {
  await notifyEverything(ash, s6Notify, 'mudrix-s6-notifications');
  const anchor = await text(ash, s6Notify, 'read up to here; anything sent now notifies');
  await readUpTo(ash, s6Notify, anchor.event_id);
}

// S8: a room image pack with one decoration and one nameplate, subscribed by both accounts.
const s8Pack = await room(ash, 's8 cosmetic pack', [juno], {
  topic: 'A room image pack with cosmetic art',
});
const s8PackState = await api(
  ash.token,
  'GET',
  `/_matrix/client/v3/rooms/${enc(s8Pack)}/state/m.room.image_pack/${enc(S8_PACK_KEY)}`
).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
if (!s8PackState) {
  const decorationUrl = await upload(
    ash,
    avatarPng([255, 64, 129], [255, 214, 0], 22),
    'parity-sparkle.png',
    'image/png'
  );
  const nameplateUrl = await upload(
    ash,
    avatarPng([30, 144, 255], [138, 43, 226], 23),
    'parity-nameplate.png',
    'image/png'
  );
  await setState(ash, s8Pack, 'm.room.image_pack', S8_PACK_KEY, {
    pack: {
      display_name: S8_PACK_NAME,
      usage: ['avatar_decoration', 'nameplate'],
      attribution: 'Mudrix test fixtures',
    },
    images: {
      'parity-sparkle': {
        url: decorationUrl,
        body: 'Parity Sparkle',
        mimetype: 'image/png',
        usage: ['avatar_decoration'],
      },
      'parity-nameplate': {
        url: nameplateUrl,
        body: 'Parity Nameplate',
        mimetype: 'image/png',
        usage: ['nameplate'],
        info: { palette: '120, 80, 255' },
      },
    },
  });
}
await subscribePack(ash, s8Pack, S8_PACK_KEY);
await subscribePack(juno, s8Pack, S8_PACK_KEY);

// ── R10: a space with many rooms, to time the hierarchy load ──
const bigSpace = await room(ash, 'Parity Space', [juno], {
  creation_content: { type: 'm.space' },
  topic: `A space with ${SPACE_ROOMS} rooms, for the space hierarchy check`,
});
const categories = [];
for (const [i, label] of [
  'Parity Category A',
  'Parity Category B',
  'Parity Category C',
].entries()) {
  const category = await room(ash, label, [], { creation_content: { type: 'm.space' } });
  await spaceChild(ash, bigSpace, category, i + 1);
  categories.push(category);
}
console.log(`making or finding ${SPACE_ROOMS} rooms under Parity Space...`);
for (let i = 0; i < SPACE_ROOMS; i += 1) {
  const name = `parity-room-${String(i + 1).padStart(2, '0')}`;
  const child = await room(ash, name, []);
  await spaceChild(ash, categories[i % categories.length], child, i + 1);
  if ((i + 1) % 10 === 0) console.log(`  ${i + 1}/${SPACE_ROOMS}`);
}

await api(
  ash.token,
  'PUT',
  `/_matrix/client/v3/user/${enc(ash.id)}/account_data/${NS}.test.seeded`,
  { done: true }
);

const summary = {
  password: PASSWORD,
  users: Object.fromEntries(Object.values(users).map((u) => [u.user, u.id])),
  rooms: {
    dmJuno,
    dmTheo,
    dmLeft,
    pairNamed,
    pairUnnamed,
    general,
    art,
    voice,
    space,
    unread,
    mention,
    thread,
    quiet,
    readDemo,
    s1Chat,
    s2Thread,
    s3Media,
    s4Search,
    s5Inbox,
    s6Notify,
    s8Pack,
    bigSpace,
    ...Object.fromEntries(categories.map((id, i) => [`bigSpaceCategory${i + 1}`, id])),
  },
  fixtures: {
    n4: {
      viewer: ash.id,
      unread: { room: unread, expectedNotifications: 3, expectedMentions: 0 },
      mention: { room: mention, expectedNotifications: 3, expectedMentions: 1 },
      thread: { room: thread, expectedNotifications: 2, expectedMentions: 1 },
      quiet: { room: quiet, expectedNotifications: 0, expectedMentions: 0 },
      read: { room: readDemo, expectedNotifications: 0, expectedMentions: 0 },
    },
    r8: {
      viewer: ash.id,
      dms: [dmJuno, dmTheo, dmLeft],
      notDms: [pairNamed, pairUnnamed, general],
      partnerLeft: dmLeft,
    },
    r10: {
      viewer: ash.id,
      space: bigSpace,
      categories,
      roomCount: SPACE_ROOMS,
    },
    s1: {
      viewer: ash.id,
      actor: juno.id,
      room: s1Chat,
    },
    s2: {
      viewer: ash.id,
      actor: juno.id,
      room: s2Thread,
      threadReplies: 2,
      expectedNotifications: 0,
    },
    s3: {
      viewer: ash.id,
      actor: juno.id,
      room: s3Media,
    },
    s4: {
      viewer: ash.id,
      actor: juno.id,
      room: s4Search,
      term: S4_SEARCH_TERM,
      matches: S4_SEARCH_MATCHES,
      pageSize: 30,
    },
    s5: {
      viewer: ash.id,
      actors: [juno.id, wren.id],
      room: s5Inbox,
      expectedNotifications: 2,
      expectedMentions: 1,
      threadReplies: 2,
    },
    s6: {
      viewer: ash.id,
      actor: juno.id,
      room: s6Notify,
    },
    s7: {
      viewer: ash.id,
      actor: juno.id,
      voiceRoom: voice,
      dm: dmJuno,
    },
    s8: {
      viewer: ash.id,
      actor: juno.id,
      packRoom: s8Pack,
      packStateKey: S8_PACK_KEY,
      packName: S8_PACK_NAME,
      subscribers: [ash.id, juno.id],
    },
    s9: {
      viewer: ash.id,
      syncedSettingsEvent: `${NS}.settings`,
    },
  },
};
writeFileSync(joinPath(generated, 'seed.json'), `${JSON.stringify(summary, null, 2)}\n`);
writeFileSync(joinPath(generated, 'sessions.json'), `${JSON.stringify(sessions, null, 2)}\n`);

// ── what the homeserver thinks the fixtures are, for the README's expected results ──
const sync = await api(ash.token, 'GET', '/_matrix/client/v3/sync?timeout=0');
const joined = sync.rooms?.join ?? {};
const counts = (roomId) => {
  const unreadNotifications = joined[roomId]?.unread_notifications;
  if (!unreadNotifications) return 'not in the sync response (0 unread)';
  return `${unreadNotifications.notification_count ?? 0} notification(s), ${unreadNotifications.highlight_count ?? 0} highlight(s)`;
};
console.log('\nFixture state as ash sees it after seeding (server-side notification counts):');
for (const [name, roomId] of Object.entries({
  unread,
  mention,
  thread,
  quiet,
  read: readDemo,
  s5: s5Inbox,
  s6: s6Notify,
})) {
  console.log(`  ${name.padEnd(8)} ${counts(roomId)}`);
}
console.log(
  'Note: the app counts mentions itself from the loaded messages (m.mentions), so the server’s\n' +
    'highlight count is not what the mention marker shows.'
);
const direct = sync.account_data?.events?.find((e) => e.type === 'm.direct')?.content ?? {};
console.log(
  `R8: m.direct lists ${Object.keys(direct).length} user(s): ${Object.keys(direct).join(', ')}`
);
console.log(`R10: Parity Space has ${SPACE_ROOMS} rooms in ${categories.length} categories.`);
console.log(
  `S4: s4 search has ${S4_SEARCH_MATCHES} matches for "${S4_SEARCH_TERM}" (server pages of 30).`
);
console.log(
  `S8: image pack "${S8_PACK_NAME}" covers ash and juno; its art hides when showCosmeticPacks is off.`
);
console.log(
  `\nSeeded. Sign in as ash / ${PASSWORD} with the server ${env.host}:6167\n` +
    `(web: http://localhost:5180/welcome/${env.host}:6167).`
);
