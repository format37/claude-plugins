import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement } from 'claude-code'

import type { Limit, Snapshot } from '../types'
import { countdown, effortSet, fromWindows, modelName, parseLimits, severity } from './layout'

const snapshot = atom({ plugin: 'context-bar', key: 'snapshot' } as const, null)
const isShown = atom({ plugin: 'context-bar', key: 'isShown' } as const, true)
const limits = atom({ plugin: 'context-bar', key: 'limits' } as const, null)
const now = atom({ plugin: 'context-bar', key: 'now' } as const, 0)
const meta = atom({ plugin: 'context-bar', key: 'meta' } as const, null)

const SHOWN_KEY = 'isShown'
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
// The endpoint is the account's: asked at most this often, however busy the session.
const LIMITS_EVERY_MS = 60_000
const TICK_MS = 60_000

const LIMITS_KEY = 'limits'
// How long to leave the endpoint alone after it refused, when it names no time.
const BACKOFF_MS = 5 * 60_000

let limitsFetchedAt = 0
let limitsBackoffUntil = 0
let limitsInFlight: Promise<void> | null = null
// The effort the main loop's last request went out with, or that `/effort` just
// set; unknown (and not shown) until one of them says.
let lastEffort: string | undefined

/**
 * Reads the account's usage windows (session, weekly, each model's weekly)
 * from the endpoint /usage reads, with the session's own login. One request
 * at a time; a refusal (429) backs off and keeps the last good rows, with the
 * engine's own 5-hour and weekly figures laid over them.
 */
function refreshLimits($: EngineInterface, force = false): Promise<void> {
  limitsInFlight ??= fetchLimits($, force).finally(() => {
    limitsInFlight = null
  })
  return limitsInFlight
}

async function fetchLimits($: EngineInterface, force: boolean) {
  const at = await $.clock.now()
  const isDue = at >= limitsBackoffUntil && (force || at - limitsFetchedAt >= LIMITS_EVERY_MS)
  if (!isDue) {
    await update($, now, () => at)
    return
  }
  limitsFetchedAt = at

  let rows: Limit[] | null = null
  const auth = await $.session.authorize().catch(() => null)
  if (auth?.kind === 'bearer') {
    const res = await $.http
      .fetch(USAGE_URL, { auth: auth.handle, headers: { 'anthropic-beta': 'oauth-2025-04-20' } })
      .catch(() => null)
    if (res?.ok) {
      rows = parseLimits(res.text)
    } else if (res?.status === 429) {
      const retry = Number(res.headers['retry-after'])
      limitsBackoffUntil = at + (retry > 0 ? retry * 1000 : BACKOFF_MS)
    }
  }

  if (rows) {
    await $.store.set(LIMITS_KEY, rows)
  } else {
    const kept = (await read($, limits)) ?? ((await $.store.get(LIMITS_KEY)) as Limit[] | undefined) ?? []
    const { rateLimits } = await $.session.usage()
    const fresh = fromWindows(rateLimits)
    rows = [...fresh, ...kept.filter(k => !fresh.some(f => f.label === k.label))]
    rows = rows.length > 0 ? rows : null
  }

  await update($, limits, () => rows)
  await update($, now, () => at)
}

async function refresh($: EngineInterface) {
  const { context } = await $.session.usage({ breakdown: 'summary' })
  const breakdown = context.breakdown
  if (!breakdown) {
    return
  }

  const next: Snapshot = {
    usedTokens: breakdown.totalTokens,
    maxTokens: breakdown.rawMaxTokens,
    percentage: breakdown.percentage,
  }
  await update($, snapshot, () => next)
}

async function refreshMeta($: EngineInterface) {
  const model = await $.session.model()
  await update($, meta, () => ({ model, effort: lastEffort }))
}

const CONFIRM_WAIT_MS = 2_000
const CONFIRM_POLL_MS = 100

/** The level `/effort` printed in the rows after `before`; undefined on a cancel or none in time. */
async function effortConfirmed($: EngineInterface, before: number): Promise<string | undefined> {
  for (let waited = 0; waited <= CONFIRM_WAIT_MS; waited += CONFIRM_POLL_MS) {
    const fresh = (await $.session.messages().catch(() => [])).slice(before).map(m => m.text)
    if (fresh.some(text => text.includes('<local-command-stdout>'))) {
      return effortSet(fresh)
    }
    await $.clock.sleep(CONFIRM_POLL_MS)
  }
  return undefined
}

async function refreshAll($: EngineInterface, force = false) {
  await refresh($)
  await refreshMeta($)
  await refreshLimits($, force)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'context-bar',
      description: 'Toggle the context and usage-limits line above the prompt',
    })
    const stored = await $.store.get(SHOWN_KEY)
    await update($, isShown, () => stored !== false)
    const started = await next(e)
    void refreshAll($, true).catch(() => undefined)
    // Keeps the countdowns moving; the endpoint itself is throttled in refreshLimits.
    $.clock.every(TICK_MS, () => {
      void read($, isShown).then(shown => (shown ? refreshLimits($) : undefined))
    })

    return started
  })

  on('command.run', { command: 'context-bar' }, async $ => {
    const shown = await update($, isShown, was => !was)
    await $.store.set(SHOWN_KEY, shown)
    if (shown) {
      await refreshAll($, true)
    }

    return { text: shown ? 'Context bar shown.' : 'Context bar hidden.' }
  })

  // /model and /effort change what the line shows without a turn. `/effort`'s
  // run ends once its menu closes, and its confirmation is written to the
  // transcript only after this hook returns, so it is watched for afterwards.
  on('command.run', async ($, e, next) => {
    const isEffort = e.command === 'effort'
    const before = isEffort ? (await $.session.messages().catch(() => [])).length : 0
    const ran = await next(e)
    if (isEffort) {
      void effortConfirmed($, before)
        .then(level => {
          lastEffort = level ?? lastEffort
          return refreshMeta($)
        })
        .catch(() => undefined)
    } else if (e.command === 'model' || e.command === 'fast') {
      await refreshMeta($)
    }

    return ran
  })

  on('turn.step', async function* ($, e, next) {
    // Subagents run at their own effort; the line shows the main loop's.
    if (!e.agentId) {
      lastEffort = e.effort === undefined ? undefined : String(e.effort)
      await refreshMeta($).catch(() => undefined)
    }

    return yield* next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (await read($, isShown)) {
      if (e.changed.includes('context')) {
        await refresh($)
      }
      if (e.changed.includes('rateLimits')) {
        await refreshLimits($)
      }
    }

    return next(e)
  })

  // /clear and /compact change the window without a new measurement right away.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (await read($, isShown)) {
      await refresh($)
      await refreshLimits($)
    }

    return done
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, isShown))) {
      return next(e)
    }
    const snap = await read($, snapshot)
    const info = await read($, meta)
    const windows = (await read($, limits)) ?? []
    const at = await read($, now)
    if (!snap && !info && windows.length === 0) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)
    const items: { key: string; body: RenderElement }[] = []

    if (info) {
      items.push({ key: 'model', body: <Text bold>{modelName(info.model)}</Text> })
      if (info.effort) {
        items.push({ key: 'effort', body: <Text>{info.effort}</Text> })
      }
    }
    if (snap) {
      const pct = Math.round(snap.percentage)
      items.push({
        key: 'context',
        body: (
          <Text>
            <Text dimColor>context </Text>
            <Text color={severity(pct)}>{pct}%</Text>
          </Text>
        ),
      })
    }
    for (const w of windows) {
      items.push({
        key: `limit-${w.label}`,
        body: (
          <Text>
            <Text dimColor>{w.label} </Text>
            <Text color={severity(w.percent)}>{Math.round(w.percent)}%</Text>
            <Text dimColor>{w.resetsAt !== undefined ? ` ${countdown(w.resetsAt, at)}` : ''}</Text>
          </Text>
        ),
      })
    }

    // Each item is one unit, so a narrow terminal wraps between items, never inside one.
    return (
      <Box key="line" flexDirection="row" flexWrap="wrap">
        {items.map((item, i) => (
          <Box key={item.key} flexDirection="row">
            {i > 0 ? <Text dimColor> · </Text> : null}
            {item.body}
          </Box>
        ))}
      </Box>
    )
  })
}
