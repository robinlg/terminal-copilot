// DSH recreates its native QuotePreview when restoring a draft or undoing a removal.
// Mark only our existing summary shape, leaving the quote and remove button intact.
function installTerminalCards(open, capture) {
  const selector = '[data-composer-quote] [data-quote-preview-text]'
  const marker = 'data-terminal-copilot-card'

  function update(source) {
    const card = source.closest('[data-quote-preview]')
    if (!card) return
    const [label, description, body] = source.children
    const summary = description?.textContent.match(/^(终端选区(?: · .+)?) (\d+ 行)$/u)
    if (summary && body && label.textContent.endsWith(' · ' + summary[2])) {
      const [, title, lines] = summary
      card.setAttribute(marker, '')
      source.setAttribute('role', 'button')
      source.setAttribute('aria-label', '查看' + title + ' · ' + lines)
      source.tabIndex = 0
    } else if (card.hasAttribute(marker)) {
      reset(card, source)
    }
  }
  function reset(card, source) {
    card.removeAttribute(marker)
    for (const key of ['role', 'aria-label', 'tabindex']) source?.removeAttribute(key)
  }
  function scan(root) {
    for (const source of root.querySelectorAll(selector)) update(source)
  }
  const observer = new MutationObserver(records => {
    for (const { target, addedNodes } of records) {
      if (target.closest('.xterm')) continue
      const source = target.closest(selector)
      if (source) update(source)
      else for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue
        if (node.matches(selector)) update(node)
        else scan(node)
      }
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
  scan(document.body)

  function activate(event) {
    const source = event.target.closest?.('[data-terminal-copilot-card] [data-quote-preview-text]')
    if (!source) return
    if (event.type === 'keydown') {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
    }
    open(source.lastElementChild.textContent, source.firstElementChild.textContent)
  }
  document.addEventListener('click', activate, capture)
  document.addEventListener('keydown', activate, capture)
  return () => {
    observer.disconnect()
    for (const card of document.querySelectorAll('[data-terminal-copilot-card]')) {
      reset(card, card.querySelector('[data-quote-preview-text]'))
    }
  }
}
