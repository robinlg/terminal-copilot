import { runInNewContext } from 'node:vm'
import { mkdtemp, stat, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServerBook } from '../src/host/index.js'
import { sshCommand, launchTerminal, connectionSession, parseSSH, terminalQuoteSummary } from '../src/servers.js'
import { createTiles } from '../src/terminal-tiles.js'
import { balance, layout, leaves, move, prune, split, zone, directions } from '../src/tile-layout.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatLog } from '../src/log.js'
import { findInBuffer } from '../src/terminal-find.js'
import { parsePreview } from '../src/formats.js'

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

test('服务器连接只使用经过校验的主机、用户名和端口，支持 SSH 别名和 IPv6', () => {
  assert.equal(sshCommand({ host: 'db-dev' }), 'ssh db-dev')
  assert.equal(sshCommand({ host: '[2001:db8::1]', user: 'test', port: '2222' }), 'ssh -p 2222 test@2001:db8::1')
  assert.equal(sshCommand({ host: 'example.test', name: '名称 & 分组', port: '0022' }), 'ssh -p 22 example.test')
  for (const host of ['', '-V', 'foo bar', 'host;other', 'host\nother', 'user@server', 'bad:ip', 'http://test']) {
    assert.throws(() => sshCommand({ host }))
  }
  for (const port of ['0', '65536', '2e4', '-1', '22 23']) assert.throws(() => sshCommand({ host: 'app', port }))
  assert.throws(() => sshCommand({ host: 'app', user: '-v' }))
})

test('服务器列表在重启后保留，权限为 0600，不保存密码与其他额外字段，旧版本不能覆盖新记录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dtq-book-'))
  try {
    const book = createServerBook(dir)
    const { revision } = await book({ op: 'list' })
    const added = await book({ op: 'add', revision, data: { host: 'logs', password: 'test', key: 'test', name: '日志', starred: true } })
    const file = join(dir, 'servers.json')
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.doesNotMatch(await readFile(file, 'utf8'), /test|password|key/)
    await assert.rejects(book({ op: 'remove', id: added.items[0].id, revision }), /刷新/)
    assert.deepEqual(await createServerBook(dir)({ op: 'list' }), added)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('更名后兼容旧服务器列表，修改后优先读取新文件并保留旧文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dtq-upgrade-'))
  try {
    const old = join(root, 'dsh-terminal-quote')
    const dir = join(root, 'dsh-terminal')
    const first = await createServerBook(old)({ op: 'add', revision: 0, data: { host: 'logs', name: '日志' } })
    const book = createServerBook(dir, old)
    assert.deepEqual(await book({ op: 'list' }), first)
    const next = await book({ op: 'add', revision: first.revision, data: { host: 'app', name: '应用' } })
    assert.equal(next.items.length, 2)
    assert.deepEqual(await createServerBook(dir, old)({ op: 'list' }), next)
    assert.deepEqual(await createServerBook(old)({ op: 'list' }), first)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('点击连接只会向本次新开的原生标签输入一次，不接管已有、Agent 或切换后的终端', async () => {
  const old = { id: 'old', kind: 'terminal' }
  const fresh = { id: 'new', kind: 'terminal', contentId: 'new-id' }
  let active = old, next = fresh, owner = 'user', phase = 'connected'
  const writes = []
  const ctx = {
    sidebarRight: {
      mounted: { getSnapshot: () => 'test' },
      tabsIn: () => [old], active: () => active, isExpanded: () => true,
      openTab: () => { active = next },
    },
    webTerminals: { view: () => ({
      state: { getSnapshot: () => ({
        phase, writable: phase === 'connected', info: { state: 'running', origin: owner, control: owner },
      }) },
      write: data => writes.push(data), rename: async () => {},
    }) },
  }
  const open = () => launchTerminal(ctx, { host: 'app' }, new AbortController().signal)
  await assert.rejects(launchTerminal(ctx, { host: 'app' }, new AbortController().signal, 'wrong'), /切换/)
  assert.equal(active, old)
  await open()
  next = old
  await assert.rejects(open(), /独立终端/)
  next = fresh
  owner = 'agent'
  await assert.rejects(open(), /不可输入/)
  phase = 'connecting'
  const waiting = open()
  active = old
  await assert.rejects(waiting, /取消连接/)
  assert.deepEqual(writes, ['ssh app\r'])
})

test('分栏拒绝旧会话、原生两栏和错误窗格，只向新终端发一次 SSH', async () => {
  const old = { id: 'old', kind: 'terminal', contentId: 'one' }
  const fresh = { id: 'new', kind: 'terminal', contentId: 'two' }
  let active = old, selected = 'chat', docked = old.id, block = 'budget', opens = 0
  const writes = []
  const ctx = {
    uiSession: { adapter: { current: { getSnapshot: () => ({key: selected}) } } },
    sidebarRight: {
      mounted: { getSnapshot: () => 'chat' }, isExpanded: () => true,
      active: () => active, tabsIn: () => [old],
      openTabs: {
        subscribe: () => () => {},
        getSnapshot: () => [{ ...old, sessionId: 'chat', tabId: old.id }],
      },
      splitBlock: () => block, commandTarget: () => ({ sessionId: 'chat', paneId: 'p', tabId: docked }),
      openTabIn(session, kind, options) {
        assert.equal(session, 'chat')
        assert.equal(kind, 'terminal')
        assert.deepEqual(options, { revealIfOpened: false, paneId: 'p', openMode: 'background-lazy' })
        opens++
        return fresh.id
      },
      float(id) {
        assert.equal(id, fresh.id)
        active = fresh
        if (block === 'fallback') docked = id
      },
    },
    webTerminals: { view: (session, id) => ({
      state: { getSnapshot: () => ({ phase: 'connected', writable: true,
        info: { state: 'running', origin: 'user', control: 'user' } }) },
      write: command => writes.push([session, id, command]), rename: async () => {},
    }) },
  }
  const tiles = createTiles(ctx, () => '', () => {}, () => {})
  const source = { sessionId: 'chat', tabId: 'old', contentId:'one', edge:'bottom', add:tiles.add }
  const open = () => launchTerminal(ctx, {host:'logs'}, new AbortController().signal, 'chat', source)
  await assert.rejects(open(), /布局已变化/)
  selected = 'elsewhere'
  await assert.rejects(open(), /切换/)
  assert.equal(opens, 0)
  selected = 'chat'
  block = 'fallback'
  await assert.rejects(open(), /未发送/)
  assert.deepEqual(writes, [])
  active = old
  docked = old.id
  block = undefined
  await open()
  assert.deepEqual(writes, [['chat', 'new', 'ssh logs\r']])
  tiles.dispose()
})

test('任意四向分栏和拖放后各终端只占一个矩形，关闭后无空洞', () => {
  function check(t, ids) {
    assert.deepEqual(leaves(t).sort(), ids)
    const {panes, dividers} = layout(t, 977, 657)
    assert.equal(dividers.length, ids.length - 1)
    assert.equal(panes.reduce((sum,p) => sum+p.w*p.h, 0), 977*657)
    for (const a of panes) for (const b of panes) if (a !== b)
      assert(a.x+a.w <= b.x || b.x+b.w <= a.x || a.y+a.h <= b.y || b.y+b.h <= a.y)
  }
  for (const edge of directions) {
    const tree = split(split(split('a','a','b',edge),'b','c','bottom'),'a','d','left')
    assert.throws(() => split(tree,'a','e','right'), /四个/)
    check(balance(tree), ['a','b','c','d'])
    for (const target of leaves(tree)) for (const from of leaves(tree)) {
      for (const dir of [...directions,'center']) {
        const moved = move(tree,from,target,dir)
        check(moved, ['a','b','c','d'])
        const ids = ['a','b','c','d'].filter(i => i !== from)
        check(prune(moved, new Set(ids)), ids)
      }
    }
  }
  assert.equal(zone(.5,.5),'center')
  assert.equal(zone(.7,.98),'bottom')
})

test('常用 SSH 登录命令可直接添加，省略端口时沿用配置', () => {
  assert.deepEqual(parseSSH('ssh root@192.0.2.18'), { host: '192.0.2.18', user: 'root', port: '' })
  assert.equal(sshCommand(parseSSH('ssh my-work')), 'ssh my-work')
  assert.equal(sshCommand(parseSSH('root@dev')), 'ssh root@dev')
  for (const input of ['ssh -p 2222 ops@db', 'ops@db:2222', 'ssh -l ops -p2222 db', 'ssh ops@db -p 2222']) {
    assert.equal(sshCommand(parseSSH(input)), 'ssh -p 2222 ops@db')
  }
  assert.equal(sshCommand(parseSSH('ops@[2001:db8::5]:2222')), 'ssh -p 2222 ops@2001:db8::5')
})

test('SSH 快速输入拒绝额外命令、任意选项和不明确的端口或用户', () => {
  for (const input of ['ssh ', '   ', 'ssh host extra', 'ssh host\nother', 'ssh -p 2222 user@host:22',
    'ssh -l a b@host', 'ssh user@host;other', 'ssh -o anything host', 'ssh host:70000', 'ssh -p']) {
    assert.throws(() => parseSSH(input), input)
  }
})

test('忽略已移除的旧入口和连接偏好，保留服务器与背景', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dtq-background-'))
  try {
    const { writeFile } = await import('node:fs/promises')
    const items = [{ id: 'one', host: 'dev', name: '开发机', starred: true }]
    await writeFile(join(dir, 'servers.json'), JSON.stringify({ items, revision: 9, sidebar: false, globalSettings: false, connectionMode: "new" }))
    const book = createServerBook(dir)
    const initial = await book({ op: 'list' })
    assert.equal(initial.background, 'air')
    for (const key of ['sidebar','globalSettings','connectionMode']) assert(!Object.hasOwn(initial, key))
    await assert.rejects(book({ op: 'background', revision: 9, data: 'invalid' }), /未知/)
    const updated = await book({ op: 'background', revision: 9, data: 'warm' })
    assert.deepEqual(initial.items, updated.items)
    await book({ op: 'edit', id: 'one', revision: 10, data: { ...items[0], name: 'dev' } })
    const restored = await createServerBook(dir)({ op: 'list' })
    assert.equal(restored.background, 'warm')
    for (const key of ['sidebar','globalSettings','connectionMode']) assert(!Object.hasOwn(restored, key))
    assert.equal(restored.items[0].name, 'dev')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('旧服务器迁移后仅调整左栏顺序，隐藏和删除都会清理左栏', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dtq-order-'))
  try {
    const { writeFile } = await import('node:fs/promises')
    const items = ['a', 'b', 'hidden', 'c'].map(id => ({ id, host: id, starred: id !== 'hidden' }))
    await writeFile(join(dir, 'servers.json'), JSON.stringify({ items, revision: 0 }))
    const book = createServerBook(dir)
    const initial = await book({ op: 'list' })
    assert.deepEqual(initial.pins, ['a', 'b', 'c'])
    await assert.rejects(book({ op: 'move', id: 'a', data: 'hidden', revision: 0 }), /左侧栏/)
    await book({ op: 'move', id: 'c', data: 'a', revision: 0 })
    const moved = await createServerBook(dir)({ op: 'list' })
    assert.deepEqual(moved.pins, ['c', 'a', 'b'])
    assert.deepEqual(moved.items, initial.items)
    const hidden = await book({ op: 'edit', id: 'a', data: { ...items[0], showInSidebar: false }, revision: 1 })
    assert.deepEqual(hidden.pins, ['c', 'b'])
    assert.equal(hidden.items.length, 4)
    const removed = await book({ op: 'remove', id: 'c', revision: 2 })
    assert.deepEqual(removed.pins, ['b'])
    assert(!JSON.stringify(removed).includes('starred'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('从首页连接只复用没有草稿或其他终端网页的空白会话', async () => {
  const summary = { blank: true, running: false }
  const tabs = [{ kind: 'terminal-servers' }]
  const ctx = {
    sidebarRight: { mounted: { getSnapshot: () => 'original' }, tabsIn: () => tabs },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'original' }) } } },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'w', sessionIds: ['original'] }] }) } },
    sessions: {
      list: { getSnapshot: () => ({ byId: { original: summary } }) },
      create: async () => 'separate',
    },
  }
  const connect = async (empty = true) =>
    (await connectionSession(ctx, new AbortController().signal, () => empty)).session
  assert.equal(await connect(), 'original')
  assert.equal(await connect(false), 'separate')
  summary.running = true
  assert.equal(await connect(), 'separate')
  summary.running = false
  summary.blank = false
  assert.equal(await connect(), 'separate')
  summary.blank = true
  for (const kind of ['terminal', 'browser', 'work-browser-web']) {
    tabs.push({ kind })
    assert.equal(await connect(), 'separate')
    tabs.pop()
  }
})

test('独立会话在原工作区新建，工作区不确定时不借用其他工作区', async () => {
  let selected = 'old', createdId = 'fresh'
  const calls = []
  const ctx = {
    sidebarRight: { mounted: { getSnapshot: () => selected } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: selected }) } } },
    workspaces: { list: { getSnapshot: () => ({ items: [
      { workspaceId: 'recent', sessionIds: ['other'] },
      { workspaceId: 'original', sessionIds: ['old'] },
    ] }) } },
    sessions: {
      list: { getSnapshot: () => ({ byId: { other: { updatedAt: 10 }, old: { updatedAt: 1 } } }) },
      create: async args => { calls.push(args); return createdId },
    },
  }
  const connect = () => connectionSession(ctx, new AbortController().signal, () => true)
  assert.equal((await connect()).session, 'fresh')
  assert.deepEqual(calls.splice(0), [{ workspaceId: 'original' }])
  selected = undefined
  await assert.rejects(connect(), /工作区/)
  selected = 'unlisted'
  await assert.rejects(connect(), /工作区/)
  assert.equal(calls.length, 0)
  selected = 'old'
  createdId = 'other'
  await assert.rejects(connect(), /独立会话/)
  ctx.sessions.create = async () => { selected = 'other'; return 'fresh' }
  await assert.rejects(connect(), /取消/)
  assert.deepEqual(calls, [{ workspaceId: 'original' }])
})

test('终端引用按会话和终端取名，不从内容推断或改写日志', async () => {
  const tab = { id: 'tab', kind: 'terminal', contentId: 't' }
  const infos = {
    a: { title: 'zsh', origin: 'user', shell: { name: 'zsh' }, state: 'running', control: 'user' },
    b: { title: '192.0.2.22', origin: 'user' },
    c: { title: '订单服务', origin: 'agent' },
    d: { title: '订单服务', origin: 'user' },
    e: { title: 'zsh', origin: 'user', shell: { name: 'zsh' } },
  }
  const views = Object.fromEntries(Object.entries(infos).map(([key, info]) => [key, {
    state: { getSnapshot: () => ({ info, writable: true, phase: 'connected' }) },
    rename: async () => {}, write: () => {},
  }]))
  let launched = false
  const ctx = {
    sidebarRight: {
      tabsIn: () => launched ? [tab] : [], mounted: { getSnapshot: () => 'a' },
      openTab: () => { launched = true }, active: () => tab, isExpanded: () => true,
    },
    webTerminals: { view: session => views[session] },
  }
  await launchTerminal(ctx, { name: '日志中心', host: 'orders.example.invalid' }, new AbortController().signal)
  const text = 'ssh root@198.51.100.45\nERROR 192.0.2.22\n'
  const items = ['192.0.2.22', '订单服务', 'zsh'].map(name => ({ name }))
  const summary = id => terminalQuoteSummary(ctx, id, 'tab', text, items)
  assert.deepEqual(summary('a'), { label: '日志中心 · 2 行', title: '终端选区 · 日志中心', detail: '2 行', body: text })
  assert.equal(summary('b').label, '…2.22 · 2 行')
  assert.equal(summary('b').title, '终端选区 · 192.0.2.22')
  const second = { name: '192.0.2.22', number: 2, contentId: 't' }
  assert.deepEqual(terminalQuoteSummary(ctx, 'b', 'tab', text, items, second), {
    label: '…2.22 #2 · 2 行', title: '终端选区 · 192.0.2.22 #2', detail: '2 行', body: text,
  })
  assert.deepEqual(terminalQuoteSummary(ctx, 'b', 'tab', text, items, { ...second, contentId: 'closed' }), summary('b'))
  items.push({ name: '127.1.2.22' })
  assert.equal(summary('b').label, '…0.2.22 · 2 行')
  items.push({ name: '127.0.2.22' })
  assert.equal(summary('b').label, '192.0.2.22 · 2 行')
  assert.equal(summary('c').label, '终端 · 2 行')
  assert.equal(summary('d').label, '订单服务 · 2 行')
  assert.equal(summary('e').label, '终端 · 2 行')
  assert.equal(terminalQuoteSummary(ctx, 'a', 'unknown', text, items).label, '终端 · 2 行')
  infos.d.title = 'production-orders-service-01'
  items.push({ name: infos.d.title })
  assert.equal(summary('d').label, 'producti…ce-01 · 2 行')
  assert.equal(summary('d').title, '终端选区 · production-orders-service-01')
})

test('终端搜索按字面匹配，区分自动换行、真实换行、大小写和重复位置', () => {
  const rows = ['a.bR', 'owab', 'cABC', 'aaaa'].map((text, i) => ({
    isWrapped: i === 1, translateToString: () => text,
  }))
  const buffer = { length: rows.length, getLine: n => rows[n] }
  const search = (q, exact = false) => findInBuffer(buffer, 4, q, exact)
  assert.deepEqual(search('row'), [{ from: 3, to: 6 }])
  assert.deepEqual(search('row', true), [])
  assert.deepEqual(search('abc'), [{ from: 9, to: 12 }])
  assert.deepEqual(search('aa'), [{ from: 12, to: 14 }, { from: 14, to: 16 }])
  assert.deepEqual(search('a.b'), [{ from: 0, to: 3 }])
  assert.deepEqual(search('.*'), [])
  assert.deepEqual(search(''), [])
})

test('终端查找处理宽字符换行占位、组合字符和 emoji 的实际列宽', () => {
  const rows = [
    ['a', 'b', 'c', ''],
    ['中', null, 'e\u0301', 'a'],
    ['🙂', null, 'b', 'c'],
  ].map((cells, i) => ({
    isWrapped: i > 0, translateToString: () => cells.map(s => s === null ? '' : s || ' ').join(''),
    getCell: col => ({
      getWidth: () => cells[col] === null ? 0 : cells[col+1] === null ? 2 : 1,
      getChars: () => cells[col] || '',
    }),
  }))
  const buffer = { length: rows.length, getLine: n => rows[n] }
  const search = q => findInBuffer(buffer, 4, q, false)
  assert.deepEqual(search('c中'), [{ from: 2, to: 6 }])
  assert.deepEqual(search('e\u0301a🙂'), [{ from: 6, to: 10 }])
  assert.deepEqual(search('bc'), [{ from: 1, to: 3 }, { from: 10, to: 12 }])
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
test('重启只归档已确认的专属会话，保护刷新、置顶、运行中和其他工作标签', async () => {
  const storage = () => {
    const data = new Map()
    return { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }
  }
  function store(value) {
    const listeners = new Set()
    return {
      getSnapshot: () => value,
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      update() { for (const fn of listeners) fn() },
    }
  }
  const env = { sessionStorage: storage(), localStorage: storage() }
  const source = await readFile(new URL('../src/tab-archive.js', import.meta.url), 'utf8')
  const create = runInNewContext(source.replace('export function tabArchive', 'function tabArchive') + '\ntabArchive', env)
  const managed = ['old', 'missing', 'pinned', 'busy', 'changed', 'done', 'closed']
  const all = [...managed, 'ordinary']
  const tabs = all.map(sessionId => ({ sessionId, kind: 'terminal', contentId: 'sidebar://terminal/' + sessionId }))
  const inventory = store(tabs)
  const byId = Object.fromEntries(all.map(id => [id, { running: id === 'busy' }]))
  const sessions = store({ byId, phase: 'ready' })
  const workspaces = store({
    items: [{ workspaceId: 'w', sessionIds: all }], pinnedSessionIds: ['pinned'],
    archivedSessionIds: ['done'], phase: 'ready',
  })
  const calls = []
  const start = () => create({
    sidebarRight: { openTabs: inventory }, sessions: { list: sessions }, workspaces: { list: workspaces },
    uiSession: { adapter: { current: store({ key: 'ordinary' }) } },
    uiWorkspace: { archiveSession: async (...args) => calls.push(args) },
  }, 'dsh-terminal.managed-tabs', () => {}, () => {})
  const flush = () => new Promise(resolve => setImmediate(resolve))
  let plugin = start()
  for (const id of managed) plugin.track(id)
  plugin.dispose()
  plugin = start()
  await flush()
  assert.deepEqual(calls, [])
  tabs.splice(tabs.findIndex(t => t.sessionId === 'closed'), 1)
  inventory.update()
  await flush()
  assert.deepEqual(calls, [['closed']])
  plugin.dispose()
  env.sessionStorage = storage()
  sessions.getSnapshot().phase = workspaces.getSnapshot().phase = 'pending'
  tabs.splice(tabs.findIndex(t => t.sessionId === 'missing'), 1)
  tabs.find(t => t.sessionId === 'changed').contentId = 'different'
  plugin = start()
  sessions.getSnapshot().phase = 'ready'
  sessions.update()
  await flush()
  assert.equal(calls.length, 1)
  workspaces.getSnapshot().phase = 'ready'
  workspaces.update()
  await flush()
  assert.deepEqual(calls, [['closed'], ['old'], ['missing']])
  plugin.dispose()
  byId.busy.running = false
  workspaces.getSnapshot().pinnedSessionIds = []
  workspaces.getSnapshot().archivedSessionIds = []
  plugin = start()
  await flush()
  plugin.dispose()
  assert.equal(calls.length, 3)
})
