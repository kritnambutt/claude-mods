// Pure helpers for the meter pane, kept apart from the hooks so tests can reach them.
import type { AgentRun, Kind, Latest, SkillLoad, Step, Todo } from '../types'

export const WARN_AT = 0.9

export const size = (n: number): string => {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1_000) return `${(n / 1000).toFixed(1).replace('.0', '')}k`
  return String(Math.round(n))
}

// The most an image costs: one token per 28x28 pixel patch, up to this many (platform docs, "Vision").
const IMAGE_MAX = 4784

type Media = { dimensions?: { displayWidth?: number; displayHeight?: number } }

// Characters / 4, but an image's base64 counts as the image's own tokens, not as text.
export const estimateTokens = (value: unknown): number => {
  let media = 0
  try {
    const text = JSON.stringify(value ?? '', function (this: Media, key: string, v: unknown) {
      // A file's or an MCP image's bytes, a notebook cell's, or the data URI a Bash command printed.
      const isMedia = typeof v === 'string' && v.length > 1000 &&
        (/^data:image\/[\w.+-]+;base64,/.test(v) || (/^(base64|data|image_data)$/.test(key) && /^[\w+/=-]+$/.test(v.slice(0, 1000))))
      if (!isMedia) return v
      const { displayWidth: w, displayHeight: h } = this.dimensions ?? {}
      // shortcut: media with no size (a PDF, an MCP image) counts as one full image, count pages if PDFs matter
      media += w && h ? Math.min(IMAGE_MAX, Math.ceil(w / 28) * Math.ceil(h / 28)) : IMAGE_MAX
      return ''
    })
    return Math.round(text.length / 4) + media
  } catch {
    return 0
  }
}

export const labelFor = (tool: string, input: Record<string, unknown>): string => {
  const path = input.file_path ?? input.path
  if (typeof path === 'string') return path.split('/').pop() ?? path
  if (typeof input.command === 'string') return input.command.slice(0, 40)
  return tool
}

export const trimNote = (result: unknown): string | null => {
  const out = (result as { stdout?: unknown } | null)?.stdout
  const m = typeof out === 'string' ? out.match(/^\[Output trimmed to the last (\d+) lines/) : null
  return m ? `keeps last ${m[1]} lines` : null
}

// Same rules as ~/.claude/session-meter/prompt_notes.py: [pattern, short label, full note, add when missing?].
const RULES: Array<[RegExp, string, string, boolean]> = [
  [
    /\b(whole|entire|every|all)\b.{0,30}\b(folders?|files|repo|codebase|project)\b/i,
    'wide search',
    'Use an Explore agent for any wide search and report back only a short summary.',
    false,
  ],
  [
    /\b(tests?|e2e|lint)\b/i,
    'affected tests only',
    'Run only the test files affected by the change, and show failures only.',
    false,
  ],
  [
    /\b(figma|design|mockup)\b/i,
    'one design frame',
    'Fetch only the selected design frame, and only its spacing and colour values.',
    false,
  ],
  [
    /\b(until|stop when|done when|finish when)\b/i,
    'stop condition',
    'Stop when the changed files pass their tests, then summarise in three lines.',
    true,
  ],
]

const matching = (text: string) =>
  text.trim() === '' ? [] : RULES.filter(([re, , , whenMissing]) => re.test(text) !== whenMissing)

export const promptNotes = (text: string): string[] => matching(text).map(([, label]) => label)

// The prompt as it would read with the notes written in, so the next prompt can start that way.
export const rewritePrompt = (text: string, maxOriginal = 100): string | null => {
  const notes = matching(text)
  if (notes.length === 0) return null
  const flat = text.trim().replace(/\s+/g, ' ')
  const original = flat.length > maxOriginal ? `${flat.slice(0, maxOriginal).trimEnd()}…` : flat
  return `${original} ${notes.map(([, , note]) => note).join(' ')}`
}

export const stepsLeft = (used: number, limit: number, deltas: number[]): number | null => {
  if (deltas.length === 0) return null
  const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length
  return avg > 0 ? Math.max(0, Math.floor((limit * WARN_AT - used) / avg)) : null
}

export const tip = (percent: number, heaviest?: { tool: string; tokens: number }, cacheCold = false): string | null => {
  if (percent >= 75) return 'Run /compact at the next break.'
  if (cacheCold) return 'The cache went cold, so the last request re-billed the whole context. Avoid long pauses and /model switches.'
  if (heaviest && heaviest.tokens >= 15000) return `${heaviest.tool} is the heaviest. Narrow it next time.`
  return null
}

// Cache health: how much of each request's prompt the cache served instead of billing it afresh.
const promptOf = (s: Step): number => s.input + s.read + s.write

export const hitPercent = (s: Pick<Step, 'input' | 'read' | 'write'>): number => {
  const total = s.input + s.read + s.write
  return total > 0 ? Math.round((s.read / total) * 100) : 0
}

export const sessionHitPercent = (steps: Step[]): number => {
  const read = steps.reduce((sum, s) => sum + s.read, 0)
  const total = steps.reduce((sum, s) => sum + promptOf(s), 0)
  return total > 0 ? Math.round((read / total) * 100) : 0
}

export const healthColor = (percent: number): 'green' | 'yellow' | 'red' =>
  percent >= 80 ? 'green' : percent >= 50 ? 'yellow' : 'red'

export const healthLabel = (percent: number): 'warm' | 'partial' | 'cold' =>
  percent >= 80 ? 'warm' : percent >= 50 ? 'partial' : 'cold'

// A miss: the request before was warm and this one mostly re-wrote the prompt.
export const isCacheMiss = (prev: Step | undefined, step: Step): boolean =>
  prev !== undefined && hitPercent(prev) >= 80 && hitPercent(step) < 50

// What each step cost, from the running session cost: a step runs until the next one starts.
export const stepCosts = (steps: Step[], nowUsd: number): number[] =>
  steps.map((s, i) => Math.max(0, (steps[i + 1]?.costAtStart ?? nowUsd) - s.costAtStart))

export const usd = (n: number): string => (n >= 0.01 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`)

export const until = (iso: string | undefined, now: number): string => {
  const secs = iso ? Math.floor((Date.parse(iso) - now) / 1000) : NaN
  if (!Number.isFinite(secs)) return ''
  if (secs <= 0) return 'now'
  const d = Math.floor(secs / 86400)
  const h = Math.floor((secs % 86400) / 3600)
  const m = Math.floor((secs % 3600) / 60)
  if (d) return `${d}d ${h}h`
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`
}

// Progress bar in the status line's style: ▰▰▰▱▱. A non-zero value always shows one filled cell.
export const bar = (percent: number, width: number): { filled: string; empty: string } => {
  const clamped = Math.min(100, Math.max(0, percent))
  const cells = Math.min(width, Math.max(clamped > 0 ? 1 : 0, Math.round((clamped / 100) * width)))
  return { filled: '▰'.repeat(cells), empty: '▱'.repeat(width - cells) }
}

export const levelColor = (percent: number): 'green' | 'yellow' | 'red' =>
  percent >= WARN_AT * 100 ? 'red' : percent >= 60 ? 'yellow' : 'green'

export const limitLabel = (kind: string): string =>
  kind === 'five_hour' ? '5h limit' : kind === 'seven_day' ? '7d limit' : kind === 'spend_limit' ? 'Spend limit' : kind

// "claude-sonnet-5-5" -> "Sonnet 5.5"; an alias or an unknown id is shown as given.
export const modelLabel = (id: string): string => {
  const m = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/i)
  if (!m) return id === '' ? 'unknown' : id
  const name = (m[1] as string).charAt(0).toUpperCase() + (m[1] as string).slice(1)
  return `${name} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

// Effort as filled cells, like the status line's ▮▮▯▯▯: low is 1 of 5, max is 5.
export const effortBar = (effort: string): { filled: string; empty: string } => {
  const n = EFFORTS.indexOf(effort) + 1
  return { filled: '▮'.repeat(n), empty: '▯'.repeat(EFFORTS.length - n) }
}

export const effortLabel = (effort: string): string => (effort === '' ? 'n/a' : effort)

// Permission mode as the footer names it.
export const modeLabel = (mode: string): string =>
  ({
    default: 'default',
    acceptEdits: 'accept edits',
    bypassPermissions: 'bypass',
    plan: 'plan',
    dontAsk: "don't ask",
    auto: 'auto',
  })[mode] ?? (mode === '' ? 'default' : mode)

export const modeColor = (mode: string): 'green' | 'yellow' | 'red' | 'cyan' =>
  mode === 'plan' ? 'cyan' : mode === 'bypassPermissions' ? 'red' : mode === 'default' || mode === '' ? 'green' : 'yellow'

// A rule's path made short: .claude/rules/foo.md, or CLAUDE.md for a memory file.
export const ruleLabel = (path: string): string => {
  const i = path.indexOf('.claude/')
  return i >= 0 ? path.slice(i) : (path.split('/').pop() ?? path)
}

export const addUnique = <T extends { path: string }>(list: T[], item: T): T[] =>
  list.some(r => r.path === item.path) ? list : [...list, item]

export const ruleReason = (reason: string): string =>
  ({
    session_start: 'always on',
    path_glob_match: 'matched a path',
    nested_traversal: 'nested dir',
    include: 'imported',
    compact: 'after compact',
  })[reason] ?? reason

// Tool-call count in the turn's own words, e.g. "3 skills".
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

// What a tool call does, for the cost-by-action totals.
export const kindOf = (tool: string): Exclude<Kind, 'answer'> => {
  if (/^(Read|Grep|Glob|LS|WebFetch|WebSearch|NotebookRead|ToolSearch)$/.test(tool)) return 'reading'
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) return 'writing'
  if (/^(Bash|BashOutput|KillShell|PowerShell|Monitor)$/.test(tool)) return 'commands'
  if (/^(Agent|Task|Workflow|SendMessage)$/.test(tool)) return 'agents'
  if (tool.startsWith('mcp__')) return /(get|read|search|list|fetch|find|query|snapshot)/i.test(tool.split('__').pop() ?? '') ? 'reading' : 'other'
  return 'other'
}

export const KINDS: Kind[] = ['reading', 'writing', 'commands', 'agents', 'other', 'answer']

export const kindLabel = (k: Kind): string =>
  ({ reading: 'reading', writing: 'writing', commands: 'running commands', agents: 'agents', other: 'other tools', answer: 'answering' })[k]

// A tool call named the way the transcript names it: Bash(npm test), Read(meter.ts), Agent(test-runner).
export const actionLabel = (tool: string, input: unknown, max = 24): string => {
  const i = (input ?? {}) as Record<string, unknown>
  const pick = (...keys: string[]) => keys.map(k => i[k]).find(v => typeof v === 'string' && v.trim() !== '') as string | undefined
  let arg: string | undefined =
    tool === 'Agent' || tool === 'Task'
      ? pick('subagent_type', 'description')
      : tool === 'Skill'
        ? pick('skill')
        : pick('command', 'file_path', 'path', 'pattern', 'url', 'query', 'description')
  if (arg !== undefined && /^(Read|Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) arg = arg.split('/').pop()
  const name = tool.startsWith('mcp__') ? tool.split('__').slice(1).join(':') : tool
  if (arg === undefined) return name
  const flat = arg.replace(/\s+/g, ' ').trim()
  return `${name}(${flat.length > max ? `${flat.slice(0, max - 1)}…` : flat})`
}

// The step's actions in one line: the first, then how many more.
export const stepAction = (s: Pick<Step, 'actions'>): string => {
  const a = s.actions ?? []
  if (a.length === 0) return s.actions === undefined ? '' : 'answer'
  return a.length === 1 ? (a[0] as string) : `${a[0]} +${a.length - 1}`
}

// Each step's cost split evenly over its tool calls' kinds, summed per kind. Steps from before kinds were
// recorded are left out, so the totals can sum to less than the session's.
export const costByKind = (steps: Step[], costs: number[]): Array<{ kind: Kind; usd: number; steps: number }> => {
  const sums = new Map<Kind, { usd: number; steps: number }>()
  steps.forEach((s, i) => {
    if (s.kinds === undefined) return
    const kinds: Kind[] = s.kinds.length === 0 ? ['answer'] : s.kinds
    const share = (costs[i] ?? 0) / kinds.length
    for (const k of new Set(kinds)) {
      const n = kinds.filter(x => x === k).length
      const cur = sums.get(k) ?? { usd: 0, steps: 0 }
      sums.set(k, { usd: cur.usd + share * n, steps: cur.steps + 1 })
    }
  })
  return KINDS.filter(k => sums.has(k)).map(k => ({ kind: k, ...(sums.get(k) as { usd: number; steps: number }) }))
}

// List prices in USD per million tokens (input, output, cache read). A 5-minute cache write is 1.25x input.
// From the Claude API model table (cached 2026-10-06). Older models of a family are priced as its current one.
const PRICES: Array<[RegExp, { input: number; output: number; read: number }]> = [
  [/fable|mythos/i, { input: 10, output: 50, read: 0.25 }],
  [/opus/i, { input: 4, output: 20, read: 0.2 }],
  [/sonnet/i, { input: 2, output: 10, read: 0.2 }],
  [/haiku/i, { input: 0.1, output: 0.5, read: 0.01 }],
]

export const priceOf = (model: string) => PRICES.find(([re]) => re.test(model))?.[1] ?? null

export type Usage = { input: number; output: number; read: number; write: number }

// What the tokens cost on `model` at list price; null for a model with no known price.
export const priceUsage = (model: string, u: Usage): number | null => {
  const p = priceOf(model)
  if (p === null) return null
  return (u.input * p.input + u.write * p.input * 1.25 + u.read * p.read + u.output * p.output) / 1_000_000
}

// Tokens an agent kept out of the main window: what it read into its own context, less what it handed back.
export const keptOut = (a: Pick<AgentRun, 'peak' | 'returned'>): number => Math.max(0, a.peak - a.returned)

// Per agent type: runs, tokens kept out, actual cost, and the same tokens priced on the main model.
export const agentScores = (runs: AgentRun[], mainModel: string) => {
  const by = new Map<string, { type: string; model: string; calls: number; running: number; kept: number; usd: number; onMain: number | null }>()
  for (const r of runs) {
    const cur = by.get(r.type) ?? { type: r.type, model: r.model, calls: 0, running: 0, kept: 0, usd: 0, onMain: 0 }
    const main = priceUsage(mainModel, r)
    by.set(r.type, {
      ...cur,
      model: r.model || cur.model,
      calls: cur.calls + 1,
      running: cur.running + (r.done ? 0 : 1),
      kept: cur.kept + keptOut(r),
      usd: cur.usd + r.usd,
      onMain: cur.onMain === null || main === null ? null : cur.onMain + main,
    })
  }
  return [...by.values()].sort((a, b) => b.usd - a.usd)
}

// Old state may hold skills as bare names.
export const skillLoads = (skills: ReadonlyArray<SkillLoad | string>): SkillLoad[] =>
  skills.map(s => (typeof s === 'string' ? { name: s, tokens: 0 } : s))

// A rule file's short name: activation-signal for .claude/rules/activation-signal.md, CLAUDE.md as is.
export const ruleName = (path: string): string => {
  const file = path.split('/').pop() ?? path
  return /\/\.claude\/rules\//.test(path) ? file.replace(/(\.instructions)?\.md$/, '') : file
}

// What a command's transcript row says /effort changed: the level, ultracode, or nothing.
export const effortFrom = (text: string): Partial<Pick<Latest, 'effort' | 'ultracode'>> => {
  const level = text.match(/^<local-command-stdout>Set effort level to (\w+)/)?.[1]
  const ultra = text.match(/^<local-command-stdout>Ultracode (on|off)\b/)?.[1]
  return { ...(level && { effort: level }), ...(ultra && { ultracode: ultra === 'on' }) }
}

// The checklist as the model sent it, made safe to draw: one line each, 20 steps at most.
export const cleanTodos = (input: unknown): Todo[] =>
  (Array.isArray(input) ? input : [])
    .filter(t => typeof t?.text === 'string' && t.text.trim() !== '')
    .slice(0, 20)
    .map(t => ({
      text: t.text.replace(/\s+/g, ' ').trim().slice(0, 80),
      status: t.status === 'in_progress' || t.status === 'completed' ? t.status : 'pending',
    }))

export const todoMark = (status: Todo['status']): string => ({ pending: '☐', in_progress: '◐', completed: '☑' })[status]

export const stepsDone = (todos: Todo[]): string => `${todos.filter(t => t.status === 'completed').length}/${todos.length}`

// What a checklist still has to do, on one line.
export const todosLeft = (todos: Todo[]): string => {
  const left = todos.filter(t => t.status !== 'completed')
  return left.length === 0 ? '☑ all steps done' : left.map(t => `${todoMark(t.status)} ${t.text}`).join('  ')
}

export const elapsed = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

export const MAX_RUNS = 100

const NEW_RUN: Omit<AgentRun, 'id'> = {
  toolUseId: '', type: 'agent', description: '', model: '',
  requests: 0, input: 0, output: 0, read: 0, write: 0, peak: 0, returned: 0, usd: 0, done: false,
}

// Adds a run, or fills in the one with its id. A full list drops its oldest finished run, never one still working.
export const putRun = (runs: AgentRun[], run: Pick<AgentRun, 'id'> & Partial<AgentRun>): AgentRun[] => {
  if (runs.some(r => r.id === run.id)) return runs.map(r => (r.id === run.id ? { ...r, ...run } : r))
  const list = [...runs, { ...NEW_RUN, ...run }]
  const oldest = list.length > MAX_RUNS ? list.findIndex(r => r.done) : -1
  return list.filter((_, i) => i !== oldest)
}

// The latest chat's agents: everything still running, then what ended since the prompt, newest first.
// A run that never made a request here (a remote agent's, a teammate's in its own terminal pane) sends no end
// either, so it leaves with the chat that spawned it.
export const chatAgents = (runs: AgentRun[], since: number) => {
  const running = runs.filter(r => !r.done && (r.requests > 0 || (r.startedAt ?? since) >= since))
  const ended = runs.filter(r => r.done && (r.endedAt ?? 0) >= since).reverse()
  const rows = [...running, ...ended]
  return { rows, running: running.length, ended: ended.length, usd: rows.reduce((sum, r) => sum + r.usd, 0) }
}
