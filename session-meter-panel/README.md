# session-meter-panel

A Claude Code mod that adds a band above the prompt, a **Meter** side pane and inline `✎` lines to the transcript.

- **Band:** `effort low medium high [ xhigh ] max · ultracode` are buttons: a click runs `/effort <level>` or
  `/effort ultracode` (and `ultracode off`), after the current turn if one is running. As when typed, a level is saved
  as the default for new sessions; ultracode lasts for this session. Beneath, the latest chat's agents: how many run,
  what each was asked, its latest action and the steps it has left. While the pane shows, the agents are listed there instead.
- **Agent checklists:** the mod gives subagents and workflow agents a `todo` tool and adds a short ask to their prompt.
  That costs a few hundred tokens per agent, plus one small call per update. An agent whose tool list leaves the tool out,
  a fork, or one that ignores the ask shows only its task and latest action. The main conversation never gets the tool.
- **Pane:** one bordered card per section. The top card shows the model, effort, permission mode and cost
  (session total and this chat). **Latest chat** lists the skills and rules the most recent prompt pulled in
  (not the whole session), with the always-on rules dimmed beneath. Then context window bar, cache health,
  cost per step, 5h and 7d limit bars with reset times, heaviest tool results, and a suggestion.
- **Latest chat:** resets at each prompt. Skills come from `skill.prompt`, rules from the engine's
  `InstructionsLoaded` event, mode from the prompt and tool hooks, effort from each model request.
  Those classic events do not run for a plugin installed under an organization-managed Claude Code.
- **Cost per step** names each step's action (`#26 $0.05 Bash(npm test)`, `Read(a.ts) +2` for several calls) and
  totals cost **by action**: reading, writing, running commands, agents, other tools, answering. A step's cost is
  split evenly over its tool calls; steps recorded before this version are left out of the totals.
- **Agents by type**, a scoreboard: calls, tokens kept out of the main window (the agent's largest prompt
  less what it returned), its cost at list price, and the same tokens priced on the main model. Prices are the
  Claude API list prices (cached 2026-10-06) in `PRICES` in `hooks/meter.ts`; update them there.
- **Latest chat** shows each skill and rule that loaded with its size, e.g. `rule: backend +3.1k`,
  or `none loaded`. Sizes are characters / 4.
- **Cache health:** share of the last request's prompt the cache served (`read / (uncached + read + written)`),
  warm at 80%+, cold under 50%, plus the session average. A drop from warm to cold logs
  `✎ cache cold: …` and sets the suggestion.
- **Cost per step:** the last five main-thread requests with their cost, hit rate and output size, the priciest
  marked. Cost is the gap in the session's running cost between one request and the next, so subagent spend
  lands in the step that spawned it.
- **Inline:** `✎ Bash +12k · keeps last 60 lines` after big tool calls (with the agent's task when an agent made it), and
  `✎ added: stop condition` plus `✎ try next time: <your prompt> <the added notes>` under each prompt.
  Sizes are characters / 4; an image counts one token per 28x28 pixel patch, a PDF as one full-size image.
- `/meter` reopens the pane.

It is the UI half of `install_session_meter.py`, a companion script that is not part of this repo. That
script installs the status line and the hooks that add the efficiency notes and trim test output. The mod
only reports on them, so install the script first if you want the `✎ keeps last N lines` and
`✎ added: …` lines to mean anything. The pane and the `+tokens` lines work without it.

## Use it

From the repo root (`claude-mods/`), per session:

```bash
claude --plugin-dir session-meter-panel
```

Or load it every time by exporting (e.g. in `~/.zshrc`):

```bash
export CLAUDE_CODE_PLUGIN_DIRS="$HOME/Desktop/personal/claude-mods/session-meter-panel"
```

The pane opens at session start from 144 terminal columns, and with your first prompt from 110 (fullscreen layout).
In a narrower window run `/meter`; the band shows at any width.

## Apply the latest version

The mod loads when a session starts, so a session that was already running keeps the old code.

1. Validate and test it first (see [Develop it](#develop-it)). Both should pass.
2. Exit the running session and start a new one with the flag above
   (`claude --plugin-dir session-meter-panel`). If you export `CLAUDE_CODE_PLUGIN_DIRS`,
   a plain `claude` is enough.
3. A session started with `--plugin-dir` reloads the mod when you edit its files, so later edits
   apply at the end of the turn that made them. No restart is needed for those.
4. Check it: send any prompt, then open `/meter`. **Cache health** and **Cost per step** show
   "No requests yet." until the first model request finishes, then fill in.

If the new sections are missing, the old copy is still loaded: confirm the path points at this folder
and that the session was restarted. `claude --debug` logs any hook the engine refused.

What the new sections need:

- Cost per step reads the session's running cost, so it only works where `/cost` has a ledger (the CLI does).
- The numbers start fresh each session. The step history is kept for the last 100 requests.
- Subagent requests are not listed as their own steps. Their cost lands in the step that spawned them.

## Install from the marketplace

The repo root is also a plugin marketplace (`.claude-plugin/marketplace.json`), so it can be installed
without `--plugin-dir`:

```
/plugin marketplace add kritnambutt/claude-mods
/plugin install session-meter-panel@claude-mods
```

For a local checkout, use `/plugin marketplace add ./` from the repo root instead.

## Develop it

```bash
claude plugin validate session-meter-panel
claude plugin test session-meter-panel
```

- `hooks/meter.ts`: pure helpers (sizes, prompt rules, steps left). Tests live in `hooks/meter.test.ts`.
- `hooks/register.tsx`: the hooks, the band and the pane. Tests live in `hooks/register.test.tsx`.
- `types/index.d.ts`: the `$.state` contract.
- The prompt rules in `meter.ts` mirror `prompt_notes.py` in `install_session_meter.py`. If you edit one, edit the other.
