import { parseAllDocuments, isCollection, isPair, isScalar, LineCounter, visit } from 'yaml'

// Inspect syntax nodes only. Do not expand aliases, evaluate tags, or reserialize
// the document: indentation, comments, block strings and number spelling matter.
export function looksLikeYaml(text) {
  const head = text.replace(/^(?:[ \t]*(?:#[^\n]*)?\n)*/, '')
  if (/^\s*(?:---(?:\s|$)|%YAML\b|-\s+\S)/.test(head)) return true
  // Escaped JSON after a log label can resemble a YAML mapping.
  if (/^\s*(?:request|response|content|payload|body)\s*:\s*(?:\[\s*)?[{\[]\s*\\+"/i.test(head)) return false
  if (/^\s*(?:SQL|ERROR|DEBUG|INFO|WARN|FATAL|TRACE|WARNING)\s*:/i.test(head)) return false
  return /^\s*(?:[\w.@/-]+|["'][^'"\n]+["']):(?:[ \t]*$|[ \t]+)/m.test(head.split('\n', 1)[0])
}

export function yamlRecords(source, offset = 0, documentOffset = 0) {
  const counter = new LineCounter()
  const docs = parseAllDocuments(source, {
    lineCounter: counter, prettyErrors: false, schema: 'core', resolveKnownTags: false,
    uniqueKeys: true, logLevel: 'silent',
  })
  if (!docs.length) return []
  const offsets = [0]
  for (const m of source.matchAll(/\n/g)) offsets.push(m.index + 1)
  const row = pos => Math.max(0, counter.linePos(pos).line - 1)
  const lines = source.split('\n').map((text, i) => ({ text, number: offset + i + 1, colors: [] }))
  const records = []
  const mark = (type, start, end) => {
    for (let n = row(start); n < lines.length && offsets[n] < end; n++) {
      const line = lines[n]
      const left = Math.max(0, start - offsets[n])
      const right = Math.min(line.text.length, end - offsets[n])
      if (left < right) line.colors.push([type, left, right])
    }
  }
  function fold(start, end) {
    const first = row(start)
    const last = row(Math.max(0, end - 1))
    if (last > first) lines[first].last = Math.max(offset + last + 1, lines[first].last || 0)
  }
  for (const [i, doc] of docs.entries()) {
    const first = i ? row(doc.range[0]) : 0
    const end = docs[i+1] ? row(docs[i+1].range[0]) : lines.length
    const segment = lines.slice(first, end)
    let issue
    for (const error of doc.errors) {
      const idx = Math.max(first, Math.min(end - 1, row(error.pos[0])))
      const detail = '第 ' + (offset + idx + 1) + ' 行 · ' + error.message.split('\n')[0]
      lines[idx].error = detail
      issue ||= detail
    }
    visit(doc, (key, node) => {
      if (isPair(node) && node.key?.range && node.value?.range && (isCollection(node.value) ||
          /^BLOCK/.test(node.value.type))) fold(node.key.range[0], node.value.range[1])
      if (!node?.range) return
      const [start, stop] = node.range
      if (typeof key === 'number') {
        // A list marker may occupy a line of its own, before the item value.
        const line = row(start)
        const column = start - offsets[line]
        let previous = line - 1
        while (previous >= first && /^\s*(#|$)/.test(lines[previous].text)) previous--
        if (previous >= first && !lines[line].text.slice(0, column).trim() &&
            /^\s*-(?:\s+#.*)?\s*$/.test(lines[previous].text) && lines[previous].text.indexOf('-') < column) {
          fold(offsets[previous], stop)
        } else if (isCollection(node) || /^BLOCK/.test(node.type)) fold(start, stop)
      }
      if (!isScalar(node)) return
      const type = key === 'key' ? 'key' : typeof node.value === 'number' ? 'number'
        : typeof node.value === 'boolean' || node.value === null ? 'literal' : 'string'
      mark(type, start, stop)
    })
    for (const line of segment) {
      const hash = line.text.search(/(?:^|(?<=\s))#/)
      if (hash !== -1 && !line.colors.some(([, a, b]) => a <= hash && hash < b))
        line.colors.push(['context', hash, line.text.length])
    }
    const meta = [doc.get('kind'), doc.getIn(['metadata','name']), doc.getIn(['metadata','namespace'])]
      .filter(v => typeof v === 'string' && v.trim()).join(' · ')
    const copyText = source.slice(offsets[first], offsets[end])
    records.push({ kind: 'YAML', summary: meta || '文档 ' + (documentOffset + i + 1), lines: segment, issue, copyText })
  }
  return records
}

// Find block boundaries only at the outer indentation. Nested values (especially
// script blocks) may contain arbitrary terminal prompts, SQL and log messages.
export function selectYaml(source) {
  const lines = source.split('\n')
  const records = []
  let start = -1, previous = 0, indent = 0, documents = 0
  function flush(end) {
    if (start < 0) return
    while (end > start && !lines[end - 1].trim()) end--
    const segment = lines.slice(start, end).join('\n')
    const docs = yamlRecords(segment, start, documents)
    if (docs.length) {
      if (start > previous) records.push({ kind: 'text', text: lines.slice(previous, start).join('\n') })
      records.push(...docs)
      documents += docs.length
      previous = end
    }
    start = -1
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], body = line.trimStart()
    if (!body || body.startsWith('#')) continue
    const depth = line.length - body.length
    if (start >= 0 && (depth > indent || /^\.\.\.(?:\s|$)/.test(body))) continue
    if (looksLikeYaml(body) || /^[-?]$/.test(body) ||
        /^(?!(?:INFO|WARN(?:ING)?|ERROR|DEBUG|TRACE|FATAL|SQL)\s*:)[\p{L}_][\p{L}\p{N}_. /-]*:(?:\s|$)/iu.test(body)) {
      if (start < 0) {
        start = i
        while (start > previous && /^\s*#/.test(lines[start - 1])) start--
      }
      indent = depth
    } else flush(i)
  }
  flush(lines.length)
  if (previous < lines.length) records.push({ kind: 'text', text: lines.slice(previous).join('\n') })
  return records
}
