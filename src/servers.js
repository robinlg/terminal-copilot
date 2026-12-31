// Only connection coordinates cross the storage boundary. Authentication is
// handled by the user's ssh client (including ~/.ssh/config and ssh-agent).
export function serverFields(input) {
  const host = String(input.host ?? '').trim().replace(/^\[([0-9a-f:]+)\]$/i, '$1')
  const user = String(input.user ?? '').trim()
  const port = String(input.port ?? '').trim()
  const name = String(input.name ?? '').trim() || host
  const group = String(input.group ?? '').trim()
  if (!/^[a-z0-9_][a-z0-9_.-]{0,252}$/i.test(host)) {
    if (!/^[a-f0-9:.]{2,45}$/i.test(host)) throw Error('请输入主机名、IP 或 SSH 别名')
    try { new URL('http://[' + host + ']/') } catch { throw Error('IPv6 地址不正确') }
  }
  if (user && !/^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(user)) throw Error('用户名只能包含字母、数字、点、下划线和连字符')
  if (port && (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535)) throw Error('端口须在 1 到 65535 之间')
  if (name.length > 64 || group.length > 24 || /[\u0000-\u001f\u007f]/.test(name + group))
    throw Error('名称或分组过长，或包含控制字符')
  return { name, host, user, port: port ? String(+port) : '', group, showInSidebar: (input.showInSidebar ?? input.starred) === true }
}

// Parse only connection coordinates. Rebuild the command from validated
// fields instead of sending pasted shell text to a terminal.
export function parseSSH(input) {
  const source = input.trim()
  if (!source || /[\r\n]/.test(source)) throw Error('请输入一条 SSH 命令或主机地址')
  const words = source.split(/\s+/)
  const ssh = words[0] === 'ssh'
  if (ssh) words.shift()
  let user = '', port = '', target = ''
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (ssh && /^-[pl]/.test(word)) {
      const value = word.slice(2) || words[++i]
      if (!value || (word[1] === 'p' ? port : user)) throw Error('请检查 SSH 用户名和端口参数')
      if (word[1] === 'p') port = value
      else user = value
    } else if (!target && !word.startsWith('-')) target = word
    else throw Error('仅支持 SSH 地址、用户名和端口，其他选项请使用 SSH 配置别名')
  }
  if (target.includes('@')) {
    const at = target.indexOf('@')
    if (!at || user) throw Error('请检查 SSH 用户名')
    user = target.slice(0, at)
    target = target.slice(at + 1)
  }
  const pair = target.match(/^(\[[\da-f:]+\]|[^:]+):(\d+)$/i)
  if (pair) {
    if (port) throw Error('请只指定一个端口')
    target = pair[1]
    port = pair[2]
  }
  const fields = serverFields({ host: target, user, port })
  return { host: fields.host, user: fields.user, port: fields.port }
}

export function address(server) {
  const host = server.host.includes(':') && server.port ? '[' + server.host + ']' : server.host
  return (server.user ? server.user + '@' : '') + host + (server.port ? ':' + server.port : '')
}

export function sshCommand(server) {
  const { user, host, port } = serverFields(server)
  return 'ssh ' + (port ? '-p ' + port + ' ' : '') + (user ? user + '@' : '') + host
}

// Splits use their source session. A connection from Home only reuses an idle draft.
export async function connectionSession(ctx, signal, emptyDraft) {
  const selected = () => ctx.uiSession.adapter.current.getSnapshot().key
  const original = selected()
  const mounted = ctx.sidebarRight.mounted.getSnapshot()
  const check = () => {
    if (signal.aborted || selected() !== original || ctx.sidebarRight.mounted.getSnapshot() !== mounted)
      throw Error('会话已切换或操作已取消，未发送 SSH 命令')
  }
  check()
  const { byId } = ctx.sessions.list.getSnapshot()
  const summary = byId[original]
  if (original && original === mounted && summary?.blank &&
      !summary.running && emptyDraft(original) &&
      !ctx.sidebarRight.tabsIn(original).some(tab => ['terminal', 'browser', 'work-browser-web'].includes(tab.kind))) {
    return { session: original, created: false }
  }
  const { items } = ctx.workspaces.list.getSnapshot()
  const workspace = original ? items.find(item => item.sessionIds.includes(original))
    : items.length === 1 ? items[0] : undefined
  if (!workspace) throw Error('请先打开工作区')
  const session = await ctx.sessions.create({ workspaceId: workspace.workspaceId })
  if (!session || session === original || byId[session]) throw Error('未能创建独立会话')
  check()
  return { session, created: true, previous: original }
}

// Remember the launch target on the actual terminal view, never on the whole
// conversation. Closing a view also releases its association.
const terminalSources = new WeakMap()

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

export function terminalQuoteSummary(ctx, session, tabId, text, servers = [], source) {
  const tab = ctx.sidebarRight.tabsIn(session).find(t => t.id === tabId && t.kind === 'terminal')
  const connection = tab && source?.contentId === tab.contentId ? source : undefined
  let name
  if (tab) {
    const view = ctx.webTerminals.view(session, tab.id, tab.contentId)
    name = terminalSources.get(view) || connection?.name
    // DSH retains a renamed terminal across renderer reloads. Only recover
    // saved names, never arbitrary shell titles or text from the selection.
    if (!name) {
      const { info } = view.state.getSnapshot()
      if (info?.origin === 'user' && info.title !== info.shell?.name &&
          servers.some(s => s.name === info.title)) name = info.title
    }
  }
  const number = connection?.number > 1 ? connection.number : null
  const suffix = number ? ' #' + number : ''
  const detail = text.replace(/\n$/, '').split('\n').length + ' 行'
  return {
    label: (name ? shortName(name, servers) : '终端') + suffix + ' · ' + detail,
    title: name ? '终端选区 · ' + name + suffix : '终端选区',
    detail, body: text,
  }
}

// Only the new native tab can receive this one explicit connection request.
// Never send on a reused terminal, remount, reconnect or after switching tabs.
export async function launchTerminal(ctx, server, signal, expectedSession, splitFrom) {
  const side = ctx.sidebarRight
  const session = side.mounted.getSnapshot()
  if (signal.aborted) throw Error('已取消连接')
  if (!session || (expectedSession && session !== expectedSession)) throw Error('目标会话已切换，取消连接')
  const command = server && sshCommand(server)
  const before = new Set(side.tabsIn(session).map(tab => tab.id))
  const sameChat = () => {
    const chat = splitFrom.chat ?? session
    return ctx.uiSession.adapter.current.getSnapshot().key === chat &&
      (chat === session || splitFrom.currentChat?.(session) === chat)
  }
  if (splitFrom) {
    if (splitFrom.sessionId !== session || side.active()?.id !== splitFrom.tabId ||
        side.active()?.contentId !== splitFrom.contentId || side.active()?.kind !== 'terminal' ||
        !sameChat())
      throw Error('当前终端已切换，取消分栏连接')
    splitFrom.add(splitFrom)
  } else side.openTab('terminal', { revealIfOpened: false })
  const tab = side.active()
  if (tab?.kind !== 'terminal' || before.has(tab.id) || side.mounted.getSnapshot() !== session)
    throw Error('未能创建独立终端')
  if (!command) return tab.id
  const view = ctx.webTerminals.view(session, tab.id, tab.contentId)
  const deadline = Date.now() + 15000
  while (!signal.aborted && Date.now() < deadline) {
    if (side.mounted.getSnapshot() !== session || side.active()?.id !== tab.id ||
        side.active()?.contentId !== tab.contentId || !side.isExpanded() ||
        (splitFrom && (!side.tabsIn(session).some(t => t.contentId === splitFrom.contentId) || !sameChat())))
      throw Error('已离开新终端，取消连接')
    const { phase, info, writable } = view.state.getSnapshot()
    if (phase === 'connected' && writable) {
      if (info?.state !== 'running' || info.origin !== 'user' || info.control !== 'user')
        throw Error('终端当前不可输入')
      view.write(command + '\r', true)
      terminalSources.set(view, server.name || server.host)
      void view.rename(server.name).catch(() => {})
      return tab.id
    }
    if (['closed', 'closing', 'failed', 'disconnected'].includes(phase)) throw Error('终端启动失败，请检查终端提示')
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  throw Error(signal.aborted ? '已取消连接' : '启动终端超时，未发送 SSH 命令')
}
