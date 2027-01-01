import { formatDialect, mysql, postgresql, sql } from 'sql-formatter'

// Keep quoted strings, identifiers and comments intact when separating statements.
const lex = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|\\[\s\S]|[^'\\])*'?|"(?:""|\\[\s\S]|[^"\\])*"?|\x60(?:\x60\x60|[^\x60])*\x60?|\$\$[\s\S]*?\$\$|\$[0-9]+|:[a-z_]\w*|\b\d+(?:\.\d+)?\b|[\p{L}_][\p{L}\p{N}_$]*|[^\s]/giu
const verbs = /^(?:SELECT|INSERT\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM|WITH|EXPLAIN|CREATE|DROP|ALTER|TRUNCATE|SHOW|DESCRIBE|MERGE\s+INTO)\b/i
const keywords = new Set(('SELECT DISTINCT FROM JOIN LEFT RIGHT INNER FULL OUTER CROSS ON USING AS WHERE AND OR NOT BETWEEN LIKE ILIKE IN IS NULL TRUE FALSE GROUP BY HAVING ORDER DESC ASC LIMIT OFFSET FETCH INSERT INTO VALUES UPDATE SET DELETE RETURNING REPLACE WITH RECURSIVE UNION ALL EXCEPT INTERSECT EXISTS CASE WHEN THEN ELSE END COUNT MAX MIN SUM AVG COALESCE CAST OVER PARTITION CREATE ALTER DROP INDEX TABLE VIEW TRUNCATE EXPLAIN ANALYZE SHOW DESCRIBE MERGE CONFLICT DO').split(' '))
const skipComment = /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/
function statements(text) {
  const result = []
  let start = 0
  for (const m of text.matchAll(lex)) {
    if (m[0] === ';') {
      result.push(text.slice(start, m.index + 1).trim())
      if (result.length > 1000) throw new RangeError('Too many SQL statements')
      start = m.index + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail && result.length && !tail.replace(skipComment, '').trim()) result[result.length - 1] += '\n' + tail
  else result.push(tail)
  return result.filter(s => s && s !== ';')
}

export function looksLikeSQL(text) {
  const s = text.replace(skipComment, '')
  if (!verbs.test(s)) return false
  if (/^select\b/i.test(s)) return /\bfrom\b/i.test(s) || /^select\s+(?:['"\d*:$?@(-]|[\w.]+\s*\(|null\b|true\b|false\b|current_\w+)/i.test(s)
  if (/^update\b/i.test(s)) return /\bset\b/i.test(s)
  if (/^with\b/i.test(s)) return /\bas\s*\(/i.test(s)
  if (/^(?:create|drop|alter)\b/i.test(s)) return /\b(table|view|index|database|schema|procedure|function)\b/i.test(s)
  return true
}

function present(statement, meta) {
  let text = statement, fallback = false
  const dialect = statement.includes('\x60') ? mysql : /::|\$\d|\bILIKE\b/i.test(statement) ? postgresql : sql
  try {
    if (statement.length > 60000) throw Error('Large statement')
    text = formatDialect(statement, {
      dialect, keywordCase: 'upper', indentStyle: 'tabularLeft',
      paramTypes: { positional: true, numbered: ['$'], named: [':'] },
    })
  } catch {
    // Unrecognized dialect: still display the exact extracted statement.
    fallback = true
  }
  const colors = []
  let table = '', tableEnd = -1, afterTable = false, verb = ''
  for (const m of text.matchAll(lex)) {
    const token = m[0], upper = token.toUpperCase()
    let type
    if (/^(?:--|\/\*)/.test(token)) type = 'context'
    else if (/^'|^\$\$/.test(token)) type = 'sql-string'
    else if (/^[0-9?$:]/.test(token)) type = 'number'
    else if (afterTable && /^[\p{L}_"\x60]/u.test(token)) {
      type = 'path'
      if (!table || tableEnd === m.index - 1 && text[tableEnd] === '.') {
        table += (table ? '.' : '') + token.replace(/["\x60]/g, '')
        tableEnd = m.index + token.length
      }
    } else if (keywords.has(upper)) {
      type = 'key'
      if (!verb) verb = upper
    }
    afterTable = /^(?:FROM|JOIN|INTO|UPDATE|TABLE)$/.test(upper) ||
      (token === '.' && colors.at(-1)?.[0] === 'path' && colors.at(-1)?.[2] === m.index)
    if (type) colors.push([type, m.index, m.index + token.length])
    if (colors.length > 40000) break
  }
  return { kind: 'SQL', text, colors, fallback, summary: [verb || 'SQL', table].filter(Boolean).join(' · '), ...meta }
}

const timing = /\[\s*(\d+(?:\.\d+)?)\s*(ms|µs|us|s)\s*\]\s*(?:\[rows:\s*(-?\d+|-)\])?/i
const timeOfDay = /\d{2}:\d{2}:\d{2}(?:\.\d+)?/
const filename = /(?:^|\s)([^\s]+\.go:\d+)\b/
function metadata(prefix) {
  const t = prefix.match(timing)
  const ms = t ? Number(t[1]) * ({ ms: 1, us: .001, 'µs': .001, s: 1000 }[t[2].toLowerCase()]) : undefined
  const slow = /\bSLOW SQL\b/i.test(prefix)
  return {
    time: prefix.match(timeOfDay)?.[0], ms, rows: t?.[3], slow,
    origin: prefix.match(filename)?.[1] || (t ? 'GORM' : 'SQL'),
  }
}

// Match only a line start or an explicit log prefix, not arbitrary prose.
export function queryStart(line) {
  const t = line.match(timing)
  const prefix = t && !/[{"']/.test(line.slice(0, t.index)) ? line.slice(0, t.index + t[0].length)
    : line.match(/^\s*(?:(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d(?:\.\d+)?\s+)?(?:\[(?:INFO|DEBUG|WARN|ERROR|SQL)\]\s*)?(?:SQL\s*[:=]\s*)?/i)[0]
  const body = line.slice(prefix.length).trimStart()
  return verbs.test(body) ? { body, prefix } : null
}

// A terminal selection often extends past a query that has no final ';'.
// Keep clause continuations and wrapped expressions, stop at unrelated lines.
function continuesSQL(previous, line) {
  if (/;\s*(?:--.*)?$/.test(previous)) return false
  if (/^\s*(?:--|\/\*|[(),.*+\/=<>-])/.test(line)) return true
  if (/(?:[(,=+\/-]|\b(?:select|from|join|where|and|or|by|values|set|as|on|then|else|when|into|update|returning))\s*$/i.test(previous)) return true
  const first = line.trimStart().match(/^\w+/)?.[0]?.toUpperCase()
  return keywords.has(first) || /^\s+\S/.test(line)
}

export function extractSQL(source, focused = false, extra = {}) {
  if (!focused && looksLikeSQL(source) && !/\n\s*(?:\d{4}[-/]\d\d[-/]\d\d[ T]|\d\d:\d\d:\d\d|\[\d|\[?(?:INFO|DEBUG|WARN|ERROR|FATAL)\b)/i.test(source)) {
    return statements(source).map(q => present(q, extra))
  }
  const records = []
  const lines = source.split('\n')
  let candidate, from = 0, until = 0
  function flush() {
    if (!candidate) return
    const chunk = candidate.lines.join('\n').trim()
    if (focused || looksLikeSQL(chunk)) {
      const parts = statements(chunk)
      if (parts.length) {
        const context = lines.slice(until, from).join('\n').trim()
        if (context) records.push({ kind: 'text', text: context })
        for (const item of parts) {
          if (records.length >= 2000) throw new RangeError('Too many SQL records')
          if (focused && !verbs.test(item.replace(skipComment, '')))
            records.push({ kind: 'text', text: item })
          else records.push(present(item, { ...metadata(candidate.prefix), ...extra }))
        }
        until = from + candidate.lines.length + candidate.header
      }
    }
    candidate = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const q = queryStart(line)
    if (focused && candidate && line.trim() && !q && !continuesSQL(candidate.lines.at(-1), line))
      flush()
    if (q && (!candidate || q.prefix.trim() || /;\s*$/.test(candidate.lines.at(-1)))) {
      flush()
      const header = i > until && (filename.test(lines[i-1]) || /SLOW SQL/i.test(lines[i-1])) ? 1 : 0
      from = i - header
      candidate = { lines: [q.body], header, prefix: (header ? lines[i-1] + ' ' : '') + q.prefix }
    } else if (candidate) {
      if (/^\s*(?:\d{4}[-/]\d\d[-/]\d\d[ T]|\d\d:\d\d:\d\d|\[?(?:INFO|DEBUG|WARN|ERROR|FATAL)\b|\{")/.test(line) ||
          (!q && /;\s*$/.test(candidate.lines.at(-1)) && line.trim())) flush()
      else candidate.lines.push(line)
    }
  }
  flush()
  const tail = lines.slice(until).join('\n').trim()
  if (tail) records.push({ kind: 'text', text: tail })
  return records
}

// Do not substitute arguments into the query. Keep parameter markers visible.
export function embeddedSQL(json, time) {
  const queries = []
  if (!/"(?:sql|query|statement|rawsql|sqltext|content|message|msg)"\s*:/i.test(json)) return queries
  const root = JSON.parse(json, (key, value, context) =>
    typeof value === 'number' && !Number.isSafeInteger(value) && context?.source ? context.source : value)
  function walk(value, path, depth) {
    if (depth > 15 || value === null || typeof value !== 'object') return
    for (const [key, v] of Object.entries(value)) {
      const child = Array.isArray(value) ? path + '[' + key + ']' : path + '.' + key
      if (typeof v !== 'string') { walk(v, child, depth + 1); continue }
      if (!/^(?:sql|query|statement|rawsql|sqltext|content|message|msg)$/i.test(key)) continue
      if (!looksLikeSQL(v) && !timing.test(v) && !/^SQL\s*[:=]/i.test(v)) continue
      const elapsed = value.elapsedMs ?? value.duration_ms ?? value.durationMs
      const rows = value.rows ?? value.rowsAffected
      const args = value.args ?? value.params
      const meta = { origin: 'JSON · ' + child + (typeof value.caller === 'string' ? ' · ' + value.caller : '') }
      if (time) meta.time = time
      if (typeof elapsed === 'number' || (typeof elapsed === 'string' && /^\d+(\.\d+)?$/.test(elapsed))) meta.ms = +elapsed
      if (typeof rows === 'number' || typeof rows === 'string') meta.rows = String(rows).slice(0, 20)
      if (args != null) meta.args = JSON.stringify(args).slice(0, 2000)
      if (value.slow === true) meta.slow = true
      for (const record of extractSQL(v, false, meta)) if (record.kind === 'SQL') queries.push(record)
    }
  }
  walk(root, '$', 0)
  return queries
}
