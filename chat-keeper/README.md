# chat-keeper

A **Chats** sidebar for Claude Code: your chats in groups, each with a tick box. A ticked chat has its prompt cache refreshed on its own timer. An unticked chat is never pinged.

- **Open it:** it opens by itself. The **Chats** button above the message box shows and hides it; so does closing the panel, and `/chats` also opens it.
- **Timer:** ticking a chat sends a real "." message there and starts its timer from that turn. The timer restarts each time you use the chat. If the chat's cache had expired, that "." pays to rebuild it. `⋯` on a row changes that chat's timer and group. 10 to 55 minutes, 50 by default: the cache lasts 60 minutes from its last use.
- **Stop after:** pinging stops 4 hours after the chat's last use. Settings changes that, or sets it to "Until unticked".
- **Groups:** add one at the bottom, tick or untick a whole group, fold, rename or delete it. Deleting a group keeps its chats.
- **Status:** `ping in 42m` ticked and warm · `expires 18m` cached, not ticked · `cold` · `waiting` ticked, needs a message in that chat first · `time up` · `not running`.

A chat can be pinged only while its own session is running, with the app open and the computer awake. Claude gets a hidden note beside the "." asking it to answer "." and do no work. The later pings are different: a ping re-sends the conversation as a side question; nothing is added to the chat. If a ping finds the cache gone, the timer stops until your next message.

It reads the desktop app's chat files for titles, ids and archive marks only. While a chat is ticked, compactions started by other mods (such as cache-meter) are skipped.
