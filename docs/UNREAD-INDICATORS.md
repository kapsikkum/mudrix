# Unread indicators

What the dots and badges in Mudrix mean, on web, desktop, Android and iOS.

## Two indicators

| Indicator                       | Meaning                                     |
| ------------------------------- | ------------------------------------------- |
| Accent dot, no number           | Something new to read                       |
| Red (`danger`) badge with count | Someone mentioned you (the unread mentions) |

Red always wins over the accent dot. On Android and iOS the time in a room row is tinted like its
dot or badge, mixed toward black or white when that colour would fall below 4.5:1 against the row;
rows over nameplate artwork keep the white haloed time, and the dot or badge still shows the state.
Where there is no room for a number (section headers, the inbox button, thread pills, the threads
button) the red version is a dot.

Notification settings (all messages, mentions only, mute, keywords) only decide what alerts you:
system notifications, sounds and the app icon, tray and tab badges. They don't change the dots and
badges in the app. A muted room shows the same indicators as any other room, plus its bell-slash
icon.

## What counts as a mention

- An intentional mention of you (`m.mentions` or a pill)
- A reply to one of your messages
- A push-rule highlight: `@room` or one of your keywords (the mute rule switches these off, so not
  in muted rooms)

## Rooms and threads are separate

- A room's dot only counts messages in its main timeline.
- Thread replies show on the thread itself: its pill in the timeline and the threads button in the
  room header (web).
- A mention in any thread also counts on the room's red badge, so it can't be missed.
- Opening a room sends a main-timeline receipt and leaves its threads unread; reading a thread sends
  only that thread's receipt.
- A room or thread counts as read only while its newest message is on screen: scrolled to the end, with
  the app in front (on Android, the screen's lifecycle is `STARTED`) and no call, picture or other page over it.
- The people shown as having read a message read up to there or wrote it. Reacting, editing or deleting
  doesn't count as reading, and neither does reading the room for its threads.
- "Mark as read" (room menu, swipe, space menu, inbox) sends an unthreaded receipt, which reads the
  room and all its threads. It is offered whenever the room, or a thread you take part in, is
  unread.
- The accent dot comes from unread main-timeline messages, mentions or the marked-unread flag, never
  from the notification count.

Opening a room shows a bar and a line where the unread messages start. That is after whichever is
newest: your read receipt, the fully-read marker (other apps can leave it far behind) or your own
last message, as for the room's dot. A room with nothing unread shows neither. When new messages from
others arrive while you are away from the bottom, away from the live timeline, or the room is not
shown, the line moves to the first new message after the last message you read.

"Taking part in" a thread means you started it, replied in it or are mentioned in it.

## The line in the chat

A line shows where the unread messages start when a room opens. It goes away by itself a few seconds
after the room was read, once it has been on screen.

## App icon, tray and tab badges

These follow the notification rules instead: messages that notify you, replies in threads you
take part in included, plus rooms marked unread. Muted rooms don't count, unless they are marked unread.

## Where it lives

- Core: `unread_counts`, `scan_unread` (main timeline), `scan_threads` (each thread) and
  `thread_unreads` in `crates/core/src/rooms.rs`; the read receipts in `crates/core/src/timeline.rs`
  (`mark_room_read`, `RoomTimeline::mark_as_read`); who has read what in `crates/core/src/readers.rs`.
- Web: `apps/web/src/util/mentions.ts` (`roomUnreadState`, `sumUnread`, `getRoomUnreadCount` for the
  app icon and tray) and `apps/web/src/app/hooks/useHasUnreadThreads.ts` (thread unreads).
- Android: `RoomSummary.isUnread` and `RoomListModel.unreadStateOf` in `matrix/RoomListModel.kt`;
  `MentionBadge`, `UnreadDot` and `UnreadIndicator` in `ui/Components.kt`.
- iOS: `RoomSummary.isUnread` and `RoomListModel.unreadState(of:)` in `Matrix/RoomListModel.swift`;
  `MentionBadge`, `UnreadDot` and `UnreadIndicator` in `Views/Components.swift`.
