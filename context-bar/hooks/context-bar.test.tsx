import { expect, test } from 'claude-code/testing'
import type { SessionUsage } from 'claude-code'

import { countdown, effortSet, modelName, parseLimits } from './layout'

const USAGE: SessionUsage = {
  startedAt: 0,
  rateLimits: [],
  context: {
    tokens: 50_000,
    window: 200_000,
    percent: 25,
    breakdown: {
      categories: [
        { name: 'Messages', tokens: 50_000, color: 'permission', isDeferred: false, kind: 'used' },
        { name: 'Free space', tokens: 150_000, color: 'promptBorder', isDeferred: false, kind: 'free' },
      ],
      totalTokens: 50_000,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      autocompactSource: 'auto',
      percentage: 25,
      gridRows: [],
      model: 'claude-fable-5-1',
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      isAutoCompactEnabled: true,
      autoCompactThreshold: 167_000,
      apiUsage: null,
    },
  },
}

const NOW = Date.parse('2026-10-05T09:00:00Z')

const USAGE_BODY = JSON.stringify({
  five_hour: { utilization: 15 },
  limits: [
    { kind: 'session', percent: 15, resets_at: '2026-10-05T10:30:00+00:00', scope: null },
    { kind: 'weekly_all', percent: 23, resets_at: '2026-10-08T10:00:00+00:00', scope: null },
    {
      kind: 'weekly_scoped',
      percent: 18,
      resets_at: '2026-10-08T10:00:00+00:00',
      scope: { model: { id: null, display_name: 'Fable' }, surface: null },
    },
  ],
})

const RUN = {
  command: 'context-bar',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

const PROPS = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 10 },
  view: {},
}

test('parses the account limits, the model-scoped weekly one included', () => {
  expect(parseLimits(USAGE_BODY)?.map(l => l.label)).toEqual(['session', 'weekly', 'weekly Fable'])
  expect(parseLimits('not json')).toBeNull()
  expect(countdown(NOW + 90 * 60_000, NOW)).toBe('1h 30m')
  expect(countdown(NOW + (3 * 24 + 1) * 3_600_000, NOW)).toBe('3d 1h')
  expect(countdown(NOW + 5 * 60_000, NOW)).toBe('5m')
})

test('names models by family and version', () => {
  expect(modelName('claude-opus-5-5')).toBe('Opus 5.5')
  expect(modelName('claude-fable-5-1[1m]')).toBe('Fable 5.1')
  expect(modelName('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(modelName('Fable 5.1')).toBe('Fable 5.1')
})

test("reads the level /effort set, by argument or from its menu, and ignores a cancel", () => {
  const out = (text: string) => `<local-command-stdout>${text}</local-command-stdout>`
  expect(effortSet([out('Set effort level to max (this session only): Maximum capability')])).toBe('max')
  expect(effortSet([out('Set effort level to low (saved as your default for new sessions): Quick')])).toBe('low')
  expect(effortSet([out('Set effort level to high: x'), out('Cancelled')])).toBe('high')
  expect(effortSet([out('Cancelled')])).toBeUndefined()
  expect(effortSet(['Set effort level to max, as the model said in a reply'])).toBeUndefined()
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`toggles and draws the line on ${surface}`, async ($, on) => {
    const store = new Map<string, unknown>()
    const transcript: { role: 'user'; text: string; toolUses: [] }[] = []
    const fetched: string[] = []
    on('session.usage', () => ({ value: USAGE }) as never)
    on('session.model', () => ({ value: 'claude-fable-5-1' }) as never)
    on('clock.now', () => ({ value: NOW }) as never)
    on('clock.sleep', () => ({ value: undefined }) as never)
    on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }) as never)
    on('http.fetch', (_, e) => {
      fetched.push(e.url)

      return { value: { status: 200, ok: true, headers: {}, text: USAGE_BODY } } as never
    })
    on('ui.render', ($e, e) => {
      const { Box } = $e.ui.resolve(e)

      return <Box key="engine" />
    })
    // The engine's side of a model request and of a built-in command, for the hooks to wrap.
    on('turn.step', async function* (_, e) {
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
    })
    // The engine's commands; /effort's confirmation lands in the transcript after its run.
    let effortOutput = ''
    on('command.run', (_, e) => {
      if (e.command === 'effort') {
        const text = `<local-command-stdout>${effortOutput}</local-command-stdout>`
        void Promise.resolve().then(() => transcript.push({ role: 'user', text, toolUses: [] }))
      }

      return { text: '' }
    })
    on('session.messages', () => ({ value: transcript }) as never)
    // An op's hook answers { value }; the typings name only the value.
    on('store.get', (_, e) => ({ value: store.get(e.key) }) as never)
    on('store.set', (_, e) => (store.set(e.key, e.value), { value: undefined }) as never)

    // The line once the mod's background work after a command has landed: each
    // mount is a round trip through the engine, which lets that work run.
    const lineMatching = async (pattern: RegExp) => {
      let text: string | undefined
      for (let i = 0; i < 50 && !pattern.test(text ?? ''); i++) {
        const ui = await $.ui.mount({ plugin: 'context-bar', surface, component: 'AbovePrompt', props: PROPS })
        text = (await ui.find({ key: 'line' }))?.text
      }
      return text
    }

    expect((await $.command.run(RUN)).text).toBe('Context bar hidden.')
    const hidden = await $.ui.mount({ plugin: 'context-bar', surface, component: 'AbovePrompt', props: PROPS })
    expect(await hidden.find({ key: 'line' })).toBeUndefined()
    expect(await hidden.find({ key: 'engine' })).toBeDefined()

    expect((await $.command.run(RUN)).text).toBe('Context bar shown.')
    expect(fetched).toEqual(['https://api.anthropic.com/api/oauth/usage'])

    // No request has said the effort yet: the line leaves it out rather than guess.
    const before = await $.ui.mount({ plugin: 'context-bar', surface, component: 'AbovePrompt', props: PROPS })
    expect((await before.find({ key: 'line' }))?.text).toBe(
      'Fable 5.1 · context 25% · session 15% 1h 30m · weekly 23% 3d 1h · weekly Fable 18% 3d 1h',
    )

    const step = async (effort: 'high' | 'max', agentId?: string) => {
      const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude-fable-5-1', effort, messageCount: 1, agentId })
      for await (const _ of stream) {
        // A request's chunks; the effort is read before the first.
      }
      return stream.result
    }

    await step('max')
    await step('high', 'subagent-1')
    const after = await $.ui.mount({ plugin: 'context-bar', surface, component: 'AbovePrompt', props: PROPS })
    expect((await after.find({ key: 'line' }))?.text).toBe(
      'Fable 5.1 · max · context 25% · session 15% 1h 30m · weekly 23% 3d 1h · weekly Fable 18% 3d 1h',
    )

    // Picked in /effort's menu: no argument, only the confirmation it printed.
    effortOutput = 'Set effort level to medium (this session only): Balanced'
    await $.command.run({ ...RUN, command: 'effort', args: '' })
    expect(await lineMatching(/ · medium · /)).toMatch(/^Fable 5\.1 · medium · context/)

    // Esc in the menu: the line keeps what it had.
    effortOutput = 'Cancelled'
    await $.command.run({ ...RUN, command: 'effort', args: '' })
    await step('high')
    expect(await lineMatching(/ · high · /)).toMatch(/^Fable 5\.1 · high · context/)
    // A cancel after that must not bring back the medium the transcript still holds.
    await $.command.run({ ...RUN, command: 'effort', args: '' })
    expect(await lineMatching(/ · medium · /)).toMatch(/^Fable 5\.1 · high · context/)
  })
}
