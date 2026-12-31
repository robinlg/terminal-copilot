import { formatLog } from './log.js'
import { looksLikeSQL, extractSQL, embeddedSQL, queryStart } from './sql.js'
import { looksLikeYaml, yamlRecords, selectYaml } from './yaml.js'

export function logColors(text) {
  const colors = []
  for (const m of text.matchAll(/\b(?:WARN(?:ING)?|ERROR|FATAL|INFO|DEBUG|TRACE|\d\d:\d\d:\d\d(?:\.\d+)?)\b/gi)) {
    const type = /^W/i.test(m[0]) ? 'warn' : /^[EF]/i.test(m[0]) ? 'error'
      : /^\d/.test(m[0]) ? 'time' : 'key'
    colors.push([type, m.index, m.index + m[0].length])
    if (colors.length === 40000) break
  }
  return colors
}

// Match YAML's line model. Ranges may overlap (e.g. WARNING inside
// a string) and a log prefix may span several lines before the JSON.
function jsonLines(text, colors, jsonOffset, foldEnds, budget) {
  const rows = text.split('\n', budget + 1)
  if (rows.length > budget) return
  let offset = 0, first = 0, color = 0
  return rows.map((text, i) => {
    if (offset === jsonOffset) first = i
    const line = { number: i + 1, text, colors: [] }
    const last = offset >= jsonOffset && foldEnds[line.number - first]
    if (last) line.last = first + last
    // The prefix is the only color range that can cross line breaks.
    if (offset < jsonOffset && text.length) line.colors.push(['context', 0, text.length])
    const end = offset + text.length
    while (color < colors.length && colors[color][1] < end) {
      const [type, a, b] = colors[color++]
      if (type !== 'context' || offset >= jsonOffset) line.colors.push([type, a - offset, b - offset])
    }
    offset = end + 1
    return line
  })
}

function jsonAndLogs(formatted, includeSQL) {
  const records = []
  let colorIndex = 0, remainingLines = 40000
  for (const record of formatted.records) {
    const { start, end, jsonStart } = record
    let from = start
    if (!includeSQL && start < jsonStart) {
      records.push({ kind: 'text', text: formatted.text.slice(start, jsonStart).trimEnd() })
      from = jsonStart
    } else if (start < jsonStart) {
      const before = extractSQL(formatted.text.slice(start, jsonStart))
      if (before.some(r => r.kind === 'SQL')) {
        records.push(...before)
        from = jsonStart
      }
    }
    const colors = []
    while (colorIndex < formatted.colors.length && formatted.colors[colorIndex][1] < end) {
      const [type, a, b] = formatted.colors[colorIndex++]
      if (a >= from) colors.push([type, a - from, b - from])
    }
    // The display may include log prefixes. Copy only the formatted JSON tokens.
    const copyText = record.copyText ?? formatted.text.slice(jsonStart, end)
    const embedded = includeSQL ? embeddedSQL(copyText, record.time) : []
    const text = formatted.text.slice(from, end)
    const lines = jsonLines(text, colors, jsonStart - from, record.foldEnds, remainingLines)
    if (lines) remainingLines -= lines.length
    records.push({ ...record, kind: 'JSON', text, lines, copyText, colors, collapsed: embedded.length > 0 })
    records.push(...embedded)
  }
  const tail = formatted.text.slice(formatted.records.at(-1).end).trim()
  if (tail) records.push(...(includeSQL ? extractSQL(tail) : [{ kind: 'text', text: tail }]))
  return records
}

// Keep non-matching content in source order. Each gap gets one expandable
// row, even when it contains a mix of terminal output and other formats.
function focus(records, kind) {
  const result = []
  let gap = []
  function flush() {
    if (!gap.length) return
    const text = gap.join('\n')
    result.push({ kind: 'ignored', text, collapsed: true })
    gap = []
  }
  for (const record of records) {
    if (record.kind === 'text') {
      if (record.text.trim()) gap.push(record.text)
    } else {
      flush()
      result.push(record)
    }
  }
  if (!result.length) return { message: '未找到 ' + kind + '，已显示原文' }
  flush()
  return { records: result }
}

function selectSQL(source, formatted) {
  if (!formatted.count) return extractSQL(source, true)
  const records = []
  let from = 0
  for (const { sourceStart, sourceEnd, time } of formatted.records) {
    const lineStart = Math.max(from, formatted.input.lastIndexOf('\n', sourceStart - 1) + 1)
    const prefix = formatted.input.slice(from, lineStart)
    if (prefix.trim()) records.push(...extractSQL(prefix, true))
    const json = formatted.input.slice(sourceStart, sourceEnd)
    const raw = formatted.input.slice(lineStart, sourceEnd)
    records.push({ kind: 'text', text: raw }, ...embeddedSQL(json, time))
    from = sourceEnd
  }
  return records.concat(extractSQL(formatted.input.slice(from), true))
}

function analyze(source, mode) {
  if (source.length > 2_000_000) return { message: '选区过大，已显示原文' }
  if (mode === 'text') return { message: '纯文本' }
  if (mode === 'yaml' || (mode === 'auto' && looksLikeYaml(source))) {
    if (source.length > 500000 || source.split('\n', 12001).length > 12000)
      return { message: 'YAML 过长，已显示原文' }
    if (mode === 'yaml') return focus(selectYaml(source), 'YAML')
    const records = yamlRecords(source)
    if (records.length) return { records }
  }
  if (mode === 'auto' && looksLikeSQL(source) && !/\n[^\n{]*\{\s*"/.test(source))
    return { records: extractSQL(source) }

  // JSON literals in a SQL log line belong to the query, not a separate record.
  const formatted = formatLog(source, mode === 'json' ? null : queryStart, mode === 'json')
  if (mode === 'sql') return focus(selectSQL(source, formatted), 'SQL')
  if (mode === 'json') return formatted.count
    ? focus(jsonAndLogs(formatted, false), 'JSON') : { message: formatted.message }
  if (formatted.count) return { records: jsonAndLogs(formatted, true) }
  const records = extractSQL(source)
  if (records.some(r => r.kind === 'SQL')) return { records }
  return { message: /[{\[]/.test(source) ? formatted.message : '纯文本' }
}

export function parsePreview(source, mode = 'auto') {
  try {
    const { records = [], message } = analyze(source, mode)
    const count = kind => records.filter(r => r.kind === kind).length
    const sql = count('SQL'), json = count('JSON'), yaml = count('YAML')
    const labels = [json && json + ' 段 JSON', sql && sql + ' 条 SQL', yaml && yaml + ' 份 YAML'].filter(Boolean)
    return { records, sql, json, yaml, message: message || '已识别 ' + labels.join(' · ') }
  } catch (error) {
    const message = error instanceof RangeError ? '内容过多，已显示原文' : '无法解析选区，已显示原文'
    return { records: [], message }
  }
}
