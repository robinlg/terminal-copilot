const fs = require('node:fs')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')
module.exports = async function verify({ chromium, root, dir, child }) {
  let browser, page
  try {
    const portFile = dir + '/DevToolsActivePort'
    for (let i = 0; i < 100 && !fs.existsSync(portFile) && child.exitCode === null; i++) await wait(200)
    const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0])
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
    for (let i = 0; i < 60; i++) {
      for (const p of browser.contexts()[0].pages()) {
        if (await p.locator('[data-sidebar-right-expand]').count() ||
            await p.getByRole('button', { name: '继续', exact: true }).isVisible()) page = p
      }
      if (page) break
      await wait(300)
    }
    assert(page, '未找到隔离会话')
    page.setDefaultTimeout(6000)
    page.on('pageerror', e => console.log(e.message))
    const next = page.getByRole('button', { name: '继续', exact: true })
    if (await next.isVisible()) await next.click()
    if (process.argv.includes('--connections-only')) return await require('./verify-connections.cjs')(page, root)
    if (process.argv.includes('--settings-only')) return await require('./verify-plugin-settings.cjs')(page, root)
    if (process.argv.includes('--find-only')) return await require('./verify-find.cjs')(page, root)
    await require('./verify-servers.cjs')(page, root)
    if (process.argv.includes('--servers-only')) return
    await require('./verify-find.cjs')(page, root)
    const editor = page.locator('[contenteditable=true]:visible').first()
    const term = page.locator('.xterm:visible').first()
    const rows = term.locator('.xterm-rows > div')
    await rows.first().waitFor()
    await wait(800)
    await editor.click()
    const question = '服务为什么启动失败？'
    await page.keyboard.insertText(question)
    await term.click()
    const text = [
      'INFO   正在启动 web 服务',
      'INFO   加载配置 ./config.yaml',
      'ERROR  listen tcp :8080: address already in use',
      'ERROR  服务启动失败',
      'Process exited with code 1',
    ].join('\n')
    await page.keyboard.insertText("PS1='$ '; clear; printf '" + text.replaceAll('\n', '\\n') + "\\n'")
    await page.keyboard.press('Enter')
    await wait(700)
    const start = rows.filter({ hasText: /^INFO\s+正在启动/ }).first()
    const end = rows.filter({ hasText: /^Process exited/ }).first()
    const a = await start.boundingBox()
    const b = await end.boundingBox()
    const button = page.locator('[data-terminal-quote]')
    const cards = editor.locator('[data-composer-quote]')
    await page.mouse.move(a.x + 1, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + 260, b.y + b.height / 2, { steps: 12 })
    await page.mouse.up()
    await button.waitFor()
    assert.equal(await cards.count(), 0)
    await page.screenshot({ path: root + '/selection.png', clip: {
      x: a.x - 8, y: a.y - 8, width: 430, height: b.y - a.y + b.height + 64,
    } })
    await button.click()
    await cards.first().waitFor()
    const chip = cards.locator('[data-terminal-copilot-card]')
    async function checkCaret() {
      await editor.press('End')
      const offset = await chip.evaluate(el => {
        const selection = window.getSelection()
        if (!selection.isCollapsed || !el.closest('[contenteditable=true]').contains(selection.anchorNode))
          throw Error('未找到输入框光标')
        const caret = selection.getRangeAt(0).getBoundingClientRect()
        if (!caret.height) throw Error('光标没有可测量的高度')
        const card = el.getBoundingClientRect()
        return card.y + card.height / 2 - (caret.y + caret.height / 2)
      })
      assert(Math.abs(offset) <= 0.5, '光标与卡片中心相差 ' + offset + 'px')
      console.log('PASS · 卡片和光标中心偏差', offset, 'CSS px')
    }
    await chip.waitFor()
    const label = chip.getByRole('button', { name: '查看终端选区 · 本地终端 #2 · 5 行' })
    await label.waitFor()
    assert.equal(await chip.evaluate(el => getComputedStyle(el).borderRadius), '7px')
    assert.equal((await chip.boundingBox()).height, 24)
    assert((await chip.boundingBox()).width < 165)
    assert((await chip.locator('button').boundingBox()).x > (await label.boundingBox()).x)
    assert.equal((await label.locator('span').last().boundingBox())?.width ?? 0, 0)
    assert.equal(await cards.count(), 1)
    assert.equal(await cards.locator('[data-quote-preview-text] > span').last().textContent(), text)
    assert((await editor.textContent()).includes(question))
    await checkCaret()
    await page.screenshot({ path: root + '/draft.png' })
    assert.equal(await page.getByRole('button', { name: '允许服务器排查' }).count(), 0)
    const box = await editor.boundingBox()
    await page.screenshot({ path: root + '/card.png', clip: {
      x: box.x - 26, y: box.y - 22, width: box.width + 52, height: box.height + 88,
    } })
    await cards.hover()
    const preview = page.locator('[data-quote-popover]:visible')
    await preview.waitFor()
    assert((await preview.textContent()).includes(text))
    await wait(300)
    const popup = await preview.boundingBox()
    await page.screenshot({ path: root + '/preview.png', clip: {
      x: box.x - 26, y: box.y - 22, width: Math.max(box.width, popup.x + popup.width - box.x) + 52,
      height: popup.y + popup.height - box.y + 46,
    } })
    await label.click()
    const details = page.getByRole('dialog', { name: '本地终端 #2 · 5 行' })
    await details.waitFor()
    assert.equal(await details.locator('pre').textContent(), text)
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'detached' })
    await cards.locator('button').click()
    await cards.waitFor({ state: 'detached' })
    await page.keyboard.press('Meta+z')
    await label.waitFor()
    await cards.locator('button').click()
    await cards.waitFor({ state: 'detached' })
    assert.equal((await editor.textContent()).trim(), question)
    console.log('PASS · 原生终端、多行中文、引用、预览、移除、保留草稿')
    const previewButton = page.getByRole('button', { name: '智能预览' })
    const dialog = page.getByRole('dialog', { name: '智能预览' })
    const code = dialog.locator('pre')
    async function showLog(log) {
      await term.click()
      await page.keyboard.insertText("clear; printf '%s\\n' " + log.split('\n').map(line => "'" + line.replaceAll("'", "'\\''") + "'").join(' ') + " 'END'")
      await page.keyboard.press('Enter')
      await rows.filter({ hasText: /^END\s*$/ }).first().waitFor()
      await wait(200)
      const top = await rows.first().boundingBox()
      const end = await rows.filter({ hasText: /^END\s*$/ }).first().boundingBox()
      await page.mouse.move(top.x + 1, top.y + top.height / 2)
      await page.mouse.down()
      await page.mouse.move(end.x + end.width - 5, end.y - top.height / 2, { steps: 10 })
      await page.mouse.up()
      await button.waitFor()
      await previewButton.click()
      await dialog.waitFor()
    }
    // Inspect the clipboard payload without modifying the system clipboard.
    async function copied(kind, index, deny = false) {
      const button = dialog.getByRole('button', { name: '复制 ' + kind, exact: true }).nth(index)
      await page.evaluate(deny => Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: async text => {
          if (deny) throw Error('Clipboard unavailable')
          window.testCopy = text
        } },
      }), deny)
      try {
        await button.click()
        if (deny) {
          const field = dialog.locator('.dtq-manual-copy')
          const selected = await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))
          await field.blur()
          assert.equal(await field.count(), 0)
          return selected
        }
        assert.equal(await button.textContent(), '已复制')
        return await page.evaluate(() => window.testCopy)
      } finally {
        await page.evaluate(() => { delete navigator.clipboard; delete window.testCopy })
      }
    }
    const log = [
      '09:42:16.105 [INFO] checkout.request {"orderId":9300165400000012345,"amount":128.00,"currency":"CNY","items":[{"sku":"A-2048","qty":2}]}',
      '09:42:16.186 [WARN] checkout.response {"orderId":9300165400000012345,"success":false,"error":{"code":"OUT_OF_STOCK","message":"库存不足"},"elapsedMs":81,"level":"error"}',
    ].join('\n')
    await showLog(log)
    assert.equal(await dialog.locator('.dtq-info').textContent(), '已识别 2 段 JSON')
    assert.match((await code.locator('.dtq-line-text').allTextContents()).join('\n'), /\n  "orderId": 9300165400000012345,\n  "amount": 128\.00,/)
    const palette = dialog.getByRole('combobox', { name: '预览配色' })
    assert.equal(await palette.inputValue(), 'mist')
    await dialog.screenshot({ path: root + '/json.png' })
    const metrics = await page.context().newCDPSession(page)
    try {
      for (const [width, height] of [[1920, 1080], [2560, 1440], [800, 600], [500, 500]]) {
        await metrics.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
        await page.waitForFunction(width => innerWidth === width, width)
        const box = await dialog.boundingBox()
        assert(Math.abs(box.width - Math.min(width * 0.94, Math.max(820, width * 0.8))) < 1)
        assert(Math.abs(box.height - Math.min(height * 0.92, Math.max(640, height * 0.85))) < 1)
        assert(Math.abs(box.x * 2 + box.width - width) < 2)
        assert(Math.abs(box.y * 2 + box.height - height) < 2)
        assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
        assert((await code.boundingBox()).height > 100)
        console.log('PASS · 智能预览', width, height, '→', box.width, box.height)
        if (width === 1920 || width === 500) await page.screenshot({ path: root + '/preview-' + width + '.png' })
      }
    } finally {
      await metrics.send('Emulation.clearDeviceMetricsOverride')
      await metrics.detach()
    }
    await palette.click()
    await wait(200)
    await page.screenshot({ path: root + '/picker.png' })
    await page.keyboard.press('Escape')
    await dialog.waitFor()
    const search = dialog.getByRole('textbox')
    for (const chord of ['Control+f', 'Meta+f']) {
      await palette.focus()
      await page.keyboard.press(chord)
      assert(await search.evaluate(el => document.activeElement === el))
      assert.equal(await page.locator('.dtq-find').count(), 0)
    }
    const folds = code.locator('.dtq-fold')
    const states = () => folds.evaluateAll(list => list.map(el => el.getAttribute('aria-expanded') === 'true'))
    const collapse = dialog.getByRole('button', { name: '全部折叠' })
    const expand = dialog.getByRole('button', { name: '全部展开' })
    assert.deepEqual(await states(), [true, true])
    await folds.first().click()
    assert.deepEqual(await states(), [false, true])
    const firstCopy = await copied('JSON', 0)
    assert.match(firstCopy, /^\{\n  "orderId": 9300165400000012345,\n  "amount": 128\.00,/)
    assert.equal(JSON.parse(firstCopy).currency, 'CNY')
    assert.equal(JSON.parse(await copied('JSON', 1)).error.message, '库存不足')
    assert.deepEqual(await states(), [false, true])
    assert.equal(await code.locator('.dtq-body').first().isVisible(), false)
    await dialog.getByRole('button', { name: '原文' }).click()
    assert.equal(await code.textContent(), log)
    assert.equal(await collapse.isVisible(), false)
    await dialog.getByRole('button', { name: '格式化' }).click()
    assert.deepEqual(await states(), [false, true])
    await collapse.click()
    assert.deepEqual(await states(), [false, false])
    await search.fill('orderId')
    assert.deepEqual(await states(), [true, false])
    await search.press('Enter')
    assert.deepEqual(await states(), [false, true])
    await search.fill('')
    assert.deepEqual(await states(), [false, false])
    await expand.click()
    assert.deepEqual(await states(), [true, true])
    console.log('PASS · 单段、批量折叠、切换原文保持折叠、搜索临时展开及恢复')
    await search.fill('orderId')
    await search.press('Enter')
    assert.equal(await dialog.locator('.dtq-counter').textContent(), '2/2')
    const before = await code.evaluate(el => el.scrollTop)
    for (const [value, bg] of Object.entries({
      paper: 'rgb(252, 248, 239)', violet: 'rgb(30, 29, 36)', classic: 'rgb(248, 249, 252)',
      mist: 'rgb(247, 249, 252)', night: 'rgb(16, 27, 44)',
    })) {
      await palette.selectOption(value)
      assert.equal(await code.evaluate(el => getComputedStyle(el).backgroundColor), bg)
      assert.equal(await code.evaluate(el => el.scrollTop), before)
      assert.equal(await dialog.locator('.dtq-counter').textContent(), '2/2')
    }
    await page.emulateMedia({ colorScheme: 'light' })
    assert.equal(await dialog.getAttribute('data-palette'), 'night')
    await palette.selectOption('system')
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      const expected = colorScheme === 'light' ? 'mist' : 'night'
      await page.locator('dialog.dtq-preview[data-palette=' + expected + ']').waitFor()
    }
    await dialog.screenshot({ path: root + '/night.png' })
    assert.equal(await page.evaluate(() => localStorage.getItem('terminal-copilot.palette.v1')), 'system')
    await dialog.getByRole('button', { name: '原文' }).click()
    assert.equal(await code.textContent(), log)
    await dialog.getByRole('button', { name: '格式化' }).click()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const examples = [
      ['info', '开始处理订单'], ['debug', '加载商品信息'], ['info', '校验库存'],
      ['error', '库存不足，订单未提交'], ['warn', '准备重新获取库存'], ['info', '请求结束'],
    ].map(([level, content], i) => JSON.stringify({
      '@timestamp': '2026-12-30T13:45:4' + i + '.105+08:00', caller: 'order/service.go:' + (250 + i),
      level, content, traceId: 'req-9205', elapsedMs: 15 + i,
    }))
    await showLog(examples.join('\n'))
    await palette.selectOption('violet')
    await collapse.click()
    await folds.nth(3).click()
    assert.deepEqual(await states(), [false, false, false, true, false, false])
    await page.mouse.move(10, 10)
    await wait(200)
    await dialog.screenshot({ path: root + '/folds.png' })
    await palette.click()
    await wait(250)
    await page.screenshot({ path: root + '/palette.png', clip: await dialog.boundingBox() })
    await page.keyboard.press('Escape')
    await palette.selectOption('system')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await showLog('WARN {"incomplete":')
    assert.equal(await palette.inputValue(), 'system')
    assert.equal(await dialog.getAttribute('data-palette'), 'night')
    await page.emulateMedia({ colorScheme: null })
    console.log('PASS · 五套配色、实时跟随系统、保存偏好、切换时保留搜索和滚动位置')
    assert.equal(await code.textContent(), 'WARN {"incomplete":')
    assert(await dialog.getByRole('button', { name: '格式化' }).isDisabled())
    await dialog.getByRole('button', { name: '关闭预览' }).click()
    assert.equal(await cards.count(), 0)
    assert.equal((await editor.textContent()).trim(), question)
    console.log('PASS · 多段日志、长数字、搜索、原文切换、Esc、残缺 JSON、预览不改变草稿')
    const kind = dialog.getByRole('combobox', { name: '内容格式' })
    const close = dialog.getByRole('button', { name: '关闭预览' })
    const response = { code: 200, data: { list: [
      { id: 69, name: '订单服务', tags: [] }, { id: 53, name: '库存服务', tags: ['api'] },
    ] }, msg: 'success' }
    const grpc = [
      JSON.stringify({ '@timestamp':'2026-12-30T16:52:15.312+08:00', level:'info', caller:'server/log.go:59',
        content:'[gRPC Server Response] Response: ' + JSON.stringify(response) }),
      JSON.stringify({ level:'info', content:'[gRPC Server Request] Request: {"requestId":"sample-001","sid":"ui-test"}' }),
    ].join('\n')
    await showLog(grpc)
    await palette.selectOption('mist')
    const bodies = code.locator('.dtq-record[data-kind=JSON] .dtq-body')
    assert.equal(await bodies.count(), 2)
    assert.match(await bodies.first().textContent(), /"code": 200/)
    assert.doesNotMatch(await bodies.first().textContent(), /\\"/)
    const lines = bodies.first().locator('.dtq-line')
    const branch = pattern => lines.filter({ hasText: pattern }).locator('.dtq-branch')
    const list = branch(/"list":/)
    const item = branch(/^ +\{$/).first()
    const order = lines.filter({ hasText: '订单服务' })
    const stock = lines.filter({ hasText: '库存服务' })
    await item.click()
    assert(!await order.isVisible())
    assert(await stock.isVisible())
    await page.mouse.move(10, 10)
    await dialog.screenshot({ path: root + '/nested-json.png' })
    await list.click()
    assert(!await stock.isVisible())
    assert(await lines.filter({ hasText: 'success' }).isVisible())
    await search.fill('订单服务')
    assert(await order.isVisible())
    await search.fill('')
    assert(!await stock.isVisible())
    await dialog.getByRole('button', { name: '原文' }).click()
    await dialog.getByRole('button', { name: '格式化' }).click()
    assert.equal(await list.getAttribute('aria-expanded'), 'false')
    await list.click()
    assert(!await order.isVisible())
    assert(await stock.isVisible())
    await branch(/"content":/).click()
    assert(!await list.isVisible())
    assert.deepEqual(JSON.parse(await copied('内层 JSON', 0)), response)
    assert.deepEqual(JSON.parse(await copied('JSON', 0)), JSON.parse(grpc.split('\n')[0]))
    await kind.selectOption('json')
    await collapse.click()
    await search.fill('库存服务')
    assert(await stock.isVisible())
    assert(!await order.isVisible())
    await search.fill('')
    await expand.click()
    assert(await order.isVisible())
    await collapse.click()
    await search.fill('sample-001')
    assert.deepEqual(await states(), [false, true])
    await search.fill('')
    await dialog.getByRole('button', { name: '原文' }).click()
    assert.equal(await code.textContent(), grpc)
    await close.click()
    console.log('PASS · gRPC 请求和响应内层 JSON 展开、两种复制、搜索及原文无损')
    const mixed = [
      '13:45:45.105 {"level":"info","content":"收到审批列表查询请求"}',
      '2026/12/30 13:45:45 /workspace/approve.go:256 SLOW SQL >= 200ms',
      "[328ms] [rows:12] select a.id, a.tx_status, o.name from approve_operate a join organizations o on o.id = a.org_id where a.tx_status = 'pending' and a.org_id = 1024 order by a.created_at desc limit 20",
      '{"caller":"user.go:81","sql":"SELECT id, display_name FROM users WHERE id = ?","args":[8501],"elapsedMs":8,"rows":1}',
    ].join('\n')
    await showLog(mixed)
    await palette.selectOption('mist')
    const queries = code.locator('.dtq-statement')
    assert.equal(await queries.count(), 2)
    assert.match(await code.textContent(), /慢查询328 ms/)
    assert.match(await queries.first().textContent(), /WHERE\s+a.tx_status = 'pending'/)
    await dialog.screenshot({ path: root + '/mixed-log.png' })
    await dialog.getByRole('button', { name: '只看 SQL' }).click()
    assert.equal(await folds.count(), 2)
    assert.equal(await code.locator('.dtq-args').textContent(), '参数  [8501]')
    await page.mouse.move(10, 10)
    await dialog.screenshot({ path: root + '/sql.png' })
    assert.equal(await copied('SQL', 0), await queries.first().textContent())
    await dialog.getByRole('button', { name: '原文' }).click()
    assert.equal(await code.textContent(), mixed)
    await kind.selectOption('text')
    assert.equal(await code.textContent(), mixed)
    await kind.selectOption('sql')
    assert.equal(await queries.count(), 2)
    await close.click()
    await showLog("select 'alpha;beta' as label from users; update users set name=? where id=3;")
    assert.equal(await queries.count(), 2)
    await close.click()
    console.log('PASS · GORM、慢查询、JSON 内嵌参数、纯 SQL、多语句、只看 SQL、复制载荷')
    const yaml = [
      'apiVersion: apps/v1','kind: Deployment','metadata:','  name: payment-service','  namespace: production',
      'spec:', '  replicas: 3  # 副本数','  template:', '    spec:', '      containers:',
      '        - name: payment','          image: payment:v1.2.0','          ports:', '            - containerPort: 8080',
      '---','kind: Service','metadata:','  name: payment-service', 'spec:', '  type: ClusterIP',
    ].join('\n')
    await showLog(yaml)
    assert.equal(await folds.count(), 2)
    assert.match(await folds.first().innerText(), /Deployment · payment-service · production/)
    const spec = code.locator('.dtq-line[data-line="6"] button')
    const portLine = code.locator('.dtq-line[data-line="14"]')
    await folds.last().click()
    await page.mouse.move(10, 10)
    await dialog.screenshot({ path: root + '/yaml.png' })
    const split = yaml.indexOf('---')
    assert.equal(await copied('YAML', 1), yaml.slice(split))
    assert.deepEqual(await states(), [true, false])
    await spec.click()
    assert(!await portLine.isVisible())
    assert.equal(await copied('YAML', 0), yaml.slice(0, split))
    assert.equal(await copied('YAML', 0, true), yaml.slice(0, split))
    assert(!await portLine.isVisible())
    console.log('PASS · 逐段复制 JSON、YAML，保留折叠、排除日志前缀、剪贴板不可用时手动复制')
    await collapse.click()
    await search.fill('containerPort')
    assert(await portLine.isVisible())
    await search.fill('')
    assert(!await portLine.isVisible())
    await expand.click()
    assert(await portLine.isVisible())
    assert((await code.textContent()).includes('# 副本数'))
    await dialog.getByRole('button', { name: '原文' }).click()
    assert.equal(await code.textContent(), yaml)
    await close.click()
    await showLog('kind: Service\nmetadata:\n  name: demo\n bad: 3')
    assert.equal(await code.locator('.dtq-invalid').first().getAttribute('data-line'), '4')
    await close.click()
    assert.equal((await editor.textContent()).trim(), question)
    console.log('PASS · YAML 多文档、Kubernetes 摘要、层级折叠、搜索恢复、注释、错误行和原文')
    const extra = [
      'worker@dev $ tail -f service.log',
      '13:45:44 [INFO] preparing request',
      '{"level":"info","message":"开始查询订单","orderId":1085}',
      'SELECT id, status FROM orders WHERE id = 1085;',
      '13:45:45 [DEBUG] query finished',
      '{"level":"info","message":"查询完成","elapsedMs":12}',
      'kind: Service', 'metadata:', '  name: order-service', 'worker@dev $',
    ].join('\n')
    await showLog(extra)
    const gaps = code.locator('.dtq-gap')
    assert.equal(await gaps.count(), 0)
    await kind.selectOption('json')
    assert.equal(await gaps.count(), 3)
    assert.match(await gaps.first().innerText(), /worker@dev.*…/)
    assert.deepEqual(await code.locator('.dtq-index').allTextContents(), ['#1','#2'])
    assert.equal(await gaps.first().getAttribute('aria-expanded'), 'false')
    await page.mouse.move(10, 10)
    await dialog.screenshot({ path: root + '/focused.png' })
    await gaps.first().click()
    assert((await code.innerText()).includes('preparing request'))
    await search.fill('query finished')
    assert.equal(await gaps.nth(1).getAttribute('aria-expanded'), 'true')
    await search.fill('')
    assert.equal(await gaps.nth(1).getAttribute('aria-expanded'), 'false')
    assert.equal(await gaps.first().getAttribute('aria-expanded'), 'true')
    await kind.selectOption('sql')
    assert.equal(await queries.count(), 1)
    assert.equal(await gaps.count(), 2)
    await kind.selectOption('yaml')
    assert.equal(await gaps.count(), 2)
    assert.equal(await code.locator('.dtq-line').first().getAttribute('data-line'), '7')
    await dialog.getByRole('button', { name: '原文' }).click()
    assert.equal(await code.textContent(), extra)
    await close.click()
    console.log('PASS · 指定格式灰色摘要、展开、搜索恢复、原文与 YAML 行号')
    await editor.fill('')
    await term.click()
    await wait(120)
    assert.equal(await button.count(), 0)
    await page.keyboard.insertText("printf 'line-%03d\\n' {1..120}")
    await page.keyboard.press('Enter')
    const last = await rows.filter({ hasText: /^line-120\s*$/ }).first().boundingBox()
    const screen = await term.locator('.xterm-screen').boundingBox()
    await page.mouse.move(last.x + 140, last.y + last.height / 2)
    await page.mouse.down()
    await page.mouse.move(screen.x + 1, Math.max(1, screen.y - 55), { steps: 10 })
    await rows.filter({ hasText: /^line-001\s*$/ }).first().waitFor({ timeout: 15000 })
    await wait(350)
    const first = await rows.filter({ hasText: /^line-001\s*$/ }).first().boundingBox()
    await page.mouse.move(first.x + 1, first.y + first.height / 2)
    await page.mouse.up()
    await button.click()
    await cards.first().waitFor()
    const expected = Array.from({ length: 120 }, (_, i) => 'line-' + String(i + 1).padStart(3, '0')).join('\n')
    assert.equal(await cards.locator('[data-quote-preview-text] > span').last().textContent(), expected)
    await chip.waitFor()
    assert.equal((await chip.boundingBox()).height, 24)
    await checkCaret()
    const rect = await chip.boundingBox()
    await page.screenshot({ path: root + '/caret.png', caret: 'initial', clip: {
      x: rect.x - 14, y: rect.y - 12, width: rect.width + 53, height: rect.height + 24,
    } })
    console.log('PASS · 反向拖选跨屏 120 行，逐字匹配，卡片保持单行')
    await require('./verify-plugin-settings.cjs')(page, root)
  } catch (error) {
    if (page) await page.screenshot({ path: root + '/failed.png', scale:'css' }).catch(() => {})
    throw error
  } finally {
    await browser?.close().catch(() => {})
  }
}
