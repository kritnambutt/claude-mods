import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import type { Brief, Turn } from './office'

const FROM = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

// An engine around the mod: a disk, a clock, a session. `log` is what the page would read.
const office = async ($: Engine, on: On, saved: Record<string, string> = {}) => {
  const files: Record<string, string> = { ...saved }
  const o = { id: 's-1', usd: 0, now: 1_000_000_000, opened: [] as string[], prompts: [] as string[], canRemove: true, exitCode: 0, isServed: false, canServe: true, store: { folder: 'room' } as Record<string, unknown>, second: () => {}, arrived: () => {} }
  on('clock.now', () => ({ value: (o.now += 10) }))
  on('clock.every', () => new Promise(done => (o.second = () => done({ value: undefined } as never))))
  on('command.register', () => ({ value: undefined }) as never)
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('process.run', (_, e) => {
    const { argv } = e as unknown as { argv: string[] }
    if (argv[0] === 'open') o.opened.push(argv.join(' '))
    if (argv.some(a => a.includes('nohup'))) o.isServed = o.canServe
    if (argv[0] === 'kill') o.isServed = false
    return { value: { exitCode: argv[0] === 'open' ? o.exitCode : 0, stdout: argv[0] === 'curl' && o.isServed ? 'room' : '', stderr: '' } } as never
  })
  on('store.set', (_, e) => {
    const { key, value } = e as unknown as { key: string; value: unknown }
    if (key !== 'folder') o.store[key] = value
    return { value: { isSet: true, version: 1 } } as never
  })
  on('store.get', (_, e) => ({ value: o.store[(e as unknown as { key: string }).key] }) as never)
  on('fs.exists', () => ({ value: true }))
  on('fs.list', () => ({ value: Object.keys(files).filter(f => f.startsWith('/data/room/data/')).map(f => ({ name: f.slice(16), kind: 'file', size: 1, mtimeMs: f.includes('old') ? 0 : o.now })) }) as never)
  on('fs.read', (_, e) => {
    const text = e.path.includes('/web/') ? 'asset' : files[e.path]
    return (text === undefined ? { deny: 'missing' } : { value: text }) as never
  })
  on('fs.remove', (_, e) => {
    if (!o.canRemove) return { deny: 'missing' } as never
    delete files[e.path]
    return { value: undefined } as never
  })
  on('fs.write', (_, e) => {
    files[e.path] = e.text
    return { value: undefined } as never
  })
  on('session.id', () => ({ value: o.id }))
  on('session.cwd', () => ({ value: '/home/me/shop' }))
  on('session.model', () => ({ value: 'claude-opus-5-6' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000, percent: 12 }, cost: { usd: o.usd }, rateLimits: [{ kind: 'five_hour', percentUsed: 52 }] } }) as never)
  on('session.redact', (_, e) => ({ value: (e as unknown as { text: string }).text.replace('hunter2', '[REDACTED]') }) as never)
  on('state.get', (_, e) => ({
    value: { value: e.key === 'agents' ? [{ id: 'a1', type: 'Explore', description: 'Find hunter2', done: false, todos: [{ text: 'look', status: 'pending' }] }] : undefined, version: 1 },
  }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }) as never)
  on('prompt.submit', (_, e) => {
    o.prompts.push(e.text)
    o.arrived()
    return { text: e.text } as never
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('tool.call', () => ({ result: {} }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('skill.prompt', (_, e) => ({ text: e.text }))
  const command = (args = '') => $.command.run({ command: 'office', args, ...FROM })
  const say = async (text: string, turnId: string, kind = 'composer') => {
    await $.prompt.submit({ text, origin: { kind }, wait: true } as never)
    await $.turn.start({ text, turnId })
  }
  const end = (answer: string, turnId: string) => $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId, reason: 'answer' })
  const log = async () => {
    await command()
    const file = files[`/data/room/data/${o.id}.js`] ?? ''
    return JSON.parse(file.slice(file.indexOf('{'), file.lastIndexOf('}') + 1)) as { name: string; limits: unknown; agents: Array<{ needs?: string } & Partial<Brief>>; turns: Turn[] }
  }
  const start = () => $.session.start({ cwd: '/home/me/shop', surface: 'terminal', isInteractive: true })
  await start()
  return Object.assign(o, { files, command, say, end, log, start })
}
const old = (id: string, prompt: string) => ({ [`/data/room/data/${id}.js`]: `office.put(1,{"id":"${id}","turns":[{"n":1,"prompt":"${prompt}","at":1,"items":[{"id":"x","k":"bash","tool":"Bash","label":"l","at":1}]}]})\n` })

test('a prompt, what it set off and the agents reach the page file, with credentials masked', async ($, on) => {
  const o = await office($, on)
  await o.say('log in with hunter2', 't1')
  // The secret sits where the label is cut: masked first, so no half of it is kept.
  await $.tool.call({ tool: 'Bash', command: `${'x'.repeat(195)} hunter2`, description: 'Log in' })
  await $.tool.call({ tool: 'Read', file_path: '/x/a.ts', agentId: 'a1' })
  const s = await o.log()
  expect(s).toMatchObject({ name: 'shop', limits: [{ kind: 'five_hour', percentUsed: 52 }], agents: [{ id: 'a1', todos: [{ text: 'look' }] }] })
  expect(s.turns[0]?.items).toMatchObject([{ k: 'bash', label: 'Log in' }, { k: 'read', label: 'a.ts', agent: 'a1' }])
  expect(s.turns[0]?.items[0]?.ms).toBeGreaterThan(0)
  expect(Object.values(o.files).join()).not.toContain('hun')
  expect(o.files['/data/room/index.js']).toBe('office.index(["s-1"])\n')
  expect(o.files['/data/room/index.html']).toBe('asset')
})

test('/office says it opened only when it did', async ($, on) => {
  const o = await office($, on)
  expect(await o.command()).toMatchObject({ text: 'Agent office opened in the browser: http://localhost:5070' })
  expect(o.opened).toEqual(['open http://localhost:5070'])
  o.exitCode = 1
  expect(await o.command('start')).toMatchObject({ text: 'Open this in a browser: http://localhost:5070' })
})

test('the server comes back with the next session until it is stopped, and without it the file still opens', async ($, on) => {
  const o = await office($, on)
  expect(o.isServed).toBe(false)
  await o.command('start')
  o.isServed = false // the computer was off
  await o.start()
  await o.command()
  expect(o.isServed).toBe(true)
  o.files['/data/room/server.pid'] = '42'
  expect(await o.command('stop')).toMatchObject({ text: 'Agent office server stopped.' })
  expect([o.isServed, o.store.isServing]).toEqual([false, false])
  o.canServe = false
  expect(await o.command()).toMatchObject({ text: expect.stringContaining('/data/room/index.html (http://localhost:5070 could not start') })
})

test('a prompt typed over a running turn gets its own turn when it starts, and costs stay apart', async ($, on) => {
  const o = await office($, on)
  await o.say('first', 't1')
  await $.session.state({ status: 'busy' } as never)
  await $.prompt.submit({ text: 'second', origin: { kind: 'composer' }, wait: true, turnId: 't1' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/x/1b.ts' })
  o.usd = 5
  await o.end('answer of first', 't1')
  await $.turn.start({ text: 'second', turnId: 't2' })
  o.usd = 7
  await o.end('answer of second', 't2')
  expect((await o.log()).turns).toMatchObject([
    { prompt: 'first', usd: 5, answer: 'answer of first', items: [{ k: 'prompt', label: 'second' }, { label: '1b.ts' }] },
    { prompt: 'second', usd: 2, answer: 'answer of second', items: [] },
  ])
})

test('an agent works for the prompt that started it, and its report opens no turn', async ($, on) => {
  const o = await office($, on)
  await o.say('spawn', 't1')
  await $.turn.start({ text: 'go', turnId: 'a', agentId: 'a1' })
  await o.end('started', 't1')
  await o.say('what is 2+2', 't2')
  await $.tool.call({ tool: 'Read', file_path: '/x/big.ts', agentId: 'a1' })
  await o.end('4', 't2')
  await o.say('<task-notification>', 't3', 'task-notification')
  const { turns } = await o.log()
  expect(turns.map(t => [t.prompt, t.items.length])).toEqual([['spawn', 1], ['what is 2+2', 0]])
})

test('an agent has its own instruction, calls and answer, apart from the prompt that started it', async ($, on) => {
  const o = await office($, on)
  await o.say('research cars', 't1')
  await $.turn.start({ text: 'Find the hunter2 cars', turnId: 'a', agentId: 'a1' })
  await $.tool.call({ tool: 'WebSearch', mode: 'standard', query: 'cars', agentId: 'a1' })
  await $.tool.call({ tool: 'WebSearch', mode: 'standard', query: 'more cars', agentId: 'a1' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'a', reason: 'answer', agentId: 'a1' })
  await $.agent.report({ agentId: 'a1', subagentType: 'Explore', status: 'completed', text: 'Found 3, hunter2', provider: { plugin: 'engine', tier: 'core' } } as never)
  await o.end('three cars', 't1')
  const first = await o.log()
  expect(first.agents[0]).toMatchObject({ prompt: 'Find the [REDACTED] cars', turn: 1, tools: { WebSearch: 2 }, answer: 'Found 3, [REDACTED]' })
  expect(first.turns[0]).toMatchObject({ prompt: 'research cars', answer: 'three cars' })
  // Woken by a message in a later turn: the instruction stays, the message is a step, and the old answer is gone.
  await o.say('go on', 't2')
  await $.turn.start({ text: 'Also find vans', turnId: 'b', agentId: 'a1' })
  const second = await o.log()
  expect(second.agents[0]).toMatchObject({ prompt: 'Find the [REDACTED] cars', turn: 1 })
  expect(second.agents[0]?.answer).toBeUndefined()
  expect(second.turns[1]?.items).toMatchObject([{ k: 'prompt', label: 'Also find vans', agent: 'a1' }])
})

test("an agent's brief is still there when its session is resumed", async ($, on) => {
  const saved = 'office.put(1,{"id":"s-1","agents":[{"id":"a1","prompt":"look","turn":1,"tools":{"Read":3},"answer":"ok"}],"turns":[{"n":1,"prompt":"p","at":1,"items":[]}]})\n'
  const o = await office($, on, { '/data/room/data/s-1.js': saved })
  expect((await o.log()).agents[0]).toMatchObject({ prompt: 'look', turn: 1, tools: { Read: 3 }, answer: 'ok' })
})

test('/resume goes on with the log the session has, and /clear starts an empty one', async ($, on) => {
  const o = await office($, on, old('s-2', 'before'))
  await o.say('here', 't1')
  await o.log()
  o.id = 's-2'
  await o.say('after', 't2')
  expect((await o.log()).turns).toMatchObject([{ n: 1, prompt: 'before', end: 1, items: [{ ms: 0 }] }, { n: 2, prompt: 'after' }])
  o.id = 's-3'
  expect((await o.log()).turns).toEqual([])
  expect(o.files['/data/room/data/s-1.js']).toContain('here')
})

test('an old log that is already gone stops nothing', async ($, on) => {
  const o = await office($, on, old('old', 'x'))
  expect(Object.keys(o.files)).not.toContain('/data/room/data/old.js')
  o.canRemove = false
  Object.assign(o.files, old('old', 'x'))
  await o.start()
  expect(await o.command()).toMatchObject({ text: expect.stringContaining('opened in the browser') })
})

test('a review waits for a finished prompt, then goes out on the next second and has a turn of its own', async ($, on) => {
  const o = await office($, on)
  await o.say('log in with hunter2', 't1')
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(await o.command('review')).toMatchObject({ text: expect.stringContaining('Nothing to review') })
  await o.end('done', 't1')
  expect(await o.command('review')).toMatchObject({ text: 'Reviewing prompt #1.' })
  expect(o.prompts).toHaveLength(1)
  await new Promise<void>(done => {
    o.arrived = done
    o.second()
  })
  expect(o.prompts[1]).toContain('prompt: log in with [REDACTED]')
  await $.turn.start({ text: o.prompts[1] ?? '', turnId: 't2' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await o.end('use less', 't2')
  expect((await o.log()).turns).toMatchObject([{ answer: 'done' }, { prompt: '/office review', answer: 'use less' }])
  expect(await o.command('review')).toMatchObject({ text: 'Reviewing prompt #1.' })
})
