# claude-mods

Personal Claude Code mods, published as a plugin marketplace.

## Mods

| Mod | What it does |
| --- | --- |
| [`session-meter-panel`](session-meter-panel/README.md) | Effort and ultracode buttons and each agent's task and checklist above the prompt, a **Meter** side pane (model, cost, context window, cache health, cost per step, agents, 5h/7d limits) plus inline `✎` lines in the transcript. |
| [`agent-office`](agent-office/README.md) | A pixel-art office in the browser: every open Claude Code and Codex session, by project, its agents and their checklists, the 5h and weekly limits, and what each prompt set off (tools, skills, files, web). `/office` opens it at http://localhost:5070, `/office review` has Claude review your last prompt. Needs `session-meter-panel`. |

## Install

From inside Claude Code:

```
/plugin marketplace add kritnambutt/claude-mods
/plugin install session-meter-panel@claude-mods
/plugin install agent-office@claude-mods
```

Or try a mod from a local checkout without installing it:

```bash
git clone git@github.com:kritnambutt/claude-mods.git
cd claude-mods
claude --plugin-dir session-meter-panel --plugin-dir agent-office
```

## Develop

```bash
claude plugin validate .                     # marketplace manifest
claude plugin validate session-meter-panel   # one plugin
```

Running a plugin's tests needs `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`. See each mod's README for details.

## Add a mod

1. Create a folder with `.claude-plugin/plugin.json` inside it.
2. Add an entry for it to `.claude-plugin/marketplace.json`.
3. Run `claude plugin validate .`.
