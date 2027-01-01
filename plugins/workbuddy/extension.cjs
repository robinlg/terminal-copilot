const vscode = require('vscode')
const { readSelection } = require('./selection.js')
const { registerDocuments } = require('./documents.js')

const { window, commands } = vscode

exports.activate = function (context) {
  const register = (name, run) => context.subscriptions.push(commands.registerCommand('terminalCopilot.' + name,
    async (...args) => {
      try { await run(...args) } catch (err) { window.showWarningMessage(err.message) }
    }))
  const preview = registerDocuments(vscode, context, register)
  register('preview', () => preview(readSelection(window.activeTerminal)))
}
