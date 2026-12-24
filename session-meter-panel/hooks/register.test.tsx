import { expect, test } from 'claude-code/testing'

import type { AgentRun } from '../types'

const TODO = 'mcp__session-meter-panel__todo'
const BAND = {
  plugin: 'session-meter-panel',
  component: 'AbovePrompt',
  requestId: 'band',
  viewport: { columns: 100, rows: 40, isFullscreen: true },
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 95,
    scroll: { offset: 0, bodyRows: 19 }, view: {},
  },
} as const

test('the band shows an agent, its checklist and the ultracode button', async ($, on) => {
  const ran: string[] = []
  let prompt = ''
  on('ui.panes', () => ({ value: [] }))
  on('clock.now', () => ({ value: 1000 }))
  on('tool.call', () => ({ result: {} }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('command.run', (_, e) => {
    ran.push(`/${e.command} ${e.args}`)
    return {}
  })
  on('agent.spawn', (_, e) => {
    prompt = e.prompt
    return { model: 'claude-haiku-5-5', agentId: 'a1' }
  })

  await $.agent.spawn({
    prompt: 'Look.', description: 'Find the hooks', subagentType: 'Explore', tool_use_id: 't1', parentModel: 'claude-opus-5-6',
    provider: { plugin: 'engine', tier: 'core' }, background: true, fork: false,
  })
  expect(prompt).toContain(TODO)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' })
  const kept = await $.tool.call({ tool: TODO, agentId: 'a1', todos: [{ text: 'read types', status: 'in_progress' }] } as never)
  expect(kept).toMatchObject({ result: 'Shown.' })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Find the hooks.*Explore · 0\/1 steps → Bash\(ls\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /◐ read types/ })).toBeDefined()
  await ui.press({ key: 'effort-ultracode' })
  expect(ran).toEqual(['/effort ultracode'])
  await ui.unmount()
})

test('runs an earlier version stored still draw', async ($, on) => {
  const old = {
    id: 'a', toolUseId: 't', type: 'Explore', description: 'old run', model: '', requests: 1, input: 0, output: 0, read: 0, write: 0,
    peak: 0, returned: 0, usd: 0, done: false,
  } satisfies AgentRun
  on('ui.panes', () => ({ value: [] }))
  on('clock.now', () => ({ value: 1000 }))
  on('state.get', (_, e) => ({ value: { value: e.key === 'agents' ? [old] : undefined, version: 1 } }))

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /old run/ })).toBeDefined()
  await ui.unmount()
})

const SPAWN = {
  prompt: 'Look.', description: 'Find the hooks', subagentType: 'Explore', tool_use_id: 't1', parentModel: 'claude-opus-5-6',
  provider: { plugin: 'engine', tier: 'core' }, background: true, fork: false,
} as const
const END = { turnId: 'x', answer: 'done', reason: 'answer', durationMs: 1, isBackgrounded: false } as never as { agentId?: string }

test('an agent woken by a message runs again, and one never announced gets a row', async ($, on) => {
  let now = 1000
  on('ui.panes', () => ({ value: [] }))
  on('clock.now', () => ({ value: now }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'a1' }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  await $.agent.spawn(SPAWN)
  await $.tool.call({ tool: TODO, agentId: 'a1', todos: [{ text: 'old step', status: 'completed' }] } as never)
  await $.turn.complete({ ...END, agentId: 'a1' } as never)
  now = 60_000
  await $.turn.start({ text: 'one more thing', turnId: 'x2', agentId: 'a1' })
  await $.turn.start({ text: 'Retry the review\nwith details', turnId: 'y', agentId: 'b2' })
  now = 65_000

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /2 running · 0 done/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Retry the review/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^5s$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /all steps done/ })).toBeUndefined()
  await ui.unmount()
})

test('with nobody watching, an agent is not asked for a checklist', async ($, on) => {
  let prompt = ''
  on('clock.now', () => ({ value: 1000 }))
  on('session.surfaces', () => ({ value: [] }))
  on('agent.spawn', (_, e) => {
    prompt = e.prompt
    return { model: 'claude-haiku-5-5', agentId: 'a1' }
  })
  await $.agent.spawn(SPAWN)
  expect(prompt).toBe('Look.')
})

test('a press the engine drops says so', async ($, on) => {
  const toasts: string[] = []
  on('ui.panes', () => ({ value: [] }))
  on('clock.now', () => ({ value: 1000 }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('command.run', () => {
    throw new Error('stopped')
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'effort-ultracode' })
  expect(toasts.join()).toContain('did not run')
  await ui.unmount()
})
