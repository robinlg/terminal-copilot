const assert = require('node:assert/strict')

module.exports = async function verifyPluginSettings(page, root) {
  const plugins = [['dsh-terminal', '服务器', '.dts-nav']]
  if (process.argv.includes('--with-browser')) plugins.push(['dsh-work-browser', '开发者浏览器', '.wb-nav'])
  const button = (where, name) => where.getByRole('button', { name, exact: true })
  const settings = page.locator('[data-shortcut-modal="settings"]')
  async function openSettings() {
    await button(page, '账号菜单').click()
    await page.getByRole('menuitem', { name: /^设置/ }).click()
    await settings.waitFor()
  }
  async function closeSettings() {
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'hidden' })
  }
  await page.locator('[data-sidebar-scrollport] > nav').getByText('插件', { exact: true }).click()
  for (const [pkg,,nav] of plugins) {
    await page.locator(nav).waitFor()
    await page.locator('[data-plugin-package="' + pkg + '"] > button').first().click()
    const detail = page.locator('[data-plugin-detail="' + pkg + '"]')
    const row = detail.locator('[data-plugin-row]').filter({ hasText: pkg }).first()
    await row.waitFor()
    assert.equal(await detail.locator('.dts-settings,.wb-settings').count(),0)
    assert.equal(await detail.getByText(/侧边栏入口|全局设置入口|默认连接方式|默认打开方式/).count(),0)
    await page.screenshot({ path: root + '/' + pkg + '-settings.png',scale:'css' })
    // Without a component config slot DSH only displays the native enable switch.
    assert.equal(await row.locator('button:not([role=switch])').count(),0)
    await row.locator('[role=switch]').waitFor()
    console.log('PASS · ' + pkg + ' 插件详情和组件无自定义设置项')
  }
  await openSettings()
  for (const [,label] of plugins) assert.equal(await button(settings,label).count(),0)
  await closeSettings()
  console.log('PASS · 全局设置无两个插件的入口')
}
