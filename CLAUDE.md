# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repo layout

The repo root is a Claude Code **plugin marketplace** (`.claude-plugin/marketplace.json`). Each mod is a folder with its own `.claude-plugin/plugin.json`. Adding a mod means a new folder plus one entry in `marketplace.json`. Today there is one: `session-meter-panel/`.

## Commands

Run from the repo root:

```bash
claude plugin validate .                          # marketplace manifest
claude plugin validate session-meter-panel        # plugin manifest, hooks and the $.state contract
CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude plugin test session-meter-panel   # tests (hooks/*.test.ts, *.test.tsx)
claude --plugin-dir session-meter-panel           # try the mod in a live session
```

- `plugin test` refuses to run without `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` (function hooks are early access in this build). The tests import from `claude-code/testing`, not a normal test runner. No single-test command has been confirmed.
- A session started with `--plugin-dir` reloads the mod when its files change, at the end of the turn that made the edit.
- There is no package.json, build step or linter. `tsconfig.json` only feeds type checking.

## session-meter-panel architecture

This is a function-hooks plugin: `hooks/hooks.json` is just `{ "modules": ["./register.tsx"] }`, and all behavior is registered in code.

- `hooks/register.tsx`: `export const register: Register = on => {...}` subscribes to engine events (`session.start`, `prompt.submit`, `tool.call`, `turn.step`, `skill.prompt`, `agent.spawn`, `turn.start`, `turn.complete`, plus `classic.*` events) and renders the `Pane` and `AbovePrompt` UI components. It also registers the `/meter` command and the agents' `todo` tool. Each handler calls `next(e)` and returns its result, and it logs inline `✎` lines through `$.ui.log`.
- `hooks/meter.ts`: pure helpers (formatting, cost and cache math, prompt-rule detection, `PRICES`). Keep logic here so `meter.test.ts` can test it without the engine.
- `types/index.d.ts`: the plugin's persisted-state contract. It augments `PluginState['session-meter-panel']` with `calls`, `steps`, `latest` and `agents`. `register.tsx` reads and writes that state through `atom({ plugin, key })`, `read` and `update`. Adding state means changing the types, the atom and the handlers together. `plugin.json` points at the types file.
- `.claude-plugin/types/` is generated scaffolding (type stubs for `claude-code` and a `tsconfig.json` that `../../tsconfig.json` extends). Its own `.gitignore` is `*`, so none of it is committed. Don't hand-edit it.

Things that span files:
- **Classic events don't fire** when the plugin is installed under an organization-managed Claude Code. The skills, rules, mode and effort data come from `skill.prompt`, `classic.InstructionsLoaded` and similar hooks, so they can come up empty there.
- **Cost per step** is the gap in the session's running cost (`$.session.usage()`) between two requests. It only works where `/cost` has a ledger, and subagent spend lands in the step that spawned it.
- **Prices** in `PRICES` (`hooks/meter.ts`) are hand-copied API list prices, dated in the README. Update them there.
- **Prompt rules:** `promptNotes` and `rewritePrompt` in `meter.ts` are meant to mirror `prompt_notes.py` in `install_session_meter.py`. That companion script is **not in this repo**. If you change one, the other has to change too.
- The pane opens at session start from 144 terminal columns, and from the first prompt at 110. In a narrower window the user runs `/meter`.
- **Agent rows** open in `agent.spawn`, or in `turn.start` for a run it never announced (a workflow's retry), and `turn.start` also reopens an agent woken by a message. `putRun` caps the list at 100 without dropping a running one.
- **Agent checklists** take three parts together: the `todo` tool (`session.start`), the ask added to the prompt (`agent.spawn`) and the answer (`tool.call`, which skips the permission prompt).
- **`/effort` output** reaches the mod only as a transcript row (`session.append`, door `command`): the command's own result has no text, and the mod's hooks don't hear commands it runs itself.
