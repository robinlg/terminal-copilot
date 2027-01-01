import test from 'node:test'
import assert from 'node:assert/strict'
import { formatLog } from '../../packages/preview/log.js'
import { parsePreview } from '../../packages/preview/formats.js'

test('顶层对象和数组可单独折叠，字符串中的括号和嵌套对象不额外分段', () => {
  const lines = [
    '09:00:01 [WARN] 接口响应 {"data":[{"path":"a}b"}]}',
    '{"@timestamp":"2026-12-30T13:45:43.105+08:00","level":"info","content":"WARNING: 未找到"}',
    '[{"n":1},{"n":2}]',
  ]
  const { records, text } = formatLog(lines.join('\n') + '\n耗时 4ms')
  assert.equal(records.length, 3)
  assert.equal(records.map(r => text.slice(r.start, r.end)).join('\n') + '\n耗时 4ms', text)
  assert.deepEqual(records.map(r => [r.time, r.level, r.summary]), [
    ['09:00:01', 'WARN', '接口响应'], ['13:45:43.105', 'INFO', 'WARNING: 未找到'], ['', '', '数组 · 2 项'],
  ])
})

test('连续多段日志的偏移量保持准确', () => {
  const source = Array.from({ length: 1000 }, (_, id) => JSON.stringify({ id, msg: '业务日志 ' + id })).join('')
  const { records, text } = formatLog(source)
  assert.equal(records.length, 1000)
  records.forEach(({ start, end }, i) => assert.equal(JSON.parse(text.slice(start, end)).id, i))
})

test('时间、来源、告警和错误独立着色，保留原始日志级别', () => {
  const { text, colors } = formatLog('[WARN] {"@timestamp":"13:45","caller":"file.go:40","content":"WARNING: no data","level":"info","error":false,"nested":{"level":"error"}}')
  const tokens = name => colors.filter(([type]) => type === name).map(([, a, b]) => text.slice(a, b))
  assert.deepEqual(tokens('time'), ['"13:45"'])
  assert.deepEqual(tokens('path'), ['"file.go:40"'])
  assert.deepEqual(tokens('warn'), ['WARN', 'WARNING'])
  assert.deepEqual(tokens('error'), ['error'])
  assert(tokens('string').includes('"info"'))
})

test('保留订单号、小数位、指数和重复字段', () => {
  const { text, count } = formatLog('{"id":9300165400000012345,"fee":128.00,"fee":1e-6}')
  assert.equal(count, 1)
  assert.equal(text, '{\n  "id": 9300165400000012345,\n  "fee": 128.00,\n  "fee": 1e-6\n}')
})

test('日志前缀、多段对象和数组、引号内的括号', () => {
  const body = JSON.stringify({ msg: 'a"b}][\\', active: false, data: [null, [], {}] })
  const result = formatLog('12:33:07 [INFO] req=' + body + ' res=[{"ok":true}]\n耗时 6ms')
  assert.equal(result.count, 2)
  assert.equal(result.text, [
    '12:33:07 [INFO] req=', JSON.stringify(JSON.parse(body), null, 2),
    'res=', JSON.stringify([{ ok: true }], null, 2), '耗时 6ms',
  ].join('\n'))
  const keys = result.colors.filter(([type]) => type === 'key')
  assert.deepEqual(keys.map(([, start, end]) => result.text.slice(start, end)), ['"msg"', '"active"', '"data"', '"ok"'])
})

test('完整多行 JSON 和整体转义的 JSON 字符串', () => {
  const data = { message: '库存不足', items: [{ sku: 'A-2048' }] }
  const pretty = JSON.stringify(data, null, 2)
  assert.equal(formatLog(pretty).text, pretty)
  assert.equal(formatLog(JSON.stringify(JSON.stringify(data))).text, pretty)
})

test('无有效 JSON 时保留选区，混合内容保留未格式化的部分', () => {
  for (const source of ['  hello\n', '[WARN] {foo}', '{"error":', '  {"bad":1,}  ', 'a'.repeat(2000001)]) {
    const result = formatLog(source)
    assert.equal(result.count, 0)
    assert.equal(result.text, source)
    assert(result.message)
  }
  assert.equal(formatLog('[INFO] {}\n[WARN] {"bad":').text, '[INFO]\n{}\n[WARN] {"bad":')
})

test('SQL 保留字符串里的分号、绑定参数和尾部注释，摘要显示完整表名', () => {
  const { records, sql } = parsePreview("select 'foo;bar' from app.users where id=$1; update users set name=?; -- done")
  assert.equal(sql, 2)
  assert.equal(records[0].summary, 'SELECT · app.users')
  assert.match(records[0].text, /'foo;bar'/)
  assert.match(records[0].text, /\$1/)
  assert.match(records[1].text, /\?[\s\S]*-- done/)
})

test('GORM 里的 JSON 字符串属于 SQL，JSON 日志里的 SQL 单独展示', () => {
  const source = [
    '2026/12/30 09:10:22 /api/users.go:12 SLOW SQL >= 200ms',
    '[0.3s] [rows:2] SELECT \'{"id":3}\' AS payload FROM users',
    '{"query":"SELECT * FROM users WHERE id=?","args":[42],"durationMs":1}',
  ].join('\n')
  const { sql, json, records } = parsePreview(source)
  assert.deepEqual([sql, json], [2, 1])
  const [first, second] = records.filter(r => r.kind === 'SQL')
  assert.deepEqual([first.ms, first.rows, first.slow, first.origin], [300, '2', true, '/api/users.go:12'])
  assert.match(first.text, /'{"id":3}'/)
  assert.doesNotMatch(first.text, /rows|SLOW SQL/)
  assert.equal(second.args, '[42]')
  assert.match(second.text, /\?/)
  assert.deepEqual(parsePreview(source, 'sql').records.map(r => r.kind), ['SQL','ignored','SQL'])
  assert.equal(parsePreview(source, 'json').sql, 0)
})

test('YAML 保留注释、块字符串和多文档，折叠范围使用原文行号', () => {
  const source = ['# deployment', 'kind: Deployment', 'metadata:', '  name: app', '  namespace: dev',
    'data:', '  script: |', '    echo "# test"', '---', 'kind: Service'].join('\n')
  const { yaml, records } = parsePreview(source)
  assert.equal(yaml, 2)
  assert.equal(records[0].summary, 'Deployment · app · dev')
  assert.equal(records[0].lines[2].last, 5)
  assert.equal(records[0].lines[6].last, 8)
  assert.equal(records[1].lines[0].number, 9)
  assert.equal(records.flatMap(r => r.lines.map(l => l.text)).join('\n'), source)
})

test('YAML 显示错误行，普通日志和过大的选区回退原文', () => {
  assert.match(parsePreview('a: [x, y\nb: 2').records[0].issue, /第 2 行/)
  assert.equal(parsePreview('13:45:45 [INFO] log started').records.length, 0)
  assert.equal(parsePreview('SELECT 1;', 'text').records.length, 0)
  assert.match(parsePreview('SELECT 1;'.repeat(1001)).message, /原文/)
})

test('手动 JSON 将首尾和中间的无关日志分组，字段高亮仍对齐，自动模式不折叠上下文', () => {
  const source = 'shell> start\nINFO user {"id":12}\nextra\nother\n[{"ok":true}]\ntail'
  const { records, json } = parsePreview(source, 'json')
  assert.equal(json, 2)
  assert.deepEqual(records.map(r => r.kind), ['ignored', 'JSON', 'ignored', 'JSON', 'ignored'])
  assert.equal(records[2].text, 'extra\nother')
  assert(records.filter(r => r.kind === 'ignored').every(r => r.collapsed))
  assert.equal(JSON.parse(records[1].text).id, 12)
  const [, start, end] = records[1].colors.find(([type]) => type === 'key')
  assert.equal(records[1].text.slice(start, end), '"id"')
  assert(!parsePreview(source).records.some(r => r.kind === 'ignored'))
})

test('手动 SQL 保留换行子句，排除提示符，连续的非 SQL 行只折叠一次', () => {
  const source = 'app> logs\n12:00:00 {"msg":"loading"}\nselect name\nfrom users\nwhere id = ?\napp> done'
  const { records } = parsePreview(source, 'sql')
  assert.deepEqual(records.map(r => r.kind), ['ignored', 'SQL', 'ignored'])
  assert.equal(records[0].text, source.split('\n').slice(0, 2).join('\n'))
  assert.match(records[1].text, /WHERE\s+id = \?/)
  assert.doesNotMatch(records[1].text, /app>/)
  assert.equal(records[2].text, 'app> done')
})

test('手动 YAML 按最外层识别分段，保留脚本、折叠范围和错误行号', () => {
  const source = ['host $ cat demo.yaml', 'kind: ConfigMap','data:', '  run: |', '    SELECT 1;', '    echo ok',
    'some other output', 'kind: Service', 'metadata:', '  name: demo', ' bad: 3', 'host $'].join('\n')
  const { records } = parsePreview(source, 'yaml')
  assert.deepEqual(records.map(r => r.kind), ['ignored', 'YAML', 'ignored', 'YAML', 'ignored'])
  assert.equal(records[1].lines[1].last, 6)
  assert.equal(records[1].lines[3].number, 5)
  assert.match(records[3].issue, /第 11 行/)
})

test('全无匹配时保留原文', () => {
  for (const kind of ['json','sql','yaml']) {
    const output = parsePreview('host $ ls\nnotes.md\nlog.txt', kind)
    assert.equal(output.records.length, 0)
    assert.match(output.message, /原文/)
  }
})

test('逐段复制 JSON 排除日志前后文，保留重复字段、长数字和精度', () => {
  for (const mode of ['auto', 'json']) {
    const { records } = parsePreview('INFO {"n":9007199254740993,"n":12.00}\nresult [true]\nend', mode)
    assert.deepEqual(records.filter(r => r.kind === 'JSON').map(r => r.copyText), [
      '{\n  "n": 9007199254740993,\n  "n": 12.00\n}', '[\n  true\n]',
    ])
  }
})

test('逐份复制 YAML 保留文档分隔符、注释、块文本，排除诊断和无关日志', () => {
  const first = '# config\nkind: ConfigMap\ndata:\n  command: |\n    echo hello\n'
  const second = '---\nkind: Service\nports: [1,'
  const source = 'user $ cat file.yaml\n' + first + second + '\nuser $'
  const docs = parsePreview(source, 'yaml').records.filter(r => r.kind === 'YAML')
  assert(docs[1].issue)
  assert.deepEqual(docs.map(r => r.copyText), [first, second])
})

test('gRPC 前缀保留，内层 JSON 展开并保持原字段精度、重复键和独立复制', () => {
  const body = '{"code":200,"data":{"ids":[9300165400000012345]},"amount":1.20,"amount":1e-4}'
  const response = { level:'info', content: '[gRPC Server Response] Response: ' + body }
  const request = { content: '[gRPC Server Request] Request: [{"id":"A"}]' }
  const input = [response, request].map(x => JSON.stringify(x)).join('\n')
  for (const mode of ['auto', 'json']) {
    const { records, json } = parsePreview(input, mode)
    assert.equal(json, 2)
    const [a, b] = records
    assert(a.text.includes('[gRPC Server Response] Response:'))
    assert(a.text.includes('"code": 200'))
    assert(a.text.includes('9300165400000012345'))
    assert(a.text.includes('"amount": 1.20'))
    assert(a.text.includes('"amount": 1e-4'))
    assert(!a.text.includes('\\"'))
    assert.equal(a.innerJSON, body)
    assert.deepEqual(JSON.parse(a.copyText), response)
    assert.deepEqual(JSON.parse(b.copyText), request)
    assert.deepEqual(JSON.parse(b.innerJSON), [{id:'A'}])
    assert(b.colors.some(([type,i,j]) => type === 'key' && b.text.slice(i,j) === '"id"'))
  }
})

test('只按有效的 JSON 层级解码，支持多层字符串、独立转义片段和数组', () => {
  const raw = JSON.stringify({ path: 'C:\\logs\\2026', pattern: '\\d+\\s', label: 'a"b' })
  const encoded = JSON.stringify(raw)
  const escaped = encoded.slice(1,-1)
  for (const source of [encoded, escaped, JSON.stringify(encoded), 'Response: ' + escaped]) {
    const out = parsePreview(source, 'json').records.find(r => r.kind === 'JSON')
    assert.deepEqual(JSON.parse(out.copyText), JSON.parse(raw))
  }
  for (const content of [raw, encoded, escaped]) {
    const { records } = parsePreview(JSON.stringify({ content }))
    assert.deepEqual(JSON.parse(records[0].text).content, JSON.parse(raw))
    assert.equal(JSON.parse(records[0].copyText).content, content)
  }
  const list = parsePreview('[\n  ' + encoded + '\n]').records[0]
  assert.deepEqual(JSON.parse(list.copyText), [raw])
  assert.deepEqual(JSON.parse(list.text), [JSON.parse(raw)])
  assert.equal(parsePreview('Response: ' + escaped).json, 1)
  assert.equal(parsePreview('Request: [' + escaped + ']').json, 1)
  assert.equal(parsePreview('body: {status: ok}').yaml, 1)
  const two = parsePreview(escaped + '\n' + escaped)
  assert.equal(two.json, 2)
})

test('无效或普通字符串保留原文，展开多个字段不改变外层类型', () => {
  const original = { msg:'[INFO] Response: {"code":', path:'C:\\tmp\\[1]', note:'file[0]', warning:'{invalid}', re:'\\d{2}' }
  const untouched = parsePreview(JSON.stringify(original)).records[0]
  assert.equal(untouched.innerJSON, undefined)
  assert.equal(untouched.text, JSON.stringify(original, null, 2))
  const pair = { a:'{"ok":true}', b:'[1,2]' }
  const view = parsePreview(JSON.stringify(pair)).records[0]
  assert.deepEqual(JSON.parse(view.text), {a:{ok:true}, b:[1,2]})
  assert.deepEqual(JSON.parse(view.copyText), pair)
  assert.equal(view.innerJSON, undefined)
})

test('JSON 按行折叠对象、数组和转义载荷，前缀和字符串内括号不改变范围', () => {
  const inner = { list: [{ id: 1, text: 'a}][b' }, { id: 2 }], empty: [], flags: [true, null] }
  const source = '连接中\nWARN 返回 ' + JSON.stringify({
    content: '[gRPC Server Response] Response: ' + JSON.stringify(inner), done: true,
  })
  for (const mode of ['auto', 'json']) {
    const record = parsePreview(source, mode).records.find(r => r.kind === 'JSON')
    const { lines } = record
    assert.equal(lines.map(l => l.text).join('\n'), record.text)
    assert.deepEqual(lines.filter(l => l.last).map(l => [
      l.text.trim(), lines[l.last - 1].text.trim(), l.last - l.number,
    ]), [
      ['{', '}', 19],
      ['"content": // [gRPC Server Response] Response:', '},', 16],
      ['"list": [', '],', 8],
      ['{', '},', 3], ['{', '}', 2],
      ['"flags": [', ']', 3],
    ])
    for (const line of lines) {
      for (const [, start, end] of line.colors) assert(start >= 0 && start < end && end <= line.text.length)
    }
    const id = lines.find(l => l.text.includes('"id"'))
    assert.deepEqual(id.colors.map(([, a, b]) => id.text.slice(a, b)), ['"id"', '1'])
    assert.deepEqual(JSON.parse(record.innerJSON), inner)
  }
})

test('JSON 记录分别编号，嵌套数组只为非空容器提供折叠', () => {
  const { records } = parsePreview('[[],{},[1,2]]\n{"name":"[demo]"}')
  assert.deepEqual(records.map(r => r.lines[0].number), [1, 1])
  assert.deepEqual(records.map(r => r.lines.filter(l => l.last).map(l => l.last)), [[8, 7], [3]])
})

// Simulate two renderer lifetimes without touching the user's browser storage.
