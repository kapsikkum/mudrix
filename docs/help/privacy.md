# Privacy policy

Last changed: 26 December 2026

Mudrix is free, open-source software. There is no company behind it, no advertising, and no analytics or tracking of any
kind. The project runs no server that receives your messages, contacts or usage data.

## Your Matrix server

Your account and rooms live on the Matrix server you chose. Its administrator can see your user ID, IP address, sessions,
the rooms you are in, when you send something, and the content of unencrypted rooms. They can't read end-to-end encrypted
messages. Messages in a room are also copied to the servers of the other people in it. For the details, and to have your
data deleted, ask your server's administrator or read its own policy.

Before you sign in, the sign-in screen asks the server in the address box (matrix.org unless you or your deployment
changed it) which ways of signing in it offers.

## What stays on your device

Mudrix keeps your sign-in, encryption keys, settings and a copy of recent messages and media on your device. Signing out
removes them. Settings that follow you between devices are saved in your account on your server; you can
turn that off for a device in the privacy settings.

Activity sharing is off until you turn it on. The list of open programs, which the desktop app uses to recognise games,
never leaves your computer: only the name of the game or song is shared.

## Other services

Mudrix contacts these services only for the feature named. Each one sees your IP address, and what is listed here.

| Service                         | When                                                                                                                | What it gets                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| GIPHY, KLIPY                    | You open the GIF picker or search in it                                                                             | Your search text                                      |
| YouTube                         | You allow YouTube previews, or play a video, also in Watch together                                                 | The video, and what YouTube's player collects         |
| Sites you allow for link embeds | A message links to them, after you agreed once or in settings                                                       | The link                                              |
| embeds.now, FxTwitter           | They build the card for most of those links, Spotify included                                                       | The link                                              |
| OpenStreetMap or Apple Maps     | You pick a place to share, or open one                                                                              | The part of the map you look at                       |
| Call servers                    | You join a call; your Matrix server or the room names the server, or you picked one in **Settings → Audio & video** | Your user ID, and the encrypted or unencrypted call   |
| GitHub                          | Mudrix or its website looks for the newest version, or you add an integration repository                            | A plain download request                              |
| Other people's Matrix servers   | You turned on "Show homeserver software"                                                                            | A request for the server's version                    |
| Push services                   | Your app was built with push, and you use it                                                                        | That a message arrived and its ID, not its text       |
| GitHub Pages                    | You visit the website or use the web app at kapsikkum.github.io                                                     | What any website's host sees, such as your IP address |
| Widgets and integrations        | You or a room's administrator added them, and you approved them                                                     | What the approval says                                |

**Link previews** are made by your Matrix server, which sees the link. For encrypted rooms they are off until you change
that in **Settings → Privacy**.

## Permissions

The apps ask for the camera, microphone, photos, location or notifications only when you use a feature that
needs them. Photos can be stripped of details such as the place they were taken before they are sent; see
**Settings → Media**.

## Problem reports

Nothing is reported automatically. Logs stay on your device until you share them yourself.

## Questions and changes

Ask in the [issues on GitHub](https://github.com/kapsikkum/mudrix/issues). Changes to this page are public in
[its history](https://github.com/kapsikkum/mudrix/commits/next/docs/help/privacy.md).
