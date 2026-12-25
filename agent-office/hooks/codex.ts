// Codex keeps a log of each session, one JSON event a line (~/.codex/sessions/**/rollout-*.jsonl). This turns those lines
// into the office's own turns, apart from the hooks so tests can reach it.
import { addItem, flat, MAX_TURNS, newTurn } from './office'
import type { Item, Turn } from './office'

// `at` is the time of its last event, `tokens` the size of its last request, `window` what the model can hold.
export type CodexLog = {
  id: string
  cwd: string
  startedAt: number
  at: number
  isBusy: boolean
  model?: string
  effort?: string
  tokens?: number
  window?: number
  turns: Turn[]
}

type Mask = (text: string) => Promise<string>
type Fields = Record<string, any> // another program's log: every field may be missing

// The other lines (what the model was sent, images, reasoning) can take megabytes each: they are not parsed.
const WANTED = /^\{"timestamp":"[^"]*",(?:"ordinal":\d+,)?"type":"(?:event_msg|turn_context|token_usage_record)"/

const parse = (line: string): Fields | undefined => {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

// A log from its first line. None for a thread Codex opened by itself, such as the one that reviews its approvals.
export const newCodexLog = (line: string): CodexLog | undefined => {
  const p = parse(line)?.payload
  if (typeof p?.id !== 'string' || !/^[\w-]+$/.test(p.id) || typeof p.cwd !== 'string' || p.source?.subagent !== undefined) return undefined
  const at = Date.parse(p.timestamp) || 0
  return { id: p.id, cwd: p.cwd, startedAt: at, at, isBusy: false, turns: [] }
}

const textOf = (content: unknown): string => (Array.isArray(content) ? content.map(c => c?.text ?? '').join('\n').trim() : '')
const pathOf = (url: unknown): string => {
  const path = String(url ?? '').replace(/^file:\/\//, '')
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

// What one finished step did, uncut. None for a step the page does not show, such as reasoning.
const stepOf = (i: Fields): Array<Pick<Item, 'k' | 'tool' | 'label' | 'detail' | 'file'>> => {
  const file = (k: 'read' | 'edit', tool: string, path: string) => ({ k, tool, label: path.split('/').pop() ?? path, detail: path, file: path })
  if (i.type === 'CommandExecution') return [{ k: 'bash', tool: 'Command', label: String(Array.isArray(i.command) ? i.command.at(-1) : i.command) }]
  if (i.type === 'McpToolCall') return [{ k: 'mcp', tool: String(i.tool), label: String(i.tool), detail: JSON.stringify(i.arguments ?? {}) }]
  if (i.type === 'FileChange') return Object.keys(i.changes ?? {}).map(path => file('edit', 'Edit', path))
  if (i.type === 'ImageView') return [file('read', 'View image', pathOf(i.path))]
  if (i.type === 'Extension' && i.kind === 'web.search') return [{ k: 'web', tool: 'Web', label: String(i.query ?? '') }]
  if (i.type === 'Extension') return [{ k: 'other', tool: String(i.kind), label: String(i.kind), ...(i.revisedPrompt && { detail: String(i.revisedPrompt) }) }]
  return []
}

export const addLine = async (log: CodexLog, line: string, mask: Mask): Promise<void> => {
  const r = WANTED.test(line) ? parse(line) : undefined
  const p: Fields | undefined = r?.payload
  if (r === undefined || p === undefined) return
  const at = Date.parse(r.timestamp) || log.at
  log.at = at
  if (r.type === 'turn_context') {
    log.model = p.model ?? log.model
    log.effort = p.effort ?? log.effort
    return
  }
  if (p.type === 'task_started' || log.turns.length === 0) log.turns = [...log.turns, newTurn((log.turns.at(-1)?.n ?? 0) + 1, '', at)].slice(-MAX_TURNS)
  const turn = log.turns.at(-1) as Turn
  if (r.type === 'token_usage_record') {
    const { input_tokens = 0, cached_input_tokens = 0, cache_write_input_tokens = 0, output_tokens = 0 } = p.usage ?? {}
    turn.model = p.model
    turn.input += input_tokens - cached_input_tokens - cache_write_input_tokens
    turn.read += cached_input_tokens
    turn.write += cache_write_input_tokens
    turn.output += output_tokens
    log.tokens = input_tokens
  } else if (p.type === 'task_started') {
    log.isBusy = true
    log.window = p.model_context_window ?? log.window
  } else if (p.type === 'task_complete' || p.type === 'turn_aborted') {
    log.isBusy = false
    turn.end = at
    turn.reason = p.type === 'task_complete' ? 'answer' : 'aborted'
    if (typeof p.last_agent_message === 'string') turn.answer = (await mask(p.last_agent_message)).slice(0, 600)
  } else if (p.type === 'item_completed' && p.item?.type === 'UserMessage') {
    const text = await mask(textOf(p.item.content))
    if (turn.prompt === '') turn.prompt = text.slice(0, 600)
    else addItem(turn, { id: String(p.item.id), k: 'prompt', tool: 'Prompt', label: flat(text, 200), at, ms: 0 })
  } else if (p.type === 'item_completed' && p.item) {
    const from = p.started_at_ms ?? at
    for (const step of stepOf(p.item)) {
      addItem(turn, {
        id: String(p.item.id), k: step.k, tool: step.tool, label: flat(await mask(step.label), 90), at: from, ms: (p.completed_at_ms ?? at) - from,
        ...(step.detail !== undefined ? { detail: flat(await mask(step.detail), 200) } : step.label.length > 90 && { detail: flat(await mask(step.label), 200) }),
        ...(step.file !== undefined && { file: await mask(step.file) }),
        bad: p.item.status === 'failed',
      })
    }
  }
}
