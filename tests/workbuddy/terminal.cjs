const { test } = require('node:test')
const assert = require('node:assert/strict')
const selection = import('../../plugins/workbuddy/selection.js')

test('selection is read at invocation and preserves whitespace and source', async () => {
  const { readSelection } = await selection
  const terminal = { name: 'web', selection: '  日志一\r\n日志二\r\n' }
  const summary = readSelection(terminal)
  assert.equal(summary.label, 'web · 2 行')
  assert.equal(summary.body, terminal.selection)
  terminal.selection = 'changed'
  assert.equal(readSelection(terminal).body, 'changed')
  assert.throws(() => readSelection({ selection: '   ' }), /选中/)
  assert.throws(() => readSelection(undefined), /选中/)
})

test('WorkBuddy only contributes preview actions and no server views', () => {
  const { contributes } = require('../../plugins/workbuddy/package.json')
  assert.equal(contributes.viewsContainers, undefined)
  assert.equal(contributes.views, undefined)
  for (const menu of ['view/title', 'terminal/context']) {
    assert.deepEqual(contributes.menus[menu].map(item => item.command), ['terminalCopilot.preview'])
  }
  assert.deepEqual(contributes.keybindings.map(item => item.command), ['terminalCopilot.preview'])
  assert.doesNotMatch(JSON.stringify(contributes), /quote|server|SSH|copyPart|copyOriginal|复制/i)
})

test('native preview chooses language without losing numeric spelling or embedded payloads', async () => {
  const { formatSelection } = await import('../../plugins/workbuddy/preview.js')
  const source = '{"id":9300165400000012345,"value":128.00,"payload":"{\\"ok\\":true}"}'
  const preview = formatSelection(source)
  assert.equal(preview.ext, 'json')
  assert.match(preview.text, /9300165400000012345/)
  assert.match(preview.text, /128\.00/)
  assert.equal(JSON.parse(preview.text).payload.ok, true)
  assert.equal(preview.folds.length, 2)
  const yaml = 'service:\n  port: 1234 # example\n'
  assert.equal(formatSelection(yaml).ext, 'yaml')
  assert.equal(formatSelection(yaml).text, yaml)
  const sql = formatSelection('select id from orders where id = 123')
  assert.equal(sql.ext, 'sql')
  assert.match(sql.text, /\nFROM\s+orders/i)
})

test('mixed logs preserve context, focused SQL isolates queries, plain input is lossless', async () => {
  const { formatSelection } = await import('../../plugins/workbuddy/preview.js')
  const input = 'before\n{"sql":"select id from demo","args":[42]}\nafter'
  const log = formatSelection(input)
  assert.equal(log.ext, 'tc-log')
  assert.match(log.text, /before[\s\S]+after$/)
  assert.deepEqual(log.sections.map(s => s.label), ['日志', 'JSON', 'SQL', '日志'])
  const sql = formatSelection(input, 'sql')
  assert.equal(sql.ext, 'sql')
  assert.match(sql.text, /参数  \[42\]/)
  assert.doesNotMatch(sql.text, /before|after/)
  const plain = '   invalid {"unterminated"\r\n'
  assert.equal(formatSelection(plain).text, plain)
})

test('all six JSON, SQL and YAML orderings stay ordered and independently foldable', async () => {
  const { formatSelection } = await import('../../plugins/workbuddy/preview.js')
  const blocks = {
    JSON: '{\n  "id": 42,\n  "active": true\n}',
    SQL: 'select id from orders where id = 42;',
    YAML: '# config\nservice:\n  port: 8080 # HTTP',
  }
  const kinds = Object.keys(blocks)
  for (const first of kinds) for (const second of kinds.filter(k => k !== first)) {
    const order = [first, second, kinds.find(k => k !== first && k !== second)]
    const input = order.map(k => blocks[k]).join('\n')
    const view = formatSelection(input)
    assert.equal(view.ext, 'tc-log')
    assert.deepEqual(view.sections.map(s => s.label), order)
    assert.deepEqual(Array.from(view.text.matchAll(/^(\w+) +\d+ 行$/gm), m => m[1]), order)
    for (const k of kinds) {
      const single = formatSelection(input, k.toLowerCase())
      assert.equal(single.ext, k.toLowerCase())
      const { start } = view.sections.find(s => s.label === k)
      const [, end] = view.folds.find(([line]) => line === start)
      assert.equal(single.text.trim(), view.text.split('\n').slice(start + 1, end + 1).join('\n').trim())
    }
  }
})

test('YAML block contents are never interpreted as extra SQL or JSON segments', async () => {
  const { formatSelection } = await import('../../plugins/workbuddy/preview.js')
  const source = 'config: |\n  select 1;\n  {"id":1}\nselect 2;\n{"id":2}'
  const preview = formatSelection(source)
  assert.deepEqual(preview.sections.map(s => s.label), ['YAML','SQL','JSON'])
  assert.equal(preview.text.split('\n').slice(1, 4).join('\n'), 'config: |\n  select 1;\n  {"id":1}')
})
