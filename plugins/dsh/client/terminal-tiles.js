import { balance, layout, leaves, move, prune, split, zone } from './tile-layout.js'

const storageKey = 'terminal-copilot.tiles.v1'
const header = 29
const edgeLabels = { left: '移到左侧', right: '移到右侧', top: '移到上方', bottom: '移到下方', center: '交换位置' }
const element = (tag, name) => {
  const node = document.createElement(tag)
  node.className = name
  return node
}
function box(el, x, y, width, height) {
  Object.assign(el.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' })
}

// The dock stays a single native pane. Its additional native terminal views
// are hosted by DSH floating tabs and tiled in place. Never reparent an xterm,
// reconstruct a shell or replay a command when the split tree changes.
export function createTiles(ctx, label, close, schedule) {
  const side = ctx.sidebarRight
  const groups = new Set()
  const find = (sid, id) => [...groups].find(g => g.session === sid && leaves(g.tree).includes(id))
  const tabs = sid => side.openTabs.getSnapshot().filter(t => t.sessionId === sid && t.kind === 'terminal')
  const tabId = (group, id) => tabs(group.session).find(t => t.contentId === id)?.tabId
  const marked = new Set()
  let view, disposed = false
  function save() {
    try {
      if (groups.size) localStorage.setItem(storageKey, JSON.stringify([...groups]))
      else localStorage.removeItem(storageKey)
    } catch { /* Preserve live layout when storage is unavailable. */ }
  }
  try {
    for (const g of JSON.parse(localStorage.getItem(storageKey) || '[]')) {
      const ids = leaves(g.tree)
      const live = new Set(tabs(g.session).map(t => t.contentId))
      if (ids.length <= 4 && ids.length >= 2 && ids.includes(g.root) &&
          new Set(ids).size === ids.length && ids.every(id => live.has(id))) groups.add(g)
    }
  } catch { /* Native tabs remain independently usable. */ }

  function reconcile() {
    if (disposed) return
    for (const group of groups) {
      const live = new Set(tabs(group.session).map(t => t.contentId))
      if (leaves(group.tree).every(id => live.has(id))) continue
      group.tree = prune(group.tree, live)
      const ids = leaves(group.tree)
      if (!live.has(group.root) && ids.length) {
        group.root = ids[0]
        // Closing the original tab promotes a survivor, including on a
        // background session. Do not focus a different conversation.
        side.dockIn(group.session, tabId(group, group.root), true)
      }
      if (ids.length < 2) groups.delete(group)
      save()
    }
    schedule()
  }
  const stop = side.openTabs.subscribe(() => queueMicrotask(reconcile))

  function add(source) {
    const { sessionId: sid, contentId: from, edge } = source
    const group = find(sid, from) || { session: sid, root: from, tree: from }
    if (leaves(group.tree).length >= 4) throw Error('最多同时显示四个终端')
    const dock = side.commandTarget(null)
    if (dock?.sessionId !== sid || dock.tabId !== tabId(group, group.root) ||
        side.active()?.contentId !== from || !side.isExpanded() || side.splitBlock(dock) === 'budget')
      throw Error('终端布局已变化，请重新选择')
    const before = new Set(tabs(sid).map(t => t.tabId))
    const id = side.openTabIn(sid, 'terminal', { paneId: dock.paneId, openMode: 'background-lazy', revealIfOpened: false })
    if (!id || before.has(id) || side.mounted.getSnapshot() !== sid) throw Error('未能新建分栏终端')
    side.float(id)
    const next = side.active()
    if (next?.id !== id || next.kind !== 'terminal' || side.commandTarget(null)?.tabId !== dock.tabId)
      throw Error('分栏未就绪，未发送 SSH 命令')
    group.tree = split(group.tree, from, next.contentId, edge)
    groups.add(group)
    save()
    schedule()
  }

  function select(sid, contentId) {
    const group = find(sid, contentId)
    if (group) {
      const root = tabId(group, group.root)
      if (root) side.selectIn(sid, root)
    }
  }

  function unmark(host) {
    host.removeAttribute('data-dts-tile')
    for (const prop of ['x','y','w','h']) host.style.removeProperty('--dts-' + prop)
    marked.delete(host)
  }
  function clear() {
    if (!view) return
    view.dispose()
    view = undefined
  }
  function sync() {
    const sid = side.mounted.getSnapshot()
    const active = side.active()
    const group = active && side.isExpanded() && find(sid, active.contentId)
    const hosts = new Map()
    const wanted = new Set()
    for (const g of groups) {
      const panel = document.querySelector('[data-sidebar-right-panel][data-sidebar-right-session="' + CSS.escape(g.session) + '"]')
      if (!panel) continue
      for (const id of leaves(g.tree)) {
        const key = tabId(g, id)
        if (!key) continue
        const el = panel.querySelector('[data-dockkit-content="' + CSS.escape(key) + '"]')
        if (!el) continue
        if (g === group && !panel.hasAttribute('data-sidebar-right-split')) hosts.set(id, el)
        else if (el.hasAttribute('data-dockkit-float')) {
          el.dataset.dtsTile = 'off'
          wanted.add(el)
        }
      }
    }
    if (group && hosts.size === leaves(group.tree).length && hosts.get(group.root)?.hasAttribute('data-dockkit-pane')) {
      for (const [id, el] of hosts) {
        el.dataset.dtsTile = id === group.root ? 'root' : 'extra'
        wanted.add(el)
      }
      if (!view || view.group !== group || view.tree !== group.tree ||
          [...hosts].some(([id, el]) => view.hosts.get(id) !== el)) {
        clear()
        view = mount(group, hosts)
      }
      view.refresh(active.contentId)
    } else clear()
    for (const host of marked) if (!wanted.has(host)) unmark(host)
    for (const el of wanted) marked.add(el)
  }

  function mount(group, hosts) {
    const sid = group.session
    const dock = hosts.get(group.root)
    const container = dock.parentElement.parentElement
    const overlay = element('div', 'dts dts-tiles')
    const preview = element('div', 'dts-tile-drop')
    preview.hidden = true
    overlay.append(preview)
    container.dataset.dtsLayout = ''
    container.append(overlay)
    const bars = new Map(), lines = []
    let data, gesture
    function focus(id) {
      if (side.mounted.getSnapshot() !== sid) return
      const key = tabId(group, id)
      if (!key) return
      side.focus(key, { reveal: true })
      hosts.get(id)?.querySelector('[data-terminal-input]')?.focus({preventScroll:true})
      schedule()
    }
    function begin(e, action) {
      if (e.button !== 0 || gesture) return
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      gesture = { ...action, pointer: e.pointerId, x: e.clientX, y: e.clientY }
    }
    for (const id of hosts.keys()) {
      const bar = element('div', 'dts-tile-bar')
      bar.dataset.dtsTab = tabId(group,id)
      const grip = element('button', 'dts-tile-grip')
      const text = element('span', '')
      grip.type = 'button'
      grip.title = '拖到另一栏边缘重新分栏，拖到中心交换位置'
      grip.append(text)
      grip.onpointerdown = e => begin(e, { id })
      grip.onclick = e => { if (e.detail === 0) focus(id) }
      const remove = element('button', 'dts-tile-close')
      remove.type = 'button'
      remove.textContent = '×'
      remove.onclick = () => close(sid, tabId(group, id))
      bar.append(grip, remove)
      overlay.append(bar)
      bars.set(id, { bar, text, remove })
    }
    for (let i = 0; i < hosts.size - 1; i++) {
      const line = element('div', 'dts-tile-line')
      line.title = '拖动调整大小，双击均分'
      line.onpointerdown = e => begin(e, { divider: data.dividers[i], ratio: data.dividers[i].node.ratio })
      line.ondblclick = () => { data.dividers[i].node.ratio = .5; draw(); save() }
      overlay.append(line)
      lines.push(line)
    }
    function draw() {
      const top = dock.firstElementChild.offsetHeight
      const width = container.clientWidth, height = container.clientHeight - top
      if (!width || height <= 0) return
      overlay.style.top = top + 'px'
      data = layout(group.tree, width, height)
      for (const { id, x, y, w, h } of data.panes) {
        const style = hosts.get(id).style
        const barHeight = Math.min(header, Math.floor(h / 3))
        style.setProperty('--dts-x', x + 'px')
        style.setProperty('--dts-y', (top + y + barHeight) + 'px')
        style.setProperty('--dts-w', w + 'px')
        style.setProperty('--dts-h', (h - barHeight) + 'px')
        box(bars.get(id).bar, x, y, w, barHeight)
      }
      data.dividers.forEach(({node,x,y,w,h,cut}, i) => {
        const line = lines[i]
        line.dataset.axis = node.axis
        if (node.axis === 'x') box(line, x + cut - 4, y, 8, h)
        else box(line, x, y + cut - 4, w, 8)
      })
    }
    overlay.onpointermove = e => {
      if (gesture?.pointer !== e.pointerId || !data) return
      const d = gesture.divider
      if (d) {
        const dx = d.node.axis === 'x'
        const delta = dx ? e.clientX - gesture.x : e.clientY - gesture.y
        d.node.ratio = Math.max(.05, Math.min(.95, (d.cut + delta) / (dx ? d.w : d.h)))
        draw()
        return
      }
      const rect = overlay.getBoundingClientRect()
      const x = e.clientX - rect.left, y = e.clientY - rect.top
      const to = data.panes.find(p => x >= p.x && y >= p.y && x < p.x + p.w && y < p.y + p.h)
      gesture.drop = null
      preview.hidden = true
      if (!to || to.id === gesture.id) return
      const edge = zone((x - to.x) / to.w, (y - to.y) / to.h)
      gesture.drop = { id: to.id, edge }
      const w = ['left','right'].includes(edge) ? to.w / 2 : to.w
      const h = ['top','bottom'].includes(edge) ? to.h / 2 : to.h
      box(preview, to.x + (edge === 'right' ? w : 0), to.y + (edge === 'bottom' ? h : 0), w, h)
      preview.textContent = edgeLabels[edge]
      preview.hidden = false
    }
    function cancel() {
      if (gesture?.divider) { gesture.divider.node.ratio = gesture.ratio; draw() }
      gesture = null
      preview.hidden = true
    }
    overlay.onpointercancel = overlay.onlostpointercapture = cancel
    overlay.onpointerup = e => {
      if (e.pointerId !== gesture?.pointer) return
      const { id, drop } = gesture
      gesture = null
      preview.hidden = true
      if (drop) group.tree = move(group.tree, id, drop.id, drop.edge)
      if (id) focus(id)
      save()
    }
    const resize = new ResizeObserver(draw)
    resize.observe(container)
    resize.observe(dock.firstElementChild)
    draw()
    return {
      group, hosts, tree: group.tree,
      refresh(active) {
        for (const [id, { bar, text, remove }] of bars) {
          const name = label(sid, tabId(group, id)) || '终端'
          if (text.textContent !== name) {
            text.textContent = name
            remove.title = '关闭 ' + name
            remove.setAttribute('aria-label', remove.title)
          }
          bar.toggleAttribute('data-current', id === active)
        }
      },
      dispose() {
        resize.disconnect()
        overlay.remove()
        container.removeAttribute('data-dts-layout')
      },
    }
  }
  return {
    find, add, select, sync,
    balance(group) { group.tree = balance(group.tree); save(); schedule() },
    dispose() { disposed = true; stop(); clear(); for (const host of marked) unmark(host) },
  }
}
