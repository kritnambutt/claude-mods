import type { EngineInterface, Register } from 'claude-code'

import { addLine, newCodexLog } from './codex'
import type { CodexLog } from './codex'
import { addItem, describe, flat, hintsOf, kindOf, MAX_TEXT, MAX_TURNS, newTurn, projectOf, reviewPrompt, words } from './office'
import type { Brief, Item, Turn } from './office'

const AGENTS = { plugin: 'session-meter-panel', key: 'agents' } as const
const CALLS = { plugin: 'session-meter-panel', key: 'calls' } as const
const LATEST = { plugin: 'session-meter-panel', key: 'latest' } as const
// What sends a prompt that is not the person's: an agent, a teammate (`unclassified`), another session.
const REPORTS = ['task-notification', 'peer', 'peer-send-message', 'observer', 'unclassified']
// skill.prompt logs the skill, the meter keeps the checklist, and the last is how an agent hands its answer back.
const NOT_LOGGED = ['Skill', 'mcp__session-meter-panel__todo', 'SubagentHandback']
const DAY = 86_400_000
// How a review's own turn is named in the log; it is never what the next review looks at.
const REVIEW = '/office review'
// The page takes a session that has not written for three of these as closed.
const HEARTBEAT = 15_000
const MINUTE = 60_000
const PORT = 5070
const ADDRESS = `http://localhost:${PORT}`
// The most one read of a file may ask for, and how far back into a Codex log to start: some are over 100 MB.
const CHUNK = 4 * 1024 * 1024
const CODEX_TAIL = 8 * CHUNK

// One session's log, kept here and written to its file.
let turns: Turn[] = []
let status: { status: string; waitingFor?: string } = { status: 'idle' }
let folder = ''
let sessionId = ''
let loading: Promise<void> | undefined
let written = ''
let writtenAt = 0
let isWriting = false
// The review to send, and the last one sent.
let review = ''
let sent = ''
// Texts that came from an agent or another session: a turn that starts with one goes on with the person's last prompt.
const reports = new Set<string>()
// By agent id: the turn its run began in, and the workflow run it belongs to.
const home = new Map<string, Turn>()
const team: Record<string, string> = {}
const briefs = new Map<string, Brief>()
// By skill: the agent that is calling it, since skill.prompt does not say whose it is.
const skillBy = new Map<string, string>()
// By call id: whose call waits for the person, and for which tool.
const needs = new Map<string, { agent: string; tool: string }>()
const masked = new Map<string, string>()
// By path: a Codex log and how far it was read. No `log` for one the page does not show.
const codex = new Map<string, { log?: CodexLog; offset: number; isCut: boolean; written: string; writtenAt: number }>()
const me = crypto.randomUUID()
let codexAt = 0
let isFollowing = false

// The text with its credentials masked. Remembered, since the agents' words are asked for again each second.
async function safe($: EngineInterface, text: string): Promise<string> {
  let clean = masked.get(text)
  if (clean === undefined) {
    try {
      clean = await $.session.redact(text.slice(0, 20_000)) // far past what is kept of any text
    } catch {
      clean = '[hidden]'
    }
    if (masked.size > 2000) masked.clear()
    if (text.length < 500) masked.set(text, clean)
  }
  return clean
}

async function spent($: EngineInterface): Promise<number | undefined> {
  try {
    return (await $.session.usage()).cost?.usd
  } catch {
    return undefined
  }
}

// The turns a session wrote before, as they stand now that nothing of them runs.
async function load($: EngineInterface, id: string) {
  turns = []
  briefs.clear()
  review = ''
  try {
    const text = await $.fs.read(`${folder}/data/${id}.js`)
    const saved: { turns: Turn[]; agents?: Array<Brief & { id: string }> } = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
    // An agent logged before briefs existed has no `tools`.
    for (const { id, prompt, turn, tools, answer } of saved.agents ?? []) if (tools !== undefined) briefs.set(id, { prompt, turn, tools, answer })
    for (const t of saved.turns) {
      t.end ??= t.at
      for (const i of t.items) i.ms ??= 0
    }
    turns = saved.turns
  } catch {
    // a new session: nothing to go on with
  }
}

// /clear and /resume go on under another id, without a session.start: the log follows the id.
async function enter($: EngineInterface): Promise<string> {
  const id = await $.session.id()
  if (id !== sessionId) {
    sessionId = id
    loading = load($, id)
  }
  await loading
  return id
}

async function begin($: EngineInterface, prompt: string) {
  const at = await $.clock.now()
  const last = turns[turns.length - 1]
  if (last !== undefined) last.end ??= at
  turns = [...turns, { ...newTurn((last?.n ?? 0) + 1, prompt, at), usdAt: await spent($) }].slice(-MAX_TURNS)
}

// The turn a call belongs to: the one its agent began in, else the latest.
async function turnFor($: EngineInterface, agentId?: string): Promise<Turn> {
  const own = agentId === undefined ? undefined : home.get(agentId)
  if (own !== undefined && turns.includes(own)) return own
  if (turns.length === 0) await begin($, '')
  return turns[turns.length - 1] as Turn
}

async function briefOf($: EngineInterface, agentId: string): Promise<Brief> {
  const { n } = await turnFor($, agentId)
  const brief = briefs.get(agentId) ?? { turn: n, tools: {} }
  briefs.set(agentId, brief)
  return brief
}

// This session's file for the page, when something changed or the page would take the session as closed.
async function publish($: EngineInterface) {
  if (folder === '' || isWriting) return
  isWriting = true
  try {
    const id = await enter($)
    const { value: agents = [] } = await $.state.get(AGENTS)
    const { value: calls = [] } = await $.state.get(CALLS)
    const { value: latest } = await $.state.get(LATEST)
    const { context, cost, rateLimits, startedAt } = await $.session.usage()
    const sizes = new Map(calls.map(c => [c.id, c.tokens]))
    for (const t of turns) for (const i of t.items) i.tok ??= sizes.get(i.id)
    const now = await $.clock.now()
    const people = []
    for (const a of agents) {
      const todos = []
      for (const t of a.todos ?? []) todos.push({ ...t, text: await safe($, t.text) })
      people.push({
        id: a.id, type: a.type, description: await safe($, a.description), model: a.model, done: a.done, failed: a.failed,
        startedAt: a.startedAt, endedAt: a.endedAt, todos, usd: a.usd, tokens: a.peak, team: team[a.id], ...briefs.get(a.id),
        needs: [...needs.values()].find(n => n.agent === a.id)?.tool,
      })
    }
    const name = projectOf(await $.session.cwd())
    const model = await $.session.model()
    if (id !== sessionId) return // the session changed under this write, and `turns` is the other one's
    const body = JSON.stringify({
      id,
      name,
      startedAt,
      ...status,
      model,
      effort: latest?.ultracode ? 'ultracode' : latest?.effort,
      context,
      usd: cost?.usd,
      limits: rateLimits,
      agents: people,
      turns: turns.map(t => ({ ...t, hints: hintsOf(t) })),
    })
    if (body === written && now - writtenAt < HEARTBEAT) return
    await $.fs.write(`${folder}/data/${id}.js`, `office.put(${now},${body})\n`)
    written = body
    writtenAt = now
    const ids = (await $.fs.list(`${folder}/data`)).filter(f => f.name.endsWith('.js') && now - f.mtimeMs < DAY).map(f => f.name.slice(0, -3))
    await $.fs.write(`${folder}/index.js`, `office.index(${JSON.stringify(ids)})\n`)
  } finally {
    isWriting = false
  }
}

// What was added to one Codex log since the last look, as far as its last whole line.
async function follow($: EngineInterface, path: string) {
  const { size } = await $.fs.stat(path)
  let f = codex.get(path)
  if (f === undefined || size < f.offset) {
    const [head = ''] = (await $.fs.read(path, { length: 1024 * 1024 })).split('\n', 1)
    const offset = Math.max(0, size - CODEX_TAIL)
    f = { log: newCodexLog(head), offset, isCut: offset > 0, written: '', writtenAt: 0 }
    codex.set(path, f)
  }
  if (f.log === undefined) return undefined
  while (f.offset < size) {
    // Bytes, since a chunk may end inside a character.
    const { base64 } = await $.fs.read(path, { as: 'bytes', offset: f.offset, length: Math.min(CHUNK, size - f.offset) })
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const end = bytes.lastIndexOf(10) + 1
    if (end === 0 && bytes.length < CHUNK) break // the line is still being written
    f.offset += end || bytes.length
    const lines = new TextDecoder().decode(bytes.subarray(0, end)).split('\n')
    if (f.isCut && end > 0) lines.shift()
    f.isCut = end === 0 // a line longer than a chunk is passed over
    for (const line of lines) await addLine(f.log, line, text => safe($, text))
  }
  return { ...f, log: f.log }
}

// The Codex sessions of the last day, each in a file like a Claude Code session's. Codex runs none of this mod, so one
// open Claude Code session reads its logs for the page, and another takes over when that one is gone.
async function followCodex($: EngineInterface) {
  const now = await $.clock.now()
  if (folder === '' || isFollowing || now - codexAt < 5000) return
  isFollowing = true
  codexAt = now
  try {
    const mark = `${folder}/codex.txt`
    const [who, since] = (await $.fs.read(mark).catch(() => '')).split(' ')
    if (who !== me && now - Number(since) < 20_000) return
    await $.fs.write(mark, `${me} ${now}`)
    const found = await $.process.run(['/bin/sh', '-c', 'find "${CODEX_HOME:-$HOME/.codex}/sessions" -name "rollout-*.jsonl" -mtime -1'])
    for (const path of found.stdout.split('\n').filter(Boolean)) {
      const f = await follow($, path).catch(() => undefined) // gone or unreadable: the others still show
      if (f === undefined) continue
      const { id, cwd, startedAt, at, isBusy, model, effort, tokens, window, turns } = f.log
      // Its log does not say when a session is closed: it counts as open while it works, and ten minutes after.
      const isOpen = now - at < (isBusy ? 30 : 10) * MINUTE
      const body = JSON.stringify({
        id: `codex-${id}`, tool: 'codex', name: projectOf(cwd), startedAt, status: isBusy ? 'busy' : 'idle', model, effort,
        context: { tokens, window, percent: tokens !== undefined && window ? (100 * tokens) / window : 0 },
        agents: [], turns: turns.map(t => ({ ...t, hints: hintsOf(t) })),
      })
      const kept = codex.get(path)
      if (kept === undefined || (body === f.written && !(isOpen && now - f.writtenAt >= HEARTBEAT))) continue
      await $.fs.write(`${folder}/data/codex-${id}.js`, `office.put(${isOpen ? now : at},${body})\n`)
      Object.assign(kept, { written: body, writtenAt: now })
    }
  } finally {
    isFollowing = false
  }
}

// Each second. A review goes out from here, since a command may not submit a prompt while it runs.
async function tick($: EngineInterface) {
  void followCodex($).catch(() => {}) // no Codex on this computer
  await publish($)
  if (review !== '') {
    sent = review
    review = ''
    void $.prompt.submit({ text: sent, asUser: true })
  }
}

// The folder every session of this plugin shares. Any local page can run a script whose path it knows, and the logs are
// scripts (a file:// page can load nothing else), so the name is random and kept in the store, which is no script.
async function shared($: EngineInterface, data: string): Promise<string> {
  await $.store.set('folder', crypto.randomUUID(), { ifVersion: 0 })
  return `${data}/${await $.store.get('folder')}`
}

// Whether the office's own server answers on the port, and not some other program.
async function isServed($: EngineInterface, ...wait: string[]): Promise<boolean> {
  const who = await $.process.run(['curl', '-s', '-m', '5', ...wait, `http://127.0.0.1:${PORT}/who`]).catch(() => undefined)
  return who?.stdout === folder.split('/').pop()
}

// Starts the server unless it runs. It is no child of this session, so it goes on after it.
async function serve($: EngineInterface): Promise<boolean> {
  if (await isServed($)) return true
  await $.process.run(['/bin/sh', '-c', 'nohup python3 "$0" "$1" "$2" >/dev/null 2>&1 &', `${$.plugin.root}/server.py`, folder, String(PORT)]).catch(() => undefined)
  return isServed($, '--retry', '4', '--retry-delay', '1', '--retry-connrefused')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'office',
      description: `Open the agent office at ${ADDRESS}; "stop" ends its server, "review" has Claude review your last prompt`,
      argumentHint: '[start|stop|review]',
    })
    const data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
    if (data !== undefined) {
      const to = await shared($, data)
      for (const f of ['index.html', 'app.js', 'art.js']) await $.fs.write(`${to}/${f}`, await $.fs.read(`${$.plugin.root}/web/${f}`))
      folder = to
      await enter($)
      $.clock.every(1000, () => tick($))
      // Once started it stays the way to the office, also after the computer was off, until /office stop.
      if ((await $.store.get('isServing')) === true) void serve($)
      const now = await $.clock.now()
      const old = (await $.fs.exists(`${to}/data`)) ? await $.fs.list(`${to}/data`) : []
      for (const f of old.filter(f => f.kind === 'file' && now - f.mtimeMs > 7 * DAY)) {
        try {
          await $.fs.remove(`${to}/data/${f.name}`)
        } catch {
          // another session that is starting too removed it first
        }
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'office' }, async ($, e) => {
    if (folder === '') return { text: 'The office could not start: this session has no plugin data folder. Start Claude Code again.' }
    if (e.args.trim() === 'review') {
      const turn = [...turns].reverse().find(t => t.end !== undefined && t.items.length > 0 && t.prompt !== REVIEW)
      if (turn === undefined) return { text: 'Nothing to review yet: no finished prompt has used a tool.' }
      review = reviewPrompt(turn)
      return { text: `Reviewing prompt #${turn.n}.` }
    }
    if (e.args.trim() === 'stop') {
      await $.store.set('isServing', false)
      if (!(await isServed($))) return { text: 'The agent office server is not running.' }
      const { exitCode } = await $.process.run(['kill', (await $.fs.read(`${folder}/server.pid`)).trim()])
      return { text: exitCode === 0 ? 'Agent office server stopped.' : 'The agent office server could not be stopped.' }
    }
    await publish($)
    const isUp = await serve($)
    if (isUp) await $.store.set('isServing', true)
    const page = isUp ? ADDRESS : `${folder}/index.html`
    const isOpened = await $.process.run(['open', page]).then(r => r.exitCode === 0, () => false)
    const why = isUp ? '' : ` (${ADDRESS} could not start: it needs python3, and port ${PORT} free)`
    return { text: `${isOpened ? 'Agent office opened in the browser' : 'Open this in a browser'}: ${page}${why}` }
  })

  on('prompt.submit', async ($, e, next) => {
    const isReport = e.isMeta === true || REPORTS.includes(e.origin.kind)
    const entered = await next(e)
    if (isReport) {
      if (reports.size > 200) reports.clear()
      reports.add(e.text)
      if (entered.text !== undefined) reports.add(entered.text)
    } else if (e.turnId !== undefined && status.status === 'busy' && turns.length > 0) {
      // Typed over a running turn: it may be handed to that turn, with no start of its own.
      const at = await $.clock.now()
      addItem(await turnFor($), { id: `prompt-${at}`, k: 'prompt', tool: 'Prompt', label: flat(await safe($, e.text), 200), at, ms: 0 })
    }

    return entered
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const turn = await turnFor($)
      home.set(e.agentId, turn)
      const brief = await briefOf($, e.agentId)
      const text = await safe($, e.text)
      const at = await $.clock.now()
      brief.answer = undefined
      if (brief.prompt === undefined) brief.prompt = text.slice(0, MAX_TEXT)
      else if (text !== '') addItem(turn, { id: `prompt-${at}`, k: 'prompt', tool: 'Prompt', label: flat(text, 200), at, ms: 0, agent: e.agentId })
    } else {
      await enter($)
      if (e.text !== '' && !reports.has(e.text)) await begin($, e.text === sent ? REVIEW : words(await safe($, e.text)).slice(0, 600))
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined && (e.tool === 'Skill' || !NOT_LOGGED.includes(e.tool))) {
      const { tools } = await briefOf($, e.agentId)
      tools[e.tool] = (tools[e.tool] ?? 0) + 1
    }
    if (e.tool === 'Skill' && e.agentId !== undefined) {
      const { skill } = e as unknown as { skill: string }
      skillBy.set(skill, e.agentId)
      return next(e).finally(() => skillBy.delete(skill))
    }
    if (NOT_LOGGED.includes(e.tool)) return next(e)
    const { label, detail, file } = describe(e.tool, e as Record<string, unknown>)
    const item: Item = {
      id: e.tool_use_id, k: kindOf(e.tool), tool: e.tool, label: flat(await safe($, label), 90), at: await $.clock.now(),
      ...(detail !== undefined && { detail: flat(await safe($, detail), 200) }),
      ...(file !== undefined && { file: await safe($, file) }),
      ...(e.agentId !== undefined && { agent: e.agentId }),
    }
    addItem(await turnFor($, e.agentId), item)
    try {
      const ran = await next(e)
      item.bad = ran.deny !== undefined || ran.isError === true
      return ran
    } finally {
      item.ms = (await $.clock.now()) - item.at
      needs.delete(e.tool_use_id)
    }
  }).catch(($, e, next) => next(e))

  // The call a permission prompt is for: marked from the ask until the tool starts, or tool.call ends on a refusal.
  on('classic.PermissionRequest', ($, e, next) => {
    const call = turns.flatMap(t => t.items).find(i => i.agent === e.agent_id && i.tool === e.tool_name && i.ms === undefined && !needs.has(i.id))
    if (call?.agent !== undefined) needs.set(call.id, { agent: call.agent, tool: call.tool })

    return next(e)
  }).catch(($, e, next) => next(e))
  on('tool.run', ($, e, next) => {
    needs.delete(e.tool_use_id)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('skill.prompt', async ($, e, next) => {
    const at = await $.clock.now()
    const agent = skillBy.get(e.skill)
    addItem(await turnFor($, agent), {
      id: `skill-${at}`, k: 'skill', tool: 'Skill', label: e.skill, at, ms: 0, tok: Math.round(e.text.length / 4), ...(agent !== undefined && { agent }),
    })

    return next(e)
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (started.agentId !== undefined && e.workflow !== undefined) team[started.agentId] = e.workflow.runId

    return started
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const u = result.usage
    if (e.agentId === undefined && u !== null) {
      const t = await turnFor($)
      t.model = u.model
      t.input += u.input_tokens
      t.output += u.output_tokens
      t.read += u.cache_read_input_tokens
      t.write += u.cache_creation_input_tokens
    }

    return result
  })

  // What an agent hands back, by its last words or by the hand-back tool. Not raised for a workflow's agent or a teammate:
  // turn.complete has theirs.
  on('agent.report', async ($, e, next) => {
    ;(await briefOf($, e.agentId)).answer = (await safe($, e.text)).slice(0, MAX_TEXT)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const brief = await briefOf($, e.agentId)
      if (e.answer !== '') brief.answer ??= (await safe($, e.answer)).slice(0, MAX_TEXT)
    } else {
      const t = await turnFor($)
      const usd = await spent($)
      t.end = await $.clock.now()
      t.reason = e.reason
      if (usd !== undefined && t.usdAt !== undefined && usd >= t.usdAt) t.usd = usd - t.usdAt
      t.answer = (await safe($, e.answer)).slice(0, 600)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.state', ($, e, next) => {
    status = { status: e.status, ...(e.waitingFor !== undefined && { waitingFor: e.waitingFor }) }

    return next(e)
  }).catch(($, e, next) => next(e))
}
