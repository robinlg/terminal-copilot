import { buildSync } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'plugins/workbuddy')
const read = file => readFileSync(join(source, file), 'utf8')
const pkg = JSON.parse(read('package.json'))
const out = resolve(process.argv[2] || join(root, 'release'))
const stage = mkdtempSync(join(tmpdir(), 'terminal-copilot-'))
try {
  mkdirSync(out, { recursive: true })
  buildSync({
    entryPoints: ['extension.js', 'formatter.js'].map(file => join(source, file)), bundle: true,
    platform: 'node', target: 'node20', format: 'cjs', external: ['vscode'],
    outdir: stage, outExtension: { '.js': '.cjs' }, minify: true,
  })
  for (const file of ['package.json', 'README.md', 'mixed.tmLanguage.json', 'json.tmLanguage.json', 'yaml.tmLanguage.json']) copyFileSync(join(source, file), join(stage, file))
  copyFileSync(join(root, 'docs/THIRD_PARTY_NOTICES.txt'), join(stage, 'THIRD_PARTY_NOTICES.txt'))
  execFileSync('vsce', ['package', '--no-dependencies', '--skip-license', '--out',
    join(out, pkg.name + '-' + pkg.version + '.vsix')], { cwd: stage, stdio: 'inherit' })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
