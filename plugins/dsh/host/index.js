import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import backgrounds from '../client/backgrounds.json' with { type: 'json' }
import { serverFields } from '../../../packages/core/ssh.js'

export const inject = ['connection']

// Keep sidebar order independent of the home grid. Older files have only per-server flags.
function sidebarOrder(items, previous) {
  const visible = new Set(items.filter(item => item.showInSidebar).map(item => item.id))
  const kept = Array.isArray(previous) ? previous.filter(id => visible.delete(id)) : []
  return [...kept, ...visible]
}

export function createServerBook(dir, ...legacyDirs) {
  const file = join(dir, 'servers.json')
  const files = [file, ...legacyDirs.map(path => join(path, 'servers.json'))]
  let queue = Promise.resolve()
  async function readBook() {
    // Only fall back when a file is missing. An unreadable book must not be
    // overwritten with stale data. The first edit writes to the new path.
    for (const path of files) {
      try {
        return JSON.parse(await readFile(path, 'utf8'))
      } catch (error) {
        if (error.code !== 'ENOENT') throw Error('无法读取服务器列表，请检查本机配置')
      }
    }
    return { revision: 0, items: [] }
  }
  async function run({ op, id, data, revision }) {
    const book = await readBook()
    if (!Number.isSafeInteger(book?.revision) || !Array.isArray(book.items)) throw Error('服务器列表格式有误')
    const items = book.items.map(item => ({ id: item.id, ...serverFields(item) }))
    let background = Object.hasOwn(backgrounds, book.background) ? book.background : 'air'
    const pins = sidebarOrder(items, book.pins)
    if (op === 'list') return { items, pins, background, revision: book.revision }
    if (book.revision !== revision) throw Error('列表已更新，请刷新后重试')
    const at = items.findIndex(item => item.id === id)
    if (op === 'add') items.push({ id: randomUUID(), ...serverFields(data) })
    else if (op === 'background') {
      if (typeof data !== 'string' || !Object.hasOwn(backgrounds, data)) throw Error('未知的背景风格')
      background = data
    }
    else if (at < 0) throw Error('找不到该服务器')
    else if (op === 'move') {
      const from = pins.indexOf(id), to = pins.indexOf(data)
      if (from < 0 || to < 0) throw Error('只能移动左侧栏中的服务器')
      pins.splice(from, 1)
      pins.splice(to, 0, id)
    }
    else if (op === 'edit') items[at] = { id, ...serverFields(data) }
    else if (op === 'remove') items.splice(at, 1)
    else throw Error('不支持此操作')
    const result = { items, pins: sidebarOrder(items, pins), background, revision: revision + 1 }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const temp = file + '.' + randomUUID()
    try {
      await writeFile(temp, JSON.stringify(result, null, 2), { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } catch {
      await unlink(temp).catch(() => {})
      throw Error('保存失败，请检查配置目录权限')
    }
    return result
  }
  return input => {
    const task = queue.then(() => run(input))
    queue = task.catch(() => {})
    return task
  }
}

export function apply(ctx) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const book = createServerBook(join(home, 'terminal-copilot'), join(home, 'dsh-terminal'), join(home, 'dsh-terminal-quote'))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/terminal-copilot/servers', methods: ['POST'], requestBody: 'buffered',
    async fetch(req) {
      const reply = data => Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
      try {
        if (req.headers.get('content-type') !== 'application/json') return reply({ error: '需要 JSON 请求' })
        return reply(await book(await req.json()))
      } catch (error) {
        return reply({ error: error.message })
      }
    },
  }), 'terminal server book')
}
