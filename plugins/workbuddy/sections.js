export function registerFolding(vscode, context, scheme, entry) {
  const { window, languages, Range, ThemeColor } = vscode
  const selector = ['terminal-copilot-log', 'terminal-copilot-json', 'terminal-copilot-yaml'].map(language => ({ scheme, language }))
  const title = window.createTextEditorDecorationType({ fontWeight: 'bold' })
  const count = window.createTextEditorDecorationType({ color: new ThemeColor('descriptionForeground') })

  function formatted(doc) {
    if (doc.uri.scheme !== scheme) return
    const item = entry(doc.uri)
    if (!item?.raw) return item?.formatted
  }

  function decorate(editor) {
    const doc = editor.document
    if (doc.uri.scheme !== scheme) return
    const titles = [], counts = []
    for (const { start, label, header } of formatted(doc)?.sections ?? []) {
      if (start >= doc.lineCount || doc.lineAt(start).text !== header) continue
      titles.push(new Range(start, 0, start, label.length))
      counts.push(new Range(start, label.length, start, header.length))
    }
    editor.setDecorations(title, titles)
    editor.setDecorations(count, counts)
  }

  context.subscriptions.push(title, count,
    languages.registerFoldingRangeProvider(selector, {
      provideFoldingRanges(doc) {
        return (formatted(doc)?.folds ?? []).map(([start, end]) => new vscode.FoldingRange(start, end))
      },
    }),
    window.onDidChangeVisibleTextEditors(editors => editors.forEach(decorate)),
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (document.uri.scheme !== scheme) return
      for (const editor of window.visibleTextEditors) if (editor.document === document) decorate(editor)
    }))
}
