import * as vscode from 'vscode'
import { readSelection } from './selection.js'
import { registerDocuments } from './documents.js'

const { window, commands } = vscode

export function activate(context) {
  const register = (name, run) => context.subscriptions.push(commands.registerCommand('terminalCopilot.' + name,
    async (...args) => {
      try { await run(...args) } catch (err) { window.showWarningMessage(err.message) }
    }))
  const preview = registerDocuments(vscode, context, register)
  register('preview', () => preview(readSelection(window.activeTerminal)))
}
