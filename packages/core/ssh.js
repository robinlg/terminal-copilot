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
