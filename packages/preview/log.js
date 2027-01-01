// Only use parsed values for the heading. Numeric IDs stay in the original tokens.
function describeRecord(value, prefix) {
  const line = prefix.trim().split('\n').at(-1).trim()
  const severity = /\[?\b(?:info|debug|warn(?:ing)?|error|fatal|trace)\b\]?/i
  const first = (...values) => values.find(s => typeof s === 'string' && s.trim())?.trim() || ''
  const stamp = first(value['@timestamp'], value.timestamp, value.time, line)
  const time = stamp.match(/\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?/)?.[0] || ''
  const level = first(value.level, value.severity, value.logLevel,
    line.match(severity)?.[0].replace(/[\[\]]/g, '')).slice(0, 12).toUpperCase()
  const summary = first(value.content, value.message, value.msg, value.error?.message,
    value.error, value.caller, line.replace(time, '').replace(severity, '').trim())
  const fallback = Array.isArray(value) ? '数组 · ' + value.length + ' 项'
    : Object.keys(value).slice(0, 5).join(' · ') || '空对象'
  return { time, level, summary: (summary || fallback).slice(0, 200).replace(/\s+/g, ' ') }
}

// Accept complete JSON containers only. Decode one JSON string layer at a time,
// including selections missing the outer quotes. Never strip slashes from values.
function payload(text) {
  let value = text.trim()
  for (let layer = 0; layer <= 3; layer++) {
    if (value.startsWith('"') && value.endsWith('"')) {
      try { value = JSON.parse(value).trim(); continue } catch { return }
    }
    if (!value.endsWith('}') && !value.endsWith(']')) return
    // A log label like [gRPC Server Response] is not the start of an array.
    const start = value.search(/\{|\[(?=\s*(?:[\[{"\d\]\\-]|true\b|false\b|null\b))/)
    if (start < 0 || (start && !/[\s:=：]/.test(value[start - 1]))) return
    const json = value.slice(start)
    try {
      JSON.parse(json)
      return { json, prefix: value.slice(0, start).trimEnd() }
    } catch {
      if (!json.includes('\\"')) return
      try { value = value.slice(0, start) + JSON.parse('"' + json + '"') }
      catch { return }
    }
  }
}

// A selection can be a single escaped payload, or one escaped payload per line.
// Leave ordinary JSON records untouched, including tokens for large IDs.
function unwrap(input) {
  if (input.startsWith('"') && input.endsWith('"')) {
    const inner = payload(input)
    if (inner) return inner.prefix ? inner.prefix + ' ' + inner.json : inner.json
  }
  if (!input.includes('\\"')) return input
  // Do not unwrap a string literal on its own line inside a multiline array.
  return input.replace(/^[^\n]+/gm, line => {
    if (!/^[^"{}]*?[\[{]\s*\\+"/.test(line)) return line
    const inner = payload(line)
    return inner ? (inner.prefix ? inner.prefix + ' ' : '') + inner.json : line
  })
}

// Validate with JSON.parse but format the source tokens. A stringify round trip
// would change 64-bit business IDs, decimal amounts, key order and duplicate keys.
export function formatLog(source, skipLine, focused = false, maxFoldDepth = 64) {
  const raw = message => ({ text: source, count: 0, message, colors: [] })
  if (source.length > 2_000_000) return raw('选区过大，已显示原文')
  const input = unwrap(source.trim())
  let output = '', last = 0
  const records = []
  const colors = []
  function write(value, type) {
    if (type) colors.push([type, output.length, output.length + value.length])
    // Mark only the keyword, without reclassifying a record whose level is "info".
    if (type === 'context' || type === 'string') {
      for (const hit of value.matchAll(/\b(WARN(?:ING)?|ERROR|FATAL)\b/gi)) {
        const start = output.length + hit.index
        colors.push([/^w/i.test(hit[0]) ? 'warn' : 'error', start, start + hit[0].length])
        if (colors.length > 40000) break
      }
    }
    output += value
  }
  function context(value) {
    if (!value.trim()) return
    if (output) write('\n')
    write(value.trim(), 'context')
  }
  // Track formatted rows while tokenizing, so log prefixes, quoted brackets
  // and decoded payloads cannot be mistaken for structural delimiters.
  let row, foldEnds
  function pretty(json, replacements, depth = 0, layer = 0, firstRow = row) {
    let previous = '', field = ''
    const starts = []
    function indent() {
      row++
      write('\n' + '  '.repeat(Math.min(depth, 48)))
    }
    for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
      const token = match[0]
      const closing = token === '}' || token === ']'
      const opened = previous === '{' || previous === '['
      if (closing) depth--
      if (closing ? !opened : opened || previous === ',') indent()
      if (token === '{' || token === '[') {
        starts.push(previous ? row : firstRow)
        depth++
      } else if (closing) {
        const first = starts.pop()
        // The HTML renderer needs a depth limit. Native editors use flat ranges.
        if (row > first && depth < maxFoldDepth) foldEnds[first] = row
      }
      if (token.startsWith('"')) {
        const key = /^\s*:/.test(json.slice(match.index + token.length))
        if (key) field = token.slice(1, -1).toLowerCase()
        const type = /^(?:@timestamp|timestamp|time)$/.test(field) ? 'time'
          : /^(?:caller|file|path)$/.test(field) ? 'path' : 'string'
        const inner = !key && layer < 3 && /[\[{]/.test(token) && payload(JSON.parse(token))
        if (inner) {
          const start = output.length, fieldRow = row
          if (inner.prefix) {
            write('// ' + inner.prefix.replace(/\s+/g, ' '), 'context')
            indent()
          }
          if (!pretty(inner.json, replacements, depth, layer + 1, fieldRow)) return false
          if (!layer) replacements.push({ start, end: output.length, token, json: inner.json })
        } else write(token, key ? 'key' : previous === ':' ? type : 'string')
      } else if (token === ':') write(': ')
      else if (/^[\d-]/.test(token)) write(token, 'number')
      else if (/^[tfn]/.test(token)) write(token, 'literal')
      else write(token)
      previous = token
      if (colors.length > 40000 || output.length > 4_000_000) return false
    }
    return true
  }

  // Only interpret quotes inside candidates. Log prefixes may contain unmatched
  // quotes. Braces inside strings and escaped quotes must not end a record.
  const stack = []
  let start, quoted = false
  for (let i = 0; i < input.length; i++) {
    if (skipLine && !stack.length && (i === 0 || input[i - 1] === '\n')) {
      const end = input.indexOf('\n', i)
      if (skipLine(input.slice(i, end < 0 ? input.length : end))) {
        i = end < 0 ? input.length : end
        continue
      }
    }
    const c = input[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
      else if (c === '\n') { quoted = false; stack.length = 0 }
    } else if (c === '{' || c === '[') {
      if (!stack.length) start = i
      stack.push(c === '{' ? '}' : ']')
    } else if (stack.length && c === '"') quoted = true
    else if (stack.length && (c === '}' || c === ']')) {
      if (stack.pop() !== c) { stack.length = 0; continue }
      if (stack.length) continue
      const json = input.slice(start, i + 1)
      let value
      try { value = JSON.parse(json) } catch { continue }
      const prefix = input.slice(last, start)
      const offset = output.length + (output ? 1 : 0)
      context(prefix)
      if (output) write('\n')
      const jsonStart = output.length
      const replacements = []
      row = 1
      foldEnds = []
      if (!pretty(json, replacements)) return raw('格式化内容过大，已显示原文')
      // Even empty objects create interactive rows, without consuming the color budget.
      if (records.length >= 20000) return raw('JSON 段数过多，已显示原文')
      records.push({
        start: offset, jsonStart, end: output.length, sourceStart: start, sourceEnd: i + 1,
        replacements, foldEnds,
        ...describeRecord(value, focused ? '' : prefix),
      })
      last = i + 1
    }
  }
  if (!records.length) return raw('未找到完整的 JSON 对象或数组，已显示原文')
  context(input.slice(last))
  if (colors.length > 40000) return raw('格式化内容过大，已显示原文')
  // Slice only after the complete output is built. Slicing while appending
  // retains a separate copy of the entire preceding log for every record.
  for (const record of records) {
    const { replacements } = record
    if (!replacements.length) continue
    if (replacements.length === 1) record.innerJSON = replacements[0].json
    let from = record.jsonStart
    let copy = ''
    for (const part of replacements) {
      copy += output.slice(from, part.start) + part.token
      from = part.end
    }
    record.copyText = copy + output.slice(from, record.end)
    record.replacements = undefined
  }
  return { input, text: output, count: records.length, colors, records }
}
