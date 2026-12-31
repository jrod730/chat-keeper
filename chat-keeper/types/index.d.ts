/** What a running chat says about itself. Only that chat's own session writes it. */
export type Chat = {
  id: string
  /** Last time its session reported in; older than CLOSED_MS means it is not running. */
  seenAt: number
  /** When the cache was last refreshed, by a turn or a ping. Null: nothing cached that we know of. */
  warmAt: number | null
  /** How long this chat's cache lives after each use: 60 minutes, or 5 on the short cache. */
  ttlMin: number
  /** When a real turn last ended. The stop-after limit counts from here. */
  usedAt: number | null
  contextTokens: number
  pings: number
  isRunning: boolean
  /** Its folder's name, to tell apart chats the desktop app does not list. */
  folder: string
}

/** A person's tick on a chat. Any session's sidebar writes it. */
export type Pick = { isOn: boolean; everyMin: number; pickedAt: number }

export type Group = { id: string; name: string; isCollapsed: boolean }

export type Settings = {
  /** The timer a newly ticked chat starts with. */
  everyMin: number
  /** Stop pinging this long after the chat's last use; null means until unticked. */
  stopAfterMin: number | null
}

/** One sidebar row, ready to draw. */
export type Row = {
  id: string
  /** The desktop app's id, for the open link; null when the app has none. */
  localId: string | null
  title: string
  groupId: string | null
  isOn: boolean
  everyMin: number
  status: string
  color: 'success' | 'warning' | 'inactive'
  detail: string
}

export type Board = { rows: Row[]; groups: Group[]; settings: Settings }

declare module 'claude-code' {
  interface PluginState {
    'chat-keeper': {
      board: Shaped<Board>
      /** The row or group whose options are showing. */
      expanded: string | null
      showArchived: boolean
      /** Whether this chat's sidebar is open, for the button above the message box. */
      isOpen: boolean
    }
  }
}
