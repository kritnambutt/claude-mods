import { atom, read, update } from 'claude-code'
import type { Elements, Register, RenderChildren } from 'claude-code'

import type { AgentRun, Call, Kind, Latest, Step } from '../types'
import {
  actionLabel, addUnique, agentScores, bar, chatAgents, cleanTodos, costByKind, effortBar, effortFrom, effortLabel, EFFORTS,
  elapsed, estimateTokens, healthColor, healthLabel,
  hitPercent, isCacheMiss, keptOut, kindLabel, kindOf, labelFor, levelColor, limitLabel, modeColor, modeLabel, modelLabel,
  MAX_RUNS, plural, priceUsage, promptNotes, putRun, rewritePrompt, ruleName, ruleReason, sessionHitPercent, size, skillLoads,
  stepAction, stepCosts, stepsDone, stepsLeft, tip, todoMark, todosLeft, trimNote, until, usd, WARN_AT,
} from './meter'

const PANE = 'session-meter'
const TODO_TOOL = 'mcp__session-meter-panel__todo'
// Agents rarely pick the tool up from its description alone, so their prompt asks for it too.
const TODO_ASK =
  `\n\nIf you have the ${TODO_TOOL} tool and this task takes more than two steps: call it first with every step, then again ` +
  'with the full list each time a step starts or finishes. It only shows progress to the person watching, so leave it out of your answer.'
const calls = atom({ plugin: 'session-meter-panel', key: 'calls' } as const, [] as Call[])
const stepsAtom = atom({ plugin: 'session-meter-panel', key: 'steps' } as const, [] as Step[])
const NEW_CHAT: Latest = { effort: '', mode: '', costAtStart: 0, skills: [], rules: [], startRules: [] }
const latestAtom = atom({ plugin: 'session-meter-panel', key: 'latest' } as const, NEW_CHAT)
const agentsAtom = atom({ plugin: 'session-meter-panel', key: 'agents' } as const, [] as AgentRun[])
// What sends a prompt that is not the person's: an agent, a teammate (`unclassified`), another session.
const REPORTS = ['task-notification', 'peer', 'peer-send-message', 'observer', 'unclassified']
const patchRun = (id: string, fn: (r: AgentRun) => AgentRun) => (list: AgentRun[]) => list.map(r => (r.id === id ? fn(r) : r))

// One agent: its state, task, type and latest action, then its checklist (the band gives each one line, the pane more).
const agentRow = ({ Box, Text }: Pick<Elements['terminal'], 'Box' | 'Text'>, r: AgentRun, now: number, oneLine: boolean) => {
  const todos = r.done ? [] : (r.todos ?? [])
  const time = r.startedAt === undefined ? '' : elapsed((r.endedAt ?? now) - r.startedAt)
  const steps = r.todos?.length ? ` · ${stepsDone(r.todos)} steps` : ''
  const doing = `${r.type}${steps}${!r.done && r.last !== undefined ? ` → ${r.last}` : ''}`
  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" gap={1}>
        <Text wrap="truncate-end">
          <Text color={r.failed ? 'red' : r.done ? 'green' : 'yellow'}>{r.failed ? '✗' : r.done ? '✓' : '●'} </Text>
          <Text bold>{r.description || r.type}</Text>
          {oneLine && <Text dimColor>  {doing}</Text>}
        </Text>
        <Box flexShrink={0}>
          <Text dimColor>{time}{r.done ? ` · ${usd(r.usd)}` : ''}</Text>
        </Box>
      </Box>
      {!oneLine && <Text wrap="truncate-end" dimColor>{'  '}{doing}</Text>}
      {oneLine && todos.length > 0 && (
        <Text wrap="truncate-end" dimColor>{'  '}{todosLeft(todos)}</Text>
      )}
      {!oneLine && todos.map(t => (
        <Text wrap="truncate-end" dimColor={t.status !== 'in_progress'}>{'  '}{todoMark(t.status)} {t.text}</Text>
      ))}
    </Box>
  )
}

export const register: Register = on => {
  // Whether this terminal docks a pane beside the chat, as of the band's last drawing.
  let canDock = false

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'meter', description: 'Open the session meter pane' })
    await $.tool.register({
      name: 'todo',
      description: 'Shows your checklist to the person watching this session. Send the full list each time; it changes nothing else.',
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string', description: 'The step, in a few words' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
              },
              required: ['text', 'status'],
            },
          },
        },
        required: ['todos'],
      },
    })
    void $.ui.open({ id: PANE, title: 'Meter' })
    // Running agents' clocks move between their events.
    $.clock.every(5000, async () => {
      const { running } = chatAgents(await read($, agentsAtom), (await read($, latestAtom)).startedAt ?? 0)
      if (running > 0) $.ui.invalidate('ui.render')
    })

    return next(e)
  })

  // Only agents keep a checklist, and only where something draws it: other tool lists stay as they were.
  on('tool.offer', { tool: TODO_TOOL }, async ($, e, next) =>
    e.agentId === undefined || (await $.session.surfaces()).length === 0 ? { isOffered: false } : next(e))

  on('command.run', { command: 'meter' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Meter' })

    return { text: 'Meter pane opened.' }
  })

  // Inline note for the prompt: what the prompt_notes hook added, and the prompt as it would read
  // with those notes written in. Logged after next(e) so the lines land under the prompt row.
  on('prompt.submit', async ($, e, next) => {
    // An agent or workflow reporting back is no new chat: its rows would vanish the moment it finished.
    const isReport = e.isMeta === true || REPORTS.includes(e.origin.kind)
    // A new chat: skills and rules start over, so the pane shows the latest prompt, not the whole session.
    if (!isReport && e.command?.name !== 'meter') {
      let costAtStart = 0
      try {
        costAtStart = (await $.session.usage()).cost?.usd ?? 0
      } catch {
        // no ledger: the chat's cost reads as zero
      }
      const startedAt = await $.clock.now()
      await update($, latestAtom, l => ({ ...l, startedAt, costAtStart, skills: [], rules: [] }))
      // A terminal under 144 columns leaves the pane waiting at session start; one opened by the person's prompt seats.
      if (canDock && (await $.ui.panes()).some(p => p.id === PANE && !p.isPlaced)) void $.ui.open({ id: PANE, title: 'Meter' })
    }

    const result = await next(e)
    if (e.command !== undefined || isReport) return result

    const notes = promptNotes(e.text)
    const rewrite = rewritePrompt(e.text)
    if (notes.length > 0 && rewrite !== null) {
      $.ui.log(`✎ added: ${notes.join(', ')}`)
      $.ui.log(`✎ try next time: ${rewrite}`)
    }

    return result
  }).catch(($, e, next) => {
    $.ui.log('session-meter-panel: prompt note failed', { to: 'debug' })

    return next(e)
  })

  // Per-call size, and whether the trim mod shortened the output.
  on('tool.call', async ($, e, next) => {
    const agentId = e.agentId
    if (e.tool === TODO_TOOL && agentId !== undefined) {
      // Answered here, so no permission prompt: it only writes this mod's own state.
      const todos = cleanTodos((e as Record<string, unknown>).todos)
      await update($, agentsAtom, patchRun(agentId, r => ({ ...r, todos })))
      return { result: 'Shown.' }
    }
    if (agentId !== undefined) await update($, agentsAtom, patchRun(agentId, r => ({ ...r, last: actionLabel(e.tool, e, 40) })))

    const ran = await next(e)
    if (ran.deny !== undefined) return ran

    const tokens = estimateTokens(ran.result)
    const call: Call = { id: e.tool_use_id, tool: e.tool, label: labelFor(e.tool, e as Record<string, unknown>), tokens }
    await update($, calls, list => [...list, call].slice(-200))

    const trimmed = e.tool === 'Bash' ? trimNote(ran.result) : null
    if (tokens >= 1000 || trimmed) {
      const run = agentId === undefined ? undefined : (await read($, agentsAtom)).find(r => r.id === agentId)
      const who = agentId === undefined ? '' : ` · ${run?.description || run?.type || 'agent'}`
      $.ui.log(`✎ ${e.tool} +${size(tokens)}${trimmed ? ` · ${trimmed}` : ''}${who}`)
    }

    return ran
  }).catch(($, e, next) => next(e))

  // Per-request cache usage and cost. The session cost is read before each main-thread request, so a
  // step's cost is the gap to the next step's reading (subagent spend lands in the step that spawned it).
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) {
      // A subagent's request: add its tokens and list-price cost to its run.
      const id = e.agentId
      const result = yield* next(e)
      const u = result.usage
      if (u !== null) {
        const t = { input: u.input_tokens, output: u.output_tokens, read: u.cache_read_input_tokens, write: u.cache_creation_input_tokens }
        const cost = priceUsage(u.model, t) ?? 0
        await update($, agentsAtom, patchRun(id, r => ({
          ...r,
          model: u.model,
          requests: r.requests + 1,
          input: r.input + t.input,
          output: r.output + t.output,
          read: r.read + t.read,
          write: r.write + t.write,
          peak: Math.max(r.peak, t.input + t.read + t.write),
          usd: r.usd + cost,
        })))
      }
      return result
    }

    let costAtStart = 0
    try {
      costAtStart = (await $.session.usage()).cost?.usd ?? 0
    } catch {
      // no ledger: costs read as zero
    }
    const effort = e.effort === undefined ? '' : String(e.effort)
    await update($, latestAtom, l => (l.effort === effort ? l : { ...l, effort }))

    const result = yield* next(e)

    const u = result.usage
    if (u !== null) {
      const list = await read($, stepsAtom)
      const prev = list[list.length - 1]
      const step: Step = {
        n: (prev?.n ?? 0) + 1,
        model: u.model,
        costAtStart,
        input: u.input_tokens,
        output: u.output_tokens,
        read: u.cache_read_input_tokens,
        write: u.cache_creation_input_tokens,
        actions: result.toolUses.map(t => actionLabel(t.name, t.input)),
        kinds: result.toolUses.map(t => kindOf(t.name)) as Kind[],
      }
      await update($, stepsAtom, l => [...l, step].slice(-100))
      if (isCacheMiss(prev, step)) {
        $.ui.log(`✎ cache cold: ${size(step.write)} tokens re-cached (was ${hitPercent(prev as Step)}% hit)`)
      }
    }

    return result
  })

  // Skills the latest chat ran: typed as /name, run by the Skill tool, or preloaded.
  on('skill.prompt', async ($, e, next) => {
    const tokens = Math.round(e.text.length / 4)
    await update($, latestAtom, l => {
      const skills = skillLoads(l.skills)
      return skills.some(k => k.name === e.skill) ? l : { ...l, skills: [...skills, { name: e.skill, tokens }] }
    })

    return next(e)
  }).catch(($, e, next) => next(e))

  // Rules and memory files the engine loads: always-on ones at session start, path-scoped ones as files are touched.
  on('classic.InstructionsLoaded', async ($, e, next) => {
    let tokens: number | undefined
    try {
      tokens = Math.round((await $.fs.stat(e.file_path)).size / 4)
    } catch {
      // unreadable: shown without a size
    }
    const rule = { path: e.file_path, reason: e.load_reason, tokens }
    await update($, latestAtom, l =>
      e.load_reason === 'session_start'
        ? { ...l, startRules: addUnique(l.startRules, rule) }
        : { ...l, rules: addUnique(l.rules, rule) },
    )

    return next(e)
  }).catch(($, e, next) => next(e))

  // Subagent runs for the scoreboard: opened at spawn, closed when the agent's turn ends with its answer.
  on('agent.spawn', async ($, e, next) => {
    const startedAt = await $.clock.now()
    // A fork runs on its parent's tools and a resumed run on its own prompt: neither can take the ask.
    const canAsk = !e.fork && !e.resume && (await $.session.surfaces()).length > 0
    const started = await next(canAsk ? { ...e, prompt: e.prompt + TODO_ASK } : e)
    // A resumed run already has its row, or gets one from turn.start.
    if (started.deny === undefined && started.agentId !== undefined && !e.resume) {
      const run = {
        id: started.agentId, toolUseId: e.tool_use_id, type: e.subagentType, description: e.description, model: started.model, startedAt,
      }
      await update($, agentsAtom, list => putRun(list, run))
    }

    return started
  }).catch(($, e, next) => next(e))

  // Every run of an agent's loop starts here: also one woken by a message, and one no agent.spawn announced
  // (a workflow's retry, a forked skill).
  on('turn.start', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined) return next(e)
    const startedAt = await $.clock.now()
    const run = (await read($, agentsAtom)).find(r => r.id === id)
    if (run?.done) {
      const todos = run.todos?.every(t => t.status === 'completed') ? [] : run.todos
      await update($, agentsAtom, list => putRun(list, { id, done: false, failed: false, startedAt, endedAt: undefined, last: undefined, todos }))
    } else if (run === undefined) {
      const info = (await $.agent.list()).find(a => a.id === id)
      const description = info?.description ?? e.text.trim().split('\n')[0]?.slice(0, 80) ?? ''
      // agent.spawn may have added it meanwhile, with better words.
      await update($, agentsAtom, list => (list.some(r => r.id === id) ? list : putRun(list, { id, type: info?.type ?? 'agent', description, startedAt })))
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const returned = Math.round(e.answer.length / 4)
      const endedAt = await $.clock.now()
      const failed = e.reason !== 'answer'
      await update($, agentsAtom, patchRun(e.agentId, r => ({ ...r, returned: r.returned + returned, done: true, failed, endedAt })))
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // Effort and ultracode, from what /effort printed (typed, picked or pressed: the command's own result carries no
  // text) and from the reminder the engine sends the model when ultracode flips. Read as rows are appended, since
  // a resumed session asks prompt.attachment again about old ones.
  on('session.append', { door: ['command', 'attachment'] }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const flip = e.message.name?.match(/^ultra_effort_(enter|exit)$/)?.[1]
    if (flip) await update($, latestAtom, l => ({ ...l, ultracode: flip === 'enter' }))
    for (const b of e.door === 'command' ? e.message.content : []) {
      const change = b.type === 'text' ? effortFrom(String(b.text)) : {}
      if (Object.keys(change).length > 0) await update($, latestAtom, l => ({ ...l, ...change }))
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // The permission mode (default, plan, auto, ...) as of the latest prompt and tool call.
  const withMode = (mode: string | undefined) => (l: Latest): Latest =>
    mode === undefined || l.mode === mode ? l : { ...l, mode }
  on('classic.UserPromptSubmit', async ($, e, next) => {
    await update($, latestAtom, withMode(e.permission_mode))

    return next(e)
  }).catch(($, e, next) => next(e))
  on('classic.PostToolUse', async ($, e, next) => {
    await update($, latestAtom, withMode(e.permission_mode))

    return next(e)
  }).catch(($, e, next) => next(e))

  // The band above the prompt: effort and ultracode buttons, then the latest chat's agents unless the pane shows them.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface === 'terminal') canDock = e.viewport?.isFullscreen === true && e.viewport.columns >= 110
    if (e.props.hasSurvey) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const latest = await read($, latestAtom)
    const runs = await read($, agentsAtom)
    const now = await $.clock.now()
    const chat = chatAgents(runs, latest.startedAt ?? 0)
    const inPane = (await $.ui.panes()).some(p => p.id === PANE && p.isShown)

    const setEffort = async (args: string) => {
      if (e.props.isWorking) $.ui.toast(`/effort ${args} runs when this turn ends`)
      try {
        await $.command.run({ command: 'effort', args })
      } catch {
        // Esc drops what was queued.
        $.ui.toast(`/effort ${args} did not run, press it again`)
      }
    }
    const button = (label: string, isOn: boolean, args: string) => (
      <Button
        key={`effort-${label}`}
        label={label}
        {...(isOn ? { variant: 'primary' as const } : { plain: true as const, dimColor: true })}
        onPress={() => setEffort(args)}
      />
    )

    // As many agents as the band has rows for: a checklist takes one more.
    let room = Math.min(10, e.props.maxRows - 3)
    const shown = inPane ? [] : chat.rows.filter(r => (room -= !r.done && r.todos?.length ? 2 : 1) >= 0)

    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text dimColor>effort</Text>
          {EFFORTS.map(level => button(level, level === latest.effort, level))}
          <Text dimColor>·</Text>
          {button('ultracode', latest.ultracode === true, latest.ultracode ? 'ultracode off' : 'ultracode')}
        </Box>
        {chat.rows.length > 0 && (
          <Text>
            <Text dimColor>agents </Text>
            <Text bold>{chat.running} running</Text>
            <Text dimColor> · {chat.ended} done · {usd(chat.usd)} · {runs.length}{runs.length >= MAX_RUNS ? '+' : ''} this session</Text>
          </Text>
        )}
        {shown.map(r => agentRow({ Box, Text }, r, now, true))}
        {!inPane && chat.rows.length > shown.length && <Text dimColor>+{chat.rows.length - shown.length} more in /meter</Text>}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const list = await read($, calls)
    const stepList = await read($, stepsAtom)
    const latest = await read($, latestAtom)
    const usage = await $.session.usage()
    const totalUsd = usage.cost?.usd ?? 0
    const costs = stepCosts(stepList, totalUsd)
    const lastStep = stepList[stepList.length - 1]
    const lastHit = lastStep ? hitPercent(lastStep) : 0
    const sessionHit = sessionHitPercent(stepList)
    const cacheCold = stepList.length >= 2 && isCacheMiss(stepList[stepList.length - 2], lastStep as Step)
    const recent = stepList.map((s, i) => ({ s, usd: costs[i] as number })).slice(-5).reverse()
    const priciest = recent.reduce((m, r) => (r.usd > m.usd ? r : m), recent[0] as { s: Step; usd: number })
    const now = await $.clock.now()
    const { tokens = 0, window = 0, percent = 0 } = usage.context
    const usedPct = Math.round(percent)
    const ctxBar = bar(percent, 20)
    const ctxColor = levelColor(percent)
    const model = modelLabel(lastStep?.model ?? (await $.session.model()))
    const eff = effortBar(latest.effort)
    const chatUsd = Math.max(0, totalUsd - latest.costAtStart)

    const top = [...list].sort((a, b) => b.tokens - a.tokens).slice(0, 3)
    const steps = stepsLeft(tokens, window, list.slice(-6).map(c => c.tokens))
    const hint = tip(percent, top[0], cacheCold)
    const limits = [...usage.rateLimits].sort((a, b) => a.kind.localeCompare(b.kind))
    const alwaysOn = latest.startRules.map(r => ruleName(r.path))
    const skills = skillLoads(latest.skills)
    const byKind = costByKind(stepList, costs)
    const mainModel = await $.session.model()
    const runs = await read($, agentsAtom)
    const scores = agentScores(runs, mainModel)
    const chat = chatAgents(runs, latest.startedAt ?? 0)
    const keptTotal = runs.reduce((sum, r) => sum + keptOut(r), 0)
    const plus = (tokens: number | undefined) => (tokens === undefined ? '' : ` +${size(tokens)}`)

    // One bordered card per section: a title (and a right-hand note), then the rows.
    const card = (title: string, color: string, note: string | null, rows: RenderChildren) => (
      <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
        <Box justifyContent="space-between">
          <Text bold color={color}>{title}</Text>
          {note !== null && <Text dimColor>{note}</Text>}
        </Box>
        {rows}
      </Box>
    )

    return (
      <Box flexDirection="column">
        {card(`${model} · main`, 'yellow', null, (
          <Box flexDirection="column">
            <Text>
              <Text dimColor>effort </Text>
              <Text color="yellow">{eff.filled}</Text>
              <Text dimColor>{eff.empty} </Text>
              <Text bold>{effortLabel(latest.effort)}</Text>
            </Text>
            <Text>
              <Text dimColor>mode </Text>
              <Text bold color={modeColor(latest.mode)}>{modeLabel(latest.mode)}</Text>
              <Text dimColor>   requests </Text>
              <Text>{stepList.length}</Text>
            </Text>
            <Text>
              <Text dimColor>cost </Text>
              <Text bold color="yellow">{usd(totalUsd)}</Text>
              <Text dimColor> session   </Text>
              <Text color="yellow">+{usd(chatUsd)}</Text>
              <Text dimColor> this chat</Text>
            </Text>
          </Box>
        ))}
        {card('Latest chat', 'magenta', 'skills and rules', (
          <Box flexDirection="column">
            {skills.length === 0 && <Text dimColor>skill: none loaded</Text>}
            {skills.map(k => (
              <Text>
                <Text dimColor>skill: </Text>
                <Text color="magenta">{k.name}</Text>
                <Text bold>{plus(k.tokens)}</Text>
              </Text>
            ))}
            {latest.rules.length === 0 && <Text dimColor>rule: none loaded</Text>}
            {latest.rules.map(r => (
              <Text>
                <Text dimColor>rule: </Text>
                <Text color="magenta">{ruleName(r.path)}</Text>
                <Text bold>{plus(r.tokens)}</Text>
                <Text dimColor> · {ruleReason(r.reason)}</Text>
              </Text>
            ))}
            {(skills.length > 0 || latest.rules.length > 0) && (
              <Text dimColor>
                loaded this chat +{size(skills.reduce((t, k) => t + k.tokens, 0) + latest.rules.reduce((t, r) => t + (r.tokens ?? 0), 0))}
              </Text>
            )}
            {alwaysOn.length > 0 && (
              <Text dimColor>
                always on: {alwaysOn.slice(0, 4).join(', ')}{alwaysOn.length > 4 ? ` +${alwaysOn.length - 4} more` : ''}
                {' '}(+{size(latest.startRules.reduce((t, r) => t + (r.tokens ?? 0), 0))})
              </Text>
            )}
          </Box>
        ))}
        {chat.rows.length > 0 && card('Agents now', 'green', `${chat.running} running · ${chat.ended} done`, (
          <Box flexDirection="column">{chat.rows.map(r => agentRow({ Box, Text }, r, now, false))}</Box>
        ))}
        {card('Context window', 'blue', `${usedPct}% used`, (
          <Box flexDirection="column">
            <Text>
              <Text color={ctxColor}>{ctxBar.filled}</Text>
              <Text dimColor>{ctxBar.empty}</Text>
              <Text bold color={ctxColor}> {usedPct}%</Text>
            </Text>
            <Text>{size(tokens)} of {size(window)} tokens · {size(Math.max(0, window - tokens))} left</Text>
            <Text dimColor>
              {steps === null ? 'Estimate appears after a few tool calls.' : `About ${steps} more tool calls until ${Math.round(WARN_AT * 100)}% full.`}
            </Text>
          </Box>
        ))}
        {card('Cache health', 'green', lastStep === undefined ? null : `${sessionHit}% session`, (
          <Box flexDirection="column">
            {lastStep === undefined && <Text dimColor>No requests yet.</Text>}
            {lastStep !== undefined && (
              <Box flexDirection="column">
                <Text>
                  <Text color={healthColor(lastHit)}>{bar(lastHit, 10).filled}</Text>
                  <Text dimColor>{bar(lastHit, 10).empty}</Text>
                  <Text bold color={healthColor(lastHit)}> {lastHit}%</Text> hit · {healthLabel(lastHit)}
                </Text>
                <Text dimColor>
                  last request: {size(lastStep.read)} read, {size(lastStep.write)} written, {size(lastStep.input)} uncached
                </Text>
              </Box>
            )}
          </Box>
        ))}
        {card('Cost per step', 'yellow', recent.length > 0 ? `total ${usd(totalUsd)}` : null, (
          <Box flexDirection="column">
            {recent.length === 0 && <Text dimColor>No requests yet.</Text>}
            {recent.map(r => (
              <Text>
                #{r.s.n}  {usd(r.usd)}  <Text color={r === priciest && recent.length > 1 ? 'yellow' : undefined}>{stepAction(r.s) || `${hitPercent(r.s)}% hit`}</Text>
                <Text dimColor>{r === priciest && recent.length > 1 ? ' · priciest' : ''}</Text>
              </Text>
            ))}
            {byKind.length > 0 && <Text bold>by action</Text>}
            {byKind.map(k => {
              const pct = totalUsd > 0 ? (k.usd / totalUsd) * 100 : 0
              const b = bar(pct, 8)
              return (
                <Text>
                  <Text color="yellow">{b.filled}</Text>
                  <Text dimColor>{b.empty}</Text> {usd(k.usd)}  {kindLabel(k.kind)}
                  <Text dimColor> · {plural(k.steps, 'step')}</Text>
                </Text>
              )
            })}
          </Box>
        ))}
        {card('Agents by type', 'green', runs.length === 0 ? null : `${runs.length}${runs.length >= MAX_RUNS ? '+' : ''} spawned · kept out ${size(keptTotal)}`, (
          <Box flexDirection="column">
            {scores.length === 0 && <Text dimColor>No subagents yet.</Text>}
            {scores.map(a => (
              <Box flexDirection="column">
                <Text>
                  <Text bold color="green">{a.type}</Text>
                  <Text dimColor> · {modelLabel(a.model)} · {plural(a.calls, 'call')}{a.running > 0 ? ` · ${a.running} running` : ''}</Text>
                </Text>
                <Text>
                  {'  '}kept out <Text bold>{size(a.kept)}</Text>
                  <Text dimColor> · </Text>
                  {usd(a.usd)}
                  {a.onMain !== null && (
                    <Text dimColor>
                      {' '}vs {usd(a.onMain)} on {modelLabel(mainModel)}
                      {a.onMain > a.usd ? ` · saved ${usd(a.onMain - a.usd)}` : a.onMain < a.usd ? ` · +${usd(a.usd - a.onMain)}` : ''}
                    </Text>
                  )}
                </Text>
              </Box>
            ))}
            {scores.length > 0 && <Text dimColor>List prices. Kept out = agent's context less what it returned.</Text>}
          </Box>
        ))}
        {card('Usage limits', 'cyan', null, (
          <Box flexDirection="column">
            {limits.length === 0 && <Text dimColor>No reading yet.</Text>}
            {limits.map(r => {
              const b = bar(r.percentUsed, 10)
              const color = levelColor(r.percentUsed)
              const reset = until(r.resetsAt, now)
              return (
                <Box flexDirection="column">
                  <Text>
                    {limitLabel(r.kind)}  <Text color={color}>{b.filled}</Text>
                    <Text dimColor>{b.empty}</Text>
                    <Text bold color={color}> {Math.round(r.percentUsed)}%</Text> used
                  </Text>
                  {reset !== '' && <Text dimColor>resets in {reset}</Text>}
                </Box>
              )
            })}
          </Box>
        ))}
        {card('Heaviest tool results', 'red', null, (
          <Box flexDirection="column">
            {top.length === 0 && <Text dimColor>No tool calls yet.</Text>}
            {top.map((c, i) => (
              <Box flexDirection="column">
                <Text>{i + 1}. {c.tool}  {size(c.tokens)} tokens</Text>
                <Text dimColor>   {c.label}</Text>
              </Box>
            ))}
          </Box>
        ))}
        {hint !== null && card('Suggestion', 'white', null, <Text>{hint}</Text>)}
      </Box>
    )
  })
}
