import { quoteSummary } from '../../packages/core/quote.js'

// Read only on an explicit preview command, never from a previous selection.
export function readSelection(terminal) {
  const text = terminal?.selection
  if (typeof text !== 'string' || !text.trim()) throw Error('请先在原生终端中选中文本。')
  const name = terminal.creationOptions?.name || terminal.name
  return quoteSummary(text, name?.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 64))
}
