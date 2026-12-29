# Mudrix help

Mudrix is a chat app for [Matrix](https://matrix.org), an open network where you choose who hosts your account. You can
talk to anyone on Matrix, whichever app or server they use.

Used to Discord? Read [Coming from Discord](discord.md) first. If you have a Matrix account already, see
[From another Matrix app](matrix.md).

## Getting started

### Create an account

1. Open Mudrix, [in your browser](https://kapsikkum.github.io/mudrix/app/) or
   [installed](https://kapsikkum.github.io/mudrix/#download), and choose **Register**.
2. Pick a server. The server hosts your account and is part of your ID, such as `@ada:example.org`. The list links to
   [servers.joinmatrix.org](https://servers.joinmatrix.org) if you want to compare them.
3. Choose a username and password, or continue with the sign-in your server offers.
4. Save your **recovery key** when Mudrix shows it. Read [why it matters](#your-recovery-key) before you skip this.

Some servers only accept new accounts on their own website. Register there, then sign in here.

### Sign in on another device

Use whichever is easiest:

- **Password or single sign-on**: choose your server and sign in as usual, then verify the new session.
- **QR code**: on a device that is signed in, open **Settings → Sessions → Link new device** and scan the code. The new
  device is signed in and verified in one go. Your server has to support this.

### Use several accounts

Choose **Add an account** in the account menu, or in the list you get by tapping your account in Settings on a phone.
Each account keeps its own rooms, settings and encryption keys.

## Encryption and your recovery key

Direct messages and private rooms are end-to-end encrypted: only the people in the conversation can read them. Your
server can't, and neither can we. That also means nobody can restore your messages for you, so keep your recovery key.

### Your recovery key

The recovery key unlocks the encrypted backup of your message keys. You need it when you sign in on a new device and have
no other device at hand.

- Set it up, or replace it, in **Settings → Encryption**.
- Keep it in a password manager or on paper. Mudrix can't show an old key again.

If you sign out everywhere and have lost the key, your old encrypted messages can't be recovered.

### Verify a session

A new session has to prove that it is yours. Until then it can't read older encrypted messages, and other people see a
warning.

- **With another device**: open Mudrix on both, choose **Verify with another device**, and check that both show the same
  emoji.
- **With the recovery key**: choose **Enter recovery key**.

Look through **Settings → Sessions** now and then, and remove sessions you don't recognise.

### "Couldn't decrypt this message"

The message arrived, but this session has no key for it. Select **How to fix** on the message for the reason. Usually one
of these helps:

- This session is new: verify it, or enter your recovery key.
- You have just verified it: open Mudrix on another device, which then shares its keys.
- You weren't in the room yet: earlier messages stay locked, by design.
- The sender's device withheld the key: ask them to send the message again.

**Reset encryption** is the last resort. It gives you a new identity, and messages without a backup stay unreadable.

## Rooms, spaces and people

- **Start a conversation**: search for a person by name or full ID (`@name:server`), or open someone's profile and choose
  to message them.
- **Join a room**: paste an invite link or an address such as `#room:server` into the join dialog, or browse public rooms.
  Opening a link shows a preview before you join, if the room allows it.
- **Spaces** group rooms, and can hold other spaces. Joining a space lets you see its rooms; you join each room you want.
- **Favourites, low priority and archive** are in a room's menu. Archived rooms return when a new message arrives.
- **Ignore or report** someone from their profile. Ignoring hides their messages and invites on all your devices.

Room settings hold the room's name, picture, permissions, members, notifications, sounds, bridges and widgets. What you
can change depends on your role in the room.

## Messages

Hover over a message, right-click it, or press and hold it on a phone, to see what you can do.

- **Reply, react, edit, forward, pin and delete** are in that menu. On a phone, swiping a message to the left replies.
- **Threads** keep a side conversation together. All of them are behind the threads button in the room.
- **Saved messages and reminders** are private to you. A reminder brings the message back at the time you choose.
- **Send later** schedules a message. It needs support from your server and doesn't work in encrypted rooms.
- **Polls, voice messages, files and your location** are behind the **+** button.
- **Media, links and docs** lists everything shared in a room. The button is at the top of the room; on a phone it is in
  the room's menu.
- **Emoji, stickers and GIFs** share one picker. You can add your own packs in **Settings → Emojis & stickers**.
- **Personas** let you send a message under another name and picture. The other person always sees which account sent it.
- **Formatting** uses Markdown: `**bold**`, `*italic*`, `` `code` `` and `> quote`. Select text to format it.

Type `/` for commands, for example `/me waves`, `/spoiler text`, `/join #room:server` or `/myroomnick Name`.

### What the dots and badges mean

- **Coloured dot**: something new to read.
- **Red badge with a number**: that many messages mention you or reply to you.

Muted rooms show them as well. Muting only stops the notifications.

## Calls

- Start a **voice or video call** from the top of a conversation. In a **voice room**, just join and leave as you please.
- **Share your screen** from the call controls. Desktop apps can share sound too, where the system allows it. The arrow next
  to the button sets the quality, also while you share: _Sharp text_ for reading, _Smooth video_ for games.
- Someone else's screen only loads once you choose **Watch stream**. On a phone, turn it sideways or tap
  **Fullscreen** to fill the display.
- **Watch together** plays a YouTube video in sync for everyone in the call, with a shared queue.
- **Soundboards** play short sounds for everyone. Make your own in **Settings → Soundboard**.
- Microphone, speaker, noise suppression and push to talk are in **Settings → Audio & video**.
- On the desktop app, **Settings → Permissions** has what Mudrix may use: microphone, camera and location. It asks the
  first time it needs one.

If a call doesn't connect, your server may not offer calls. In that case ask its administrator about MatrixRTC.

## Notifications

Choose what notifies you in **Settings → Notifications**, and change a single room in its menu or settings. You can add
keywords that always notify you.

If nothing arrives:

- **Browser**: allow notifications for the site, and keep the tab open.
- **Desktop**: check that notification banners are on in Mudrix and in your system.
- **Android**: allow notifications, and let Mudrix run in the background. Some manufacturers stop background apps, which
  you can turn off in the battery settings.
- **iPhone and iPad**: iOS limits what an app installed outside the App Store may do in the background, so messages can
  arrive late while Mudrix is closed.

## Make it yours

- **Settings → Appearance** has the themes, message layout, text size and density. You can also build your own theme.
- **Settings → Accessibility** has reduced motion, higher contrast and other aids.
- **Settings → Account** has your picture, banner and bio.
- **Settings → Cosmetics** has decorations, nameplates, frames and effects for your profile. They only show in Mudrix. You
  can also [make your own](cosmetics.md).
- Phone settings stay on the phone, so a layout you choose there doesn't change your computer.

## Privacy

**Settings → Privacy** controls read receipts, typing indicators, your online status, link previews and who can invite
you. **Streamer mode** hides private details while you share your screen.

Players and cards from other sites, such as YouTube, ask first by default, because loading one tells that site your IP
address. What Mudrix itself sends is described in the [privacy policy](privacy.md).

## Show what you're playing

Mudrix can show the game you're playing and the music you're listening to on your profile. It is off until you turn it
on in the desktop app's **Settings → Activity**. The Android app can share music, but not games. The iOS app and the web
app only show what others share.

- **Games** are recognised on Windows and Linux, including Windows games in Steam's Proton or Wine. If yours isn't,
  open it and choose **Add an application** on the same page. macOS isn't supported yet.
- **Music** comes from players such as Spotify, on Windows and Linux. Browsers and video players are never shared.
- **Never share this** hides a single game or song until you choose **Show all again**.

The Linux **Flatpak** can't see other programs, only the windows of games that use X11, which most do. Allow it with this
command, then restart Mudrix. Bear in mind that a program with X11 access can also see what you type in other X11
programs.

```sh
flatpak override --user --socket=x11 chat.mudrix.desktop
```

## Keyboard shortcuts

On a Mac, use ⌘ in place of Ctrl. You can see them all with **Ctrl + /** and set the call shortcuts in
**Settings → Keybinds**.

| Shortcut           | What it does                     |
| ------------------ | -------------------------------- |
| Ctrl + K           | Go to a room, person or space    |
| Ctrl + F           | Search in the room               |
| Ctrl + I           | Open the inbox                   |
| Ctrl + P           | Open pinned messages             |
| Ctrl + Shift + N   | Create or join a room or space   |
| Alt + ↑ / ↓        | Previous or next room            |
| Ctrl + Alt + ↑ / ↓ | Previous or next space           |
| ↑                  | Edit your last message           |
| Shift + Enter      | New line                         |
| Ctrl + ;           | Open the emoji picker            |
| Ctrl + Shift + E   | Share your screen during a call  |
| Esc                | Close what is open, or cancel it |

## Something isn't working

1. Restart Mudrix, or reload the tab.
2. Look for an update. Desktop apps update themselves; on Android and iOS, see **Settings → About**. In the Linux
   **Flatpak**, **Settings → About** shows **Update now** when the repository has a newer version; otherwise use your
   software center or `flatpak update chat.mudrix.desktop`.
3. Check that your server is reachable, for example by signing in with another Matrix app.
4. Still broken? [Report it on GitHub](https://github.com/kapsikkum/mudrix/issues). Say what you did, what happened, and
   which app and version you use. Logs are in **Settings → About**. Read them before you attach them: they can contain
   room and user IDs.

Never share your password, recovery key or access token, not even in a bug report.
