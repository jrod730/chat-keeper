# Chat Keeper

A **Chats** panel for Claude Code. It lists your chats in groups and keeps the ones you tick in Claude's prompt cache, so coming back to a long chat doesn't mean paying to load it all again.

![The Chats panel beside a conversation, with the Hide chats button above the message box](docs/images/overview.png)

*The pictures on this page are drawn examples with made-up chats. Your app may look slightly different.*

## Why use it

Claude keeps a chat cached for up to **1 hour after its last use**. After that, your next message pays to cache the whole conversation again. Chat Keeper refreshes each ticked chat before its hour runs out.

## What you need

- Claude Code, in the desktop app or a terminal. Built and tested with version 2.1.358.
- Windows, for the full chat list. On other systems, only chats that are running now are listed, without their titles.

## Install

**In the desktop app**

1. Click **+** next to the message box, then **Plugins**.
2. Choose **Add marketplace** and enter `jrod730/chat-keeper`.
3. Choose **Add plugin** and pick **chat-keeper**.
4. Restart the app.

**In a terminal**

```
claude plugin install chat-keeper --marketplace jrod730/chat-keeper
```

## Use it

### Show or hide the panel

Click **Chats** above the message box. The same button, now **Hide chats**, closes it. Typing `/chats` also opens it. Timers keep running while the panel is hidden.

### Keep a chat cached

Tick the box beside it. Chat Keeper sends a single `.` to that chat and starts its timer from that message. Untick the box to stop. Chats you don't tick are never pinged.

Each chat has its own timer, which starts again whenever you use the chat.

### Change a chat's timer or group

Click `⋯` beside the chat. Timers run from 10 to 55 minutes, so a ping always comes before the 1-hour limit.

![A chat's options, showing its timer and group](docs/images/chat-options.png)

### Organize chats into groups

- **Add a group:** type a name in **New group name** and press Enter.
- **Move a chat:** click `⋯` beside the chat and choose a group.
- **Tick or untick a whole group:** click **Tick all** or **Untick all**.
- **Rename or delete a group:** click `⋯` beside the group. Deleting a group keeps its chats.

### Settings

![Settings, showing the default timer and the stop limit](docs/images/settings.png)

- **Timer for newly ticked chats:** 50 minutes unless you change it.
- **Stop after no use for:** pinging stops 4 hours after you last used a chat. Choose another limit, or **Until unticked**.
- **Show archived chats:** adds archived chats to the list.

## What each status means

| Status | Meaning |
|---|---|
| `ping in 42m` | Ticked and cached. Shows the time to the next ping. |
| `starting` | Just ticked. The `.` is being sent. |
| `pinging` or `in use` | Being refreshed, or Claude is working in it. |
| `expires 18m` | Cached but not ticked. It expires in this long. |
| `cold` | Not ticked, and no longer cached. |
| `waiting` | Ticked, but needs a message from you in that chat first. |
| `time up` | Reached the stop limit. Your next message restarts it. |
| `not running` | The app doesn't have this chat loaded. |

## Good to know

- **It costs something.** Each ping reads the whole chat from the cache, which is much cheaper than caching it again but not free. Ticking a chat whose cache has already expired pays the full cost once.
- **A chat must be loaded.** Pings need the app open, the computer awake and that chat running. The app can unload idle chats; if one shows `waiting`, send a message in it.
- **What goes into your chat:** the `.`, Claude's short reply, and a hidden note asking Claude to do no work. Later pings add nothing.
- **Auto-compact:** while a chat's timer is running, compaction started by other mods is skipped. Claude's own compaction and `/compact` still work.

## Privacy

Chat Keeper reads the desktop app's chat files on your computer for titles, IDs, last-used times and archive marks. Its saved settings hold chat IDs, folder names, times, sizes, your ticks and your group names, but no messages or titles. Its pings go to Claude as part of the chat; it contacts no other service.

## Turn it off or remove it

```
claude plugin disable chat-keeper
claude plugin uninstall chat-keeper
```

## For developers

The mod is in [`chat-keeper`](chat-keeper). Run its checks with:

```
claude plugin validate chat-keeper
claude plugin test chat-keeper
```
