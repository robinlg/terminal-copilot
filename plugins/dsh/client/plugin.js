const dock = 'conversation.input.dock'

// Let the same xterm handler as Cmd+C resolve scrollback, wraps and wide cells.
// This local event carries its own data store and never touches the OS clipboard.
function readSelection(term) {
  const data = new DataTransfer()
  const event = new ClipboardEvent('copy', { clipboardData: data, cancelable: true })
  term.dispatchEvent(event)
  return event.defaultPrevented ? data.getData('text/plain').replace(/\r\n?/g, '\n') : ''
}

// Import once before restoring tabs. Keep existing profiles intact and avoid
// resurrecting a closed layout after the new key has been cleared.
function migratePreferences(storage, keys) {
  try {
    const area = window[storage]
    const marker = 'terminal-copilot.migrated.v1'
    if (area.getItem(marker)) return
    for (const key of keys) {
      const next = 'terminal-copilot.' + key
      if (area.getItem(next) !== null) continue
      const value = area.getItem('dsh-terminal.' + key) ?? area.getItem('dsh-terminal-quote.' + key)
      if (value !== null) area.setItem(next, value)
    }
    area.setItem(marker, '1')
  } catch { /* Storage may be disabled or full. */ }
}

function apply(ctx) {
  migratePreferences('localStorage', ['palette.v1', 'tiles.v1'])
  migratePreferences('sessionStorage', ['managed-tabs', 'open-labels'])
  const actions = new Map()
  const panel = installWorkspacePanel(ctx, (_, tab) => tab.kind === 'terminal')
  const { quoteSummary, revealChat } = serverHub.install(ctx, React, createPortal, {
    Menu, panel,
    emptyDraft: session => actions.get(session)?.empty === true,
  })
  const side = ctx.sidebarRight
  ctx.slots.inject(dock, () => ctx.slots.register(
    { name: dock, id: 'terminal-copilot/actions' },
    function Dock({ sessionId, inputActions, useInput }) {
      const empty = useInput(input => !input.draft && !input.attachmentIds.length && input.phase === 'plain')
      React.useLayoutEffect(() => {
        const entry = { inputActions, empty }
        actions.set(sessionId, entry)
        return () => {
          if (actions.get(sessionId) === entry) actions.delete(sessionId)
        }
      }, [sessionId, inputActions, empty])
      return null
    },
  ))

  const style = element('style', '', styles)
  document.head.append(style)
  const bar = element('div', 'dtq-bar')
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', '终端选区操作')
  const quote = control('添加到会话')
  quote.dataset.terminalQuote = ''
  const preview = control('智能预览')
  preview.dataset.terminalJson = ''
  bar.append(quote, element('i', ''), preview)
  let closePreview
  const listeners = new AbortController()
  const capture = { capture: true, signal: listeners.signal }
  const removeCards = installTerminalCards(showPreview, capture)
  let drag, frame, current, timer
  function dismiss() {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    bar.remove()
    current = drag = undefined
  }
  const closeFind = serverHub.installTerminalFind(listeners.signal, dismiss)
  function valid({ term, session }) {
    return term.isConnected && term.checkVisibility({ visibilityProperty: true }) &&
      term.closest('[data-sidebar-right-session]')?.dataset.sidebarRightSession === session &&
      session === side.mounted.getSnapshot() &&
      term.querySelector('.xterm-selection > div')
  }
  document.addEventListener('mousedown', e => {
    if (bar.contains(e.target)) return
    dismiss()
    if (e.button !== 0) return
    const term = e.target.closest?.('.xterm')
    if (!term?.querySelector('[data-terminal-input]')) return
    const session = term.closest('[data-sidebar-right-session]')?.dataset.sidebarRightSession
    if (session) drag = { term, session }
  }, capture)
  document.addEventListener('mouseup', e => {
    if (!drag || e.button !== 0) return
    const candidate = drag
    drag = undefined
    // xterm paints the selection on the next animation frame.
    frame = requestAnimationFrame(() => {
      if (!valid(candidate)) return
      current = candidate
      quote.textContent = '添加到会话'
      candidate.chat = panel.chat(candidate.session)
      quote.disabled = !actions.has(candidate.chat)
      document.body.append(bar)
      const rects = [...candidate.term.querySelectorAll('.xterm-selection > div')]
        .map(node => node.getBoundingClientRect())
      const top = Math.min(...rects.map(r => r.top))
      const bottom = Math.max(...rects.map(r => r.bottom))
      const above = top - bar.offsetHeight - 6
      const below = bottom + 6
      const maxY = innerHeight - bar.offsetHeight - 6
      const preferAbove = e.clientY < (top + bottom) / 2 || below > maxY
      const y = preferAbove && above >= 6 ? above : below
      const x = e.clientX - bar.offsetWidth / 2
      bar.style.left = Math.max(6, Math.min(x, innerWidth - bar.offsetWidth - 6)) + 'px'
      bar.style.top = Math.max(6, Math.min(y, maxY)) + 'px'
    })
  }, capture)
  bar.onmousedown = e => e.preventDefault()
  function selectedText() {
    if (current && valid(current)) {
      const text = readSelection(current.term)
      if (text.trim()) return text
    }
    dismiss()
  }
  function showPreview(text, cardLabel) {
    dismiss()
    closePreview?.()
    closePreview = openPreview(text, () => { closePreview = undefined }, cardLabel)
  }
  preview.onclick = () => {
    const text = selectedText()
    if (text) showPreview(text)
  }
  quote.onclick = () => {
    const text = selectedText()
    if (!text) return
    const { session, term, chat } = current
    const tabId = term.closest('[data-sidebar-right-tab]')?.dataset.sidebarRightTab
    if (!chat || panel.chat(session) !== chat ||
        !actions.get(chat)?.inputActions.insertQuote(text, quoteSummary(session, tabId, text))) {
      quote.textContent = '请切回普通输入模式'
      timer = setTimeout(dismiss, 1800)
      return
    }
    dismiss()
    revealChat()
  }
  document.addEventListener('keydown', e => {
    if (bar.contains(e.target) && ['Enter', ' '].includes(e.key)) return
    if (e.key !== 'Tab') dismiss()
  }, capture)
  document.addEventListener('wheel', () => { if (current) dismiss() }, capture)
  window.addEventListener('blur', dismiss, { signal: listeners.signal })
  window.addEventListener('resize', dismiss, { signal: listeners.signal })
  document.addEventListener('scroll', () => { if (current) dismiss() }, capture)
  const unsubscribe = side.mounted.subscribe(() => {
    closeFind()
    dismiss()
    closePreview?.()
  })
  ctx.effect(() => () => {
    dismiss()
    closePreview?.()
    removeCards()
    style.remove()
    listeners.abort()
    unsubscribe()
    actions.clear()
  }, 'terminal quote cleanup')
}
