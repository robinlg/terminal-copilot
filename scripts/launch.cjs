// Standalone macOS demo, with a fresh temporary DSH profile for every run.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const pluginRoot = path.resolve(__dirname, '..')
const { spawn } = require('node:child_process')
const { name } = require('../package.json')
const verify = process.argv.includes('--verify')
const app = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
if (!fs.existsSync(app)) throw Error('请先安装 DeepSeek Harness 桌面版')
const chromium = verify && require('playwright').chromium
const root = fs.mkdtempSync(path.join(os.tmpdir(), name + '-'))
const dir = path.join(root, 'profile')
const home = path.join(root, 'home')
const dsh = path.join(home, '.dsh')
const profile = path.join(dsh, 'profiles/desktop')
fs.mkdirSync(path.join(profile, 'node_modules'), { recursive: true })
fs.mkdirSync(dir)
fs.symlinkSync(pluginRoot, path.join(profile, 'node_modules', name))
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host', name]
const dependencies = { [name]: 'link:' + pluginRoot }
// Exercise workspace switching without opening a real project or sending a message.
if (verify && process.argv.includes('--connections-only')) {
  const id = 'terminal-workspace-test'
  const folder = path.join(profile, 'node_modules', id)
  const second = path.join(home, 'second-workspace')
  fs.mkdirSync(folder)
  fs.mkdirSync(second)
  const { dsh, exports } = require('../package.json')
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({
    name: id, version: '1.0.0', type: 'module', main: './index.js', dsh,
    exports: { ...exports, '.': './index.js', './client': './client.js' },
  }))
  fs.writeFileSync(path.join(folder, 'index.js'), 'export function apply() {}')
  fs.writeFileSync(path.join(folder, 'cordis.patch.yml'), `- insert:\n    - id: ${id}\n      name: ${id}\n`)
  fs.writeFileSync(path.join(folder, 'client.js'), `
    window.__ModuleLoader__.load({
      id: '${id}', meta: () => ({ stylesheets: [] }),
      factory: () => ({
        inject: ['workspaces', 'uiWorkspace', 'sessions'],
        apply(ctx) {
          window.addSecondWorkspace = () => ctx.workspaces.create({ path: ${JSON.stringify(second)} })
          window.testArchived = () => ctx.workspaces.list.getSnapshot().archivedSessionIds
          window.testArchive = id => ctx.uiWorkspace.archiveSession(id)
          window.testWorkspaces = () => ctx.workspaces.list.getSnapshot().items
          window.testFresh = async workspaceId => {
            const session = await ctx.sessions.create({ workspaceId })
            ctx.uiWorkspace.openSession(session)
            return session
          }
          window.openTestWorkspace = async () => {
            const workspace = await window.addSecondWorkspace()
            await ctx.uiWorkspace.openWorkspace(workspace.workspaceId)
          }
        },
      }),
    })
  `)
  dependencies[id] = 'link:' + folder
  bundles.push(id)
}
const browserData = path.join(root, 'browser-data')
if (verify && process.argv.includes('--with-browser')) {
  const browser = 'dsh-work-browser'
  const browserRepo = path.resolve(pluginRoot, '..', 'dsh-plugin-dev-browser')
  const folder = fs.existsSync(browserRepo) ? browserRepo : path.resolve(pluginRoot, '..', browser)
  fs.symlinkSync(folder, path.join(profile, 'node_modules', browser))
  dependencies[browser] = 'link:' + folder
  bundles.splice(-1, 0, browser)
  if (process.argv.includes('--with-devtool')) {
    const dev = 'dsh-web-devtool'
    const devRepo = path.resolve(pluginRoot, '..', 'dsh-plugin-web-devtools')
    const devDir = fs.existsSync(devRepo) ? devRepo : path.resolve(pluginRoot, '..', dev)
    fs.symlinkSync(devDir, path.join(profile, 'node_modules', dev))
    dependencies[dev] = 'link:' + devDir
    bundles.splice(-1, 0, dev)
  }
  fs.mkdirSync(browserData)
  fs.writeFileSync(path.join(browserData, 'bookmarks.json'), JSON.stringify({
    version: 1, items: [], recent: [], pins: [], expanded: true,
  }))
}
fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({
  name: 'dsh-profile-desktop', private: true, dependencies,
  dsh: { profile: { bundles } },
}))
for (const file of ['cordis.yml', 'cordis.patch.yml']) fs.writeFileSync(path.join(profile, file), '[]\n')
fs.writeFileSync(path.join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n')
if (verify) {
  const stub = 'ssh() { printf "TEST_SSH %s\\n" "$*"; }\n'
  for (const name of ['.zshrc', '.bashrc', '.bash_profile']) fs.writeFileSync(path.join(home, name), stub)
}
const flags = ['--user-data-dir=' + dir]
if (verify) flags.push('--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1')
const log = fs.openSync(path.join(root, 'app.log'), 'w', 0o600)
const child = spawn(app, flags, {
  env: { ...process.env, HOME: home, ...(verify && { ZDOTDIR: home, DSH_WORK_BROWSER_DATA: browserData }),
    DSH_HOME: dsh, DSH_DESKTOP_UPDATE_JOURNAL_DIR: path.join(root, 'updates') },
  cwd: home, stdio: ['ignore', log, log],
})
console.log('DSH 终端引用 · 临时配置', root)
const stop = () => { if (child.exitCode === null && !child.killed) child.kill('SIGTERM') }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
if (verify) require('../tests/verify.cjs')({ chromium, root, dir, child }).catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(stop)
