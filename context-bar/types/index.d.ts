/** The context window's fill, as /context measures it. */
export type Snapshot = {
  usedTokens: number
  maxTokens: number
  percentage: number
}

/** One usage-limit window: the 5-hour session, a weekly one, a model's weekly. */
export type Limit = {
  label: string
  percent: number
  /** When the window resets, ms since the epoch. */
  resetsAt?: number
}

/** The main loop's model and the effort its last request was sent with. */
export type Meta = {
  model: string
  effort?: string
}

declare module 'claude-code' {
  interface PluginState {
    'context-bar': {
      snapshot: Snapshot | null
      isShown: boolean
      limits: Limit[] | null
      /** The clock as of the last tick, so reset countdowns stay current. */
      now: number
      meta: Meta | null
    }
  }
}
