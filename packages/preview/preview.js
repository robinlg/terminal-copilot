function element(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function control(label, className = '', glyph = label) {
  const button = element('button', className, glyph)
  button.type = 'button'
  button.setAttribute('aria-label', label)
  return button
}

const paletteKey = 'terminal-copilot.palette.v1'
const palettes = new Map([
  ['mist', '雾蓝灰'], ['paper', '暖纸棕'], ['night', '午夜蓝'],
  ['violet', '石墨紫'], ['classic', '经典蓝绿'], ['system', '跟随系统'],
])
let lastPalette = 'mist'

function palettePicker(dialog) {
  const picker = element('select', 'dtq-palette')
  picker.setAttribute('aria-label', '预览配色')
  for (const [id, label] of palettes) {
    const option = element('option', '', label)
    option.value = id
    picker.append(option)
  }
  const dark = window.matchMedia('(prefers-color-scheme: dark)')
  function apply() {
    const id = picker.value
    dialog.dataset.palette = id === 'system' ? (dark.matches ? 'night' : 'mist') : id
    picker.title = '预览配色 · ' + palettes.get(id)
  }
  try {
    const saved = localStorage.getItem(paletteKey)
    lastPalette = palettes.has(saved) ? saved : 'mist'
  } catch { /* Storage may be unavailable. Keep the in-memory choice. */ }
  picker.value = lastPalette
  picker.onchange = () => {
    lastPalette = picker.value
    apply()
    try { localStorage.setItem(paletteKey, lastPalette) } catch { /* Session only. */ }
  }
  apply()
  dark.addEventListener('change', apply)
  return { picker, dispose: () => dark.removeEventListener('change', apply) }
}

function openPreview(source, onClose, cardLabel) {
  const dialog = element('dialog', 'dtq-preview')
  const title = '智能预览'
  dialog.setAttribute('aria-label', cardLabel ? title + ' · ' + cardLabel : title)
  const header = element('div', 'dtq-header')
  const close = control('关闭预览', 'dtq-icon', '×')
  const picker = element('select', 'dtq-format')
  picker.setAttribute('aria-label', '内容格式')
  for (const [id, label] of Object.entries({ auto: '自动识别', json: 'JSON', sql: 'SQL', yaml: 'YAML', text: '纯文本' })) {
    const option = element('option', '', label)
    option.value = id
    picker.append(option)
  }
  const tabs = element('div', 'dtq-tabs')
  const pretty = control('格式化')
  const onlySQL = control('只看 SQL')
  const raw = control('原文')
  tabs.append(pretty, onlySQL, raw)
  const palette = palettePicker(dialog)
  header.append(element('b', 'dtq-braces', '>_'), element('strong', '', title), picker, tabs, palette.picker, close)

  const tools = element('div', 'dtq-tools')
  const info = element('span', 'dtq-info')
  const search = element('div', 'dtq-search')
  const input = element('input', '')
  input.placeholder = '搜索内容'
  input.setAttribute('aria-label', input.placeholder)
  input.autocomplete = 'off'
  input.spellcheck = false
  const counter = element('span', 'dtq-counter')
  const prev = control('上一个匹配', 'dtq-icon', '↑')
  const next = control('下一个匹配', 'dtq-icon', '↓')
  search.append(input, counter, prev, next)
  const collapse = control('全部折叠', 'dtq-bulk')
  const expand = control('全部展开', 'dtq-bulk')
  tools.append(info, collapse, expand, search)
  const code = element('pre', 'dtq-code')
  code.tabIndex = 0
  dialog.append(header, tools, code)

  const names = new Set()
  function highlight(name, ranges, priority = 0) {
    const id = 'dtq-' + name
    names.add(id)
    const group = new Highlight()
    for (const range of ranges) group.add(range)
    group.priority = priority
    CSS.highlights.set(id, group)
  }
  function clear() {
    for (const name of names) CSS.highlights.delete(name)
    names.clear()
  }
  function range(node, start, end) {
    const r = document.createRange()
    r.setStart(node, start)
    r.setEnd(node, end)
    return r
  }

  let model, parts, folds, groups
  const folded = new Set()
  const revealed = new Set()
  function show(fold, open) {
    fold.button.setAttribute('aria-expanded', String(open))
    fold.body.hidden = !open
  }
  function makeFold(item, button, body) {
    const fold = { item, button, body }
    folds.push(fold)
    button.onclick = () => {
      revealed.delete(fold)
      const open = body.hidden
      if (open) folded.delete(item)
      else folded.add(item)
      show(fold, open)
    }
    show(fold, !folded.has(item))
    return fold
  }
  function foldAll(open) {
    revealed.clear()
    for (const fold of folds) {
      if (open) folded.delete(fold.item)
      else folded.add(fold.item)
      show(fold, open)
    }
    code.scrollTop = 0
  }
  collapse.onclick = () => foldAll(false)
  expand.onclick = () => foldAll(true)

  // Keep metadata out of copied text and search ranges. Each searchable node
  // knows its ancestors so hidden matches can be revealed without losing folds.
  function addText(parent, text, colors, ancestors = []) {
    const node = document.createTextNode(text)
    parent.append(node)
    parts.push({ node, ancestors })
    for (const [type, start, end] of colors) {
      if (!groups.has(type)) groups.set(type, [])
      groups.get(type).push(range(node, start, end))
    }
  }

  function renderLines(record, body, outer) {
    body.classList.add('dtq-lines')
    const stack = []
    for (const line of record.lines) {
      while (stack.length && stack.at(-1).item.last < line.number) stack.pop()
      const parent = stack.at(-1)?.body || body
      const row = element('span', 'dtq-line')
      row.dataset.line = line.number
      parent.append(row)
      const gutter = element('span', 'dtq-gutter')
      gutter.dataset.number = line.number
      const content = element('span', 'dtq-line-text')
      content.style.setProperty('--indent', line.text.match(/^ */)[0].length + 'ch')
      row.append(gutter, content)
      addText(content, line.text, line.colors, [outer, ...stack])
      if (line.last) {
        const button = control('切换第 ' + line.number + ' 行 ' + line.text.trim().slice(0, 45), 'dtq-branch', '')
        const children = element('span', 'dtq-children')
        gutter.append(button)
        parent.append(children)
        stack.push(makeFold(line, button, children))
      }
      if (line.error) {
        row.classList.add('dtq-invalid')
        parent.append(element('span', 'dtq-problem', line.error))
      }
    }
  }

  function copyButton(record) {
    const label = '复制 ' + record.kind
    const copy = control(label, 'dtq-copy')
    let timer
    copy.onclick = async () => {
      clearTimeout(timer)
      const text = record.copyText ?? record.text
      try {
        await navigator.clipboard.writeText(text)
        copy.textContent = '已复制'
      } catch {
        if (!copy.isConnected) return
        // Selecting the rendered DOM would include metadata and omit folded lines.
        const field = element('textarea', 'dtq-manual-copy')
        field.readOnly = true
        field.value = text
        field.setAttribute('aria-label', label + '，请手动复制')
        field.onblur = () => field.remove()
        copy.parentElement.after(field)
        field.focus()
        field.select()
        copy.textContent = '请手动复制'
      }
      timer = setTimeout(() => { copy.textContent = label }, 1700)
    }
    return copy
  }

  function renderSql(record, body, fold) {
    body.classList.add('dtq-sql')
    const meta = element('span', 'dtq-sql-meta')
    const label = [record.origin || 'SQL']
    if (record.rows != null && record.rows !== '-') label.push(record.rows + ' 行')
    if (record.fallback) label.push('保留原始语句')
    meta.append(element('span', '', label.join(' · ')), copyButton(record))
    const statement = element('span', 'dtq-statement')
    addText(statement, record.text, record.colors, [fold])
    body.append(meta, statement)
    if (record.args != null) {
      const args = element('span', 'dtq-args')
      addText(args, '参数  ' + record.args, [], [fold])
      body.append(args)
    }
  }

  function appendRecord(record, number) {
    if (record.kind === 'text') {
      const context = element('span', 'dtq-body')
      addText(context, record.text, smart.logColors(record.text))
      return code.append(context)
    }
    const body = element('span', 'dtq-body')
    const row = element('span', 'dtq-record')
    row.dataset.kind = record.kind
    if (record.kind === 'ignored') {
      const lines = record.text.split('\n')
      const first = lines.find(line => line.trim()).trim()
      const snippet = Array.from(first.slice(0, 60)).slice(0, 30).join('') + '…'
      const label = lines.length + ' 行'
      const button = control('切换已忽略的 ' + label + '内容 ' + snippet, 'dtq-fold dtq-gap', '')
      button.append(element('span', 'dtq-summary', snippet), element('span', 'dtq-gap-count', label))
      const fold = makeFold(record, button, body)
      addText(body, record.text, [], [fold])
      row.append(button, body)
      return code.append(row)
    }
    const { time, level, summary, kind } = record
    const button = control('第 ' + number + ' 段 ' + kind + ' ' + [time, level, summary].join(' '), 'dtq-fold', '')
    const fold = makeFold(record, button, body)
    button.append(element('span', 'dtq-index', '#' + number))
    if (time) button.append(element('span', 'dtq-time', time))
    const badge = value => {
      const tag = element('span', 'dtq-level', value)
      tag.dataset.level = value
      button.append(tag)
    }
    if (level) badge(level)
    else if (kind !== 'JSON' || model.sql) badge(kind)
    button.append(element('span', 'dtq-summary', summary))
    if (record.issue) badge('语法错误')
    if (record.slow) badge('慢查询')
    if (record.ms != null) button.append(element('span', 'dtq-elapsed', record.ms + ' ms'))
    if (record.lines) renderLines(record, body, fold)
    else if (kind === 'SQL') renderSql(record, body, fold)
    else addText(body, record.text, record.colors, [fold])
    if (kind === 'SQL') row.append(button, body)
    else {
      const heading = element('span', 'dtq-heading')
      heading.append(button)
      if (record.innerJSON) heading.append(copyButton({ kind: '内层 JSON', copyText: record.innerJSON }))
      heading.append(copyButton(record))
      row.append(heading, body)
    }
    code.append(row)
  }

  let matches = [], index = 0
  function selectMatch(step) {
    const total = matches.length
    index = total ? (index + total + step) % total : 0
    prev.disabled = next.disabled = total === 0
    counter.textContent = input.value ? (total ? index + 1 : 0) + '/' + total : ''
    for (const fold of revealed) show(fold, false)
    revealed.clear()
    highlight('active', total ? [matches[index].hit] : [], 3)
    if (total) {
      const { part, hit } = matches[index]
      for (const fold of part.ancestors) {
        if (!fold.body.hidden) continue
        show(fold, true)
        revealed.add(fold)
      }
      const box = hit.getBoundingClientRect()
      code.scrollTop += box.top - code.getBoundingClientRect().top - code.clientHeight / 2
    }
  }
  function find() {
    matches = []
    index = 0
    if (input.value) {
      const query = input.value.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
      const regex = new RegExp(query, 'giu')
      for (const part of parts) {
        for (const m of part.node.data.matchAll(regex)) {
          matches.push({ part, hit: range(part.node, m.index, m.index + m[0].length) })
          if (matches.length === 5000) break
        }
        if (matches.length === 5000) break
      }
    }
    highlight('match', matches.map(m => m.hit), 2)
    selectMatch(0)
  }

  function render(view) {
    clear()
    const formatted = view !== raw
    for (const button of [raw, pretty, onlySQL]) button.setAttribute('aria-pressed', String(view === button))
    const mixed = model.sql && model.records.some(r => r.kind !== 'SQL')
    onlySQL.hidden = !mixed
    pretty.textContent = mixed ? '全部日志' : '格式化'
    pretty.setAttribute('aria-label', pretty.textContent)
    pretty.disabled = !model.records.length
    info.textContent = view === onlySQL ? model.sql + ' 条 SQL' : model.message
    code.replaceChildren()
    parts = []
    folds = []
    groups = new Map()
    revealed.clear()
    code.classList.toggle('dtq-structured', formatted)
    code.scrollTop = 0
    if (formatted) {
      let number = 0
      for (const record of model.records) {
        if (view === onlySQL && record.kind !== 'SQL') continue
        if (record.kind !== 'text' && record.kind !== 'ignored') number++
        appendRecord(record, number)
      }
    } else addText(code, source, picker.value === 'text' ? [] : smart.logColors(source))
    for (const [type, ranges] of groups)
      highlight(type, ranges, type === 'warn' || type === 'error' ? 1 : 0)
    collapse.hidden = expand.hidden = folds.length < 2
    find()
  }

  function chooseFormat() {
    model = smart.parsePreview(source, picker.value)
    folded.clear()
    for (const record of model.records) if (record.collapsed) folded.add(record)
    render(model.records.length ? pretty : raw)
  }
  picker.onchange = chooseFormat
  pretty.onclick = () => render(pretty)
  onlySQL.onclick = () => render(onlySQL)
  raw.onclick = () => render(raw)
  input.oninput = find
  prev.onclick = () => selectMatch(-1)
  next.onclick = () => selectMatch(1)
  dialog.onkeydown = e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      input.select()
    } else if (e.target === input && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      selectMatch(e.shiftKey ? -1 : 1)
    }
  }
  function dispose() {
    palette.dispose()
    clear()
    dialog.close()
    dialog.remove()
    onClose()
  }
  close.onclick = dispose
  dialog.oncancel = e => { e.preventDefault(); dispose() }
  dialog.onclick = e => {
    if (e.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dispose()
  }
  document.body.append(dialog)
  dialog.showModal()
  chooseFormat()
  code.focus()
  return dispose
}
