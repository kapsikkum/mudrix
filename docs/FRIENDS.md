# Friends (#443)

A friendship is an ordinary Matrix room whose two memberships are the whole state.
No Mudrix code and no server change are needed to take part: everything below is
plain Client-Server API calls. A client that claims to support friend requests
promises to:

1. Show an invite with the friendship room type as a friend request, and check
   the room after joining (below).
2. Create the room with the type and power levels below, and read the friendship
   from the membership as in the state machine.
3. Withdraw, leave and forget in the order given below, and resolve duplicates
   by the same rule.
4. Respect the switch in account data (below).
5. Hide these rooms, and use the DM link only as a hint.

## Names

| Purpose                                             | Name                                              |
| --------------------------------------------------- | ------------------------------------------------- |
| Room type (`m.room.create` content `type`)          | `io.github.kapsikkum.mudrix.friendship`           |
| Link to the DM (state event, key `""`)              | `io.github.kapsikkum.mudrix.friendship.dm`        |
| Takes friend requests (public profile field)        | `io.github.kapsikkum.mudrix.friend_requests_open` |
| The switch (private account data)                   | `io.github.kapsikkum.mudrix.friend_requests`      |
| Mudrix user (public profile field, already existed) | `io.github.kapsikkum.mudrix.is_user`              |

`is_user` says nothing about friend requests. It only helps wording for the
unknown case below ("They may need to update Mudrix." vs "Their app may not
support friend requests."). It is never a gate.

## Who can get a request

Clients that support friend requests say so in the account's public profile,
with `friend_requests_open` set to the JSON boolean `true` or `false`:

| `friend_requests_open`                        | Add friend                                                                                                        |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `true`                                        | Sends the request                                                                                                 |
| `false`                                       | Not offered, with a line saying they aren't taking friend requests. If they already asked you, Accept still shows |
| Missing, not a boolean, or profile unreadable | Asks first, because they may only see a plain room invite. Sends it if confirmed                                  |

- Missing is not a no. The homeserver may not support extended profile fields,
  or may not share profiles with other servers.
- Read the field again when sending (`GET /_matrix/client/v3/profile/{userId}`),
  not from a UI profile cache — some clients cache profiles for 60 seconds.
- The field only decides what to offer. An incoming request is recognised by
  its room type, whatever the sender's profile says.

Sending to yourself is invalid. Sending to a user you ignore fails with an
"unblock them first" error. Mudrix checks these, and the already-friends /
already-pending shortcuts under [Creating a request](#creating-a-request),
before it reads the profile at all.

## The switch

The switch itself is private account data, per account, synced to your other
devices:

```json
{
  "type": "io.github.kapsikkum.mudrix.friend_requests",
  "content": { "open": false }
}
```

Written with `PUT /_matrix/client/v3/user/{userId}/account_data/io.github.kapsikkum.mudrix.friend_requests`.
It gets its own event instead of a key in a settings blob, so other clients can
use it and "Sync settings across devices" doesn't split it.

- **Default:** on. Missing content, or `open` missing or not a boolean, counts
  as on. A client never turns it on by itself once it says `false`; reconciling
  (below) only ever rewrites the profile copy, never the switch.
- **Effective state:** `open && !"Block all invites"`. "Block all invites" is
  MSC4380 invite-permission account data — the stable type
  `m.invite_permission_config` and/or the unstable
  `org.matrix.msc4380.invite_permission_config`, as the server advertises —
  and it is on exactly when a checked copy's content has
  `default_action` `"block"`.
  Enabling it therefore also blocks friend requests at the homeserver (the
  invite never arrives; the sender gets the usual invite-blocked error) and
  the profile field below goes `false`. Turning it back off reopens requests
  only if the switch itself is on.
- **Public copy:** `friend_requests_open` in your own profile is the effective
  state as a bare JSON boolean (`PUT .../profile/{userId}/io.github.kapsikkum.mudrix.friend_requests_open`
  with body `true` or `false`). Compare and rewrite it at startup, whenever
  either account-data event changes, and after toggling "Block all invites".
  If the server doesn't allow the field, the switch still works and others
  see "missing" (unknown). Not being able to publish it is not an error worth
  failing on.
- **While off:** the field can't stop anyone from sending an invite, so decline
  incoming requests without showing or notifying them. The sender sees an
  ordinary decline. Their client may still get a push for a moment, see
  [Notifications](#notifications).
- **Turning it off** declines waiting incoming requests too, because another
  device can't tell which came first; clients should warn about that before
  the switch goes off. Friends, requests you sent, and sending new
  ones all stay. A request from someone you have already asked counts as their
  yes and is **not** declined unseen (see [Simultaneous requests](#simultaneous-requests)).

## Creating a request

Two calls, in this order. Creating first means a refused invite leaves no room
behind and the error can name the room; creating with `invite` in the same call
fails on "Block all invites" but leaves an empty room.

```json
{
  "preset": "private_chat",
  "is_direct": false,
  "creation_content": {
    "type": "io.github.kapsikkum.mudrix.friendship",
    "m.federate": true
  },
  "power_level_content_override": {
    "events_default": 100,
    "state_default": 100,
    "invite": 100,
    "kick": 50,
    "ban": 50,
    "redact": 50,
    "events": {
      "io.github.kapsikkum.mudrix.friendship.dm": 0,
      "m.room.tombstone": 150
    }
  },
  "initial_state": [
    {
      "type": "m.room.history_visibility",
      "state_key": "",
      "content": { "history_visibility": "invited" }
    },
    { "type": "m.room.guest_access", "state_key": "", "content": { "guest_access": "forbidden" } }
  ]
}
```

`POST /_matrix/client/v3/createRoom`, then invite separately:

```json
{ "user_id": "@friend:example.org", "reason": "Friend request" }
```

`POST /_matrix/client/v3/rooms/{roomId}/invite`. The `reason` is what clients
that don't know the room type can show. If the invite fails, leave and forget
the empty room and surface the error.

Deliberately in that shape:

- `private_chat`, not `trusted_private_chat`. The trusted preset gives both
  people equal power, and Matrix only lets you kick or ban someone with less
  power than you — so neither cancelling nor blocking could ever work. With
  the levels above, the creator can withdraw the invite and end the room
  (kick/ban 50), the invitee can't post (`events_default` 100), can't pull in
  a third person (`invite` 100, and holds no kick/ban power over the creator),
  and can still set the DM link (level 0 in `events`).
- No `invite` in the create call, no name, avatar, topic or
  `m.room.encryption`. Nothing private is stored in the room. A server that
  forces encryption may add it; harmless.
- Leave `users` out of the power levels: room version 12 rejects the creator
  there. Don't set `room_version`.
- Never add the room to `m.direct`. It is not a DM.

Send semantics, resolved per person (never per room): already friends → do
nothing, return the existing room; we already asked → do nothing, return that
room; they already asked us → accept instead (their request is their yes);
otherwise read their profile field fresh (above) and create as here. `no`
always fails; `unknown` fails unless the user confirmed sending anyway.

After a successful invite, tag your own copy `m.lowpriority` and mute the room
(see [Notifications](#notifications)). Both are best-effort and per-user: each
side tags and mutes its own copy, and a failure must never undo the invite.

## Reading the membership

One friendship per person is worked out from `m.room.member` in _every_
friendship room shared with them, so you need complete member lists, not the
lazy-loaded ones. Sliding sync with `$LAZY`/`$ME` does not deliver the other
person's membership here — a friendship room has no messages to anchor lazy
loading, and the test returned only your own member event.

For a plain client the simple way is to fetch full state per claimed room
(e.g. `GET /_matrix/client/v3/rooms/{roomId}/state`, or the member events).
Mudrix instead runs a second sliding-sync list over joined rooms:

```json
{
  "filters": { "room_types": ["io.github.kapsikkum.mudrix.friendship"], "is_invite": false },
  "required_state": [
    ["m.room.create", ""],
    ["m.room.member", "*"],
    ["io.github.kapsikkum.mudrix.friendship.dm", ""]
  ]
}
```

Take incoming requests from the normal room list (invites), not from that
second list: an invite there already carries the room type and the sender,
and at least one server (tuwunel) applies the room-type filter to invites by
looking the type up in state it doesn't have yet, which would drop the
request. Check the type in the client anyway, in case a server ignores the
filter.

An invite's stripped state is unsigned display data only: the inviter stands
in as the other member, joined, because that is who sent the invite. It can
show a pending request; it can never validate a room for hiding or clean
anything up.

## State machine

A joined room must first pass validation before its memberships mean anything:

- `m.room.create` type is the friendship type (missing create → unknown;
  another type → not a friendship);
- source is real joined state, not an invite snapshot;
- member list is known complete (missing members → unknown);
- `m.room.join_rules` is `invite` (missing → unknown; anything else → not a
  friendship, anyone could walk in);
- exactly two distinct members with events: your own event present, the other
  person present (only you → not a friendship; a third person or second
  inviter → not a friendship, show it as an ordinary room).

Then, from (self, other) memberships in a validated joined room:

| Self                                                                 | Other                                   | Meaning                         | What the client does                                                                                                                                                                                |
| -------------------------------------------------------------------- | --------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `join`                                                               | `invite`                                | Outgoing pending                | Show "Request sent"                                                                                                                                                                                 |
| `invite`                                                             | `join`                                  | Incoming pending                | Show on the Friends page and in the Inbox's invites; Accept or Decline                                                                                                                              |
| `join`                                                               | `join`                                  | Mutual friends                  | Show as a friend                                                                                                                                                                                    |
| `join`                                                               | `leave`                                 | Declined or unfriended          | Leave and forget. The membership before the leave (`prev_content`) says which: `invite` = declined, `join` = unfriended. The clean-up is identical either way, and you never notify about a decline |
| `leave`                                                              | `invite`                                | Cancelled badly                 | A supporting client never leaves it like this (see Cancel). If seen, forget only                                                                                                                    |
| `leave`                                                              | `join`                                  | You declined or unfriended      | Forget. The other side cleans up its own copy                                                                                                                                                       |
| `leave`                                                              | `leave`                                 | Over                            | Forget                                                                                                                                                                                              |
| `ban` on either side                                                 |                                         | Blocked (ended)                 | Forget; if you are still joined/invited, leave and forget (see [Blocking](#blocking))                                                                                                               |
| `invite`                                                             | unknown or gone                         | Sender left without withdrawing | Not visible via invite state. If accepting fails, say the request is no longer available and decline it                                                                                             |
| `join`                                                               | no event (complete list)                | Invite never landed             | Mudrix code: not a friendship, untouched (see differences)                                                                                                                                          |
| `join`                                                               | not loaded yet                          | Unknown                         | Wait. Never clean up, and never hide, on missing data                                                                                                                                               |
| any                                                                  | more than 2 people, or a second inviter | Not a friendship                | Show as an ordinary room                                                                                                                                                                            |
| `knock`, or any membership this version doesn't know, on either side |                                         | Unknown                         | Wait; no status, no clean-up                                                                                                                                                                        |

Clean-up actions, always in this order and safe to repeat (already left or
already gone counts as done; run once per room at a time):

- **Cancel** (our outgoing pending): `POST .../rooms/{roomId}/kick` for the
  invited person, then `POST .../leave`, then `POST .../forget`. Leaving
  alone strands the invite with them, unacceptably pending and unjoinable.
  Mudrix sends kick reason `"Friend request withdrawn"`.
- **Decline** (their incoming pending): leave, then forget. The sender is told
  nothing: no message, no kick, no ban. Their request simply stops being
  pending on our side, and they see their invite unanswered until their own
  client cleans it up. Mudrix's automatic clean-up may leave first and forget
  on a later round once the room classifies as ended; the end state is the same.
- **Remove friend** (mutual): leave, then forget. The other side sees our
  `leave` and does the same on its copy.
- **Already ended** (we left, or either side banned): forget only.
- **Unknown / not a friendship:** nothing.

Manual actions (decline, cancel, remove, block) attempt every room for that
person and return the first failure rather than reporting success for a room
that is still there. Automatic clean-up logs the failure and retries on a
later round. An unknown room blocks nothing but itself: the person's status
and clean-ups in other, fully-known rooms still apply.

## Accepting

Join the (smallest, if duplicated) incoming room, then check the **real** room
from server-fetched state before anything may hide it: type right, invite-only,
nobody but the two of you, the other person is the one you accepted, and both
of you have actually joined. An invite's stripped state isn't signed and may
be wrong; without this check someone could use the type to hide a room you
never agreed to.

Mudrix is stricter than the issue text here: our own join not yet visible in
the fetched state is `unknown`, not a pass. On any failure the room stays
joined and visible as an ordinary room, no tag/mute is applied, and the user
is told why. On success, tag and mute (below), then the room may be hidden;
duplicates resolve as below.

## Blocking

Blocking is `m.ignored_user_list` plus ending the friendship, **not a ban**.
Only one side could ever ban, a ban tells the other person, and it protects
one room only, while re-friending makes a new one.

- Block: ignore the user (`POST /_matrix/client/v3/user/{userId}/ignore`, or
  the `m.ignored_user_list` account data), then end every friendship room with
  them by class: withdraw an outgoing invite, decline an incoming one, leave
  and forget a mutual one, forget an already-ended one.
- Ignoring someone in another client or device has the same effect: watch
  `m.ignored_user_list` and end friendships with anyone added.
- The homeserver stops their later requests: in testing the invite never
  arrived, and the sender kept seeing it as pending.
- Unblocking doesn't bring the friendship back. Sending a request to someone
  you ignore has to ask to unblock them first.
- If a `ban` turns up from another client, treat it as the end of the
  friendship (it is not how Mudrix blocks).

"Block all invites" (the switch section) is the account-wide version of this.

## Simultaneous requests

When both people send, there are two rooms. Status per person is the best
over all rooms with them — mutual, then both pending, incoming, outgoing,
none — so leaving a duplicate never looks like unfriending, and exactly one
row per person is shown.

1. **A room where both have joined always wins** over a pending one, even with
   the larger room ID. This covers someone accepting by hand, or from another
   client, before the second request arrives.
2. Among mutual rooms, the smaller `room_id` wins, compared as bytes.
3. **Crossed pending requests:** the smaller pending room is the
   representative, and the status follows its direction. If the incoming room
   is the smaller one, accept it automatically — both have asked, so nobody
   confirms. If our outgoing room is smaller, wait: the other client accepts
   ours. **Drop the losing room only once the winner is mutual.** Requests
   can arrive minutes apart between servers; dropping the loser first reads
   as a decline on the other side, followed by a baffling new request.
4. **Before dropping a loser**, copy its DM link to the winner if the winner
   has none (below). Losers are then cleaned up by class — an outgoing loser
   is withdrawn, an incoming loser declined, a mutual loser left and forgotten.

Crossed requests only resolve automatically between clients running this rule.
Someone without support can still accept the invite in their client; then only
the Mudrix side resolves duplicates, and the mutual room wins per rule 1.

## DM link

```json
{
  "type": "io.github.kapsikkum.mudrix.friendship.dm",
  "state_key": "",
  "content": { "room_id": "!dm:example.org" }
}
```

Written with `PUT /_matrix/client/v3/rooms/{roomId}/state/io.github.kapsikkum.mudrix.friendship.dm/`
(state key `""`). The power levels give either person the right to set it.

- A hint only. `m.direct` stays the source for what is a DM. Follow the link
  only if you are mutual friends in the room that carries it **and** you are
  joined to the linked room with that person in it. Mudrix only follows the
  winning mutual room's link (or a link copied onto it from a loser); links in
  pending or ended rooms are never followed.
- Accepting a request doesn't create a DM. The first "Message" to a mutual
  friend does, and then sets this link. Check the link before creating a DM,
  so two friends don't end up with a DM each.
- Never add a friendship room to `m.direct`.

## Hiding

A supporting client **must** hide validated friendship rooms from its room
list, DM list, invite list and counts — requests come from the friends list,
never as an unnamed room invite. Opening such a room by link goes to the
person's profile, not to a timeline.

- Hide only rooms that pass validation (above). Unknown rooms stay visible
  until their state completes, except for the two gaps below.
- **Sending a request:** the room exists before the invite does, so it can't
  validate yet and would flash up as an unnamed room. Hide a room with the
  friendship type that your own account created, unless it turns out to be
  something else (a third member, an open join rule).
- **Joins from another server:** a room can lack `m.room.create` for minutes
  after a remote join, and it would flash up as a normal room. Remember
  "this room claimed the friendship type in its invite" locally from the
  invite snapshot, and keep it hidden until the create event arrives and the
  room validates or doesn't.
- Server-provided notification lists (`server_notifications`-style) are not
  covered by a room-list filter; drop friendship rooms there too.

## Notifications

Push rules can't look at a room's type, so no single rule silences all
friendship rooms.

- **Messages and calls:** mute each room with a per-room `dont_notify` push
  rule (the rule your SDK's room-notification-mode mute creates). This has to
  happen on the server, because mobile clients may not handle a push in time
  to suppress the generic alert. Also drop everything but invites from these
  rooms in local notification handling.
- **When:** only after creating the request (sender side, once the invite is
  sent) or after accepting and passing the post-join check (recipient side).
  A rule set earlier would also silence the invite, because it outranks the
  invite rule. Delete the room's mute rule when the room is forgotten.
- **Incoming requests:** the normal invite push stays. Tag it as a distinct
  friend-request kind, told apart by the invite's `m.room.create` type — ask
  for that event in the notification payload so it can be told apart before
  the app has synced.
- **Accepted requests** can't be pushed: a join matches no notifying rule.
  Show it only while the app is running.
- Declines, cancellations, removals and blocks never notify the other side.

## Re-friending

Always a new room. Never invite again into an old one: its mute rule would
hide the request, and its ended memberships can't be trusted. This applies
after declines, removals, blocks and unblocks alike; the profile check runs
again for the new request.

## Privacy, plainly

- `friend_requests_open` is public: anyone who can fetch the profile (across
  servers, if the homeservers share extended profiles) can read it. It reveals
  support and openness, not any friend.
- The friendship graph is server-visible. The member events name both user
  IDs, the room ID and the timing, on the inviter's and invitee's homeservers
  and the room server — even though the room holds nothing else. Assume
  servers log it.
- Nothing private is stored in the room: no name, topic, avatar, messages or
  requested encryption. Supporting clients put nothing else in it either.
  (The invitee cannot post anyway.)
- **Forget ≠ delete.** `POST .../forget` removes the room from _your_ list;
  the server-side room and its state persist, and the other side keeps its
  copy until it leaves and forgets too. Leaving is visible to the other
  member as a membership event if they look.
- Declining is silent (no notification), but the `leave` is there in the
  room state for their client to read. Blocking via ignore is account data on
  your homeserver, and the homeserver stops their invites from then on.

## Versioning

These names can't change once others use them. Additive, ignorable extensions
are fine; a later change that older clients can't read needs a **new room type**
(string), so an old client treats the room as ordinary instead of hiding or
misreading it. Don't reuse the type for different power levels or a different
membership meaning.

## Where the implementation differs from #443

The issue text is the proposal; `crates/core/src/friends.rs` and
`crates/core/src/friends/state.rs` are the implementation. Where they differ,
the code above already follows the code. The differences, for the record:

- **List hiding, join tracking, DM routing and the push kind are wired in
  Mudrix itself:** `build_filter` hides a room when any of these holds — it is
  in the live validated-friendship set, it is an invite claiming the friendship
  type (a live type check covers invites arriving after the filter was built),
  or it was joined here from such an invite and its create event has not
  arrived. The validated set is refreshed in the background (members hydrated
  off the startup path, then the set republished, bumping the joins watch so
  the filter rebuilds), so a room that validates late hides, and one that stops
  validating (rejected, a third member) shows again as ordinary. Join tracking
  records the invite's claimed type in `JoinedHere` when the invite is
  snapshotted and settles those records by looking at stored rooms rather than
  list diffs — a hidden room produces no diff to settle from. Server-provided
  notification lists drop validated rooms using the computed set.
  `start_dm` follows a mutual winner's DM hint only after verifying it (one
  targeted local resolution, no hydrating every friendship; an unsynced hint
  room's members are synced on demand — one bounded attempt — and the hint is
  rejected if they still cannot be read, never verified from the summary
  count), falls back to the ordinary direct-chat lookup skipping spaces,
  friendship-typed, validated and over-two-member rooms (in a friendship
  context, again only from a synced member list), links the DM back onto the
  winner best-effort, and
  never returns the friendship room itself as a DM. The push path tags an
  invite whose stripped create claims the type as `FriendRequest` (dropped
  when the sender is ignored, or requests are closed — except a crossed
  request, judged from local state only), drops timeline notifications,
  encrypted ones included, from locally validated rooms, and the web words
  `friendRequest` notifications as friend requests and opens the sender's
  profile from a tap, never the hidden room. The core also sets the
  low-priority tag and the per-room mute itself, after invite/accept. A
  supporting client must still implement the hiding/notification behaviour
  above regardless of Mudrix.
- **Direct `/r/` and `/dm/` links (web):** opening either route (both render
  the same room page) for an unlisted room does not show a timeline while the
  room is resolved: the core answers one targeted lookup per room,
  `friendshipPeerForRoom`, from that room's local state — plus, only for a
  joined room already claiming the friendship type whose members have not
  synced yet, one deduped member fetch (`sync_members`) so an unsynced
  friendship resolves instead of masquerading as ordinary (ordinary rooms
  never claim the type, so they are never fetched for) — so any hidden
  friendship room resolves to its counterparty, duplicates included, not
  just the representative room `watchFriends` names (a loaded friend/outgoing
  representative match is only a fast path while the lookup is pending or
  has failed; an incoming match always waits for the lookup, the sole
  authority on revealing a requester). On a peer the navigation is replaced
  with Home (replace, not push, so Back cannot revisit the friendship link
  and redirect again) and the counterparty's profile opens. Listed rooms are
  never intercepted or looked up — an ordinary room, an ordinary invite, or a
  friendship-typed room the core left visible keeps its normal navigation.
  The lookup's privacy rules are the core's, so apps cannot reveal more: an
  ignored peer never resolves, an incoming request never resolves while
  requests are closed unless it is crossed, and ended/unknown/non-friendship
  rooms never resolve; those definitive answers, and ordinary unlisted
  rooms, are indistinguishable `null` answers that fall through to ordinary
  handling. A lookup that does not answer at all is different: the web
  bounds its wait (5s), and an error or timeout settles as failed —
  `unresolved`, shown as the preview/not-joined screen, never the room's
  timeline — so no link can sit blank indefinitely, and no failed lookup can
  open a hidden friendship room by falling through. A joined room whose
  members still cannot be fetched after the one attempt resolves `null` for
  that navigation (unknown, like the list filter's rule) and is not
  re-looked-up unless it passes through the room list again.
- **Decline vs unfriend label:** the issue distinguishes them by the
  membership before the leave. The state machine can carry that, but the core
  never populates it (it doesn't read timeline history), so the label is
  unknown there. Clean-up is identical either way.
- **`join` with no other-person event** (complete member list): the issue
  says leave and forget with an error. The code classifies it
  `NotFriendship` (`OtherMissing`) and leaves the room untouched and visible.
- **Accept check is stricter** than the issue's "type right, invite-only, two
  people": it also requires the expected counterparty and both sides joined
  in server state, and treats "our join not visible yet" as unknown (not
  hidden, reported as unchecked) rather than a pass.
- **Cancel re-reads membership after a failed kick:** if withdrawing the
  invite errors, the code re-reads the other membership fresh; it proceeds to
  leave only if the invite is provably no longer pending, otherwise it returns
  the error and does not leave. The issue's kick→leave→forget is the happy path.
- **Invite reason is best-effort in Mudrix:** it sends the raw invite with
  `reason` first, but on any failure falls back once to the SDK invite, which
  has no reason parameter. A Mudrix-sent request can therefore arrive without
  a reason. Plain clients should always send it.
- **Explicit send to someone who already asked** accepts their smallest
  incoming room even if our outgoing room is the smaller one. Automatic
  crossed-request resolution still follows smaller-wins above; this is the
  manual-send shortcut ("their request is their yes").
- **`leave`/`ban`:** the issue table says a ban on either side is "Blocked";
  the code matches `leave`/anything first, so our `leave` with their `ban` is
  "we ended". The clean-up (forget only) is the same either way.
- **Reconciling the profile field** happens while a friends/open subscription
  runs, on `setFriendRequestsOpen`, and on an explicit reconcile call (the web
  "Block all invites" toggle calls it right after writing the account data).
  There is no standalone background watcher in the core; a client that only
  reads the field can show a stale value until one of those runs.
- **Complete membership** in the core comes from the SDK's member-sync state
  and server-fetched state, not from the sliding-sync second list in the
  issue; that list is the sync recipe for clients that rely on sync. The
  protocol requirement is only completeness.
- Superseded issue drafts, already reflected above: `trusted_private_chat`
  and create-with-invite (Changes 1–2) are replaced by `private_chat` and
  create-then-invite; cancelling by leaving alone (Change 3) is replaced by
  kick→leave→forget; ban-to-block (Change 4) is replaced by ignore+leave;
  dropping duplicate losers immediately (Change 5) is replaced by
  loser-only-after-mutual.
