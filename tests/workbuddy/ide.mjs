// Verify a locally installed VSIX in a clean macOS profile. The development extension
// only prints a synthetic terminal fixture. No SSH connection or chat submission.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'

const root = resolve(import.meta.dirname, '../..')
const profile = fs.mkdtempSync(join(tmpdir(), 'terminal-copilot-ide-'))
console.log('Isolated WorkBuddy profile', profile)
const pkg = JSON.parse(fs.readFileSync(join(root, 'plugins/workbuddy/package.json')))
const zip = join(root, 'release', pkg.name + '-' + pkg.version + '.vsix')
const extensionDir = join(profile, 'extensions')
const helper = join(profile, 'fixture')
const mixed = process.argv.includes('--mixed')
const yamlOnly = process.argv.includes('--yaml')
const jsonText = '{"data":[{"info":{"message":"terminal-preview","count":42}}]}'
const yamlText = [
  'service:',
  '  endpoints:',
  '    - name: app',
  '      config:',
  '        port: 8080 # HTTP',
  '  enabled: true',
].join('\n')
const text = mixed ? [
  '14:08:21 [INFO] order-service',
  jsonText,
  'select id, status from orders where id = 42;',
  yamlText,
].join('\n') : yamlOnly ? yamlText : jsonText
const executable = process.env.WORKBUDDY_EXECUTABLE || '/Applications/CodeBuddy CN.app/Contents/MacOS/Electron'
for (const path of ['User', 'demo', 'extensions', 'fixture']) fs.mkdirSync(join(profile, path))
const cli = resolve(executable, '../../Resources/app/bin/code')
execFileSync(cli, ['--user-data-dir', profile, '--extensions-dir', extensionDir, '--install-extension', zip],
  { stdio: 'inherit', timeout: 45000 })
fs.writeFileSync(join(profile, 'User/settings.json'), JSON.stringify({
  'workbench.startupEditor': 'none', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
  'update.mode': 'none', 'telemetry.telemetryLevel': 'off', 'terminal.integrated.copyOnSelection': false,
  'terminal.integrated.gpuAcceleration': 'off',
}))
fs.writeFileSync(join(helper, 'package.json'), JSON.stringify({
  name: 'terminal-fixture', publisher: 'test', version: '0.0.1', engines: { vscode: '^1.100.0' },
  main: './index.cjs', activationEvents: ['onStartupFinished'],
}))
fs.writeFileSync(join(helper, 'index.cjs'), `
const vscode = require('vscode')
exports.activate = async context => {
  await new Promise(resolve => setTimeout(resolve, 4200))
  const data = new vscode.EventEmitter()
  const terminal = vscode.window.createTerminal({name: 'Fixture', pty: {
    onDidWrite: data.event, open() { setTimeout(() => data.fire(${JSON.stringify(text.replaceAll('\n','\r\n'))}), 500) }, close() {}
  }})
  context.subscriptions.push(terminal, data)
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(async editor => {
    if (editor?.document.uri.scheme !== 'terminal-copilot') return
    const doc = editor.document
    const report = () => require('fs').writeFileSync(__dirname + '/preview.json',
      JSON.stringify({ language: doc.languageId, text: doc.getText(), dirty: doc.isDirty }))
    report()
    context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(e => { if (e.document === doc) report() }))
  }))
  terminal.show()
  await vscode.commands.executeCommand('workbench.action.terminal.focus')
}
`)
fs.writeFileSync(join(helper, 'run.cjs'), `
exports.run = async () => {
  const v = require('vscode')
  const ext = v.extensions.getExtension('${pkg.publisher}.${pkg.name}')
  if (!ext) throw Error('Expected installed extension. Workspace trusted: ' + v.workspace.isTrusted)
  await ext.activate()
  await v.extensions.getExtension('test.terminal-fixture').activate()
  await new Promise(resolve => setTimeout(resolve, 45000))
}`)
const app = spawn(executable, ['--user-data-dir=' + profile, '--extensions-dir=' + extensionDir,
  '--extensionDevelopmentPath=' + helper, '--extensionTestsPath=' + join(helper, 'run.cjs'),
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--new-window',
  '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', join(profile, 'demo')], { stdio: 'ignore' })
let browser, page
try {
  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await wait(150)
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0]
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
  for (let i = 0; i < 100 && !page; i++) {
    page = browser.contexts()[0].pages().find(p => p.url().includes('workbench.html'))
    if (!page) await wait(150)
  }
  assert(page)
  page.setDefaultTimeout(9000)
  const screen = page.locator('.xterm-screen:visible').first()
  await screen.getByText(text.split('\n')[0], { exact: false }).first().waitFor({ timeout: 22000 })
  const box = await screen.boundingBox()
  await page.mouse.move(box.x + 1, box.y + 8)
  await page.mouse.down()
  const last = mixed || yamlOnly ? await screen.getByText(/enabled: true/).first().boundingBox() : box
  await page.mouse.move(box.x + Math.min(570, box.width - 2), last.y + 8, { steps: 20 })
  await page.mouse.up()
  const menu = page.locator('.terminal-outer-container')
  await menu.getByText(/添加到对话/).first().waitFor()
  const preview = page.locator('.panel [aria-label*="预览终端选区"]:visible').first()
  await preview.waitFor()
  assert.equal(await menu.getByText('预览', { exact: true }).count(), 0)
  assert.equal(await page.locator('.activitybar [aria-label*="SSH 服务器"], .panel [aria-label*="SSH 服务器"]').count(), 0)
  await page.screenshot({ path: join(profile, 'selection.png') })
  if (process.argv.includes('--keyboard')) await page.keyboard.press('Meta+Alt+p')
  else await preview.click()
  console.log('PASS · preview entry without custom selection popup or SSH views')
  const report = join(helper, 'preview.json')
  const read = () => JSON.parse(fs.readFileSync(report))
  for (let i = 0; i < 80 && !fs.existsSync(report); i++) await wait(100)
  assert(fs.existsSync(report), 'native preview not opened')
  const pretty = mixed ? read().text : yamlOnly ? text : JSON.stringify(JSON.parse(text), null, 2)
  if (mixed) assert.match(pretty, /14:08:21[\s\S]+JSON +10 行[\s\S]+SQL +4 行[\s\S]+YAML +6 行[\s\S]+8080 # HTTP/)
  assert.doesNotMatch(pretty, /复制|折叠|展开/)
  const language = mixed ? 'terminal-copilot-log' : yamlOnly ? 'terminal-copilot-yaml' : 'terminal-copilot-json'
  assert.deepEqual(read(), { language, text: pretty, dirty: false })
  await page.locator('.monaco-editor:visible .view-lines').getByText(yamlOnly ? /8080/ : /terminal-preview/).first().waitFor()
  await page.locator('.editor-actions [aria-label*="切换原文与格式化"]:visible').first().waitFor()
  if (mixed) {
    await page.waitForFunction(() => {
      const spans = document.querySelectorAll('.part.editor .view-lines .view-line span span')
      return new Set(Array.from(spans, el => getComputedStyle(el).color)).size >= 4
    }, null, { timeout: 5000 })
  }
  const view = page.locator('.part.editor .monaco-editor:visible .view-lines').first()
  const arrows = page.locator('.part.editor .margin-view-overlays .cldr[class*=codicon-folding-]')
  const json = view.getByText(/terminal-preview/).first()
  const total = mixed ? 12 : 4
  await arrows.nth(total - 1).waitFor({ timeout: 5000 })
  assert.equal(await arrows.first().evaluate(el => getComputedStyle(el).opacity), '1')
  const clip = await page.locator('.part.editor:visible').first().boundingBox()
  await page.screenshot({ path: join(profile, 'preview.png'), clip: { ...clip, width: Math.min(420, clip.width) } })
  assert.equal(await arrows.count(), total)
  async function clickArrow(line) {
    // Monaco scrolls the folded line into view and recycles gutter nodes.
    const number = await page.locator('.part.editor .margin-view-overlays .line-numbers')
      .filter({ hasText: new RegExp('^' + line + '$') }).first().boundingBox()
    const gutter = await arrows.first().boundingBox()
    await page.mouse.click(gutter.x + gutter.width / 2, number.y + number.height / 2)
  }
  async function toggle(line, child, sibling) {
    await clickArrow(line)
    await child.waitFor({ state: 'hidden', timeout: 3000 })
    if (sibling) assert(await sibling.isVisible())
    await clickArrow(line)
    await child.waitFor({ timeout: 3000 })
  }
  if (!yamlOnly) {
    for (const line of (mixed ? [8, 7, 6, 5, 4] : [4, 3, 2, 1])) {
      await toggle(line, json, mixed && view.getByText(/SELECT/).first())
    }
  }
  if (mixed || yamlOnly) {
    const root = mixed ? 23 : 1
    for (let line = root + 3; line >= (mixed ? root - 1 : root); line--) {
      const sibling = line > root && view.getByText(/enabled/).first()
      await toggle(line, view.getByText(/8080/).first(), sibling)
    }
    await page.keyboard.press('Meta+Home')
  }
  console.log('PASS · native gutter arrows at each nesting level and section headers')
  await page.keyboard.press('x')
  await wait(400)
  assert.deepEqual(read(), { language, text: pretty, dirty: false })
  await page.keyboard.press('Escape')
  const title = label => page.locator('.editor-actions [aria-label*="' + label + '"]:visible').first()
  for (const expected of [text, pretty]) {
    await title('切换原文与格式化').click()
    for (let i = 0; i < 40 && read().text !== expected; i++) await wait(100)
    assert.equal(read().text, expected)
    if (text !== pretty) await arrows.nth(total - 1).waitFor({ state: expected === text ? 'hidden' : 'visible' })
  }
  console.log('PASS · native read-only editor and original selection')
} catch (e) {
  await page?.screenshot({ path: join(profile, 'failed.png') }).catch(() => {})
  throw e
} finally {
  await browser?.close()
  if (app.exitCode === null) app.kill()
}
