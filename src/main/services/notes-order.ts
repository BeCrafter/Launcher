// 目录树的自定义顺序:读写笔记库根下的隐藏文件 `.launcher-notes-order.json`。
//
// 顺序跟着笔记库走(换机器、同步目录都带着),所以不放 localStorage。
// 文件坏了、不存在都当作「没有自定义顺序」,不报错也不覆盖 —— 用户可能手改过它。

import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isSafeNoteId, parentOf } from '../../shared/notes'

export const NOTES_ORDER_FILE = '.launcher-notes-order.json'

/** 父目录路径(根层 '') → 这一层的 token 顺序。`d:` 目录、`n:` 笔记、`f:` 文件 */
export type NotesTreeOrder = Record<string, string[]>

const TOKEN = /^[dnf]:.+$/
/** 一层最多记这么多条;再多就是坏文件或恶意输入,不读 */
const MAX_LEVEL = 20_000

function validKey(key: string): boolean {
  return key === '' || isSafeNoteId(key)
}

/** 把任意输入收成合法顺序;不是对象返回 null(调用方据此拒绝写入) */
export function sanitizeNotesOrder(input: unknown): NotesTreeOrder | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null
  const out: NotesTreeOrder = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!validKey(key) || !Array.isArray(value)) continue
    const seen = new Set<string>()
    const list: string[] = []
    for (const token of value.slice(0, MAX_LEVEL)) {
      if (typeof token !== 'string' || !TOKEN.test(token) || seen.has(token)) continue
      const id = token.slice(2)
      // token 必须真的属于这一层:别的目录的条目写进来只会让显示顺序对不上
      if (!isSafeNoteId(id) || parentOf(id) !== key) continue
      seen.add(token)
      list.push(token)
    }
    out[key] = list
  }
  return out
}

export function readNotesOrder(dir: string): NotesTreeOrder {
  const file = join(dir, NOTES_ORDER_FILE)
  try {
    if (!existsSync(file)) return {}
    if (statSync(file).size > 4 * 1024 * 1024) return {}
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return {}
    const folders = (parsed as { folders?: unknown }).folders
    return sanitizeNotesOrder(folders) ?? {}
  } catch {
    return {}
  }
}

/** 先写临时文件再改名。返回实际写下去的顺序。 */
export function writeNotesOrder(dir: string, order: NotesTreeOrder): NotesTreeOrder {
  const clean = sanitizeNotesOrder(order) ?? {}
  // 空层没有意义,不写进去
  for (const key of Object.keys(clean)) if (clean[key].length === 0) delete clean[key]
  const file = join(dir, NOTES_ORDER_FILE)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ version: 1, folders: clean }, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
  return clean
}

function mapTokens(list: string[], fn: (token: string) => string | null): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const token of list) {
    const next = fn(token)
    if (next === null || seen.has(next)) continue
    seen.add(next)
    out.push(next)
  }
  return out
}

/**
 * 条目换了路径(改名或移动)。
 * 同层改名:token 原地替换,位置不变。
 * 换了父目录:从旧层拿掉;新层若有自定义顺序,不插进去 —— 显示时「不在顺序里」的条目排在最上面。
 * 目录还会把子孙的键和 token 一起换前缀。
 */
export function repathNotesOrder(
  order: NotesTreeOrder,
  kind: 'note' | 'folder' | 'file',
  from: string,
  to: string
): NotesTreeOrder {
  if (from === to) return order
  const prefix = kind === 'folder' ? 'd' : kind === 'note' ? 'n' : 'f'
  const rewrite = (id: string): string => {
    if (id === from) return to
    if (kind === 'folder' && id.startsWith(`${from}/`)) return `${to}${id.slice(from.length)}`
    return id
  }
  const out: NotesTreeOrder = {}
  for (const [key, list] of Object.entries(order)) {
    const nextKey = kind === 'folder' ? rewrite(key) : key
    out[nextKey] = mapTokens(list, (token) => {
      const id = token.slice(2)
      const nextId = rewrite(id)
      if (nextId === id && !(token === `${prefix}:${from}`)) return token
      // 换了层的条目不再属于这一层
      if (parentOf(nextId) !== nextKey) return null
      return `${token[0]}:${nextId}`
    })
  }
  return out
}

/** 条目被删:从所在层拿掉;目录连同它下面各层的键一起删。 */
export function dropNotesOrder(
  order: NotesTreeOrder,
  kind: 'note' | 'folder' | 'file',
  id: string
): NotesTreeOrder {
  const prefix = kind === 'folder' ? 'd' : kind === 'note' ? 'n' : 'f'
  const out: NotesTreeOrder = {}
  for (const [key, list] of Object.entries(order)) {
    if (kind === 'folder' && (key === id || key.startsWith(`${id}/`))) continue
    out[key] = list.filter(
      (token) =>
        token !== `${prefix}:${id}` &&
        !(kind === 'folder' && token.slice(2).startsWith(`${id}/`))
    )
  }
  return out
}

/** 顺序文件的变化签名(mtime + size);不存在返回 '' */
export function notesOrderSig(dir: string): string {
  try {
    const st = statSync(join(dir, NOTES_ORDER_FILE))
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return ''
  }
}
