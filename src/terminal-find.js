// DSH 0.4 keeps xterm in a ref on TerminalScreen, without a public find hook.
// Inspect only the component owning this screen. Verify both DOM identities
// before using the public xterm buffer, scrolling and event APIs.
function terminalFor(node) {
  const host = node.parentElement
  const key = Object.keys(host).find(k => k.startsWith('__reactFiber$'))
  const owner = key && host[key]?.return
  for (let hook = owner?.memoizedState; hook; hook = hook.next) {
    const term = hook.memoizedState?.current
    if (term?.element === node && term.textarea === node.querySelector('[data-terminal-input]') &&
        term.buffer?.active && typeof term.scrollToLine === 'function') return term
  }
}

// Search the unwrapped text, then map UTF-16 offsets to actual terminal cells.
// One wide character occupies two cells, one combined glyph can contain several code points.
export function findInBuffer(buffer, cols, query, exact) {
  if (!query) return []
  const pattern = new RegExp(query.replace(/[.*+?^$()|[\]\\]/g, '\\$&'), exact ? 'gu' : 'giu')
  const matches = []
  for (let row = 0; row < buffer.length;) {
    const start = row
    let text = ''
    do {
      const line = buffer.getLine(row++)
      const wrapped = buffer.getLine(row)?.isWrapped
      let part = line.translateToString(!wrapped)
      // A double-width character wrapping at the last column leaves a spacer.
      if (wrapped && part.endsWith(' ') && !line.getCell(cols - 1)?.getChars() &&
          buffer.getLine(row).getCell(0)?.getWidth() === 2) part = part.slice(0, -1)
      text += part
      if (!wrapped) break
    } while (row < buffer.length)

    let match = pattern.exec(text)
    if (!match) continue
    const simple = /^[\x20-\x7e]*$/.test(text)
    let cell = start * cols, offset = 0, width = 1, size = 0
    // Move monotonically across the logical line, even for repeated matches.
    function position(index, end) {
      if (simple) return start * cols + index + (end ? 1 : 0)
      while (cell < row * cols) {
        const glyph = buffer.getLine(Math.floor(cell / cols)).getCell(cell % cols)
        width = glyph?.getWidth() || 1
        size = glyph?.getChars().length || 1
        if (size === 1 && cell % cols === cols - 1 && !glyph?.getChars() &&
            buffer.getLine(Math.floor(cell / cols) + 1)?.getCell(0)?.getWidth() === 2) size = 0
        if (offset + size > index) return cell + (end ? width : 0)
        offset += size
        cell += width
      }
      return cell
    }
    do {
      matches.push({ from: position(match.index, false), to: position(pattern.lastIndex - 1, true) })
    } while ((match = pattern.exec(text)))
  }
  return matches
}

function findPanel() {
  const bar = document.createElement('div')
  bar.className = 'dtq-find'
  bar.setAttribute('role', 'search')
  bar.setAttribute('aria-label', '终端查找')
  const icon = path => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"/></svg>'
  bar.innerHTML = '<div class="dtq-find-box">' + icon('M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6') +
    '<input aria-label="搜索终端" placeholder="搜索终端" autocomplete="off" spellcheck="false">' +
    '<button type="button" aria-label="区分大小写" aria-pressed="false" title="区分大小写">Aa</button></div>' +
    '<output aria-live="polite"></output>' +
    '<button type="button" aria-label="上一个匹配" title="上一个 (Shift + Enter)">' + icon('M5 12l7-7 7 7M12 5v14') + '</button>' +
    '<button type="button" aria-label="下一个匹配" title="下一个 (Enter)">' + icon('M5 12l7 7 7-7M12 5v14') + '</button>' +
    '<button type="button" aria-label="关闭查找" title="关闭 (Esc)">' + icon('M5 5l14 14M19 5 5 19') + '</button>'
  return bar
}

function openFind(node, done) {
  const term = terminalFor(node)
  const host = node.parentElement
  const screen = node.querySelector('.xterm-screen')
  const bar = findPanel()
  const input = bar.querySelector('input')
  const status = bar.querySelector('output')
  const [sensitive, prev, next, close] = bar.querySelectorAll('button')
  const overlay = document.createElement('canvas')
  overlay.className = 'dtq-find-marks'
  overlay.setAttribute('aria-hidden', 'true')
  const subscriptions = []
  let hits = [], index = -1, frame, timer, disposed = false
  const initialRow = term?.buffer.active.viewportY ?? 0
  function draw() {
    frame = undefined
    if (disposed || !term) return
    const { cols, rows } = term
    const top = term.buffer.active.viewportY
    const first = top * cols, last = first + rows * cols
    const width = Math.round(screen.clientWidth * devicePixelRatio)
    const height = Math.round(screen.clientHeight * devicePixelRatio)
    if (overlay.width !== width) overlay.width = width
    if (overlay.height !== height) overlay.height = height
    const g = overlay.getContext('2d')
    g.clearRect(0, 0, width, height)
    const cw = width / cols, ch = height / rows
    let covered = false
    const boxLeft = bar.offsetLeft - node.offsetLeft
    for (const hit of hits) {
      if (hit.to <= first) continue
      if (hit.from >= last) break
      const active = hit === hits[index]
      g.fillStyle = active ? '#ff932e99' : '#ffdc424f'
      for (let at = Math.max(hit.from, first); at < Math.min(hit.to, last);) {
        const end = Math.min(hit.to, at + cols - at % cols)
        const x = (at % cols) * cw, y = (Math.floor(at / cols) - top) * ch
        g.fillRect(x, y, (end - at) * cw, ch)
        if (active) {
          if (x + (end - at) * cw > boxLeft * devicePixelRatio &&
              y < (bar.offsetHeight + 6) * devicePixelRatio) covered = true
          g.strokeStyle = '#e48618'
          g.lineWidth = devicePixelRatio
          g.strokeRect(x, y, (end - at) * cw, ch)
        }
        at = end
      }
    }
    // Keep the current match clear of the floating controls at the top.
    bar.classList.toggle('dtq-find-low', covered)
  }
  function repaint() {
    if (!disposed && !frame) frame = requestAnimationFrame(draw)
  }
  function show(jump) {
    prev.disabled = next.disabled = !hits.length
    status.textContent = !input.value ? '' : hits.length ? (index + 1) + ' / ' + hits.length : '无匹配'
    if (jump && hits[index]) {
      const target = Math.floor(hits[index].from / term.cols)
      const top = term.buffer.active.viewportY
      if (target < top || target >= top + term.rows)
        term.scrollToLine(Math.max(0, target - Math.floor(term.rows / 2)))
    }
    repaint()
  }
  function search(jump) {
    clearTimeout(timer)
    timer = undefined
    const start = jump ? initialRow * term.cols : hits[index]?.from ?? term.buffer.active.viewportY * term.cols
    hits = findInBuffer(term.buffer.active, term.cols, input.value, sensitive.ariaPressed === 'true')
    index = hits.findIndex(hit => hit.from >= start)
    if (index < 0 && hits.length) index = jump ? 0 : hits.length - 1
    show(jump)
  }
  function update() {
    if (!timer && input.value) timer = setTimeout(() => search(false), 120)
  }
  function move(direction) {
    if (timer) search(false)
    if (hits.length) {
      index = (index + direction + hits.length) % hits.length
      show(true)
    }
    input.focus()
  }
  function focus() {
    const selection = term?.getSelection()
    if (selection && !/[\r\n]/.test(selection) && selection.length <= 512) {
      input.value = selection
      search(true)
    }
    input.focus({ preventScroll: true })
    input.select()
  }
  function dispose(restore) {
    if (disposed) return
    disposed = true
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    for (const sub of subscriptions) sub.dispose()
    observer.disconnect()
    overlay.remove()
    bar.remove()
    done()
    if (restore && node.isConnected) node.querySelector('[data-terminal-input]')?.focus({ preventScroll: true })
  }
  const observer = new ResizeObserver(() => {
    if (!node.isConnected || !node.clientWidth || !node.clientHeight) dispose(false)
    else repaint()
  })
  observer.observe(node)
  host.append(bar)
  close.onclick = () => dispose(true)
  if (term) {
    screen.append(overlay)
    subscriptions.push(term.onScroll(repaint), term.onWriteParsed(update), term.onResize(() => search(false)))
    input.oninput = e => { if (!e.isComposing) search(true) }
    input.oncompositionend = () => search(true)
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault()
        e.stopPropagation()
        move(e.shiftKey ? -1 : 1)
      }
    }
    sensitive.onclick = () => {
      sensitive.ariaPressed = String(sensitive.ariaPressed !== 'true')
      search(true)
      input.focus()
    }
    prev.onclick = () => move(-1)
    next.onclick = () => move(1)
    show(false)
  } else {
    input.readOnly = true
    input.placeholder = '当前终端不支持查找'
    sensitive.hidden = prev.hidden = next.hidden = true
  }
  focus()
  return { node, bar, focus, dispose }
}

export function installTerminalFind(signal, dismiss) {
  let active
  window.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return
    const node = e.target.closest?.('[data-sidebar-terminal] .xterm')
    const inside = active?.bar.contains(e.target)
    if (active && (inside || node === active.node) && e.key === 'Escape') {
      e.preventDefault()
      e.stopImmediatePropagation()
      active.dispose(true)
      return
    }
    // Accept Ctrl+F and Command+F without claiming shortcuts with extra modifiers.
    if (e.ctrlKey === e.metaKey || e.shiftKey || e.altKey) return
    if (e.code !== 'KeyF' && e.key.toLowerCase() !== 'f') return
    if (!inside && !node?.querySelector('[data-terminal-input]')) return
    e.preventDefault()
    e.stopImmediatePropagation()
    dismiss()
    if (inside || active?.node === node) return active.focus()
    active?.dispose(false)
    active = openFind(node, () => { active = undefined })
  }, { capture: true, signal })
  signal.addEventListener('abort', () => active?.dispose(false))
  return () => active?.dispose(false)
}
