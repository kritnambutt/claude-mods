# agent-office

A pixel-art office in your browser that shows what your Claude Code sessions are doing.

- **Office:** one room per open session, one desk per agent. Rooms grow and shrink with the number of agents, a workflow's agents get a room of their own, and the screen, pose and icon follow the work: reading, editing, running a command, on the web, waiting for you, done, failed.
- **Left side:** every session with its context and cost, and each agent with its current action, time and checklist.
- **Top:** the 5h and weekly limits, and how many agents work or wait for you.
- **Below the office:** each prompt and what it set off: tools, skills, files read and changed, web searches, agents, tokens and cost, on a time line. Pick an agent to see its steps alone.

## Use

| Command | What it does |
|---|---|
| `/office` | Opens the page in your browser |
| `/office review` | Has Claude review your last finished prompt: what was wasted, a better prompt, and which skill or CLAUDE.md line to change. It uses tokens, and tells Claude to change no files. |

It needs `session-meter-panel` from this marketplace, which supplies the agents, their checklists and token counts.

## How it works

There is no server. Each session writes `data/<session>.js` in this plugin's data folder (`~/.claude/plugins/data/agent-office-*/<random name>/`), and the page reads those files again every second. The page only looks: it cannot approve, type or stop anything.

- **Stored on your disk, for the last 12 prompts of each session:** the start of your prompts and of Claude's answers (600 characters), up to 200 characters of what each tool was given (commands, searches, web addresses, MCP inputs, the instructions to agents), full file paths, and the agents' names and checklists. Credentials that Claude Code recognises are masked first; personal data is not.
- **Deleted:** a session's file that has not changed for 7 days, the next time a session starts with this plugin.
- **Who can read it:** programs you run, as with any file of yours. The logs are scripts, since a local page can load nothing else, so another local HTML file could run them if it knew where they are; the folder's name is random for that reason. Do not share the page's address.
- **Sent anywhere:** nothing. The page's content policy allows no network access.
- **Sessions shown:** those started with this plugin loaded.
- Notes under a prompt ("ควรปรับ") come from fixed rules in `hooks/office.ts`, not from a model.

## Credits

`web/art.js` is the drawing code of [Habblaud](https://github.com/marmottajr/habblaud) (commit 467f102, MIT, © 2026 Márcio Junior), bundled with its translations left out; see `web/LICENSE-habblaud`. The per-prompt summary and time line follow [observe-claude](https://github.com/kritnambutt/observe-claude).
