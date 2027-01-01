function shortName(name, servers) {
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(name)) {
    const parts = name.split('.')
    for (const length of [2, 3]) {
      const suffix = parts.slice(-length).join('.')
      if (!servers.some(s => s.name !== name && s.name.endsWith('.' + suffix))) return '…' + suffix
    }
    return name
  }
  const chars = Array.from(name)
  return chars.length > 14 ? chars.slice(0, 8).join('') + '…' + chars.slice(-5).join('') : name
}

export function quoteSummary(text, name, servers = [], number) {
  const suffix = number ? ' #' + number : ''
  const detail = text.replace(/\n$/, '').split('\n').length + ' 行'
  return {
    label: (name ? shortName(name, servers) : '终端') + suffix + ' · ' + detail,
    title: name ? '终端选区 · ' + name + suffix : '终端选区',
    detail, body: text,
  }
}
