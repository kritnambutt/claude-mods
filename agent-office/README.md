# agent-office

A pixel-art office in your browser that shows what your Claude Code and Codex sessions are doing.

- **Office:** one room per open session, one desk per agent. Rooms grow and shrink with the number of agents, a workflow's agents get a room of their own, and the screen, pose and icon follow the work: reading, editing, running a command, on the web, waiting for you, done, failed.
- **Project and tool:** show everything, or one project, or only Claude Code or Codex in it. Each session carries its tool's name.
- **Left side:** every session, under its project, with its context and cost, and each agent with its current action, time and checklist.
- **Top:** the 5h and weekly limits, and how many agents work or wait for you.
- **Below the office, for Main:** each prompt, the agents it sent out, the answer, and what the main conversation did itself: tools, skills, files, web searches, tokens and cost, on a time line.
- **Below the office, for an agent:** the instruction it was given, what it does now, what it handed back, and its own steps alone.
- **Filter:** the buttons above the steps count each kind; picking one lists only those, with what each call was given.

## Use

| Command | What it does |
|---|---|
| `/office` or `/office start` | Starts the office's server if it is not running and opens http://localhost:5070 |
| `/office stop` | Stops the server |
| `/office review` | Has Claude review your last finished prompt: what was wasted, a better prompt, and which skill or CLAUDE.md line to change. It uses tokens, and tells Claude to change no files. |

It needs `session-meter-panel` from this marketplace, which supplies the agents, their checklists and token counts, and `python3` for the server. Without it, `/office` opens the page as a file.

## How it works

Each session writes `data/<session>.js` in this plugin's data folder (`~/.claude/plugins/data/agent-office-*/<random name>/`), and the page reads those files again every second. The page only looks: it cannot approve, type or stop anything.

`server.py` serves that folder at http://localhost:5070. It goes on after the session that started it, and after a restart of the computer the next Claude Code session starts it again, until `/office stop`.

Codex runs none of this mod. While at least one Claude Code session is open, it reads the logs Codex keeps in `~/.codex/sessions` (or `$CODEX_HOME`): the threads of the last day, and of a long one the last 32 MB. A thread counts as open while it works and for ten minutes after. Codex's own agents, its costs and its limits are not shown.

- **Stored on your disk, for the last 12 prompts of each session:** the start of your prompts and of Claude's answers (600 characters), up to 200 characters of what each tool was given (commands, searches, web addresses, MCP inputs), each agent's instruction and answer (3,000 characters each), full file paths, and the agents' names and checklists. Credentials that Claude Code recognises are masked first; personal data is not.
- **Deleted:** a session's file that has not changed for 7 days, the next time a session starts with this plugin.
- **Who can read it:** programs you run, as with any file of yours. The logs are scripts, since a local page can load nothing else, so another local HTML file could run them if it knew where they are; the folder's name is random for that reason. The server answers this computer only, and gives the logs to its own page and not to other web sites; other people logged in to the same computer could open it.
- **Sent anywhere:** nothing. The page's content policy allows no network access.
- **Sessions shown:** those started with this plugin loaded.
- Notes under a prompt ("ควรปรับ") come from fixed rules in `hooks/office.ts`, not from a model.

## Credits

`web/art.js` is the drawing code of [Habblaud](https://github.com/marmottajr/habblaud) (commit 467f102, MIT, © 2026 Márcio Junior), bundled with its translations left out; see `web/LICENSE-habblaud`. The per-prompt summary and time line follow [observe-claude](https://github.com/kritnambutt/observe-claude).
