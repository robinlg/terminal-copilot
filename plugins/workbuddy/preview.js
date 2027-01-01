import { parsePreview } from '../../packages/preview/formats.js'
import { formatLog } from '../../packages/preview/log.js'
import { embeddedSQL, extractSQL, queryStart } from '../../packages/preview/sql.js'
import { selectYaml } from '../../packages/preview/yaml.js'

function render(record) {
  if (record.kind === 'YAML') return record.copyText
  if (record.kind !== 'SQL') return record.text
  const info = [record.time, record.origin !== 'SQL' && record.origin,
    record.slow && '慢查询', record.ms != null && record.ms + ' ms',
    record.rows != null && record.rows !== '-' && record.rows + ' 行'].filter(Boolean)
  const comment = value => '-- ' + value.replace(/[\r\n]+/g, ' ')
  return [info.length && comment(info.join(' · ')), record.text,
    record.args != null && comment('参数  ' + record.args)].filter(Boolean).join('\n')
}

// Parse the gaps between JSON payloads separately so a preceding SQL statement
// cannot swallow the next log line or a JSON object. Never run any statement.
function* logRecords(source) {
  if (!source.trim()) return
  const formatted = formatLog(source, queryStart, true, Infinity)
  const input = formatted.input ?? source
  let offset = 0
  for (const record of formatted.records || []) {
    const gap = input.slice(offset, record.sourceStart)
    if (gap.trim()) yield* extractSQL(gap, true)
    const text = formatted.text.slice(record.jsonStart, record.end)
    const copyText = record.copyText ?? text
    yield { kind: 'JSON', text, foldEnds: record.foldEnds }
    yield* embeddedSQL(copyText, record.time)
    offset = record.sourceEnd
  }
  if (input.slice(offset).trim()) yield* extractSQL(input.slice(offset), true)
}

function* segments(source) {
  // Isolate YAML before scanning for JSON and SQL. A block scalar can contain
  // either language. Quoted lines inside pretty JSON aren't independent YAML.
  if (source.length <= 500000 && source.split('\n', 12001).length <= 12000) {
    const lines = source.split('\n')
    let start = 0
    for (const doc of selectYaml(source)) {
      if (doc.kind !== 'YAML' || doc.issue) continue
      const first = doc.lines[0].number - 1
      const key = doc.lines.find(line => !/^\s*(#|$)/.test(line.text))?.text ?? ''
      if (/^\s*(?:"|(?:SQL|INFO|WARN|ERROR|DEBUG|TRACE|FATAL):)/i.test(key)) continue
      if (first > start) yield* logRecords(lines.slice(start, first).join('\n'))
      yield doc
      start = doc.lines.at(-1).number
    }
    if (start) {
      yield* logRecords(lines.slice(start).join('\n'))
      return
    }
  }
  yield* logRecords(source)
}

// Normalise both parsers to zero-based, inclusive offsets within a block.
// YAML keeps original terminal line numbers. JSON starts at 1 for each payload.
function block(record) {
  const folds = []
  record.foldEnds?.forEach((end, start) => folds.push([start - 1, end - 1]))
  if (record.kind === 'YAML') {
    const first = record.lines[0].number
    for (const line of record.lines) {
      if (line.last > line.number) folds.push([line.number - first, line.last - first])
    }
  }
  return { kind: record.kind, body: render(record), folds }
}

function appendFolds(target, ranges, offset, lineCount) {
  for (const [start, end] of ranges) {
    if (start < lineCount - 1) target.push([offset + start, offset + Math.min(end, lineCount - 1)])
  }
}

function mixedText(records) {
  const sections = [], folds = []
  let line = 0
  const blocks = records.map(({ kind, body, folds: nested }) => {
    const label = kind === 'text' ? '日志' : kind
    const content = body.trimEnd()
    const lines = content.split('\n').length
    const header = label + '    ' + lines + ' 行'
    sections.push({ start: line, label, header })
    folds.push([line, line + lines])
    appendFolds(folds, nested, line + 1, lines)
    line += lines + 2
    return header + '\n' + content
  })
  return { text: blocks.join('\n\n'), sections, folds }
}

// Send text and line offsets to the editor. Keep token ranges and parse trees in the worker.
export function formatSelection(source, mode = 'auto') {
  const raw = message => ({ text: source, ext: 'log', message })
  if (source.length > 2_000_000) return raw('选区过大，已显示原文')
  const visible = [], counts = new Map()
  const input = source.replace(/\r\n/g, '\n')
  try {
    for (const record of segments(input)) {
      const { kind } = record
      if (mode !== 'auto' && kind.toLowerCase() !== mode) continue
      if (kind !== 'text') counts.set(kind, (counts.get(kind) || 0) + 1)
      visible.push(block(record))
    }
  } catch {
    return raw('无法解析选区，已显示原文')
  }
  if (!counts.size) {
    // A manual choice can still expose malformed YAML and its original text.
    if (mode !== 'auto') {
      const parsed = parsePreview(input, mode)
      const matches = parsed.records.filter(r => r.kind.toLowerCase() === mode)
      if (matches.length) {
        const blocks = matches.map(block)
        if (mode === 'json' && matches.length > 1)
          return { ...mixedText(blocks), ext: 'tc-log', message: parsed.message }
        return standalone(blocks, mode, parsed.message)
      }
    }
    return raw(mode === 'auto' ? '终端原文' : '未找到 ' + mode.toUpperCase() + '，已显示原文')
  }
  const kind = visible[0].kind
  const single = counts.size === 1 && counts.get(kind) === visible.length && (kind !== 'JSON' || visible.length === 1)
  const message = Array.from(counts, ([name, count]) => name + ' × ' + count).join(' · ')
  const mixed = () => ({ ...mixedText(visible), ext: 'tc-log', message })
  if (!single) return mixed()
  const result = standalone(visible, kind.toLowerCase(), message, mode === 'auto' ? input : undefined)
  if (result.ext === 'json') {
    try { JSON.parse(result.text) } catch { return mixed() }
  }
  return result
}

function standalone(blocks, ext, message, input) {
  const folds = []
  let text = '', line = 0
  for (const { body, folds: nested } of blocks) {
    if (text) {
      const separator = ext !== 'yaml' ? '\n\n' : text.endsWith('\n') ? '' : '\n'
      text += separator
      line += separator.length
    }
    const lines = body.split('\n').length
    appendFolds(folds, nested, line, lines)
    text += body
    line += lines - 1
  }
  if (ext === 'yaml' && input && input.trim() === text.trim()) {
    const prefix = input.slice(0, input.indexOf(text))
    const offset = prefix.split('\n').length - 1
    if (offset) for (const range of folds) { range[0] += offset; range[1] += offset }
    text = input
  }
  return { text, ext, message, folds }
}
