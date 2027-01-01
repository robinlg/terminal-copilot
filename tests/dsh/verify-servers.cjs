const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { setTimeout: wait } = require('node:timers/promises')

module.exports = async function verifyServers(page, root) {
  const entry = page.locator('.dts-entry:visible').first()
  const home = page.locator('.dts-home:visible')
  const button = (where, name) => where.getByRole('button', { name, exact: true })
  async function measure(view, prefix) {
    return view.evaluate((node, prefix) => {
      const initial = node.style.width
      const result = {}
      for (const size of ['', '570px', '555px', '375px']) {
        node.style.width = size
        const origin = node.getBoundingClientRect()
        for (const part of ['mast h1', 'search', 'search input']) {
          const el = node.querySelector('.' + prefix + '-' + part)
          const { x, y, width, height } = el.getBoundingClientRect()
          const css = getComputedStyle(el)
          // Titles have different character counts. Compare their per-character width and full line height.
          const measuredWidth = part === 'mast h1' ? width / el.textContent.trim().length : width
          result[size + ':' + part] = [x - origin.x, y, measuredWidth, height].map(n => +n.toFixed(2))
            .concat(css.fontSize, css.lineHeight)
        }
      }
      node.style.width = initial
      return result
    }, prefix)
  }
  async function checkBackgroundButton(view, prefix) {
    const trigger = button(view, '换背景')
    const scroll = view.locator('.' + prefix + '-home-scroll')
    const panel = view.locator('.' + prefix + '-picker')
    const original = await view.getAttribute('style')
    for (const small of [false, true]) {
      if (small) await view.evaluate(el => {
        el.style.width = '320px'
        el.style.height = '260px'
        el.style.flex = 'none'
      })
      const position = () => trigger.evaluate(el => {
        const frame = el.parentElement.getBoundingClientRect()
        const rect = el.getBoundingClientRect()
        return [frame.right - rect.right, frame.bottom - rect.bottom].map(Math.round)
      })
      assert.deepEqual(await position(), [18, 16])
      assert.equal(await trigger.innerText(), '换背景')
      if (small) {
        const offset = await scroll.evaluate(el => {
          el.scrollTop = el.scrollHeight
          return el.scrollTop
        })
        assert(offset > 0)
        assert.deepEqual(await position(), [18, 16])
        assert(await scroll.evaluate(el => el.lastElementChild.getBoundingClientRect().bottom <=
          el.nextElementSibling.getBoundingClientRect().top), '末行被悬浮按钮挡住')
      }
      await trigger.click()
      // Measure all three in one frame while DSH animates the pane.
      const gaps = await panel.evaluate(el => {
        const frame = el.parentElement.getBoundingClientRect()
        const menu = el.getBoundingClientRect()
        const trigger = el.previousElementSibling.getBoundingClientRect()
        return [menu.top - frame.top, menu.left - frame.left, trigger.top - menu.bottom, menu.right - trigger.right]
      })
      assert(gaps[0] >= 0 && gaps[1] >= 0, JSON.stringify(gaps))
      assert(Math.abs(gaps[2] - 10) < 1 && Math.abs(gaps[3]) < 1, JSON.stringify(gaps))
      assert.equal(await panel.locator('[data-choice]').count(), 5)
      if (small) {
        assert(await panel.evaluate(el => el.scrollHeight > el.clientHeight))
        await panel.locator('[data-choice="blank"]').scrollIntoViewIfNeeded()
      }
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      await scroll.evaluate(el => { el.scrollTop = 0 })
    }
    await view.evaluate((el, value) => {
      if (value === null) el.removeAttribute('style')
      else el.setAttribute('style', value)
    }, original)
    console.log('PASS · ' + prefix + ' 右下角悬浮、滚动定位、向上展开与小面板边界')
  }
  async function checkPrimary(control) {
    for (let attempt = 0; attempt < 8; attempt++) {
      await control.hover()
      await wait(60)
      if (await control.evaluate(el => el.matches(':hover'))) break
    }
    const colors = await control.evaluate(el => {
      const css = getComputedStyle(el)
      const icon = el.querySelector('svg')
      return [css.color, css.backgroundColor, icon ? getComputedStyle(icon).stroke : css.color]
    })
    assert.deepEqual(colors, ['rgb(255, 255, 255)', 'rgb(32, 90, 203)', 'rgb(255, 255, 255)'])
  }
  const browser = page.locator('[data-hub="work-browser-home"]:visible')
  async function checkFonts() {
    const fonts = await page.locator('[data-sidebar-scrollport] > nav').first().evaluate(nav => {
      const native = [...nav.querySelectorAll('button')].find(b => b.textContent.trim() === '插件')
      return [native, nav.querySelector('.dts-entry'), nav.querySelector('.wb-main')].map(b => {
        const css = getComputedStyle(b)
        return [css.fontFamily, css.fontSize, css.fontWeight, css.lineHeight, b.offsetHeight]
      })
    })
    assert.deepEqual(fonts[1], fonts[0])
    assert.deepEqual(fonts[2], fonts[0])
  }
  const sites = browser.locator('.wb-site')
  async function checkSites() {
    const dialog = page.locator('.wb-dialog[open]')
    const checkbox = dialog.getByRole('checkbox', { name: '在左侧栏显示' })
    for (const name of ['甲站', '乙站', '丙站']) {
      await button(browser, '添加网站').click()
      assert.equal(await checkbox.count(), 0)
      await dialog.locator('[name=label]').fill(name)
      await dialog.locator('[name=url]').fill('http://127.0.0.1:0/' + encodeURIComponent(name))
      await button(dialog, '保存').click()
      await dialog.waitFor({state:'hidden'})
    }
    assert.equal(await page.locator('.wb-nav .wb-branch button').count(), 2)
    assert.deepEqual(await browser.locator('.wb-site').allTextContents(), ['丙站', '乙站', '甲站'])
    await button(browser, '全部网站').click()
    const all = page.locator('.wb-books:visible')
    assert.equal(await page.locator('.wb-nav [data-pin], .wb-nav .wb-opened').count(), 0)
    assert.equal(await all.locator('.wb-entry').count(), 3)
    await button(all, '编辑 丙站').click()
    await button(dialog, '移除').click()
    await button(dialog, '确认移除').click()
    await button(all, '编辑 丙站').waitFor({state:'detached'})
    assert.equal(await all.locator('.wb-entry').count(), 2)
    await page.locator('.wb-nav [data-wb="home"]').click()
    await browser.waitFor()
    assert.equal(await page.locator('.wb-nav, .wb-front:visible').filter({hasText: '收藏'}).count(), 0)
    console.log('PASS · 首页新增网站、全部网站移除，侧边栏不展示已保存条目')
  }
  let reference
  if (process.argv.includes('--with-browser')) {
    await page.locator('.wb-nav [data-wb="home"]').click()
    await browser.waitFor()
    await page.locator('[data-wb-wide]').waitFor()
    await wait(200)
    await checkFonts()
    reference = await measure(browser, 'wb')
    await checkBackgroundButton(browser, 'wb')
    await page.mouse.move(0, 0)
    await checkSites()
    await browser.screenshot({ path: root + '/browser-home.png' })
    for (const key of ['warm', 'air']) {
      await button(browser, '换背景').click()
      await browser.locator('[data-choice="' + key + '"]').click()
      await browser.locator('.wb-front[data-background="' + key + '"]').waitFor()
    }
  }
  await entry.click()
  await home.locator('.dts-empty').waitFor()
  await wait(200)
  if (reference) {
    await checkFonts()
    assert.deepEqual(await measure(home, 'dts'), reference)
    console.log('PASS · 四种宽度下两个首页的标题、搜索框与输入文字位置和尺寸一致')
  }
  await checkBackgroundButton(home, 'dts')
  await home.screenshot({ path: root + '/empty.png' })
  const dialog = page.locator('dialog.dts-dialog')
  const field = key => dialog.locator('input[name="' + key + '"]')
  const nav = page.locator('.dts-nav')
  const wide = page.locator('[data-dts-wide]')
  await wide.waitFor()
  await button(page, 'AI 会话').click()
  await wide.waitFor({ state: 'detached' })
  await button(page, '收起会话').click()
  await wide.waitFor()
  await checkPrimary(button(home, '从输入添加服务器'))
  await checkPrimary(button(home, '添加服务器'))
  await home.locator('.dts-actions').screenshot({ path: root + '/add-hover.png' })
  assert.equal(await nav.locator('.dts-branch button').count(), 2)
  await button(home, '添加服务器').click()
  await checkPrimary(button(dialog, '保存并连接'))
  console.log('PASS · 添加服务器、输入框箭头、保存并连接悬停时保持白字和白色图标')
  await field('command').fill('ssh -p 2222 ops@orders.example.invalid')
  await field('name').fill('订单服务')
  await field('group').fill('测试环境')
  await dialog.screenshot({ path: root + '/form.png' })
  await button(dialog, '保存').click()
  await button(home, '连接 订单服务').waitFor()
  await home.locator('input[type=search]').fill('ssh root@192.0.2.18')
  await home.locator('input[type=search]').press('Enter')
  assert.equal(await field('command').inputValue(), 'ssh root@192.0.2.18')
  await button(dialog, '分项填写').click()
  assert.equal(await field('host').inputValue(), '192.0.2.18')
  assert.equal(await field('user').inputValue(), 'root')
  assert.equal(await field('port').inputValue(), '')
  await field('group').fill('开发环境')
  await button(dialog, '保存').click()
  await button(home, '连接 192.0.2.18').waitFor()
  await button(home, '添加服务器').click()
  await field('command').fill('logs-internal')
  await field('name').fill('日志中心')
  await field('group').fill('开发环境')
  assert.equal(await dialog.getByRole('checkbox', { name: '在左侧栏显示' }).count(), 0)
  await button(dialog, '保存').click()
  await dialog.waitFor({ state: 'detached' })
  await button(nav, '收起服务器列表').click()
  assert.equal(await nav.locator('.dts-pin').count(), 0)
  await button(nav, '展开服务器列表').click()
  assert.equal(await nav.locator('.dts-pin, .dts-opened').count(), 0)
  await page.locator('.dts-notice').waitFor({ state: 'detached' })
  await page.mouse.move(10, 10)
  await home.screenshot({ path: root + '/servers.png' })
  await page.screenshot({ path: root + '/server-layout.png' })
  const background = button(home, '换背景')
  const front = home.locator('.dts-front')
  const choice = name => home.locator('[data-choice="' + name + '"]')
  await background.click()
  await choice('air').press('ArrowRight')
  assert.equal(await front.getAttribute('data-background'), 'lake')
  await page.keyboard.press('Escape')
  assert.equal(await front.getAttribute('data-background'), 'air')
  await background.click()
  for (const key of ['lake', 'warm', 'blank', 'air', 'orbit']) {
    await choice(key).hover()
    assert.equal(await front.getAttribute('data-background'), key)
  }
  await home.screenshot({ path: root + '/backgrounds.png' })
  await choice('orbit').click()
  await home.locator('.dts-switch[aria-disabled=false]').waitFor()
  assert.equal(await front.getAttribute('data-background'), 'orbit')
  await page.mouse.move(10, 10)
  await home.screenshot({ path: root + '/orbit.png' })
  if (reference) {
    await page.locator('.wb-nav [data-wb="home"]').click()
    await browser.waitFor()
    assert.equal(await browser.locator('.wb-front').getAttribute('data-background'), 'air')
    await entry.click()
    await wide.waitFor()
    await wait(300)
    assert.deepEqual(await measure(home, 'dts'), reference)
  }
  assert.equal(await nav.locator('.dts-pin, .dts-opened').count(), 0)
  assert.deepEqual(await home.locator('article h2').allTextContents(), ['订单服务', '192.0.2.18', '日志中心'])
  await button(home, '编辑 192.0.2.18').click()
  assert.equal(await dialog.getByRole('checkbox', { name: '在左侧栏显示' }).count(), 0)
  await button(dialog, '保存').click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await home.locator('article').count(), 3)
  await button(home, '开发环境').click()
  assert.equal(await home.locator('article').count(), 2)
  await home.locator('input[type=search]').fill('logs')
  assert.equal(await home.locator('article').count(), 1)
  await button(home, '编辑 日志中心').click()
  await field('name').fill('测试日志')
  await button(dialog, '保存').click()
  await button(home, '编辑 测试日志').click()
  await button(dialog, '移除').click()
  await button(dialog, '确认移除').click()
  await dialog.waitFor({ state: 'detached' })
  const file = root + '/home/.dsh/terminal-copilot/servers.json'
  const saved = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(saved.items.length, 2)
  assert(saved.items.some(item => item.name === '订单服务'))
  await entry.click()
  assert.equal(await home.count(), 1)
  console.log('PASS · 服务器首页、新增、分组、搜索、编辑、移除和本机保存')
  await page.reload()
  await entry.waitFor({ timeout: 15000 })
  assert.equal(await nav.locator('.dts-pin').count(), 0)
  if (reference) {
    await page.locator('.wb-nav [data-wb="home"]').click()
    await sites.first().waitFor()
    assert.deepEqual(await sites.allTextContents(), ['乙站', '甲站'])
  }
  await entry.click()
  await wide.waitFor()
  await home.locator('.dts-front[data-background=orbit]').waitFor()
  console.log('PASS · 五种背景预览、键盘切换、取消、独立保存和重载')
  await button(home, '本地终端').click()
  const shell = page.locator('.xterm:visible').first()
  await shell.waitFor()
  await wait(750)
  await shell.click()
  await page.keyboard.insertText('type ssh')
  await page.keyboard.press('Enter')
  await shell.locator('.xterm-rows > div').filter({ hasText: /ssh is a (shell )?function/ }).first().waitFor()
  await wide.waitFor({ state: 'detached' })
  await button(page, '收起会话').click()
  await wide.waitFor()
  await button(page, 'AI 会话').click()
  await wide.waitFor({ state: 'detached' })
  await page.locator('[data-sidebar-right-mode=fullscreen]:visible').click()
  await page.locator('[data-sidebar-right-mode=push]:visible').waitFor()
  await button(page, 'AI 会话').click()
  await page.locator('[data-sidebar-right-mode=fullscreen]:visible').waitFor()
  await button(page, '收起会话').waitFor()
  await entry.click()
  await button(home, '连接 订单服务').click()
  await shell.locator('.xterm-rows > div').filter({ hasText: /TEST_SSH -p 2222 ops@orders.example.invalid/ }).first().waitFor()
  await wait(300)
  assert.equal(await shell.locator('.xterm-rows > div').filter({ hasText: /TEST_SSH -p/ }).count(), 1)
  await button(page, '收起会话').click()
  await wide.waitFor()
  await button(page, 'AI 会话').waitFor()
  await wait(300)
  await page.screenshot({path: root + '/terminal-chat.png'})
  const chips = page.locator('[contenteditable=true]:visible [data-terminal-copilot-card]')
  async function quoteFirstWord(pattern, expected) {
    const row = page.locator('.xterm:visible .xterm-rows > div').filter({ hasText: pattern }).first()
    await row.waitFor()
    await wait(300)
    const box = await row.boundingBox()
    const cell = await row.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getBoundingClientRect().width / el.textContent.length
    })
    await page.mouse.move(box.x + 1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 8 * cell, box.y + box.height / 2, { steps: 10 })
    await page.mouse.up()
    await page.locator('[data-terminal-quote]').click()
    await chips.getByText(expected, { exact: true }).waitFor()
    assert.equal((await chips.last().boundingBox()).height, 24)
  }
  await quoteFirstWord(/TEST_SSH -p/, '订单服务 · 1 行')
  await wide.waitFor({ state: 'detached' })
  await button(page, '收起会话').waitFor()
  console.log('PASS · 本地终端及 SSH 会话按钮，宽屏引用自动展开当前草稿')
  await button(page, '分栏连接服务器').click()
  await page.getByRole('menuitem',{name:/192[.]0[.]2[.]18/}).click()
  await quoteFirstWord(/TEST_SSH root@192.0.2.18/, '…2.18 · 1 行')
  assert.deepEqual(await chips.locator('[data-quote-preview-text] > span:first-child').allTextContents(),
    ['订单服务 · 1 行', '…2.18 · 1 行'])
  const bodies = await chips.locator('[data-quote-preview-text] > span:last-child').allTextContents()
  assert.deepEqual(bodies, ['TEST_SSH', 'TEST_SSH'])
  await page.locator('[data-composer-seat]:visible').first().screenshot({ path: root + '/source-cards.png' })
  await chips.last().hover()
  await page.locator('[data-quote-popover]:visible').filter({ hasText: '192.0.2.18' }).waitFor()
  await chips.last().locator('button').click()
  await chips.first().locator('button').click()
  await chips.waitFor({ state: 'detached' })
  console.log('PASS · 分栏共用会话时，两台模拟服务器的引用分别显示名称和 IP 尾号')
  await entry.click()
  await button(home, '添加服务器').click()
  await field('command').fill('ssh root@quick.example.invalid')
  await button(dialog, '保存并连接').click()
  await shell.locator('.xterm-rows > div').filter({ hasText: /TEST_SSH root@quick.example.invalid/ }).first().waitFor()
  await button(nav, '切回 quick.example.invalid').waitFor()
  console.log('PASS · 自动展开首页、AI 会话切换、首页直连和保存并连接')
  console.log('PASS · 原生终端打开，模拟 SSH 仅收到一次指定用户、主机和端口')

  if (!reference) {
    await entry.click()
    await button(home, '本地终端').click()
    await shell.waitFor()
    return
  }
  await page.reload()
  await shell.waitFor({timeout:15000})
  await entry.waitFor()
  const browserEntry = page.locator('.wb-main:visible').first()
  await browserEntry.waitFor()
  await entry.click()
  await button(home, '连接 订单服务').waitFor()
  await wide.waitFor()
  await browserEntry.click()
  await browser.waitFor()
  assert.equal(await browser.locator('h1').innerText(), '开发者浏览器')
  await page.locator('[data-wb-wide]').waitFor()
  await button(browser, '全部网站').waitFor()
  if (process.argv.includes('--with-devtool')) {
    const site = require('node:http').createServer((_, res) => res.end('<title>DSH local check</title>'))
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
    try {
      const address = browser.locator('.wb-search input')
      await address.fill('http://127.0.0.1:' + site.address().port)
      await address.press('Enter')
      await page.locator('.wb-screen canvas[data-frame]:visible').first().waitFor({timeout:12000})
      const tools = page.locator('[data-web-devtool-toggle]:visible')
      await tools.click()
      await page.locator('iframe[title="DSH DevTools"]:visible').waitFor()
      await tools.click()
      console.log('PASS · 左栏开发者浏览器打开本机测试页并展开 DevTool')
    } finally { site.close() }
  }
  await button(page, '新标签页').first().click()
  const start = page.locator('[data-sidebar-right-guide]:visible')
  await start.locator('[data-sidebar-right-guide-entry="terminal"]').waitFor()
  assert.equal(await start.locator('[data-sidebar-right-guide-entry="work-browser-home"],[data-sidebar-right-guide-entry="terminal-servers"]').count(),0)
  assert.equal(await start.locator('[data-sidebar-right-guide-entry="browser"]').count(),1)
  await page.locator('[data-dockkit-split-control]:visible').first().waitFor()
  await button(start, '更多工具').click()
  await page.getByRole('menuitem').first().waitFor()
  assert.equal(await page.getByRole('menuitem',{name:/服务器首页|开发者浏览器/}).count(),0)
  await page.screenshot({path:root+'/guide-more.png',scale:'css'})
  await page.keyboard.press('Escape')
  await start.locator('[data-sidebar-right-guide-entry="terminal"]').click()
  await shell.waitFor()
  console.log('PASS · 重载后侧栏可达两个首页，开始和更多工具无插件入口，原生分栏和新建终端保留')
}
