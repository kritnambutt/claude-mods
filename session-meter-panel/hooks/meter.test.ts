import { expect, test } from 'claude-code/testing'

import {
  addUnique, bar, effortBar, healthColor, healthLabel, hitPercent, isCacheMiss, levelColor, limitLabel, modeColor, modeLabel, modelLabel, plural, promptNotes, rewritePrompt, ruleLabel, ruleReason,
  sessionHitPercent, size, stepCosts, stepsLeft, tip, trimNote, until, usd,
} from './meter'
import {
  actionLabel, agentScores, chatAgents, cleanTodos, costByKind, effortFrom, elapsed, estimateTokens, keptOut, kindOf, priceUsage, putRun, ruleName,
  skillLoads, stepAction, stepsDone, todosLeft,
} from './meter'
import type { AgentRun, Step } from '../types'

const step = (n: number, costAtStart: number, input: number, read: number, write: number): Step => ({
  n, model: 'm', costAtStart, input, output: 100, read, write,
})

test('cache hit rate, health and session average', () => {
  expect(hitPercent(step(1, 0, 100, 900, 0))).toBe(90)
  expect(hitPercent(step(1, 0, 0, 0, 0))).toBe(0)
  expect(healthLabel(90)).toBe('warm')
  expect(healthLabel(60)).toBe('partial')
  expect(healthLabel(10)).toBe('cold')
  expect(healthColor(90)).toBe('green')
  expect(healthColor(10)).toBe('red')
  expect(sessionHitPercent([step(1, 0, 0, 0, 1000), step(2, 0, 0, 1000, 0)])).toBe(50)
})

test('a miss is a warm request followed by a mostly re-written one', () => {
  const warm = step(1, 0, 10, 990, 0)
  expect(isCacheMiss(warm, step(2, 0, 10, 100, 890))).toBe(true)
  expect(isCacheMiss(warm, step(2, 0, 10, 900, 90))).toBe(false)
  expect(isCacheMiss(undefined, step(1, 0, 0, 0, 1000))).toBe(false)
  expect(tip(10, undefined, true)).toContain('cache went cold')
})

test('step cost is the gap to the next step, the last one to now', () => {
  const costs = stepCosts([step(1, 0.1, 0, 0, 0), step(2, 0.14, 0, 0, 0)], 0.15)
  expect(costs.map(c => +c.toFixed(2))).toEqual([0.04, 0.01])
  expect(usd(0.042)).toBe('$0.04')
  expect(usd(0.0031)).toBe('$0.003')
})

test('size formats like the status line', () => {
  expect(size(950)).toBe('950')
  expect(size(5200)).toBe('5.2k')
  expect(size(19000)).toBe('19k')
  expect(size(1_000_000)).toBe('1M')
})

test('prompt notes match prompt_notes.py', () => {
  expect(promptNotes('fix it')).toEqual(['stop condition'])
  expect(promptNotes('run tests until green')).toEqual(['affected tests only'])
  expect(promptNotes('')).toEqual([])
})

test('trim note, steps and tip', () => {
  expect(trimNote({ stdout: '[Output trimmed to the last 60 lines. x]\n...' })).toBe('keeps last 60 lines')
  expect(trimNote({ stdout: 'plain' })).toBeNull()
  expect(stepsLeft(100_000, 200_000, [10_000])).toBe(8)
  expect(stepsLeft(0, 200_000, [])).toBeNull()
  expect(tip(80)).toBe('Run /compact at the next break.')
  expect(tip(10, { tool: 'Bash', tokens: 19000 })).toBe('Bash is the heaviest. Narrow it next time.')
  expect(until('2026-10-15T02:00:00Z', Date.parse('2026-10-15T00:00:00Z'))).toBe('2h 00m')
})

test('until switches to days past 24h', () => {
  expect(until('2026-10-21T04:00:00Z', Date.parse('2026-10-15T00:00:00Z'))).toBe('6d 4h')
})

test('bar fills proportionally and never hides a non-zero value', () => {
  expect(bar(50, 10)).toEqual({ filled: '▰▰▰▰▰', empty: '▱▱▱▱▱' })
  expect(bar(0, 5)).toEqual({ filled: '', empty: '▱▱▱▱▱' })
  expect(bar(1, 10).filled).toBe('▰')
  expect(bar(150, 4).empty).toBe('')
})

test('level colour and limit labels', () => {
  expect(levelColor(10)).toBe('green')
  expect(levelColor(70)).toBe('yellow')
  expect(levelColor(95)).toBe('red')
  expect(limitLabel('five_hour')).toBe('5h limit')
  expect(limitLabel('seven_day')).toBe('7d limit')
})

test('rewrite appends the notes to the prompt, shortening a long original', () => {
  expect(rewritePrompt('fix the login bug')).toBe(
    'fix the login bug Stop when the changed files pass their tests, then summarise in three lines.',
  )
  expect(rewritePrompt('run tests until green')).toBe(
    'run tests until green Run only the test files affected by the change, and show failures only.',
  )
  expect(rewritePrompt('   ')).toBeNull()
  const long = rewritePrompt('word '.repeat(60)) ?? ''
  expect(long).toContain('…')
  expect(long.length).toBeLessThan(250)
})

test('model, effort and mode read as the footer shows them', () => {
  expect(modelLabel('claude-sonnet-5-5')).toBe('Sonnet 5.5')
  expect(modelLabel('claude-fable-5-1')).toBe('Fable 5.1')
  expect(modelLabel('opus')).toBe('opus')
  expect(modelLabel('')).toBe('unknown')
  expect(effortBar('medium')).toEqual({ filled: '▮▮', empty: '▯▯▯' })
  expect(effortBar('max').empty).toBe('')
  expect(effortBar('').filled).toBe('')
  expect(modeLabel('acceptEdits')).toBe('accept edits')
  expect(modeLabel('')).toBe('default')
  expect(modeColor('plan')).toBe('cyan')
  expect(modeColor('bypassPermissions')).toBe('red')
})

test('rules are shortened, de-duplicated and explained', () => {
  expect(ruleLabel('/Users/me/repo/.claude/rules/activation-signal.md')).toBe('.claude/rules/activation-signal.md')
  expect(ruleLabel('/Users/me/repo/CLAUDE.md')).toBe('CLAUDE.md')
  const a = { path: '/x/CLAUDE.md', reason: 'session_start' }
  expect(addUnique([a], a)).toHaveLength(1)
  expect(addUnique([a], { path: '/y.md', reason: 'include' })).toHaveLength(2)
  expect(ruleReason('path_glob_match')).toBe('matched a path')
  expect(plural(1, 'skill')).toBe('1 skill')
  expect(plural(2, 'skill')).toBe('2 skills')
})

test('actions are named like the transcript and grouped by kind', () => {
  expect(actionLabel('Bash', { command: 'npm test' })).toBe('Bash(npm test)')
  expect(actionLabel('Read', { file_path: '/a/b/meter.ts' })).toBe('Read(meter.ts)')
  expect(actionLabel('Agent', { subagent_type: 'test-runner', prompt: 'x' })).toBe('Agent(test-runner)')
  expect(actionLabel('Bash', { command: 'a'.repeat(50) })).toHaveLength('Bash()'.length + 24)
  expect(actionLabel('mcp__atlassian__getJiraIssue', {})).toBe('atlassian:getJiraIssue')
  expect(kindOf('Grep')).toBe('reading')
  expect(kindOf('Edit')).toBe('writing')
  expect(kindOf('Bash')).toBe('commands')
  expect(kindOf('Agent')).toBe('agents')
  expect(kindOf('mcp__atlassian__getJiraIssue')).toBe('reading')
  expect(kindOf('mcp__atlassian__editJiraIssue')).toBe('other')
  expect(stepAction({ actions: ['Bash(npm test)'] })).toBe('Bash(npm test)')
  expect(stepAction({ actions: ['Read(a)', 'Read(b)'] })).toBe('Read(a) +1')
  expect(stepAction({ actions: [] })).toBe('answer')
  expect(stepAction({})).toBe('')
})

test('step cost splits evenly over its tool kinds', () => {
  const s = (kinds: Step['kinds']): Step => ({ ...step(1, 0, 0, 0, 0), kinds })
  const totals = costByKind([s(['reading', 'commands']), s([]), s(undefined)], [1, 0.5, 9])
  expect(totals).toEqual([
    { kind: 'reading', usd: 0.5, steps: 1 },
    { kind: 'commands', usd: 0.5, steps: 1 },
    { kind: 'answer', usd: 0.5, steps: 1 },
  ])
})

test('agents are priced at list price and compared with the main model', () => {
  const u = { input: 1_000_000, output: 0, read: 0, write: 0 }
  expect(priceUsage('claude-sonnet-5-5', u)).toBe(2)
  expect(priceUsage('claude-opus-5-5', { ...u, input: 0, write: 1_000_000 })).toBe(5)
  expect(priceUsage('mystery-model', u)).toBeNull()
  const run = (type: string, peak: number, returned: number, done = true): AgentRun => ({
    id: type + peak, toolUseId: 't', type, description: '', model: 'claude-sonnet-5-5',
    requests: 1, input: 1_000_000, output: 0, read: 0, write: 0, peak, returned, usd: 2, done,
  })
  expect(keptOut(run('a', 30_000, 1_000))).toBe(29_000)
  expect(keptOut(run('a', 100, 1_000))).toBe(0)
  const [score] = agentScores([run('test-runner', 30_000, 1_000), run('test-runner', 10_000, 0, false)], 'Opus 5.5')
  expect(score).toEqual({ type: 'test-runner', model: 'claude-sonnet-5-5', calls: 2, running: 1, kept: 39_000, usd: 4, onMain: 8 })
})

test('skills and rules read with their names', () => {
  expect(skillLoads(['old', { name: 'new', tokens: 10 }])).toEqual([{ name: 'old', tokens: 0 }, { name: 'new', tokens: 10 }])
  expect(ruleName('/r/.claude/rules/backend.instructions.md')).toBe('backend')
  expect(ruleName('/r/.claude/rules/activation-signal.md')).toBe('activation-signal')
  expect(ruleName('/r/CLAUDE.md')).toBe('CLAUDE.md')
})

test('an image counts as its own tokens, not as its base64 text', () => {
  const base64 = 'A'.repeat(680_000)
  const read = (dimensions?: object) => estimateTokens({ type: 'image', file: { base64, type: 'image/png', dimensions } })
  expect(read({ displayWidth: 1000, displayHeight: 1000 })).toBeLessThan(1400)
  expect(read({ displayWidth: 9000, displayHeight: 9000 })).toBeLessThan(4900)
  expect(read()).toBeLessThan(4900)
  // Long text under the same key is still text.
  expect(estimateTokens({ data: 'some words '.repeat(1000) })).toBeGreaterThan(2700)
})

test('effort and ultracode are read from what /effort printed, and from nothing else', () => {
  const out = (text: string) => effortFrom(`<local-command-stdout>${text}</local-command-stdout>`)
  expect(out('Ultracode on (this session only): dynamic workflows on every task.')).toEqual({ ultracode: true })
  expect(out('Ultracode off. Effort stays medium.')).toEqual({ ultracode: false })
  expect(out('Set effort level to xhigh (saved as your default)')).toEqual({ effort: 'xhigh' })
  expect(out("Ultracode isn't available on Haiku")).toEqual({})
  expect(effortFrom('Ultracode on')).toEqual({})
})

test('a checklist from the model is made safe to draw', () => {
  expect(cleanTodos('nope')).toEqual([])
  expect(cleanTodos([null, { text: ' ' }, { text: 'read\n  it', status: 'in_progress' }, { text: 'b', status: 'weird' }])).toEqual([
    { text: 'read it', status: 'in_progress' },
    { text: 'b', status: 'pending' },
  ])
  const todos = cleanTodos([{ text: 'a', status: 'completed' }, { text: 'b', status: 'in_progress' }, { text: 'c' }])
  expect(stepsDone(todos)).toBe('1/3')
  expect(todosLeft(todos)).toBe('◐ b  ☐ c')
  expect(todosLeft(cleanTodos([{ text: 'a', status: 'completed' }]))).toBe('☑ all steps done')
})

test('the latest chat shows running agents first, then what ended since the prompt', () => {
  const run = (id: string, done: boolean, endedAt?: number) => ({ id, done, endedAt, usd: 1 }) as AgentRun
  const chat = chatAgents([run('old', true, 5), run('a', true, 20), run('b', false), run('c', true, 30)], 10)
  expect(chat.rows.map(r => r.id)).toEqual(['b', 'c', 'a'])
  expect([chat.running, chat.ended, chat.usd]).toEqual([1, 2, 3])
  expect([elapsed(9_000), elapsed(72_000), elapsed(3_900_000)]).toEqual(['9s', '1m12s', '1h05m'])
})

test('an image in Bash output or a notebook cell is not counted as text', () => {
  const b64 = 'A'.repeat(200_000)
  expect(estimateTokens({ stdout: `data:image/png;base64,${b64}`, isImage: true })).toBeLessThan(5000)
  expect(estimateTokens({ cells: [{ image: { image_data: b64 } }] })).toBeLessThan(5000)
  expect(estimateTokens({ stdout: b64 })).toBeGreaterThan(49_000)
})

test('a full list drops the oldest finished run, never one still working', () => {
  let runs = putRun([], { id: 'long' })
  for (let i = 0; i < 120; i++) runs = putRun(runs, { id: `s${i}`, done: true })
  expect(runs.length).toBe(100)
  expect(runs[0]?.id).toBe('long')
  expect(runs[1]?.id).toBe('s21')
  expect(putRun(runs, { id: 'long', type: 'Explore' })[0]).toMatchObject({ type: 'Explore', done: false })
})

test('a run never heard from here leaves with the chat that spawned it', () => {
  const runs = putRun(putRun([], { id: 'remote', startedAt: 10 }), { id: 'local', startedAt: 10, requests: 1 })
  expect(chatAgents(runs, 5).running).toBe(2)
  expect(chatAgents(runs, 20).rows.map(r => r.id)).toEqual(['local'])
})
