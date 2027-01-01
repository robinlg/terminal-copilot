const { test } = require('node:test')
const assert = require('node:assert/strict')
const preview = import('../../plugins/workbuddy/preview.js')

test('nested JSON containers fold independently of strings, empty nodes and neighbouring sections', async () => {
  const { formatSelection } = await preview
  const text = '{"data":[{"meta":{"name":"} ]"},"empty":[]},{}]}'
  const single = formatSelection(text)
  assert.deepEqual(single.folds, [[0,10],[1,9],[2,7],[3,5]])
  const mixed = formatSelection('hello\n' + text + '\nSELECT 1;')
  assert.deepEqual(mixed.folds, [[0,1],[3,14],[4,14],[5,13],[6,11],[7,9],[16,17]])
  assert.doesNotMatch(mixed.text, /复制|折叠|展开/)
  assert(!('parts' in mixed))
  assert.equal(formatSelection('['.repeat(70) + '0' + ']'.repeat(70)).folds.length, 70)
})

test('YAML folding uses parser boundaries for mappings, lists, siblings and literal blocks', async () => {
  const { formatSelection } = await preview
  const yaml = ['service:', '  endpoints:', '    - name: api', '      config:', '        port: 8080',
    '    - name: worker', '      script: |', '        echo hi', '        echo bye', '  enabled: true'].join('\n')
  const ranges = [[0,9],[1,8],[2,4],[3,4],[5,8],[6,8]]
  assert.deepEqual(formatSelection(yaml).folds, ranges)
  const mixed = formatSelection('prefix\r\n' + yaml + '\r\nend')
  assert.deepEqual(mixed.folds, [[0,1], [3,13], ...ranges.map(pair => pair.map(n => n + 4)), [15,16]])
  assert.deepEqual(formatSelection('prefix\n' + yaml + '\nend', 'yaml').folds, ranges)
  const list = 'items:\n  - |\n    abc\n    def\n  -\n    config:\n      port: 8080'
  assert.deepEqual(formatSelection(list).folds, [[0,6], [1,3], [4,6], [5,6]])
  assert.deepEqual(formatSelection('items:\n  -\n  - name: foo\n    age: 1').folds, [[0,3], [2,3]])
})

test('standalone YAML preserves offsets across leading blanks, comments and document breaks', async () => {
  const { formatSelection } = await preview
  const yaml = '\n# config\na:\n  b:\n    x: 42\n---\nc:\n  y: 1\n'
  const result = formatSelection(yaml)
  assert.equal(result.text, yaml)
  assert.deepEqual(result.folds, [[2,4],[3,4],[6,7]])
  assert.deepEqual(formatSelection('a:\n  b: 2\nhello\nc:\n  d: 4', 'yaml').folds, [[0,1],[2,3]])
})

test('folding defaults apply only to the three preview languages', () => {
  const { configurationDefaults } = require('../../plugins/workbuddy/package.json').contributes
  assert.deepEqual(Object.keys(configurationDefaults).sort(), ['[terminal-copilot-json]', '[terminal-copilot-log]', '[terminal-copilot-yaml]'])
  for (const settings of Object.values(configurationDefaults)) assert.equal(settings['editor.showFoldingControls'], 'always')
})
