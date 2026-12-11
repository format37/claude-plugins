import { expect, mock, test } from 'claude-code/testing'

const MINUTE = 60_000
const START = 600 * MINUTE + 30_000

const BAND = {
  plugin: 'token-speed',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const USAGE = {
  input_tokens: 10,
  output_tokens: 700,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  model: 'test-model',
}

const STEP = { turnId: 't1', index: 0, model: 'test-model', messageCount: 1 }

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

test('the band says so while nothing is measured', async ($, on) => {
  mock.clock(on, { now: START })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.find({ type: 'Text', text: /tok\/s/ }))?.text).toBe(
      'tok/s · nothing measured in the last hour',
    )
    await ui.unmount()
  }
})

test('a response is charted in its minute, and leaves with the hour', async ($, on) => {
  const clock = mock.clock(on, { now: START })

  // Stands for the engine: a response of 700 tokens that takes real time to
  // write, since the mod times the pieces as they arrive.
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'hello' }

    const until = performance.now() + 350

    while (performance.now() < until) {
      // spin: the environment has no timers of its own
    }

    yield { kind: 'stop', stopReason: 'end_turn', usage: USAGE }

    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'hello',
      toolUses: [],
      stopReason: 'end_turn',
      usage: USAGE,
    }
  })

  const seen: string[] = []

  for await (const chunk of $.turn.step(STEP)) {
    seen.push(chunk.kind)
  }

  // The pieces pass through untouched.
  expect(seen).toEqual(['text', 'stop'])

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text', text: /tok\/s/ })

    // 29 blank characters, then the current minute at full height in the
    // right column of the last one.
    expect(row?.text).toMatch(
      /^tok\/s ▕⠀{29}⢸▏ \d+ last · avg \d+ · peak \d+ · 700 tok\/1h$/,
    )
    await ui.unmount()
  }

  // A narrow band keeps the chart and the figure, and drops what does not fit.
  const narrow = await $.ui.mount({
    ...BAND,
    props: { ...BAND.props, bodyColumns: 50 },
    surface: 'terminal',
  })

  expect((await narrow.find({ type: 'Text', text: /tok\/s/ }))?.text).toMatch(
    /^tok\/s ▕⠀{29}⢸▏ \d+ last$/,
  )
  await narrow.unmount()

  await clock.advance(61 * MINUTE)

  const later = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect((await later.find({ type: 'Text', text: /tok\/s/ }))?.text).toBe(
    'tok/s · nothing measured in the last hour',
  )
  await later.unmount()
})

test('a value an earlier version stored is declined', async ($, on) => {
  mock.clock(on, { now: START })
  // What the code before an edit wrote stays through the reload.
  on('state.get', () => ({ value: { value: [{ minute: 1 }], version: 1 } }))

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /tok\/s/ }))?.text).toBe(
    'tok/s · nothing measured in the last hour',
  )
  await ui.unmount()
})

test('a response still being written shows a live figure', async ($, on) => {
  const clock = mock.clock(on, { now: START })

  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'a' }

    const until = performance.now() + 1050

    while (performance.now() < until) {
      // spin past the mod's one-second tick
    }

    yield { kind: 'text', index: 0, text: 'b'.repeat(3600) }
    yield { kind: 'stop', stopReason: 'end_turn', usage: USAGE }

    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'ab',
      toolUses: [],
      stopReason: 'end_turn',
      usage: USAGE,
    }
  })

  const stream = $.turn.step(STEP)

  await stream.next()
  await stream.next()
  await clock.settle()

  const working = { ...BAND, props: { ...BAND.props, isWorking: true } }
  const during = await $.ui.mount({ ...working, surface: 'terminal' })

  // 3600 characters in a little over a second, at 3.6 to a token.
  expect((await during.find({ type: 'Text', text: /tok\/s/ }))?.text).toMatch(
    /^tok\/s ▕⠀{30}▏ ~9\d\d now$/,
  )
  await during.unmount()

  await stream.next()
  await stream.next()
  await clock.settle()

  const after = await $.ui.mount({ ...working, surface: 'terminal' })

  expect((await after.find({ type: 'Text', text: /tok\/s/ }))?.text).toMatch(
    /▏ \d+ last · avg \d+ · peak \d+ · 700 tok\/1h$/,
  )
  await after.unmount()
})
