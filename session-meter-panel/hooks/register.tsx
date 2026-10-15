import { atom, read, update } from 'claude-code'
import type { Register, RenderChildren } from 'claude-code'

import type { AgentRun, Call, Kind, Latest, Step } from '../types'
import {
  actionLabel, addUnique, agentScores, bar, costByKind, effortBar, effortLabel, estimateTokens, healthColor, healthLabel,
  hitPercent, isCacheMiss, keptOut, kindLabel, kindOf, labelFor, levelColor, limitLabel, modeColor, modeLabel, modelLabel,
  plural, priceUsage, promptNotes, rewritePrompt, ruleName, ruleReason, sessionHitPercent, size, skillLoads,
  stepAction, stepCosts, stepsLeft, tip, trimNote, until, usd, WARN_AT,
} from './meter'

const PANE = 'session-meter'
const calls = atom({ plugin: 'session-meter-panel', key: 'calls' } as const, [] as Call[])
const stepsAtom = atom({ plugin: 'session-meter-panel', key: 'steps' } as const, [] as Step[])
const NEW_CHAT: Latest = { effort: '', mode: '', costAtStart: 0, skills: [], rules: [], startRules: [] }
const latestAtom = atom({ plugin: 'session-meter-panel', key: 'latest' } as const, NEW_CHAT)
const agentsAtom = atom({ plugin: 'session-meter-panel', key: 'agents' } as const, [] as AgentRun[])
const patchRun = (id: string, fn: (r: AgentRun) => AgentRun) => (list: AgentRun[]) => list.map(r => (r.id === id ? fn(r) : r))

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'meter', description: 'Open the session meter pane' })
    void $.ui.open({ id: PANE, title: 'Meter' })

    return next(e)
  })

  on('command.run', { command: 'meter' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Meter' })

    return { text: 'Meter pane opened.' }
  })

  // Inline note for the prompt: what the prompt_notes hook added, and the prompt as it would read
  // with those notes written in. Logged after next(e) so the lines land under the prompt row.
  on('prompt.submit', async ($, e, next) => {
    // A new chat: skills and rules start over, so the pane shows the latest prompt, not the whole session.
    if (!e.isMeta && e.command?.name !== 'meter') {
      let costAtStart = 0
      try {
        costAtStart = (await $.session.usage()).cost?.usd ?? 0
      } catch {
        // no ledger: the chat's cost reads as zero
      }
      await update($, latestAtom, l => ({ ...l, costAtStart, skills: [], rules: [] }))
    }

    const result = await next(e)
    if (e.command !== undefined || e.isMeta) return result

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
    const ran = await next(e)
    if (ran.deny !== undefined) return ran

    const tokens = estimateTokens(ran.result)
    const call: Call = { id: e.tool_use_id, tool: e.tool, label: labelFor(e.tool, e as Record<string, unknown>), tokens }
    await update($, calls, list => [...list, call].slice(-200))

    const trimmed = e.tool === 'Bash' ? trimNote(ran.result) : null
    if (tokens >= 1000 || trimmed) {
      $.ui.log(`✎ ${e.tool} +${size(tokens)}${trimmed ? ` · ${trimmed}` : ''}`)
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
    const started = await next(e)
    if (started.deny === undefined && started.agentId !== undefined) {
      const run: AgentRun = {
        id: started.agentId,
        toolUseId: e.tool_use_id,
        type: e.subagentType,
        description: e.description,
        model: started.model,
        requests: 0, input: 0, output: 0, read: 0, write: 0, peak: 0, returned: 0, usd: 0,
        done: false,
      }
      await update($, agentsAtom, list => [...list, run].slice(-100))
    }

    return started
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const returned = Math.round(e.answer.length / 4)
      await update($, agentsAtom, patchRun(e.agentId, r => ({ ...r, returned: r.returned + returned, done: true })))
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
        {card('Agents', 'green', runs.length === 0 ? null : `kept out ${size(keptTotal)}`, (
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
