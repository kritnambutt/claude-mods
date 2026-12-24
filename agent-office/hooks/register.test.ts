import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import type { Turn } from './office'

const FROM = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

// An engine around the mod: a disk, a clock, a session. `log` is what the page would read.
const office = async ($: Engine, on: On, saved: Record<string, string> = {}) => {
  const files: Record<string, string> = { ...saved }
  const o = { id: 's-1', usd: 0, now: 1_000_000_000, opened: [] as string[], prompts: [] as string[], canRemove: true, exitCode: 0, second: () => {}, arrived: () => {} }
  on('clock.now', () => ({ value: (o.now += 10) }))
  on('clock.every', () => new Promise(done => (o.second = () => done({ value: undefined } as never))))
  on('command.register', () => ({ value: undefined }) as never)
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('process.run', (_, e) => {
    o.opened.push((e as unknown as { argv: string[] }).argv.join(' '))
    return { value: { exitCode: o.exitCode, stdout: '', stderr: '' } } as never
  })
  on('store.set', () => ({ value: { isSet: false, version: 1 } }) as never)
  on('store.get', () => ({ value: 'room' }) as never)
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
  const command = (args = '') => $.command.run({ command: 'office', args, ...FROM })
  const say = async (text: string, turnId: string, kind = 'composer') => {
    await $.prompt.submit({ text, origin: { kind }, wait: true } as never)
    await $.turn.start({ text, turnId })
  }
  const end = (answer: string, turnId: string) => $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId, reason: 'answer' })
  const log = async () => {
    await command()
    const file = files[`/data/room/data/${o.id}.js`] ?? ''
    return JSON.parse(file.slice(file.indexOf('{'), file.lastIndexOf('}') + 1)) as { name: string; limits: unknown; agents: Array<{ needs?: string }>; turns: Turn[] }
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
  expect(await o.command()).toMatchObject({ text: 'Agent office opened in the browser.' })
  expect(o.opened).toEqual(['open /data/room/index.html'])
  o.exitCode = 1
  expect(await o.command()).toMatchObject({ text: expect.stringContaining('/data/room/index.html') })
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
  expect(await o.command()).toMatchObject({ text: 'Agent office opened in the browser.' })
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
