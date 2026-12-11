import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Bucket, History } from '../types'

const MINUTE = 60_000
const WINDOW = 60
// A response shorter than this says more about network jitter than the model.
const MIN_MS = 300
const LIVE_EVERY_MS = 1000

// Change the tag when History's fields change: it declines what an earlier
// version stored, which outlives a reload.
const history = atom(
  { plugin: 'token-speed', key: 'history' } as const,
  { buckets: [], last: null },
  { shape: 'history-1' },
)
const live = atom({ plugin: 'token-speed', key: 'live' } as const, null)

// Braille bars, two minutes to a character: dots filled from the bottom,
// none to four, in the left and the right column.
const LEFT = [0x00, 0x40, 0x44, 0x46, 0x47]
const RIGHT = [0x00, 0x80, 0xa0, 0xb0, 0xb8]

const speedOf = (bucket: Bucket): number =>
  bucket.ms > 0 ? bucket.tokens / (bucket.ms / 1000) : 0

/** Spreads a response's tokens over the minutes it was written in, and drops what is older than the window. */
const record = (
  buckets: readonly Bucket[],
  startAt: number,
  endAt: number,
  tokens: number,
): Bucket[] => {
  const byMinute = new Map(buckets.map(bucket => [bucket.minute, bucket]))
  const lastMinute = Math.floor(endAt / MINUTE)

  for (let minute = Math.floor(startAt / MINUTE); minute <= lastMinute; minute++) {
    const ms =
      Math.min(endAt, (minute + 1) * MINUTE) - Math.max(startAt, minute * MINUTE)

    if (ms <= 0) {
      continue
    }

    const old = byMinute.get(minute)
    byMinute.set(minute, {
      minute,
      tokens: (old?.tokens ?? 0) + (tokens * ms) / (endAt - startAt),
      ms: (old?.ms ?? 0) + ms,
    })
  }

  return [...byMinute.values()]
    .filter(bucket => bucket.minute > lastMinute - WINDOW)
    .sort((a, b) => a.minute - b.minute)
}

const chart = (speeds: readonly number[], peak: number): string => {
  const level = (speed: number | undefined): number =>
    speed === undefined || speed <= 0 || peak <= 0
      ? 0
      : Math.min(4, Math.max(1, Math.ceil((speed / peak) * 4)))
  let out = ''

  for (let i = 0; i < speeds.length; i += 2) {
    out += String.fromCharCode(
      0x2800 + (LEFT[level(speeds[i])] ?? 0) + (RIGHT[level(speeds[i + 1])] ?? 0),
    )
  }

  return out
}

const count = (tokens: number): string =>
  tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toFixed(1)}M`
    : tokens >= 10_000
      ? `${Math.round(tokens / 1000)}k`
      : tokens >= 1000
        ? `${(tokens / 1000).toFixed(1)}k`
        : `${Math.round(tokens)}`

export const register: Register = on => {
  // Streams open now, the main loop's and subagents' alike.
  let open = 0
  // Characters streamed per output token, learned from finished responses, so
  // the live figure follows the language and the mix of prose and code.
  let charsPerToken = 3.6

  on('session.start', ($, e, next) => {
    // The window slides with the clock even while nothing is written.
    $.clock.every(MINUTE, () => $.ui.invalidate('ui.render'))

    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const stream = next(e)
    let firstAt = 0
    let tickAt = 0
    let chars = 0
    let tickChars = 0
    let hasThinking = false
    let ms = 0
    let tokens = 0

    open += 1

    try {
      for await (const chunk of stream) {
        const at = performance.now()

        if (firstAt === 0) {
          firstAt = at
          tickAt = at
        }

        if (chunk.kind === 'text') {
          chars += chunk.text.length
        } else if (chunk.kind === 'thinking') {
          chars += chunk.text.length
          hasThinking = true
        } else if (chunk.kind === 'input') {
          chars += chunk.json.length
        } else if (chunk.kind === 'stop') {
          ms = at - firstAt
          tokens = chunk.usage?.output_tokens ?? 0
        }

        if (chunk.kind !== 'stop' && at - tickAt >= LIVE_EVERY_MS) {
          const speed = (chars - tickChars) / charsPerToken / ((at - tickAt) / 1000)
          tickAt = at
          tickChars = chars
          // Not awaited: the piece on its way to the screen does not wait for it.
          void update($, live, () => speed).catch(() => undefined)
        }

        yield chunk
      }
    } finally {
      open -= 1

      if (open === 0) {
        void update($, live, () => null).catch(() => undefined)
      }
    }

    if (tokens <= 0 || ms < MIN_MS) {
      return
    }

    // Thinking can arrive as a summary far shorter than what was generated.
    if (!hasThinking && chars > 0) {
      const seen = Math.min(6, Math.max(1.5, chars / tokens))
      charsPerToken = charsPerToken * 0.7 + seen * 0.3
    }

    const endAt = await $.clock.now()
    await update($, history, stored => ({
      buckets: record(stored.buckets, endAt - ms, endAt, tokens),
      last: tokens / (ms / 1000),
    }))
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const { Text } = $.ui.resolve(e)
    const { buckets, last } = await read($, history)
    const streaming = e.props.isWorking ? await read($, live) : null
    const thisMinute = Math.floor((await $.clock.now()) / MINUTE)
    const recent = buckets.filter(bucket => bucket.minute > thisMinute - WINDOW)

    if (recent.length === 0 && streaming === null) {
      return (
        <Text dimColor wrap="truncate-end">
          tok/s · nothing measured in the last hour
        </Text>
      )
    }

    const byMinute = new Map(recent.map(bucket => [bucket.minute, speedOf(bucket)]))
    const speeds = Array.from(
      { length: WINDOW },
      (_, i) => byMinute.get(thisMinute - WINDOW + 1 + i) ?? 0,
    )
    const peak = Math.max(0, ...speeds)
    const tokens = recent.reduce((sum, bucket) => sum + bucket.tokens, 0)
    const ms = recent.reduce((sum, bucket) => sum + bucket.ms, 0)
    const now = streaming ?? last
    const head = `tok/s ▕${chart(speeds, peak)}▏`
    const figure =
      now === null ? '' : ` ${streaming === null ? '' : '~'}${Math.round(now)}`
    const label = now === null ? '' : streaming === null ? ' last' : ' now'
    // The numbers that fit, the ones nearest the chart first.
    const tail: string[] = []
    let used = head.length + figure.length + label.length

    for (const part of [
      `avg ${Math.round(ms > 0 ? tokens / (ms / 1000) : 0)}`,
      `peak ${Math.round(peak)}`,
      `${count(tokens)} tok/1h`,
    ]) {
      if (recent.length > 0 && used + part.length + 3 <= e.props.bodyColumns) {
        tail.push(part)
        used += part.length + 3
      }
    }

    return (
      <Text wrap="truncate-end">
        <Text dimColor>tok/s ▕</Text>
        <Text color="claude">{chart(speeds, peak)}</Text>
        <Text dimColor>▏</Text>
        <Text weight="bold" color={streaming === null ? undefined : 'claude'}>
          {figure}
        </Text>
        <Text dimColor>
          {label}
          {tail.map(part => ` · ${part}`).join('')}
        </Text>
      </Text>
    )
  })
}
