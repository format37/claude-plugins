/** One minute of generation: the output tokens written in it and the time the model spent writing them. */
export type Bucket = { minute: number; tokens: number; ms: number }

/** The last hour, a bucket per minute that had output, and the speed of the last response. */
export type History = { buckets: Bucket[]; last: number | null }

declare module 'claude-code' {
  interface PluginState {
    'token-speed': { history: Shaped<History>; live: number | null }
  }
}
