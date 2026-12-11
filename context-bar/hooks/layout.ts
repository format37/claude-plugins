import type { Limit } from '../types'

/** Time until `at` as a short countdown: `42m`, `3h 05m`, `2d 7h`. */
export function countdown(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((at - now) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** A model id (`claude-opus-5-5[1m]`) as a name (`Opus 5.5`); a display name passes as is. */
export function modelName(model: string): string {
  const id = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?/.exec(model)
  if (!id || !id[1] || !id[2]) return model
  const family = id[1].charAt(0).toUpperCase() + id[1].slice(1)
  return `${family} ${id[2]}${id[3] ? `.${id[3]}` : ''}`
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

/**
 * The level `/effort` just set, read off the confirmation it printed
 * (`Set effort level to max (this session only): ...`), whether typed as
 * `/effort max` or picked in its menu; undefined when it was cancelled.
 */
export function effortSet(texts: readonly string[]): string | undefined {
  for (let i = texts.length - 1; i >= 0; i--) {
    const level = /<local-command-stdout>Set effort level to (\w+)/.exec(texts[i] ?? '')?.[1]?.toLowerCase()
    if (level && LEVELS.includes(level)) return level
  }
  return undefined
}

type ApiLimit = {
  kind?: string
  percent?: number | null
  resets_at?: string | null
  scope?: { model?: { display_name?: string | null } | null } | null
}

function at(iso: string | null | undefined): number | undefined {
  const ms = iso ? Date.parse(iso) : NaN
  return Number.isNaN(ms) ? undefined : ms
}

/** The rows of the account usage endpoint's `limits` list, labelled for the band. */
export function parseLimits(body: string): Limit[] | null {
  let data: { limits?: ApiLimit[] }
  try {
    data = JSON.parse(body)
  } catch {
    return null
  }
  if (!Array.isArray(data.limits)) return null

  const rows: Limit[] = []
  for (const l of data.limits) {
    if (typeof l.percent !== 'number') continue
    const model = l.scope?.model?.display_name
    const label =
      l.kind === 'session'
        ? 'session'
        : l.kind === 'weekly_all'
          ? 'weekly'
          : model
            ? `weekly ${model}`
            : (l.kind ?? 'limit').replace(/_/g, ' ')
    rows.push({ label, percent: l.percent, resetsAt: at(l.resets_at) })
  }
  return rows
}

const WINDOW_LABELS: Record<string, string> = {
  five_hour: 'session',
  seven_day: 'weekly',
  spend_limit: 'spend',
}

/** The windows the engine itself has from response headers, when the endpoint is out of reach. */
export function fromWindows(windows: readonly { kind: string; percentUsed: number; resetsAt?: string }[]): Limit[] {
  return windows.map(w => ({
    label: WINDOW_LABELS[w.kind] ?? w.kind.replace(/_/g, ' '),
    percent: w.percentUsed,
    resetsAt: at(w.resetsAt),
  }))
}

/** The theme colour for how full a window is. */
export function severity(percent: number): string {
  return percent >= 85 ? 'error' : percent >= 60 ? 'warning' : 'success'
}
