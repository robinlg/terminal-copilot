import { createTiles } from './terminal-tiles.js'
import { leaves } from './tile-layout.js'
import { tabArchive } from './tab-archive.js'
import backgrounds from './backgrounds.json'
import { parseSSH, address, serverFields, sshCommand } from '../../../packages/core/ssh.js'
import { connectionSession, launchTerminal, terminalQuoteSummary } from './servers.js'

export { installTerminalFind } from './terminal-find.js'

const paths = {
  picture: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM10 9.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM4 18l4-4 3 3 5-6 5 5',
  chat: 'M21 14a4 4 0 0 1-4 4H9l-6 4V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3ZM7 9h10M7 13h6',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  server: 'M5 3h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM5 13h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2ZM7 7h.1M7 17h.1M12 7h5M12 17h5',
  tiles: 'M3 4h18v16H3zM12 4v16M3 12h18',
  terminal: 'M4 5l7 7-7 7M12 19h8',
  split: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM11 4v16M14 12h5M16.5 9.5v5',
  add: 'M12 4v16M4 12h16',
  search: 'M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 0 0 15 0ZM16 16l5 5',
  edit: 'M14 6l4 4M4 20l5-1L21 7l-4-4L5 15z',
  close: 'M6 6l12 12M6 18L18 6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
}
async function request(input) {
  const response = await fetch('api/terminal-copilot/servers', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  })
  if (!response.ok) throw Error('无法连接服务器列表，请重启 DSH')
  const result = await response.json()
  if (result.error) throw Error(result.error)
  return result
}

export function install(ctx, React, createPortal, { Menu, panel, emptyDraft }) {
  const { useEffect, useRef, useState } = React
  const side = ctx.sidebarRight
  const selectedSession = () => ctx.uiSession.adapter.current.getSnapshot().key
  let lastSelection = selectedSession()
  const kind = 'terminal-servers', id = 'terminal-copilot/' + kind
  const lifetime = new AbortController()
  let pending, timer, opening = false
  const toast = document.createElement('div')
  toast.className = 'dts-notice'
  toast.setAttribute('role', 'status')
  function notify(message) {
    if (lifetime.signal.aborted) return
    toast.textContent = message
    document.body.append(toast)
    clearTimeout(timer)
    timer = setTimeout(() => toast.remove(), 3400)
  }
  async function ensureSession() {
    const original = selectedSession()
    const { items, archivedSessionIds } = ctx.workspaces.list.getSnapshot()
    let session = original
    if (!original || archivedSessionIds.includes(original)) {
      // Manual archive clears DSH's selection without going through tabArchive.
      // Only recover its workspace. openWorkspace could reuse someone else's draft.
      const workspace = items.find(w => w.sessionIds.includes(original || lastSelection))
        || items.find(w => w.workspaceId === archive.lastWorkspace())
        || items.find(w => w.title === 'default-workspace')
        || items[0]
      if (!workspace) throw Error('请先打开工作区')
      const { byId } = ctx.sessions.list.getSnapshot()
      session = await ctx.sessions.create({ workspaceId: workspace.workspaceId })
      if (lifetime.signal.aborted || selectedSession() !== original) return
      if (!session || session === original || byId[session]) throw Error('未能创建独立会话')
      setPreviewSession(session)
    }
    if (side.mounted.getSnapshot() !== session || selectedSession() !== session)
      await revealSession(session, lifetime.signal)
    return session
  }
  let wideHome = true, syncLayout = () => {}
  // Keep new terminals split by default, independent of the home page and other tabs.
  const wideTerminals = new Set()
  const tabKey = (session, tab) => session + '/' + tab
  function visibleTerminalKeys(session, tab) {
    const group = tiles.find(session, tab.contentId)
    if (group) return side.tabsIn(session).filter(t => leaves(group.tree).includes(t.contentId)).map(t => tabKey(session, t.id))
    const keys = new Set([tabKey(session, tab.id)])
    const panel = document.querySelector('[data-sidebar-right-split][data-sidebar-right-session="' + CSS.escape(session) + '"]')
    if (panel) {
      const panes = [...panel.querySelectorAll('[data-dockkit-pane][data-dockkit-content]')]
      for (const t of side.tabsIn(session))
        if (t.kind === 'terminal' && panes.some(p => p.dataset.dockkitContent === t.id)) keys.add(tabKey(session, t.id))
    }
    return [...keys]
  }
  function setWide(wide) {
    const tab = side.active()
    if (tab?.kind === kind) wideHome = wide
    else if (tab?.kind === 'terminal') {
      const session = side.mounted.getSnapshot()
      // The chat column belongs to both visible panes. Focusing the other
      // terminal should not resize the entire work area.
      for (const key of visibleTerminalKeys(session, tab)) {
        if (wide) wideTerminals.add(key)
        else wideTerminals.delete(key)
      }
    } else return
    if (!wide && side.isFullscreen()) side.exitFullscreen()
    syncLayout()
  }
  async function openHome() {
    if (opening) return
    opening = true
    try {
      panel.reset()
      const session = await ensureSession()
      if (!session || lifetime.signal.aborted || selectedSession() !== session || side.mounted.getSnapshot() !== session) return
      wideHome = true
      const existing = side.tabsIn(session).find(tab => tab.kind === kind)
      if (existing) side.focus(existing.id, { reveal: true })
      else side.openTab(kind)
      syncLayout()
    } catch (error) { notify(error.message) }
    finally { opening = false }
  }
  const connections = new Map()
  const terminals = new Map()
  // Store the number with the connection. Moving panes or closing another
  // connection must not change the meaning of a quote already in the draft.
  function rememberTerminal(id, tabId, contentId, name, number) {
    const peers = [...terminals.values()].filter(t => t.name === name)
    if (!Number.isSafeInteger(number) || number < 1 || peers.some(t => t.number === number))
      number = peers.reduce((next, t) => Math.max(next, t.number + 1), 1)
    const label = number > 1 ? name + ' · ' + number : name
    terminals.set(tabKey(id, tabId), { id, tabId, contentId, name, number, label })
  }
  const tiles = createTiles(ctx, (sid, id) => terminals.get(tabKey(sid, id))?.label,
    closeTerminal, () => syncLayout())
  // DSH measures workspace rows during the React commit, before the next
  // animation frame. Hide provisional rows before they can displace siblings.
  const draftStyle = document.createElement('style')
  document.head.append(draftStyle)
  // Home can reuse DSH's selected blank, including after a window reload.
  // Suppress only its placeholder while the plugin is in use.
  // Display state must never give the plugin archive rights over that chat.
  let previewSession
  function setPreviewSession(id) {
    if (id === previewSession) return
    previewSession = id
    syncDraftRows()
  }
  function syncDraftRows() {
    const { byId } = ctx.sessions.list.getSnapshot()
    const selectors = []
    const ids = new Set(connections.keys())
    // A reused blank remains a terminal draft even while another workspace
    // is active. Track visibility separately from archive ownership.
    for (const terminal of terminals.values()) ids.add(terminal.id)
    if (previewSession) {
      ids.add(previewSession)
      // The workspace picker can move the draft without moving the right panel.
      // Hide its placeholder too, without tracking it as an owned session.
      const chat = panel.chat(previewSession)
      if (chat) ids.add(chat)
    }
    for (const id of ids) {
      if (byId[id]?.blank) selectors.push('[data-row-key="session:' + CSS.escape(id) + '"]')
    }
    const css = selectors.length ? selectors.join(',') + ' { display: none !important; }' : ''
    if (draftStyle.textContent !== css) draftStyle.textContent = css
  }
  const archive = tabArchive(ctx, 'terminal-copilot.managed-tabs', notify, id => {
    connections.delete(id)
    syncDraftRows()
  })
  const stopDraftRows = ctx.sessions.list.subscribe(syncDraftRows)
  const stopSelection = ctx.uiSession.adapter.current.subscribe(() => {
    lastSelection = selectedSession() || lastSelection
    syncDraftRows()
  })
  // A renderer reload loses the JS map. Match only plugin-launched terminals
  // still present in DSH's inventory, without mounting a view or replaying SSH.
  const labelsKey = 'terminal-copilot.open-labels'
  function saveLabels() {
    try {
      const labels = Array.from(terminals.values(), t => [t.contentId, t.name, connections.has(t.id), t.number])
      if (labels.length) sessionStorage.setItem(labelsKey, JSON.stringify(labels))
      else sessionStorage.removeItem(labelsKey)
    } catch { /* The live list also works without storage. */ }
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(labelsKey) || '[]')
    const labels = new Map(saved.map(([key, name, owned, number]) => [key, { name, owned, number }]))
    for (const { sessionId: id, tabId, contentId, kind } of side.openTabs.getSnapshot()) {
      const { name, owned, number } = labels.get(contentId) || {}
      if (kind !== 'terminal' || typeof name !== 'string' || !name) continue
      rememberTerminal(id, tabId, contentId, name, number)
      if (owned === true) connections.set(id, { name, tabId, contentId })
    }
    syncDraftRows()
  } catch { /* Storage unavailable or invalid. */ }
  async function revealSession(session, signal) {
    // The current main panel may be Settings even when its session is mounted.
    ctx.uiWorkspace.openSession(session)
    // The selection changes synchronously, but the terminal surface is committed by React later.
    const selector = '[data-sidebar-right-session="' + CSS.escape(session) + '"]:not([hidden])'
    for (let n = 0; n < 120; n++) {
      if (signal.aborted || selectedSession() !== session)
        throw Error('已取消连接，未发送 SSH 命令')
      if (side.mounted.getSnapshot() === session && document.querySelector(selector)) return
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    throw Error('目标会话尚未就绪，未发送 SSH 命令')
  }
  async function resume(id, tabId, contentId) {
    // After a reload DSH knows the saved tabs before mounting their session.
    if (tabId && !side.openTabs.getSnapshot().some(t => t.sessionId === id && t.tabId === tabId &&
        t.kind === 'terminal' && t.contentId === contentId)) throw Error('终端已关闭')
    if (tabId && side.mounted.getSnapshot() !== id) side.selectIn?.(id, tabId)
    await revealSession(id, lifetime.signal)
    if (!tabId || side.mounted.getSnapshot() !== id || selectedSession() !== id) return
    if (!side.tabsIn(id).some(t => t.id === tabId && t.kind === 'terminal' && t.contentId === contentId))
      throw Error('终端已关闭')
    tiles.select(id, contentId)
    side.focus(tabId, { reveal: true })
  }
  function closeTerminal(id, tabId) {
    if (!side.tabsIn(id).some(tab => tab.id === tabId && tab.kind === 'terminal')) return
    try {
      if (typeof side.closeIn === 'function') side.closeIn(id, tabId)
      else if (side.mounted.getSnapshot() === id) side.close(tabId)
      else notify('当前版本需要先切回该终端再关闭')
    } catch (error) { notify(error.message) }
  }
  async function connect(server, splitFrom) {
    if (pending) return notify('正在启动终端，请稍候')
    pending = new AbortController()
    const cancel = () => pending?.abort()
    for (const name of ['keydown', 'paste', 'pointerdown'])
      document.addEventListener(name, cancel, { capture: true, signal: pending.signal })
    try {
      const { signal } = pending
      const target = splitFrom ? { session: splitFrom.sessionId }
        : await connectionSession(ctx, signal, emptyDraft)
      if (signal.aborted) throw Error('已取消连接')
      const name = server?.name || '本地终端'
      if (target.created) {
        connections.set(target.session, { name, previous: target.previous })
        syncDraftRows()
      }
      const dedicated = server && !splitFrom && (target.created || archive.vacant(target.session))
      if (!splitFrom) await revealSession(target.session, signal)
      else if (!side.isFullscreen()) {
        const panel = document.querySelector('[data-sidebar-right-panel][data-sidebar-right-session="' + CSS.escape(target.session) + '"]')
        if (panel?.clientWidth < 720 && !wideTerminals.has(tabKey(target.session, splitFrom.tabId))) {
          setWide(true)
          await new Promise(resolve => setTimeout(resolve, 180))
        }
      }
      const tabId = await launchTerminal(ctx, server, signal, target.session, splitFrom)
      const tab = side.tabsIn(target.session).find(t => t.kind === 'terminal' && t.id === tabId)
      if (!tab) return
      rememberTerminal(target.session, tabId, tab.contentId, name)
      syncDraftRows()
      if (dedicated) archive.track(target.session)
      saveLabels()
      if (target.created) {
        Object.assign(connections.get(target.session), { tabId, contentId: tab.contentId, command: server && sshCommand(server) })
      }
      syncLayout()
    }
    catch (error) { notify(error.message) }
    finally { pending.abort(); pending = undefined }
  }
  function Icon({ name, size = 17 }) {
    return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75"
      strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true">
      <path d={paths[name]}/>
    </svg>
  }
  function SymbolButton({ label, icon, ...props }) {
    return <button type="button" title={label} aria-label={label} className="dts-icon"
      {...props}><Icon name={icon}/></button>
  }

  let openMenu
  function connectionMenu(event, server) {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    const point = event.clientX || event.clientY
      ? { x: event.clientX, y: event.clientY } : { x: rect.left + 12, y: rect.bottom }
    openMenu?.({ server, point, trigger: event.currentTarget })
  }
  function ConnectionMenu() {
    const [menu, setMenu] = useState(null)
    useEffect(() => {
      openMenu = setMenu
      const stop = side.mounted.subscribe(() => setMenu(null))
      return () => { openMenu = undefined; stop() }
    }, [])
    if (!menu) return null
    const { server, point, trigger } = menu
    const session = side.mounted.getSnapshot()
    const previous = connections.get(session)?.previous
    const list = ctx.sessions.list.getSnapshot().byId
    const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
    const targets = new Map()
    // DSH omits background conversations without a first message from its tree.
    // Provide a way back without submitting a chat message or repeating SSH.
    if (previous && list[previous] && !archived.includes(previous))
      targets.set(previous, { label: '返回上个会话' })
    for (const [id, info] of connections) {
      if (id !== session && !targets.has(id) && list[id]?.blank && !archived.includes(id) &&
          info.command === sshCommand(server) && side.tabsIn(id).some(tab => tab.contentId === info.contentId))
        targets.set(id, { label: '切回 ' + info.name, tabId: info.tabId, contentId: info.contentId })
    }
    if (!targets.size) return null
    const items = Array.from(targets, ([id, { label }]) => ({ id, label, icon: <Icon name="arrow"/> }))
    function select(id) {
      setMenu(null)
      const target = targets.get(id)
      if (target) resume(id, target.tabId, target.contentId).catch(err => notify(err.message))
    }
    return createPortal(<Menu open portal contextual autoFocus anchor={null} anchorPoint={point} items={items}
      returnFocus={() => trigger} onSelect={select} onClose={() => setMenu(null)}/>, document.body)
  }

  function SplitServer({ book, group }) {
    const [edge, chooseEdge] = useState('right')
    const count = group ? leaves(group.tree).length : 1
    const [source, setSource] = useState(null)
    const [query, search] = useState('')
    const servers = book?.items || []
    const matches = servers.filter(server => [server.name, address(server), server.group]
      .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))
    const items = matches.map(server => ({
      id: server.id, icon: <Icon name="terminal" size={16}/>,
      label: <span className="dts-split-host" title={address(server)}>
        <span>{server.name}</span>
        {server.name !== address(server) && <small>{address(server)}</small>}
      </span>,
    }))
    const controls = <span className="dts dts-edges">
      {Object.entries({left:'← 左',right:'右 →',top:'↑ 上',bottom:'下 ↓'}).map(([dir,title]) =>
        <button type="button" key={dir} data-dts-edge={dir} aria-pressed={edge === dir}
          onClick={e => { e.stopPropagation(); chooseEdge(dir) }}>{title}</button>)}
    </span>
    items.unshift({type:'label', id:'edges', text: controls})
    if (query && !matches.length) items.push({ id: 'empty', label: '没有匹配的服务器', disabled: true })
    if (!query) items.push({type:'separator', id:'local-sep'}, {id:'local', label:'本地终端', icon:<Icon name="terminal"/>})
    if (!servers.length) items.push({ id: 'home', label: '去首页添加服务器', icon: <Icon name="add"/> })
    if (count === 4) return <button type="button" className="dts dts-split dts-split-anchor" onClick={() => tiles.balance(group)}
      title="均分为四宫格" aria-label="均分为四宫格"><Icon name="tiles"/><span>四宫格</span></button>
    function toggle() {
      if (source) return setSource(null)
      const sessionId = side.mounted.getSnapshot(), tab = side.active()
      if (!sessionId || !panel.chat(sessionId) || tab?.kind !== 'terminal')
        return notify('请先选中要分栏的终端')
      search('')
      chooseEdge(count === 2 && group.tree.axis === 'x' ? 'bottom' : 'right')
      setSource({ sessionId, tabId: tab.id, contentId: tab.contentId, add: tiles.add, chat: panel.chat(sessionId), currentChat: panel.chat })
    }
    function select(id) {
      setSource(null)
      if (id === 'home') return void openHome()
      const server = servers.find(item => item.id === id)
      if (source && (server || id === 'local')) void connect(server, { ...source, edge })
    }
    return <Menu portal autoFocus align="end" open={!!source} onClose={() => setSource(null)}
      className="dts-split-anchor" maxVisibleRows={9} items={items} onSelect={select}
      search={servers.length > 6 ? { label: '搜索服务器', value: query, onChange: search,
        emptyMessage: '没有匹配的服务器' } : undefined}
      anchor={<button type="button" className="dts dts-split" title="分栏连接服务器"
        aria-label="分栏连接服务器" aria-haspopup="menu" aria-expanded={!!source} onClick={toggle}>
        <Icon name="split" size={18}/><span>分栏连接</span>
      </button>}/>
  }

  function Rail({ wide }) {
    const [nav, setNav] = useState(null)
    const [strip, setStrip] = useState(null)
    const [serverPage, setServerPage] = useState(false)
    const [splitSource, setSplitSource] = useState(null)
    const [opened, setOpened] = useState([])
    const [activeKey, setActiveKey] = useState(null)
    const [expanded, expand] = useState(true)
    const [maximized, maximize] = useState(true)
    const [book, setBook] = useState(current)
    useEffect(() => {
      subscribers.add(setBook)
      setBook(current)
      const entry = document.createElement('div')
      entry.className = 'dts dts-nav'
      setNav(entry)
      let previousCol, lastHome = false, frame, nativeChatTab
      const release = () => {
        previousCol?.removeAttribute('data-dts-wide')
        previousCol?.previousElementSibling?.removeAttribute('data-dts-center')
      }
      // Share the work browser's layout pattern, but own distinct attributes.
      // Restore the conversation as soon as another tab becomes active.
      const sync = () => {
        frame = undefined
        const nav = wide && document.querySelector('[data-sidebar-scrollport] > nav')
        if (nav && entry.parentNode !== nav) nav.prepend(entry)
        if (!nav && entry.isConnected) entry.remove()
        const sid = side.mounted.getSnapshot()
        const { byId } = ctx.sessions.list.getSnapshot()
        const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
        const visible = [...terminals.values()].filter(t => byId[t.id] && !archived.includes(t.id))
        tiles.sync()
        setOpened(prev => prev.length === visible.length && prev.every((t,i) => t === visible[i]) ? prev : visible)
        const tab = side.isExpanded() && side.active()
        setActiveKey(tab ? tabKey(sid, tab.id) : null)
        const active = tab?.kind === kind
        const terminal = tab?.kind === 'terminal'
        const managed = active || terminal
        if (active && !lastHome) wideHome = true
        lastHome = active
        entry.classList.toggle('dts-active', active)
        const col = document.querySelector('[data-rightbar-col]')
        if (previousCol !== col) release()
        previousCol = col
        const full = managed && side.isFullscreen()
        // A newly split pane inherits the chat layout of the visible terminal.
        const keys = terminal ? visibleTerminalKeys(sid, tab) : []
        const widePair = keys.some(key => wideTerminals.has(key))
        if (widePair) for (const key of keys) wideTerminals.add(key)
        const useWidth = !full && (active ? wideHome : widePair)
        if (!managed || useWidth || full) nativeChatTab = undefined
        const viewing = active || (terminal && terminals.has(tabKey(sid, tab.id)))
        setServerPage(viewing)
        setPreviewSession(viewing && nativeChatTab !== tab.contentId ? sid : undefined)
        col?.toggleAttribute('data-dts-wide', useWidth)
        col?.previousElementSibling?.toggleAttribute('data-dts-center', useWidth)
        const target = managed && [...document.querySelectorAll('[data-dockkit-strip-chrome]')]
          .find(n => n.closest('[data-sidebar-right-session]')?.dataset.sidebarRightSession === sid &&
            n.querySelector('[data-sidebar-right-mode]') && !n.closest('[hidden]') && n.getBoundingClientRect().width)
        setStrip(target || null)
        setSplitSource(terminal && target && !target.closest('[data-sidebar-right-split]') ? tab.contentId : null)
        maximize(useWidth || full)
      }
      const schedule = () => { frame ??= requestAnimationFrame(sync) }
      syncLayout = schedule
      const observer = new MutationObserver(changes => {
        if (changes.some(c => c.type === 'attributes' ||
          !c.target.closest?.('.xterm, .dtq-preview, [contenteditable=true], .dts'))) schedule()
      })
      observer.observe(document.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-sidebar-scrollport', 'data-sidebar-right-open', 'data-sidebar-right-panel',
          'data-dockkit-content', 'data-dockkit-float-active', 'data-dockkit-pane-active', 'aria-selected', 'hidden'] })
      const stop = side.mounted.subscribe(schedule), inventory = side.openTabs.subscribe(() => {
        if (wideTerminals.size || terminals.size) {
          const open = new Map(side.openTabs.getSnapshot().filter(t => t.kind === 'terminal')
            .map(t => [tabKey(t.sessionId, t.tabId), t.contentId]))
          const before = terminals.size
          for (const [key, tab] of terminals) if (open.get(key) !== tab.contentId) terminals.delete(key)
          if (terminals.size !== before) {
            saveLabels()
            syncDraftRows()
          }
          for (const key of wideTerminals) if (!open.has(key)) wideTerminals.delete(key)
        }
        schedule()
      })
      const stopTitles = ctx.sessions.list.subscribe(schedule)
      const stopWorkspaces = ctx.workspaces.list.subscribe(schedule)
      window.addEventListener('resize', schedule)
      const newChat = e => {
        if (!side.isExpanded() || ![kind, 'terminal'].includes(side.active()?.kind)) return
        if (e.type === 'keydown' ? e.metaKey && e.code === 'KeyN' && !e.shiftKey && !e.altKey :
          e.target.closest?.('[data-slot="sidebar.session.action"],[data-slot-children="sidebar.session.action"],button[aria-keyshortcuts="Meta+N"]')) {
          nativeChatTab = side.active().contentId
          setWide(false)
        }
      }
      document.addEventListener('click', newChat, true)
      document.addEventListener('keydown', newChat, true)
      sync()
      return () => {
        syncLayout = () => {}
        window.removeEventListener('resize', schedule)
        document.removeEventListener('click', newChat, true)
        document.removeEventListener('keydown', newChat, true)
        subscribers.delete(setBook)
        observer.disconnect()
        stop()
        inventory()
        stopTitles()
        stopWorkspaces()
        cancelAnimationFrame(frame)
        entry.remove()
        release()
      }
    }, [wide])
    function toggleChat() {
      const owner = side.mounted.getSnapshot()
      const tab = side.active()
      if (!owner || !panel.chat(owner) || !tab || tabKey(owner, tab.id) !== activeKey) return
      if (maximized && owner === selectedSession()) ctx.uiWorkspace.openSession(owner)
      setWide(!maximized)
    }
    const openRows = opened.map(({ id, tabId, contentId, label }) => {
      const selected = activeKey === tabKey(id, tabId)
      return <div key={tabKey(id, tabId)} className="dts-open-row">
        <button type="button" className="dts-opened" title={'切回 ' + label} aria-label={'切回 ' + label}
          aria-current={selected ? 'true' : undefined}
          onClick={() => resume(id, tabId, contentId).catch(err => notify(err.message))}>
          <Icon name="terminal"/><span>{label}</span>
        </button>
        <SymbolButton icon="close" label={'关闭终端 ' + label} className="dts-close-tab"
          onClick={() => closeTerminal(id, tabId)}/>
      </div>
    })
    return <>
      <ConnectionMenu/>
      {wide && nav && createPortal(<>
        <div className="dts-branch">
          <SymbolButton icon={expanded ? 'down' : 'right'} label={expanded ? '收起服务器列表' : '展开服务器列表'}
            aria-expanded={expanded} onClick={() => expand(!expanded)}/>
          <button type="button" className="dts-entry" onClick={openHome}><Icon name="server"/>服务器</button>
        </div>
        {expanded && opened.length > 0 && <div className="dts-open-list">
          <div className="dts-group-label">已打开</div>
          {openRows}
        </div>}
      </>, nav)}
      {!wide && <button type="button" className="dts-entry dts-rail" aria-label="服务器" title="服务器" onClick={openHome}>
        <Icon name="server"/>
      </button>}
      {strip && createPortal(<>
        {splitSource && <SplitServer key={splitSource} book={book} group={tiles.find(side.mounted.getSnapshot(), splitSource)}/>}
        <button className="dts dts-ai" data-dts-server={serverPage || undefined} type="button" onClick={toggleChat}
        title={maximized ? '显示当前会话' : '收起当前会话'} aria-expanded={!maximized}>
        <Icon name="chat"/>{maximized ? 'AI 会话' : '收起会话'}
        </button>
      </>, strip)}
    </>
  }

  const groupNames = items => [...new Set(items.map(item => item.group).filter(Boolean))]
  function Edit({ item, groups, close, save }) {
    const ref = useRef(null)
    const [draft, set] = useState({ ...item })
    const [command, type] = useState(item.id ? sshCommand(item) : item.command || '')
    const [manual, toggle] = useState(false)
    const [removing, remove] = useState(false)
    const [busy, lock] = useState(false)
    const [error, fail] = useState('')
    useEffect(() => {
      const dialog = ref.current
      dialog.showModal()
      dialog.querySelector('input')?.focus()
      return () => dialog.close()
    }, [])
    let parsed, warning
    if (!manual && command.trim()) {
      try { parsed = parseSSH(command) } catch (err) { warning = err.message }
    }
    const field = (key, title, placeholder, maxLength, props = {}) => <label>
      {title}<input name={key} value={draft[key] || ''} placeholder={placeholder} maxLength={maxLength}
        autoComplete="off" spellCheck={false} {...props}
        onChange={e => { fail(''); set({ ...draft, [key]: e.target.value }) }}/>
    </label>
    function switchMode() {
      fail('')
      if (manual) {
        try { type(draft.host ? sshCommand(draft) : '') } catch (err) { fail(err.message); return }
      } else set({ ...draft, ...(parsed || { host: '', user: '', port: '' }) })
      toggle(!manual)
    }
    async function submit(e) {
      e.preventDefault()
      if (busy) return
      lock(true)
      try {
        if (removing) await save({ op: 'remove', id: item.id })
        else {
          const data = serverFields(manual ? draft : { ...draft, ...parseSSH(command) })
          await save({ op: item.id ? 'edit' : 'add', id: item.id, data })
          if (e.nativeEvent.submitter?.value === 'connect') void connect(data)
        }
        close()
      } catch (err) { fail(err.message); lock(false) }
    }
    return <dialog className="dts dts-dialog" ref={ref} aria-label="服务器设置"
      onCancel={e => { e.preventDefault(); if (!busy) close() }}>
      <form onSubmit={submit}>
        <header><h2>{removing ? '移除服务器' : item.id ? '编辑服务器' : '添加服务器'}</h2>
          <SymbolButton label="关闭" icon="close" disabled={busy} onClick={close}/></header>
        {removing ? <p>从列表移除「{item.name}」？已打开的终端会继续运行。</p> : <>
          <div className="dts-mode">
            <label htmlFor="dts-command">{manual ? '连接信息' : 'SSH 命令或地址'}</label>
            <button type="button" onClick={switchMode}>{manual ? '粘贴 SSH 命令' : '分项填写'}</button>
          </div>
          {manual ? <>
            {field('host', '主机地址', 'IP、域名或 SSH 配置别名', 253, { required: true })}
            <div className="dts-pair">{field('user', '用户名', '沿用 SSH 配置', 64)}
              {field('port', '端口', '默认 22', 5, { inputMode: 'numeric' })}</div>
          </> : <div className="dts-command">
            <input id="dts-command" name="command" value={command} autoComplete="off" spellCheck={false} required
              placeholder="ssh ops@192.0.2.18" onChange={e => { fail(''); type(e.target.value) }}/>
            {parsed ? <p>主机 {parsed.host}　用户 {parsed.user || '默认'}　端口 {parsed.port || '默认'}</p> :
              <p>{warning || '例如 ssh -p 2222 ops@server，或直接填 SSH 别名'}</p>}
          </div>}
          <div className="dts-pair">
            {field('name', '名称（可选）', parsed?.host || draft.host || '默认使用主机名', 64)}
            {field('group', '分组（可选）', '例如 测试环境', 24, { list: 'dts-groups' })}
          </div>
          <datalist id="dts-groups">{groups.map(g => <option key={g} value={g}/>)}</datalist>
        </>}
        {error && <div role="alert">{error}</div>}
        <footer>
          {item.id && !removing && <button type="button" className="dts-danger" disabled={busy}
            onClick={() => { fail(''); remove(true) }}>移除</button>}
          <button type="button" disabled={busy} onClick={close}>取消</button>
          <button className={removing ? 'dts-remove' : 'dts-outline'} disabled={busy} type="submit">
            {removing ? '确认移除' : '保存'}</button>
          {!removing && <button className="dts-primary" type="submit" value="connect" disabled={busy}>保存并连接</button>}
        </footer>
      </form>
    </dialog>
  }

  let current
  const subscribers = new Set()
  async function update(change) {
    const book = await request({ ...change, revision: current?.revision })
    if (!current || book.revision >= current.revision) {
      current = book
      subscribers.forEach(set => set(book))
    }
  }
  function BackgroundPicker({ selected, preview }) {
    const trigger = useRef(null)
    const panel = useRef(null)
    const [open, show] = useState(false)
    const [saving, setSaving] = useState(false)
    function close(focus = false) {
      show(false)
      preview(null)
      if (focus) trigger.current?.focus({ preventScroll: true })
    }
    useEffect(() => {
      if (!open) return
      const controller = new AbortController()
      function outside(event) {
        if (!panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) close()
      }
      for (const event of ['pointerdown', 'focusin'])
        document.addEventListener(event, outside, { capture: true, signal: controller.signal })
      panel.current.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true })
      return () => controller.abort()
    }, [open])
    function navigate(e) {
      if (e.key === 'Escape') close(true)
      else {
        const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[e.key]
        const options = [...panel.current.querySelectorAll('[data-choice]')]
        const index = options.indexOf(e.target)
        if (!delta || index < 0) return
        options[Math.max(0, Math.min(index + delta, options.length - 1))].focus()
      }
      e.preventDefault()
      e.stopPropagation()
    }
    async function commit(key) {
      close(true)
      if (key === selected || saving) return
      setSaving(true)
      preview(key)
      try { await update({ op: 'background', data: key }) }
      catch (error) { notify(error.message) }
      finally { preview(null); setSaving(false) }
    }
    return <>
      <button type="button" className="dts-switch" ref={trigger}
        aria-haspopup="dialog" aria-expanded={open} aria-disabled={!selected || saving}
        onClick={() => { if (selected && !saving) open ? close() : show(true) }}>
        <Icon name="picture"/>换背景
      </button>
      {open && <div className="dts-picker" ref={panel} role="dialog" aria-label="选择背景" onKeyDown={navigate}>
        <div className="dts-line"><h2>选择背景</h2>
          <SymbolButton label="关闭" icon="close" onClick={() => close(true)}/>
        </div>
        <div className="dts-choices">
          {Object.entries(backgrounds).map(([key, name]) =>
            <button type="button" data-choice={key} key={key} aria-pressed={selected === key}
              onPointerEnter={e => { if (e.pointerType === 'mouse') preview(key) }}
              onPointerLeave={() => preview(null)} onFocus={() => preview(key)} onBlur={() => preview(null)}
              onClick={() => commit(key)}>
              <span className="dts-thumb" aria-hidden="true"/>{name}
            </button>)}
        </div>
      </div>}
    </>
  }

  function Home() {
    const [preview, setPreview] = useState(null)
    const [book, setBook] = useState(current)
    const [error, fail] = useState('')
    const [filter, choose] = useState('')
    const [query, search] = useState('')
    const [editing, edit] = useState(null)
    function refresh() {
      fail('')
      update({ op: 'list' }).catch(err => fail(err.message))
    }
    useEffect(() => {
      subscribers.add(setBook)
      refresh()
      return () => subscribers.delete(setBook)
    }, [])
    const items = book?.items || []
    const groups = groupNames(items)
    const matches = items.filter(item => (!filter || item.group === filter) &&
      [item.name, address(item), item.group].some(text => text.toLowerCase().includes(query.trim().toLowerCase())))
    const reset = () => { choose(''); search('') }
    const filterButton = (key, name) => <button key={key} aria-pressed={filter === key} onClick={() => choose(key)}>{name}</button>
    return <div className="dts dts-home">
      <main className="dts-front" data-background={preview || book?.background || 'air'}>
        <div className="dts-home-scroll">
          <div className="dts-sky" aria-hidden="true"/>
          <div className="dts-hero">
            <header className="dts-line dts-mast">
              <h1>服务器首页</h1>
            </header>
            <form className="dts-search" onSubmit={e => {
              e.preventDefault()
              if (query.trim()) edit({ command: query.trim() })
            }}>
              <Icon name="terminal"/>
              <input type="search" value={query} onChange={e => search(e.target.value)}
                aria-label="搜索服务器" placeholder="搜索服务器，或粘贴 ssh 用户名@主机 添加连接" autoComplete="off" spellCheck={false}/>
              <button className="dts-primary dts-go" aria-label="从输入添加服务器" title="添加服务器" type="submit"
                disabled={!book} onClick={e => { if (!query.trim()) { e.preventDefault(); edit({}) } }}><Icon name="arrow"/></button>
            </form>
          </div>
          <header className="dts-actions">
            <h2>我的服务器</h2>
            <button onClick={() => connect()}><Icon name="terminal"/>本地终端</button>
            <button className="dts-primary" disabled={!book} onClick={() => edit({ command: query.trim() })}><Icon name="add"/>添加服务器</button>
          </header>
          <div className="dts-filters">
            {filterButton('', '全部 ' + items.length)}
            {groups.map(g => filterButton(g, g))}
            <SymbolButton label="刷新服务器列表" icon="refresh" onClick={refresh}/>
          </div>
          {error && <div role="alert">{error}</div>}
          {!book && !error && <p>正在读取服务器列表…</p>}
          {book && !matches.length && <section className="dts-empty">
            <div className="dts-art"><Icon name={items.length ? 'search' : 'server'}/></div>
            <h2>{query.trim() ? '添加新的 SSH 连接' : items.length ? '没有匹配的服务器' : '添加第一台服务器'}</h2>
            <p>{query.trim() ? '按回车确认连接信息，或修改搜索条件' : items.length ? '试试其他名称、地址或分组' : '粘贴一条 SSH 命令，即可保存连接。'}</p>
            {items.length && !query.trim() ? <button onClick={reset}>显示全部</button> :
              <button className="dts-outline" onClick={() => edit({ command: query.trim() })}><Icon name="add"/>添加连接</button>}
          </section>}
          <div className="dts-grid">
            {matches.map(item => <article key={item.id} onContextMenu={e => connectionMenu(e, item)}>
              <header>
                <div className="dts-host-icon"><Icon name="server"/></div>
                <h2 title={item.name}>{item.name}</h2>
                <SymbolButton label={'编辑 ' + item.name} icon="edit" onClick={() => edit(item)}/>
              </header>
              <code title={address(item)}>{address(item)}</code>
              <footer><span>{item.group || 'SSH'}</span>
                <button className="dts-connect" aria-label={'连接 ' + item.name} title={sshCommand(item)}
                  onClick={() => connect(item)}>连接<Icon name="arrow"/></button></footer>
            </article>)}
          </div>
        </div>
        <BackgroundPicker selected={book?.background} preview={setPreview}/>
        {editing && <Edit item={editing} groups={groups} close={() => edit(null)}
          save={async change => { await update(change); reset(); fail('') }}/>}
      </main>
    </div>
  }
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id, kind, title: () => '服务器',
  }), id)
  const slot = (name, options, component) => ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component))
  update({ op: 'list' }).catch(err => notify(err.message))
  slot('sidebar.right.pane.tab', { key: id }, Home)
  slot('sidebar.footer.action', { id: id + '/rail' }, Rail)
  ctx.effect(() => () => {
    lifetime.abort()
    tiles.dispose()
    archive.dispose()
    stopDraftRows()
    stopSelection()
    draftStyle.remove()
    pending?.abort()
    clearTimeout(timer)
    toast.remove()
    subscribers.clear()
  }, 'terminal server home cleanup')
  return {
    quoteSummary: (session, tabId, text) => terminalQuoteSummary(ctx, session, tabId, text, current?.items, terminals.get(tabKey(session, tabId))),
    revealChat: () => setWide(false),
  }
}
