import { expect, test } from 'claude-code/testing'

import { addLine, newCodexLog } from './codex'

const line = (type: string, payload: object, s = 0) => JSON.stringify({ timestamp: new Date(1000 * s).toISOString(), ordinal: s, type, payload })
const item = (s: number, it: object) => line('event_msg', { type: 'item_completed', item: { id: `i${s}`, ...it }, started_at_ms: s * 1000 - 500, completed_at_ms: s * 1000 }, s)
const meta = (more = {}) => line('session_meta', { id: 'c-1', cwd: '/home/me/shop', timestamp: new Date(0).toISOString(), source: 'vscode', ...more })
const mask = async (t: string) => t.replace('hunter2', '[REDACTED]')

test("a Codex log becomes the office's turns, with credentials masked", async () => {
  const log = newCodexLog(meta())
  if (log === undefined) throw new Error('no log')
  for (const l of [
    line('event_msg', { type: 'task_started', model_context_window: 1000 }, 1),
    line('turn_context', { model: 'gpt-x', effort: 'high' }, 1),
    line('response_item', { type: 'message', content: 'not read' }, 1),
    item(2, { type: 'UserMessage', content: [{ type: 'text', text: 'use hunter2' }] }),
    item(3, { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'npm test'], status: 'failed' }),
    item(4, { type: 'FileChange', changes: { '/x/a.ts': {}, '/x/b.ts': {} } }),
    item(5, { type: 'Extension', kind: 'web.search', query: 'how to' }),
    item(6, { type: 'Reasoning' }),
    line('token_usage_record', { model: 'gpt-x', usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 5 } }, 7),
    'half a li',
  ]) await addLine(log, l, mask)
  expect(log).toMatchObject({ isBusy: true, tokens: 100, window: 1000, model: 'gpt-x', effort: 'high', at: 7000 })
  expect(log.turns).toMatchObject([{ prompt: 'use [REDACTED]', input: 40, read: 60, output: 5 }])
  expect(log.turns[0]?.items.map(i => [i.k, i.label, i.bad, i.ms])).toEqual([['bash', 'npm test', true, 500], ['edit', 'a.ts', false, 500], ['edit', 'b.ts', false, 500], ['web', 'how to', false, 500]])
  await addLine(log, line('event_msg', { type: 'task_complete', last_agent_message: 'done' }, 9), mask)
  expect(log).toMatchObject({ isBusy: false, turns: [{ end: 9000, answer: 'done', reason: 'answer' }] })
})

test("a thread Codex opened by itself, and a file that is no log, are left out", () => {
  expect(newCodexLog(meta({ source: { subagent: { other: 'guardian' } } }))).toBeUndefined()
  expect(newCodexLog(meta({ id: '../x' }))).toBeUndefined()
  expect(newCodexLog('nonsense')).toBeUndefined()
})
