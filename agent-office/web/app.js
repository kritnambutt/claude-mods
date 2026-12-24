// The office page. Each session writes data/<id>.js; this reads them again every second and draws. It only looks:
// nothing here reaches a session. Everything in the data is shown as text, never as HTML.
'use strict'
const $ = id => document.getElementById(id)
const CLOSED = 45_000 // three missed heartbeats (register.ts)
const sessions = new Map()
let ids = []
let picked = { session: null, agent: null, turn: null, group: 'all' }

window.office = {
  index: list => {
    ids = list.filter(id => /^[\w-]+$/.test(id))
    for (const id of ids) if (!sessions.has(id)) load(`data/${id}.js`)
  },
  put: (at, s) => {
    const isNew = !sessions.has(s.id)
    sessions.set(s.id, { ...s, at })
    // Not before all are here: the first drawing picks the session with the latest prompt.
    if (isNew && ids.every(id => sessions.has(id))) render()
  },
}
const load = src => {
  const tag = document.createElement('script')
  tag.src = `${src}?${Date.now()}`
  tag.onload = tag.onerror = () => tag.remove()
  document.head.append(tag)
}

// ---- words ----
const KIND = { read: 'อ่าน', search: 'ค้นหา', edit: 'แก้ไฟล์', bash: 'รันคำสั่ง', web: 'เว็บ', agent: 'Agent', skill: 'Skill', mcp: 'MCP', prompt: 'พิมพ์เพิ่ม', other: 'อื่น ๆ' }
const GROUPS = { all: 'ทั้งหมด', bash: 'คำสั่ง', files: 'ไฟล์', web: 'เว็บ', skill: 'Skill', agent: 'Agent' }
const inGroup = (i, g) => g === 'all' || (g === 'files' ? ['read', 'search', 'edit'].includes(i.k) : i.k === g)
const WAITS = { 'permission prompt': 'รอคุณอนุมัติ', 'input needed': 'รอคำตอบคุณ' }
const MARK = { pending: '☐', in_progress: '◐', completed: '☑' }
const size = n => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${+(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : String(Math.round(n)))
const usd = n => `$${(n ?? 0).toFixed(2)}`
const long = ms => {
  const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60)
  return ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : s < 60 ? `${s}s` : m < 60 ? `${m}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}
const until = iso => {
  const m = Math.floor((Date.parse(iso) - Date.now()) / 60_000)
  return !(m > 0) ? '' : m >= 1440 ? `อีก ${Math.floor(m / 1440)} วัน ${Math.floor((m % 1440) / 60)} ชม.` : m >= 60 ? `อีก ${Math.floor(m / 60)} ชม. ${m % 60} น.` : `อีก ${m} น.`
}

// ---- what everyone is doing ----
const isOpen = s => Date.now() - s.at < CLOSED
const lastTurn = s => s.turns.at(-1)
// The latest call still running, for the main conversation (no id) or one agent.
const doing = (s, id) => s.turns.flatMap(t => t.items).filter(i => i.agent === id && i.ms === undefined && i.k !== 'agent').at(-1)
const people = s => {
  const busy = doing(s), since = lastTurn(s)?.at ?? 0
  const delegates = s.agents.some(a => !a.done)
  // An agent's question is shown at its own desk alone.
  const asks = s.status === 'waiting' && !s.agents.some(a => a.needs)
  const main = {
    id: s.id, name: 'Main', type: 'main', startedAt: s.startedAt, tokens: s.context?.tokens, usd: s.usd,
    work: asks ? 'wait' : busy ? busy.k : s.status === 'idle' ? 'idle' : delegates ? 'agent' : 'think',
    text: asks ? (WAITS[s.waitingFor] ?? 'รอคุณ') : busy ? `${KIND[busy.k]} ${busy.label}` : s.status === 'idle' ? 'ว่าง รอ prompt' : delegates ? 'รอ agent' : 'กำลังคิด',
  }
  const agents = s.agents.filter(a => (a.done ? (a.endedAt ?? 0) >= since : a.tokens > 0 || (a.startedAt ?? since) >= since)).map(a => {
    const b = doing(s, a.id)
    return { ...a, name: a.description || a.type, agent: a.id,
      work: a.needs ? 'wait' : a.failed ? 'failed' : a.done ? 'done' : b ? b.k : 'think',
      text: a.needs ? `รอคุณอนุมัติ ${a.needs}` : a.failed ? 'ล้มเหลว' : a.done ? 'เสร็จแล้ว' : b ? `${KIND[b.k]} ${b.label}` : 'กำลังคิด' }
  })
  return [main, ...agents]
}

// ---- drawing the lists ----
const clean = kids => kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false)
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'on') n.addEventListener('click', v)
    else if (k === 'style') n.style.cssText = v
    else if (v !== undefined && v !== false) n.setAttribute(k === 'cls' ? 'class' : k, v)
  }
  n.append(...clean(kids))
  return n
}
// Redraws a part only when what it shows changed, so focus and selection survive the quiet seconds.
const shown = {}
let isPressed = false
addEventListener('pointerdown', () => { isPressed = true })
for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => { isPressed = false })
const part = (id, key, make) => {
  const k = JSON.stringify(key), chosen = getSelection()
  // Nor under a press, which would lose its click, or a selection being copied.
  if (shown[id] === k || isPressed || (!chosen.isCollapsed && $(id).contains(chosen.anchorNode))) return
  shown[id] = k
  const box = $(id), at = box.scrollTop, focus = document.activeElement?.dataset?.f
  box.replaceChildren(...clean([make()]))
  box.scrollTop = at
  if (focus) [...box.querySelectorAll('[data-f]')].find(n => n.dataset.f === focus)?.focus({ preventScroll: true })
}
const pick = change => { picked = { ...picked, ...change }; render() }
const STATE = { wait: 's-wait', failed: 's-failed', done: 's-done', idle: 's-idle' }

const drawTop = (open, crowd) => {
  // A session knows the limits as of its own last request. Use only grows inside a window, so of the readings for the
  // latest window the highest is the newest; a window that has reset says nothing any more.
  const names = { five_hour: '5 ชม.', seven_day: 'สัปดาห์', spend_limit: 'วงเงิน' }, ends = l => Math.round((Date.parse(l.resetsAt) || 0) / 60_000), best = new Map()
  for (const l of open.flatMap(s => s.limits ?? [])) {
    const b = best.get(l.kind)
    if (Date.parse(l.resetsAt) < Date.now()) continue
    if (!b || ends(l) > ends(b) || (ends(l) === ends(b) && l.percentUsed > b.percentUsed)) best.set(l.kind, l)
  }
  const quota = [...best.values()].sort((a, b) => Object.keys(names).indexOf(a.kind) - Object.keys(names).indexOf(b.kind)).map(l => ({ name: names[l.kind] ?? l.kind, pct: Math.round(l.percentUsed), left: until(l.resetsAt) }))
  const n = { rooms: open.length, agents: crowd.length - open.length, busy: crowd.filter(p => !['done', 'failed', 'idle', 'wait'].includes(p.work)).length, needs: crowd.filter(p => p.work === 'wait').length }
  part('top', [quota, n], () => [
    el('h1', {}, 'Agent office'),
    ...(quota.length ? quota : [{ name: 'โควตา', none: true }]).map(q => q.none ? el('span', { cls: 'dim' }, 'โควตา: ยังไม่มีข้อมูล') : el('div', { cls: 'quota' },
      el('span', {}, q.name),
      el('div', { cls: 'bar', role: 'progressbar', 'aria-label': `โควตา ${q.name}`, 'aria-valuenow': q.pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, el('i', { cls: q.pct >= 90 ? 'full' : q.pct >= 60 ? 'warn' : '', style: `width:${Math.min(100, q.pct)}%` })),
      el('span', {}, el('b', {}, `${q.pct}%`), ' ', el('span', { cls: 'dim small' }, q.left)))),
    el('div', { cls: 'sum' },
      el('span', {}, el('b', {}, n.rooms), ' session'), el('span', {}, el('b', {}, n.agents), ' agent'), el('span', {}, el('b', {}, n.busy), ' ทำงาน'),
      el('span', { cls: n.needs ? 'needs' : '' }, el('b', {}, n.needs), ' รอคุณ')),
  ])
}

const drawSide = (list, now) => {
  const rows = list.map(s => ({ id: s.id, name: s.name, open: isOpen(s), usd: usd(s.usd), prompt: lastTurn(s)?.prompt, pct: Math.round(s.context?.percent ?? 0), model: s.model, effort: s.effort,
    who: (isOpen(s) ? people(s) : []).map(p => ({ id: p.id, agent: p.agent ?? null, name: p.name, type: p.type, work: p.work, text: p.text, todos: p.done ? [] : p.todos ?? [], steps: p.todos?.length ? `${p.todos.filter(t => t.status === 'completed').length}/${p.todos.length}` : '',
      time: p.type === 'main' ? '' : p.startedAt ? long((p.endedAt ?? now) - p.startedAt) : '' })) }))
  part('side', [rows, picked.session, picked.agent], () => rows.length === 0
    ? el('p', { cls: 'dim' }, 'ยังไม่มี session เปิด Claude Code ใหม่สักหน้าต่าง แล้วส่ง prompt แรก')
    : rows.map(r => el('div', { cls: 'room' },
      el('button', { cls: 'head', 'data-f': r.id, on: () => pick({ session: r.id, agent: null, turn: null }) }, el('span', {}, r.name), el('span', { cls: 'dim small' }, r.open ? `context ${r.pct}% · ${r.usd}` : 'ปิดแล้ว')),
      r.open && el('div', { cls: 'dim small' }, [r.model?.replace(/^claude-/, ''), r.effort].filter(Boolean).join(' · ')),
      r.prompt && el('div', { cls: 'dim small row', title: r.prompt }, el('span', {}, `“${r.prompt}”`), el('span')),
      r.who.map(p => el('button', { cls: 'who', 'data-f': `${r.id}/${p.agent ?? 'main'}`, 'aria-pressed': picked.session === r.id && picked.agent === p.agent, on: () => pick({ session: r.id, agent: p.agent, turn: null }) },
        el('span', { cls: 'row' }, el('span', {}, el('span', { cls: STATE[p.work] ?? 's-run', 'aria-hidden': 'true' }, '● '), p.name), el('span', { cls: 'dim small' }, [p.steps && `${p.steps} ขั้น`, p.time].filter(Boolean).join(' · '))),
        el('span', { cls: 'row small' }, el('span', { cls: STATE[p.work] ?? 'dim' }, p.text), el('span', { cls: 'dim' }, p.type === 'main' ? '' : p.type)),
        p.todos.length > 0 && el('ul', { cls: 'todo' }, p.todos.map(t => el('li', { cls: t.status }, `${MARK[t.status] ?? '☐'} ${t.text}`))))))))
}

const names = (items, key) => {
  const by = new Map()
  for (const i of items) { const k = key(i); if (k) by.set(k, (by.get(k) ?? 0) + 1) }
  return [...by].sort((a, b) => b[1] - a[1]).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k))
}
const fact = (name, list, max = 12) => list.length > 0 && [el('dt', {}, name), el('dd', {}, list.slice(0, max).join(', ') + (list.length > max ? ` และอีก ${list.length - max}` : ''))]

const drawTurn = (s, t, now) => {
  const mine = t.items.filter(i => picked.agent === null || i.agent === picked.agent), items = mine.filter(i => inGroup(i, picked.group))
  const end = t.end ?? now, span = Math.max(1, Math.max(end, ...items.map(i => i.at + (i.ms ?? 0))) - t.at)
  const who = new Map(s.agents.map(a => [a.id, a.description || a.type])), base = f => f.split('/').pop()
  const of = (...ks) => mine.filter(i => ks.includes(i.k)), agent = s.agents.find(a => a.id === picked.agent)
  const used = agent ? [agent.model?.replace(/^claude-/, ''), `context สูงสุด ${size(agent.tokens ?? 0)} token`, usd(agent.usd)]
    : [t.model?.replace(/^claude-/, ''), `ส่งเข้า ${size(t.input + t.read + t.write)} (cache ${Math.round((100 * t.read) / Math.max(1, t.input + t.read + t.write))}%)`, `ตอบ ${size(t.output)} token`, t.usd !== undefined && usd(t.usd)]
  return el('div', { cls: 'body' },
    el('p', {}, t.prompt || '(ไม่มีข้อความ)'),
    t.hints?.length > 0 && el('ul', { cls: 'hints' }, t.hints.map(h => el('li', {}, h))),
    el('dl', { cls: 'facts' },
      [el('dt', {}, 'ใช้ไป'), el('dd', {}, used.filter(Boolean).join(' · '))],
      fact('เครื่องมือ', names(mine.filter(i => i.k !== 'skill' && i.k !== 'prompt'), i => i.tool.split('__').slice(-1)[0])), fact('Skill', names(of('skill'), i => i.label)), fact('ไฟล์ที่แก้', names(of('edit'), i => i.file && base(i.file))),
      fact('ไฟล์ที่อ่าน', names(of('read'), i => i.file && base(i.file))), fact('เว็บ', names(of('web'), i => i.label), 6)),
    t.dropped > 0 && el('p', { cls: 'dim' }, `ไม่ได้เก็บ ${t.dropped} ขั้นตอนแรก ๆ`),
    items.length === 0 ? el('p', { cls: 'dim' }, mine.length ? 'ไม่มีรายการในหมวดนี้' : 'ยังไม่ได้เรียกเครื่องมืออะไร') : items.map(i => el('div', { cls: `step k-${i.k}`, title: i.detail ?? i.label },
      el('span', { cls: 'dim' }, `+${long(i.at - t.at)}`), el('span', { cls: 'k' }, KIND[i.k]),
      el('span', { cls: i.bad ? 'bad' : '' }, `${i.bad ? '✗ ' : ''}${i.label}`, i.agent && picked.agent === null ? el('span', { cls: 'dim' }, `  ${who.get(i.agent) ?? 'agent'}`) : null),
      el('span', { cls: 'lane' }, el('i', { style: `left:${Math.min(99, (100 * (i.at - t.at)) / span)}%;width:${Math.min(100, (100 * (i.ms ?? now - i.at)) / span)}%` })),
      el('span', { cls: 'dim' }, i.ms === undefined ? 'กำลังรัน' : i.k === 'skill' || i.k === 'prompt' ? '' : long(i.ms)), el('span', { cls: 'dim' }, i.tok ? `+${size(i.tok)}` : ''))),
    t.answer && [el('p', { cls: 'dim' }, 'คำตอบ'), el('p', {}, t.answer)])
}

const drawLog = (s, now) => {
  if (!s) return part('log', null, () => el('p', { cls: 'dim' }, 'เลือก session เพื่อดูว่าแต่ละ prompt ทำอะไรไปบ้าง'))
  const agent = s.agents.find(a => a.id === picked.agent), openTurn = picked.turn ?? lastTurn(s)?.n
  const live = isOpen(s) && s.turns.some(t => t.n === openTurn && (t.end === undefined || t.items.some(i => i.ms === undefined)))
  part('log', [s.id, s.turns, s.agents.map(a => a.description), picked, live && Math.floor(now / 1000)], () => [
    el('div', { cls: 'tools' }, el('h2', {}, `${s.name}${agent ? ` · ${agent.description || agent.type}` : ''}`),
      agent && el('button', { 'data-f': 'back', on: () => pick({ agent: null }) }, 'ดูทั้ง session'),
      Object.entries(GROUPS).map(([g, name]) => el('button', { 'data-f': `g-${g}`, 'aria-pressed': picked.group === g, on: () => pick({ group: g }) }, name))),
    s.turns.length === 0 && el('p', { cls: 'dim' }, 'ยังไม่มี prompt ใน session นี้'),
    [...s.turns].reverse().map(t => el('div', { cls: 'turn' },
      el('button', { 'data-f': `t-${t.n}`, 'aria-expanded': t.n === openTurn, on: () => pick({ turn: t.n === openTurn ? 0 : t.n }) },
        el('span', { cls: 'dim' }, `#${t.n}`), el('span', { cls: 'q' }, t.prompt || '(ไม่มีข้อความ)'),
        el('span', { cls: 'dim small' }, [t.end === undefined ? 'กำลังทำ' : long(t.end - t.at), `${t.items.length + t.dropped} ขั้นตอน`, t.usd !== undefined && usd(t.usd), t.hints?.length > 0 && `ควรปรับ ${t.hints.length}`].filter(Boolean).join(' · '))),
      t.n === openTurn && drawTurn(s, t, now))),
  ])
}

// ---- drawing the office ----
const T = 16, CELL_W = 4, CELL_H = 5, WALL = 2.2
// The screen and icon for each kind of work.
const LOOK = { read: ['docs'], search: ['search'], edit: ['code'], bash: ['terminal', 'hourglass'], web: ['browser'], agent: ['chat', 'chat'], skill: ['docs', 'star'], mcp: ['progress'], other: ['idle'], think: ['idle', 'idea'],
  idle: ['standby', 'coffee'], wait: ['alert', 'alert'], done: ['tasks', 'check'], failed: ['off', 'storm'] }
const STANDING = { wait: 'raise_hand', done: 'cheer', failed: 'sulk', idle: 'drink' }
const BUBBLE = { wait: '#ffd08a', done: '#bfe8c2', failed: '#ffb3a8', idle: '#d5dbe3' }
const BESIDE = [[/main/, 'plant_tall', 'monstera'], [/explore|search|research/i, 'binder_shelf'], [/plan|architect|design/i, 'plant_tall', 'ficus'], [/test/i, 'printer'], [/review|audit/i, 'filing_cabinet']]
const canvas = $('c'), x = canvas.getContext('2d')
let hits = []

// One room a session, and one for each workflow's team; a room is as large as the people in it, and as wide as the window is.
const roomsOf = (s, shape) => {
  const all = people(s), here = all.filter(p => !p.team), ended = here.filter(p => p.done)
  const rooms = [{ session: s.id, name: s.name, who: here.filter(p => !p.done || ended.indexOf(p) >= ended.length - 12) }]
  for (const run of new Set(all.map(p => p.team).filter(Boolean))) {
    const who = all.filter(p => p.team === run)
    if (who.some(p => !p.done)) rooms.push({ session: s.id, name: `Workflow · ${s.name}`, team: true, who })
  }
  return rooms.map(r => {
    const n = r.who.length, cols = n <= 3 ? Math.max(1, n) : Math.min(10, Math.max(2, Math.ceil(Math.sqrt(n * shape))))
    return { ...r, cols, w: Math.max(cols * CELL_W + 0.6, 5.6), h: WALL + Math.ceil(n / cols) * CELL_H + 0.5 }
  })
}
// Rooms side by side, wrapping: the largest zoom at which all of them fit.
const place = (rooms, W, H) => {
  for (let z = 5; ; z -= 0.5) {
    let px = 1, py = 1.6, tall = 0, wide = 0
    const at = rooms.map(r => {
      if (px > 1 && (px + r.w + 1) * T * z > W) { px = 1; py += tall + 1.8; tall = 0 }
      const o = { ...r, x: px, y: py }
      px += r.w + 1; tall = Math.max(tall, r.h); wide = Math.max(wide, px)
      return o
    })
    const h = (py + tall + 0.6) * T * z
    if ((wide * T * z <= W && h <= H) || z <= 1.5) return { z, at, h, w: wide * T * z }
  }
}
const put = (s, px, py) => x.drawImage(s.canvas, Math.round(px - s.ax), Math.round(py - s.ay))

const drawOffice = (open, t) => {
  const box = $('office'), W = box.clientWidth, H = box.clientHeight, dpr = devicePixelRatio || 1
  const { z, at, h, w } = place(open.flatMap(s => roomsOf(s, W / H)), W, H), cw = Math.max(W, Math.ceil(w)), ch = Math.max(H, Math.ceil(h))
  if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr)
    canvas.style.width = `${cw}px`; canvas.style.height = `${ch}px`
  }
  x.setTransform(dpr * z, 0, 0, dpr * z, 0, 0)
  x.imageSmoothingEnabled = false
  x.fillStyle = '#4b6731'
  x.fillRect(0, 0, cw, ch)
  hits = []
  const words = [], say = (text, px, py, bg, ink, max) => words.push([text, px, py, bg, ink, max])
  for (const r of at) {
    const seed = Art.hash32(r.name), th = Art.roomTheme(seed), X = r.x * T, Y = r.y * T
    Art.drawFloor(x, r.team ? 'carpet' : 'wood', X, Y, r.w * T, r.h * T, { seed, tint: th.carpet, tint2: th.carpet2 })
    Art.drawWallFace(x, X, Y, r.w * T, th.wall)
    put(Art.furnitureSprites('window').base, X + 1.4 * T, Y + 1.9 * T)
    if (r.w > 12) put(Art.furnitureSprites('bookshelf').base, X + (r.w / 2) * T, Y + 2.35 * T)
    const todos = r.who.flatMap(p => p.todos ?? [])
    if (r.w > 7) {
      const s = Art.furnitureSprites('whiteboard').base, bx = X + (r.w - 2.1) * T, by = Y + 1.9 * T, b = s.rects?.board
      put(s, bx, by)
      if (b && todos.length) Art.drawBoard(x, { ...b, x: Math.round(bx - s.ax) + b.x, y: Math.round(by - s.ay) + b.y }, todos, t)
    }
    say(`${r.name} · ${r.who.length}`, X + (r.w * T) / 2, Y - 3, '#20252d', '#fff', r.w * T)
    r.who.forEach((p, i) => {
      const dx = r.x + 1 + (i % r.cols) * CELL_W, dy = r.y + WALL + Math.floor(i / r.cols) * CELL_H + 1.75, mid = (dx + 1) * T
      const [screen, icon] = LOOK[p.work] ?? LOOK.other, me = Art.hash32(p.id)
      const desk = Art.furnitureSprites('desk', th.deskVariant).base, glass = desk.rects?.screen
      put(desk, mid, (dy + 1) * T)
      if (glass) Art.drawScreen(x, { ...glass, x: glass.x + Math.round(mid - desk.ax), y: glass.y + Math.round((dy + 1) * T - desk.ay) }, screen, t, me % 97)
      const beside = BESIDE.find(([re]) => re.test(p.type))
      if (beside) put(Art.furnitureSprites(beside[1], beside[2]).base, (dx + 2.55) * T, (dy + 1) * T)
      const look = Art.appearanceFromSeed(me, { sub: p.type !== 'main' }), chair = Art.furnitureSprites('office_chair', th.chairVariant)
      const pose = (dir, name, more) => Art.characterSprite({ appearance: look, dir, pose: name, frame: Math.floor(t / Art.poseFrameDuration(name)), ...more })
      const age = p.type === 'main' ? Infinity : Date.now() - (p.startedAt ?? 0)
      if (age < 1200) { // walks in from the door
        const door = (r.y + r.h - 0.3) * T
        put(chair.base, mid, (dy + 2) * T)
        put(pose('up', 'walk'), mid, door + ((dy + 1.9) * T - door) * (age / 1200))
      } else if (STANDING[p.work]) put(pose('down', STANDING[p.work], p.work === 'idle' ? { held: 'coffee' } : {}), mid, (dy + 2.55) * T)
      else {
        put(chair.base, mid, (dy + 2) * T)
        put(pose('up', 'type', { seated: true }), mid, (dy + 1.9) * T)
        if (chair.front) put(chair.front, mid, (dy + 2) * T)
      }
      if (icon && age >= 1200) put(Art.iconSprite(icon), mid + 13, (dy + 1.1) * T)
      say(p.text, mid, (dy - 1.2) * T, BUBBLE[p.work] ?? '#fff', '#1c2418', CELL_W * T - 4)
      say(p.name, mid, (dy + 2.95) * T, picked.agent === p.agent && p.agent ? '#f08a3c' : '#20252d', '#fff', CELL_W * T - 4)
      hits.push({ x0: (mid - 2 * T) * z, x1: (mid + 2 * T) * z, y0: (dy - 1.7) * T * z, y1: (dy + 3.3) * T * z, session: r.session, agent: p.agent ?? null })
    })
  }
  x.setTransform(dpr, 0, 0, dpr, 0, 0)
  const f = Math.max(11, Math.min(15, z * 4))
  x.font = `600 ${f}px "Sukhumvit Set",Thonburi,"Noto Sans Thai",sans-serif`
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  for (const [text, px, py, bg, ink, max] of words) {
    let cut = [...text]
    while (cut.length > 2 && x.measureText(cut.join('') + (cut.length < [...text].length ? '…' : '')).width > max * z - 10) cut.pop()
    const line = cut.join('') + (cut.length < [...text].length ? '…' : ''), wide = x.measureText(line).width + 12
    x.fillStyle = bg
    x.beginPath()
    x.roundRect(px * z - wide / 2, py * z - f * 0.8, wide, f * 1.6, 5)
    x.fill()
    x.fillStyle = ink
    x.fillText(line, px * z, py * z + 1)
  }
}
canvas.addEventListener('click', e => {
  const hit = hits.find(h => e.offsetX >= h.x0 && e.offsetX <= h.x1 && e.offsetY >= h.y0 && e.offsetY <= h.y1)
  if (hit) pick({ session: hit.session, agent: hit.agent, turn: null })
})

// ---- the loop ----
const known = () => ids.map(id => sessions.get(id)).filter(Boolean).sort((a, b) => isOpen(b) - isOpen(a) || (a.startedAt ?? 0) - (b.startedAt ?? 0))
function render() {
  const now = Date.now(), list = known(), open = list.filter(isOpen)
  if (!list.some(s => s.id === picked.session)) picked = { ...picked, session: [...open].sort((a, b) => (lastTurn(b)?.at ?? 0) - (lastTurn(a)?.at ?? 0))[0]?.id ?? list[0]?.id ?? null, agent: null, turn: null }
  const crowd = open.flatMap(people)
  drawTop([...open], crowd)
  drawSide(list, now)
  drawLog(list.find(s => s.id === picked.session), now)
  canvas.setAttribute('aria-label', `ออฟฟิศ: ${crowd.map(p => `${p.name} ${p.text}`).join(', ') || 'ว่าง'}`)
}
let refreshed = 0
const refresh = () => {
  // A hidden tab or a sleeping computer stops the clock: then everything is read again, and drawn when it is here.
  const isBack = Date.now() - refreshed > 5000
  refreshed = Date.now()
  load('index.js')
  for (const id of ids) if (sessions.has(id) && (isBack || isOpen(sessions.get(id)) || Math.random() < 0.1)) load(`data/${id}.js`)
  if (!isBack) render()
}
refresh()
setInterval(refresh, 1000)
// Slower for someone who asked their system for less motion.
const pace = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1000 : 100
let drawn = 0
const frame = t => { if (t - drawn >= pace) { drawn = t; drawOffice(known().filter(isOpen), t) } requestAnimationFrame(frame) }
requestAnimationFrame(frame)
