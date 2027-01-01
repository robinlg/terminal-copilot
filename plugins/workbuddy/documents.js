import { registerFolding } from './sections.js'
import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'

const scheme = 'terminal-copilot'

export function registerDocuments(vscode, context, register) {
  const { workspace, window, commands, Uri } = vscode
  const changed = new vscode.EventEmitter()
  const entries = new Map()
  const workers = new Set()
  const entry = uri => entries.get(uri?.toString())
  const current = uri => {
    const item = entry(uri ?? window.activeTextEditor?.document.uri)
    if (!item) throw Error('请先打开终端选区预览。')
    return item
  }
  context.subscriptions.push(changed, workspace.registerTextDocumentContentProvider(scheme, {
    onDidChange: changed.event,
    provideTextDocumentContent(uri) {
      const item = entry(uri)
      return item?.raw ? item.summary.body : item?.formatted.text
    },
  }), workspace.onDidCloseTextDocument(doc => {
    // Changing a document's language can also emit a close/open pair.
    if (doc.uri.scheme !== scheme) return
    setImmediate(() => {
      if (!workspace.textDocuments.some(other => other.uri.toString() === doc.uri.toString()))
        entries.delete(doc.uri.toString())
    })
  }), { dispose() { for (const worker of workers) void worker.terminate(); entries.clear() } })

  registerFolding(vscode, context, scheme, entry)

  // Parsing untrusted, potentially very long terminal output must not stall
  // the shared extension host. The original selection remains available.
  async function format(source, mode) {
    let worker, timer
    try {
      worker = new Worker(join(context.extensionPath, 'formatter.cjs'), { workerData: { source, mode } })
      workers.add(worker)
      return await new Promise((resolve, reject) => {
        worker.once('message', resolve)
        worker.once('error', reject)
        worker.once('exit', reject)
        timer = setTimeout(reject, 5000)
      })
    } catch {
      return { text: source, ext: 'log', message: '格式化失败，已显示原文' }
    } finally {
      clearTimeout(timer)
      workers.delete(worker)
      if (worker) void worker.terminate()
    }
  }

  async function open(summary, mode = 'auto') {
    if (summary.body.length > 2_000_000) throw Error('选区超过 200 万字符，请缩小范围后再预览。')
    const formatted = await format(summary.body, mode)
    const name = summary.title.replace(/^终端选区( · )?/, '').replace(/[\\/:*?"<>|#%]/g, '_').trim() || '终端'
    const uri = Uri.from({ scheme, path: '/' + name + '.' + formatted.ext, query: randomUUID() })
    entries.set(uri.toString(), { uri, summary, formatted, raw: false })
    try {
      let doc = await workspace.openTextDocument(uri)
      // Scope always-visible arrows to preview documents, never normal JSON files.
      if (formatted.ext === 'json' || formatted.ext === 'yaml') {
        doc = await vscode.languages.setTextDocumentLanguage(doc, 'terminal-copilot-' + formatted.ext)
      }
      await window.showTextDocument(doc, { preview: true })
      window.setStatusBarMessage(summary.label + ' · ' + formatted.message, 3200)
    } catch (error) {
      entries.delete(uri.toString())
      throw error
    }
  }

  register('toggleRaw', uri => {
    const item = current(uri)
    item.raw = !item.raw
    changed.fire(item.uri)
    window.setStatusBarMessage(item.raw ? '终端原文' : item.formatted.message, 2500)
  })
  register('format', async uri => {
    const { summary } = current(uri)
    const mode = await window.showQuickPick(['自动识别', 'JSON', 'SQL', 'YAML'], { title: '选择预览格式' })
    if (mode) await open(summary, mode === '自动识别' ? 'auto' : mode.toLowerCase())
  })
  for (const [name, action] of [['find', 'actions.find'], ['fold', 'editor.foldAll'], ['unfold', 'editor.unfoldAll']]) {
    register(name, async uri => {
      const item = current(uri)
      const editor = window.visibleTextEditors.find(e => entry(e.document.uri) === item)
      if (!editor) return
      await window.showTextDocument(editor.document, { viewColumn: editor.viewColumn, preserveFocus: false })
      await commands.executeCommand(action)
    })
  }
  return open
}
