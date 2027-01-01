// Build away from the GitHub installation, which may be linked to a running DSH.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

const root = resolve(import.meta.dirname, '..')
const read = path => readFileSync(path, 'utf8')
const pkg = JSON.parse(read(join(root, 'package.json')))
if (process.env.GITHUB_REF_TYPE === 'tag') {
  assert.equal(process.env.GITHUB_REF_NAME, 'v' + pkg.version, 'Tag must match package.json')
}
// Linked installations and the published package use the same DSH identity.
const patch = read(join(root, 'cordis.patch.yml'))
assert.equal(pkg.name, 'terminal-copilot')
assert.equal(pkg.repository.url, 'git+https://github.com/robinlg/' + pkg.name + '.git')
assert.ok(patch.includes('id: ' + pkg.name + '\n'))
assert.ok(patch.includes('name: ' + pkg.name + '\n'))

const stage = mkdtempSync(join(root, '.npm-pack-'))
try {
  for (const path of ['packages/core', 'packages/preview', 'plugins/dsh', 'scripts/build-dsh.cjs', 'scripts/preview.cjs'])
    cpSync(join(root, path), join(stage, path), { recursive: true })
  const repo = pkg.repository.url.slice(4, -4)
  const readme = read(join(root, 'plugins/dsh/README.md'))
    .replaceAll('](../../docs/', '](' + repo + '/raw/main/docs/')
    .replaceAll('](../../', '](' + repo + '/blob/main/')
    .replaceAll('](host/', '](' + repo + '/blob/main/plugins/dsh/host/')
  writeFileSync(join(stage, 'README.md'), readme)
  const manifest = join(stage, 'package.json')
  writeFileSync(join(stage, 'cordis.patch.yml'), patch)
  writeFileSync(manifest, JSON.stringify(pkg))
  execFileSync('npm', ['run', 'build'], { cwd: stage, stdio: 'inherit' })

  const client = read(join(stage, pkg.exports['./client']))
  let moduleId
  runInNewContext(client, { window: { __ModuleLoader__: { load: mod => { moduleId = mod.id } } } })
  assert.equal(moduleId, pkg.name)
  delete pkg.private
  delete pkg.scripts
  delete pkg.devDependencies
  pkg.files = ['cordis.patch.yml','dist/client.js','plugins/dsh/host','plugins/dsh/client/backgrounds.json','packages/core/ssh.js']
  writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n')
  const out = resolve(process.argv[2] || '.')
  mkdirSync(out, { recursive: true })
  execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', out], { cwd: stage, stdio: 'inherit' })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
