// DSH bundles the shared parsers with its browser controls and styles.
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const root = resolve(__dirname, '..')
const read = file => readFileSync(resolve(root, 'packages/preview', file), 'utf8')

exports.preview = () => {
  const parsers = require('esbuild').buildSync({
    absWorkingDir: root,
    entryPoints: ['packages/preview/formats.js'],
    bundle: true, platform: 'browser', target: 'chrome135', format: 'iife',
    globalName: 'smart', minify: true, write: false, legalComments: 'inline',
  }).outputFiles[0].text
  return { script: parsers + '\n' + read('preview.js'), css: read('style.css') + '\n' + read('formats.css') }
}
