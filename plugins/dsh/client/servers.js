import { sshCommand } from '../../../packages/core/ssh.js'
import { quoteSummary } from '../../../packages/core/quote.js'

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
  return quoteSummary(text, name, servers, number)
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
