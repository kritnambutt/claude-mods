export type Call = { id: string; tool: string; label: string; tokens: number }

// What a step's tool calls did, for the cost-by-action totals. `answer` is a step that called no tool.
export type Kind = 'reading' | 'writing' | 'commands' | 'agents' | 'other' | 'answer'

// One main-thread model request. `costAtStart` is the session's running cost (USD) just before it was sent,
// so a step's own cost is the next step's `costAtStart` minus this one's.
// `actions` names each tool call the response made (`Bash(npm test)`), `kinds` its kind, in the same order.
// Both are absent on steps recorded before they existed.
export type Step = {
  n: number
  model: string
  costAtStart: number
  input: number
  output: number
  read: number
  write: number
  actions?: string[]
  kinds?: Kind[]
}

// One step of the checklist an agent keeps through the mod's `todo` tool.
export type Todo = { text: string; status: 'pending' | 'in_progress' | 'completed' }

// One subagent run, from its spawn to its last request. Token counts are summed over its own requests;
// `peak` is its largest prompt (its context at the end), `returned` the size of the answer main received.
// `last` is its latest tool call. The optional fields are absent on runs recorded before they existed.
export type AgentRun = {
  id: string
  toolUseId: string
  type: string
  description: string
  model: string
  requests: number
  input: number
  output: number
  read: number
  write: number
  peak: number
  returned: number
  usd: number
  done: boolean
  failed?: boolean
  startedAt?: number
  endedAt?: number
  last?: string
  todos?: Todo[]
}

// One instruction file (a CLAUDE.md or a .claude/rules file) the engine loaded, why, and its size in tokens.
export type Rule = { path: string; reason: string; tokens?: number }

// One skill the latest chat expanded, and the size of its prompt in tokens.
export type SkillLoad = { name: string; tokens: number }

// The latest chat (the most recent prompt and its turn): what it ran on and what it pulled in.
// `rules` and `skills` start over at each prompt; `startRules` are the always-on files loaded at session start.
// `ultracode` is absent until the session says whether it is on.
export type Latest = {
  effort: string
  mode: string
  ultracode?: boolean
  startedAt?: number
  costAtStart: number
  skills: SkillLoad[]
  rules: Rule[]
  startRules: Rule[]
}

declare module 'claude-code' {
  interface PluginState {
    'session-meter-panel': { calls: Call[]; steps: Step[]; latest: Latest; agents: AgentRun[] }
  }
}
