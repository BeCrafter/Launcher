// frontmatter:手写窄子集解析 + **外科式改写**。
//
// 为什么不引 yaml 库:主导需求是「绝不丢失、绝不静默重写用户内容」。任何库都要走
// parse → 重新序列化,即使注释保留模式也会规范化引号/flow 风格/键序 —— 也就是改动了没让它改的行,
// 在用户的 git 仓库里制造 diff 噪音,正是要防的失败模式(js-yaml 更糟:会把 `created: 2026-10-09`
// 变成 Date、把 `on/yes/no` 变成布尔,而笔记的 frontmatter 必须每个值都是不透明字符串)。
// 项目文化也一致:domains/plist-xml.ts、domains/crontab.ts、lib/markdown.tsx 都是手写窄解析器,
// crontab.ts 明写「序列化即 join('\n'),未改动行字节级保真」—— 同一套纪律。
//
// **外科式改写比解析器正确性更重要**:patchFrontmatter 只替换本应用拥有的那几个键所在的行,
// 其余逐字节透传。于是「未知键能存活」不是解析器正确性的推论,而是写路径根本不产出那些行的**结构性保证**。

import {
  MAX_FRONTMATTER_BYTES,
  MAX_NOTE_PROPERTIES,
  MAX_NOTE_PROPERTY_KEY,
  MAX_NOTE_PROPERTY_VALUE,
  MAX_TAGS,
  TAG_MAX,
  type NoteRef
} from '../../shared/notes'
import { type FrontmatterSplit } from '../../shared/frontmatter-split'
import {
  QUICK_NOTE_THEMES,
  isQuickNoteShade,
  isQuickNoteTheme,
  readStickyOverride
} from '../../shared/quick-note-appearance'
import { normalizeNoteDate } from '../../shared/note-date'
import { normalizeRefs, normalizeTags } from './note-ref'

export { splitFrontmatter, type FrontmatterSplit } from '../../shared/frontmatter-split'

const KEY_RE = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/
/** 序列项:`  - xxx`(缩进可有可无,`-` 后须有空白) */
const SEQ_RE = /^\s*-\s+(.*)$/
/** 子键:可选 `- ` 前缀 + `key:` */
const SUBKEY_RE = /^\s*(?:-\s+)?([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/

/** 本应用拥有的键,以及它们在文件里的规范顺序 */
export const OWNED_KEYS = [
  'title',
  'created',
  'updated',
  'tags',
  'pinned',
  'refs',
  'stickyTheme',
  'stickyShade'
] as const
export type OwnedKey = (typeof OWNED_KEYS)[number]

export interface FrontmatterFields {
  title?: string
  created?: string
  updated?: string
  tags?: string[]
  pinned?: boolean
  refs?: NoteRef[]
  /** 这篇便签自己的色板。缺省 = 跟着全部便签的共用默认 */
  stickyTheme?: string
  /** 这篇便签自己的深浅。缺省 = 跟着全部便签的共用默认 */
  stickyShade?: string
  /**
   * 顶层 `date:`(YYYY-MM-DD)。日历 / 今日用它聚合;保存时可由属性面板显式改写。
   * **不在 OWNED_KEYS 里** —— 保存/改名/移动默认逐字节透传,只有属性面板的编辑才写它。
   */
  date?: string
}

export interface FrontmatterReadResult {
  fields: FrontmatterFields
  /** 认得但形态无法解析的键:读作缺失、写时跳过(绝不覆盖) */
  issues: string[]
  /** refs 段不是本应用认识的形态 → 只读、不显示 chips */
  refsUnparsed: boolean
}

function isBlankOrComment(line: string): boolean {
  return /^\s*(?:#.*)?$/.test(line)
}

// ── 读 ──

/** 顶层键块:head 是键行,块体延伸到下一个顶层键之前(尾部空行/注释行不算块体,保持原样) */
interface KeyBlock {
  key: string
  head: number
  end: number
  /** 键行 `:` 之后的原文 */
  inline: string
}

function scanBlocks(lines: string[]): Map<string, KeyBlock> {
  // 块体边界由「下一个**任意**顶层键」决定,不是「下一个拥有键」——
  // 否则 title 会把夹在它和 created 之间的未知键整段吞进块体,替换 title 时连带删掉它们。
  const allHeads: number[] = []
  for (let i = 0; i < lines.length; i++) if (KEY_RE.test(lines[i])) allHeads.push(i)

  const out = new Map<string, KeyBlock>()
  for (let h = 0; h < allHeads.length; h++) {
    const head = allHeads[h]
    const m = KEY_RE.exec(lines[head])!
    if (!(OWNED_KEYS as readonly string[]).includes(m[1])) continue
    const nextHead = h + 1 < allHeads.length ? allHeads[h + 1] : lines.length
    let end = nextHead
    // 尾部空行/注释行留给「未拥有」路径原样透传,不卷进块体(否则替换该键会顺手删掉它们)
    while (end > head + 1 && isBlankOrComment(lines[end - 1])) end--
    out.set(m[1], { key: m[1], head, end, inline: m[2] })
  }
  return out
}

/** 标量:裸值 / 双引号 / 单引号。**不做类型强制** —— 值里带 `:` 或 `#` 都安全(只按第一个 `:` 切分) */
function parseScalar(raw: string): string | null {
  const s = raw.trim()
  if (s === '') return ''
  if (s.startsWith('#')) return '' // 整行注释
  if (/^[|>]/.test(s)) return null // 块标量:多行,不是我们写的形态
  if (/^[&*!]/.test(s)) return null // 锚点 / 别名 / 标签
  if (/^[[{]/.test(s)) return null // flow 集合:交给各键自己的解析器
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  return s
}

/** 块体里除空行/注释行以外的内容行 */
function bodyLinesOf(lines: string[], b: KeyBlock): string[] {
  return lines.slice(b.head + 1, b.end).filter((l) => !isBlankOrComment(l))
}

/**
 * 只读的顶层标量(本应用不拥有的键)。
 * 写路径只认 OWNED_KEYS / scanBlocks,所以这里读到的值永远不会被改写。
 * 列 0 才算是顶层键:块标量 / 嵌套 map 里的同名行不认。
 */
function readForeignScalar(lines: string[], key: string): string | undefined {
  for (const line of lines) {
    const m = KEY_RE.exec(line)
    if (m === null || m[1] !== key) continue
    return parseScalar(m[2]) ?? undefined
  }
  return undefined
}

/**
 * 日记 / 日历用的 `date:`。只收合法日历日(ISO 日期时间取日期前缀);
 * 非法值当作没有日期 —— 它不是本应用拥有的键,不值得记进 frontmatterIssues。
 */
function readNoteDate(lines: string[]): string | undefined {
  return normalizeNoteDate(readForeignScalar(lines, 'date')) ?? undefined
}

/** 属性键:与 KEY_RE 同形;保留键显式拒绝,防原型污染 */
const PROPERTY_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/
const RESERVED_PROPERTY_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** 顶层键行 + 它的块体边界(到下一个顶层键之前) */
interface TopLevelKey {
  head: number
  key: string
  /** 键行 `:` 之后的原文 */
  inline: string
  end: number
}

function topLevelKeys(lines: string[]): TopLevelKey[] {
  const out: TopLevelKey[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = KEY_RE.exec(lines[i])
    if (m !== null) out.push({ head: i, key: m[1], inline: m[2], end: lines.length })
  }
  for (let i = 0; i < out.length; i++) {
    out[i].end = out[i + 1]?.head ?? lines.length
  }
  return out
}

export interface ForeignPropertyLimits {
  maxKeys?: number
  maxKeyLength?: number
  maxValueLength?: number
}

/**
 * 聚合视图用的顶层标量属性。
 *
 * 与 `readForeignScalar` 的差别:
 *   · 同名键取**最后一条**(YAML / 本应用 owned-key 的语义;date 仍走第一条);
 *   · 跳过嵌套 map / 块标量 / flow 集合,只收录单行可解析标量;
 *   · 数量 / 键长 / 值长都有上限 —— 列表 payload 会带全部笔记。
 */
export function readForeignProperties(
  lines: string[],
  limits: ForeignPropertyLimits = {}
): Record<string, string> {
  const maxKeys = limits.maxKeys ?? MAX_NOTE_PROPERTIES
  const maxKeyLength = limits.maxKeyLength ?? MAX_NOTE_PROPERTY_KEY
  const maxValueLength = limits.maxValueLength ?? MAX_NOTE_PROPERTY_VALUE
  const last = new Map<string, TopLevelKey>()
  for (const entry of topLevelKeys(lines)) last.set(entry.key, entry) // 后出现的覆盖前面的
  const out = new Map<string, string>()
  for (const [key, entry] of last) {
    if (out.size >= maxKeys) break
    if ((OWNED_KEYS as readonly string[]).includes(key) || key === 'date') continue
    if (key.length > maxKeyLength || !PROPERTY_KEY_RE.test(key) || RESERVED_PROPERTY_KEYS.has(key)) {
      continue
    }
    if (bodyLinesOf(lines, entry).length > 0) continue // 嵌套 map / 块标量
    const value = parseScalar(inlineWithoutBareComment(entry.inline))?.trim()
    if (value === undefined || value === '') continue
    out.set(key, value.slice(0, maxValueLength))
  }
  // Map + fromEntries:键名再怪也不会写到 Object.prototype 上
  return Object.fromEntries(out)
}

/** 裸标量的行尾注释:`待办 # 说明` → `待办`;引号值原样返回(里面的 # 不是注释) */
function inlineWithoutBareComment(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) return raw
  const at = raw.indexOf(' #')
  return at < 0 ? raw : raw.slice(0, at)
}

function readScalarKey(
  lines: string[],
  b: KeyBlock | undefined,
  issues: string[],
  key: string
): string | undefined {
  if (!b) return undefined
  if (bodyLinesOf(lines, b).length > 0) {
    // 值另起多行(块标量 / 嵌套 map):不是我们写的形态 → 读作缺失,写时跳过
    issues.push(key)
    return undefined
  }
  const v = parseScalar(b.inline)
  if (v === null) {
    issues.push(key)
    return undefined
  }
  return v
}

function readTags(lines: string[], b: KeyBlock | undefined, issues: string[]): string[] | undefined {
  if (!b) return undefined
  const inline = b.inline.trim()
  if (inline.startsWith('[')) {
    // flow 形态可读(读得懂就显示),但只在 tags 真的变化时才被改写成块形态
    if (!inline.endsWith(']')) {
      issues.push('tags')
      return undefined
    }
    const inner = inline.slice(1, -1)
    const parts = inner === '' ? [] : inner.split(',')
    return normalizeTags(
      parts.map((p) => parseScalar(p) ?? ''),
      MAX_TAGS,
      TAG_MAX
    )
  }
  if (inline !== '' && !inline.startsWith('#')) {
    // `tags: foo` —— YAML 会读成单元素序列,跟着走
    const v = parseScalar(inline)
    if (v === null) {
      issues.push('tags')
      return undefined
    }
    return normalizeTags([v], MAX_TAGS, TAG_MAX)
  }
  const items: string[] = []
  for (const line of bodyLinesOf(lines, b)) {
    const m = SEQ_RE.exec(line)
    if (!m) {
      issues.push('tags')
      return undefined
    }
    const v = parseScalar(m[1])
    if (v === null) {
      issues.push('tags')
      return undefined
    }
    items.push(v)
  }
  return normalizeTags(items, MAX_TAGS, TAG_MAX)
}

/** refs 块里的一个条目:raw 行范围 + 解析出的 ref(解析不出为 null) */
interface RefEntry {
  ref: NoteRef | null
  /** 在 lines 里的下标范围 [start, end) */
  start: number
  end: number
  /** 拥有子键 → 行下标 */
  subLines: Map<string, number>
}

function scanRefEntries(lines: string[], b: KeyBlock): RefEntry[] {
  const entries: RefEntry[] = []
  let i = b.head + 1
  while (i < b.end) {
    const m = SEQ_RE.exec(lines[i])
    if (!m) {
      if (isBlankOrComment(lines[i])) {
        i++
        continue
      }
      return [] // 形态不认识 → 交给调用方判 refsUnparsed
    }
    const start = i
    const subLines = new Map<string, number>()
    const first = SUBKEY_RE.exec(lines[i])
    if (!first) return [] // `- {…}` / `- 裸标量` 之类
    subLines.set(first[1], i)
    i++
    // 续行:缩进更深的 `key: value`;再深一层(嵌套)就不认了
    while (i < b.end) {
      const line = lines[i]
      if (isBlankOrComment(line)) {
        i++
        continue
      }
      if (SEQ_RE.test(line)) break // 下一个条目
      const sub = SUBKEY_RE.exec(line)
      if (!sub || !/^\s/.test(line)) return []
      subLines.set(sub[1], i)
      i++
    }
    const valueOf = (k: string): string | undefined => {
      const at = subLines.get(k)
      if (at === undefined) return undefined
      const v = parseScalar(SUBKEY_RE.exec(lines[at])![2])
      return v === null ? undefined : v
    }
    const type = valueOf('type')
    const key = valueOf('key')
    const ref =
      type && key
        ? {
            type,
            key,
            label: valueOf('label') ?? key,
            ...(valueOf('detail') !== undefined ? { detail: valueOf('detail')! } : {})
          }
        : null
    entries.push({ ref, start, end: i, subLines })
  }
  return entries
}

function readRefs(
  lines: string[],
  b: KeyBlock | undefined
): { refs?: NoteRef[]; unparsed: boolean } {
  if (!b) return { unparsed: false }
  if (b.inline.trim().startsWith('[')) return { unparsed: true } // flow 形态:不解析、不重写
  if (bodyLinesOf(lines, b).length === 0) return { refs: [], unparsed: false }
  const entries = scanRefEntries(lines, b)
  if (entries.length === 0) return { unparsed: true }
  return {
    refs: normalizeRefs(entries.map((e) => e.ref).filter((r): r is NoteRef => r !== null)),
    unparsed: false
  }
}

export function readFrontmatter(split: FrontmatterSplit): FrontmatterReadResult {
  if (!split.present || split.opaque) return { fields: {}, issues: [], refsUnparsed: false }

  const lines = split.lines
  const blocks = scanBlocks(lines)
  const issues: string[] = []
  const fields: FrontmatterFields = {}

  const title = readScalarKey(lines, blocks.get('title'), issues, 'title')
  if (title !== undefined && title !== '') fields.title = title

  // created/updated 是**不透明字符串**:`2026-10-09` 就该原样留着,不能被任何东西转成 Date
  const created = readScalarKey(lines, blocks.get('created'), issues, 'created')
  if (created !== undefined && created !== '') fields.created = created
  const updated = readScalarKey(lines, blocks.get('updated'), issues, 'updated')
  if (updated !== undefined && updated !== '') fields.updated = updated

  const tags = readTags(lines, blocks.get('tags'), issues)
  if (tags !== undefined) fields.tags = tags

  const pb = blocks.get('pinned')
  if (pb) {
    const v = (parseScalar(pb.inline) ?? '').toLowerCase()
    fields.pinned = v === 'true' || v === 'yes' || v === 'on'
  }

  const { refs, unparsed } = readRefs(lines, blocks.get('refs'))
  if (refs !== undefined) fields.refs = refs

  // 非法值读作没有覆盖。旧版 stickyTheme: violet 自动视为 theme（跟随主色）。写路径只在 patch 带了这两个键时才动它们
  const stickyTheme = readScalarKey(lines, blocks.get('stickyTheme'), issues, 'stickyTheme')
  const normalizedTheme = readStickyOverride(stickyTheme, QUICK_NOTE_THEMES)
  if (normalizedTheme !== undefined) fields.stickyTheme = normalizedTheme
  const stickyShade = readScalarKey(lines, blocks.get('stickyShade'), issues, 'stickyShade')
  if (stickyShade !== undefined && isQuickNoteShade(stickyShade)) fields.stickyShade = stickyShade

  // 只读:日历按它聚合。写路径完全看不到这个键(不在 OWNED_KEYS 里)
  const date = readNoteDate(lines)
  if (date !== undefined) fields.date = date

  return { fields, issues, refsUnparsed: unparsed }
}

// ── 写 ──

/** YAML 里有歧义或会被吞掉的值形态 —— 命中就加引号 */
const AMBIGUOUS = /^(?:true|false|null|yes|no|on|off|~|-?\d+(?:\.\d+)?)$/i
const UNSAFE_START = /^[\s>|&*!%@`{}[\],#'"-]/
const UNSAFE_INSIDE = /:\s|[\s]#|[\n\r]|\s$/

function scalar(v: string): string {
  if (v === '') return '""'
  if (AMBIGUOUS.test(v) || UNSAFE_START.test(v) || UNSAFE_INSIDE.test(v)) return JSON.stringify(v)
  return v
}

/** 保留行首(键名与 `- ` 前缀),只换 `:` 之后的值 */
function replaceValue(line: string, value: string): string {
  const at = line.indexOf(':')
  return `${line.slice(0, at)}: ${scalar(value)}`
}

/** 属性行替换:裸值的行尾注释原样接回(引号值里的 `#` 不是注释) */
function replacePropertyValue(line: string, value: string): string {
  const at = line.indexOf(':')
  const inline = line.slice(at + 1)
  const trimmed = inline.trimStart()
  const commentAt =
    trimmed.startsWith('"') || trimmed.startsWith("'") ? -1 : inline.indexOf(' #')
  const suffix = commentAt < 0 ? '' : inline.slice(commentAt)
  return `${line.slice(0, at)}: ${scalar(value)}${suffix}`
}

export type ForeignPropertyPatch = Record<string, string | null>

/**
 * 外科式改写一个 / 几个顶层标量属性。作用于**已经过 patchFrontmatter 的 frontmatter 行**。
 *
 * 只动目标键那一行;同名键改最后一条(读也取最后一条,二者一致);`null` / 空串删除该行;
 * 文件里没有该键且值非空时追加到末尾。
 *
 * 两遍扫描:先全部校验,任一键不合法 / 带块体 / 现有值无法解析 → 整次拒绝,
 * 不会出现「改了一半才失败」。拒绝时调用方拿到 error,不落盘。
 */
export function patchForeignProperties(
  lines: string[],
  patch: ForeignPropertyPatch
): { ok: true; lines: string[] } | { ok: false; error: string } {
  const entries = Object.entries(patch)
  if (entries.length === 0) return { ok: true, lines }

  const last = new Map<string, TopLevelKey>()
  for (const entry of topLevelKeys(lines)) last.set(entry.key, entry)
  const replace = new Map<number, string | null>()
  const appended: string[] = []

  for (const [key, raw] of entries) {
    if (
      !PROPERTY_KEY_RE.test(key) ||
      key.length > MAX_NOTE_PROPERTY_KEY ||
      RESERVED_PROPERTY_KEYS.has(key) ||
      (OWNED_KEYS as readonly string[]).includes(key) ||
      key === 'date'
    ) {
      return { ok: false, error: `不能改写属性「${key}」` }
    }
    const value = typeof raw === 'string' ? raw.trim() : ''
    const existing = last.get(key)
    if (existing !== undefined) {
      if (bodyLinesOf(lines, existing).length > 0) {
        return { ok: false, error: `属性「${key}」不是单行标量,不能改写` }
      }
      if (parseScalar(existing.inline) === null) {
        return { ok: false, error: `属性「${key}」的写法无法解析,不能改写` }
      }
      replace.set(existing.head, value === '' ? null : replacePropertyValue(lines[existing.head], value))
    } else if (value !== '') {
      appended.push(`${key}: ${scalar(value)}`)
    }
  }

  const out: string[] = []
  lines.forEach((line, i) => {
    if (!replace.has(i)) {
      out.push(line)
      return
    }
    const next = replace.get(i)
    if (next !== null) out.push(next as string)
  })
  out.push(...appended)
  return { ok: true, lines: out }
}

/**
 * 外科式改写顶层 `date:`。作用于**已经过 patchFrontmatter 的 frontmatter 行**。
 *
 * 与属性改写同一条纪律:只动这一个键那一行,其余字节原样保留。
 * 与 `readForeignProperties` 的「同名键取最后一条」不同,`date` 的**读取取第一条**
 * (`readForeignScalar`),所以这里也改第一条 —— 所见即所改。其余同名行保持原样。
 *
 * `null` / 空串删除该键;值必须是真实日历日(`normalizeNoteDate`),否则整次拒绝。
 * 文件里没有该键时追加到末尾;传入空行数组(新建 frontmatter)时直接返回这一行。
 */
export function patchNoteDate(
  lines: string[],
  value: string | null
): { ok: true; lines: string[] } | { ok: false; error: string } {
  const raw = typeof value === 'string' ? value.trim() : ''
  let next: string | null = null
  if (raw !== '') {
    next = normalizeNoteDate(raw)
    if (next === null) return { ok: false, error: `「${raw}」不是合法日期(应为 YYYY-MM-DD)` }
  }

  const existing = topLevelKeys(lines).find((entry) => entry.key === 'date')
  if (existing === undefined) {
    if (next === null) return { ok: true, lines }
    return { ok: true, lines: [...lines, `date: ${scalar(next)}`] }
  }
  if (bodyLinesOf(lines, existing).length > 0) {
    return { ok: false, error: 'date 不是单行标量,不能改写' }
  }
  if (parseScalar(existing.inline) === null) {
    return { ok: false, error: 'date 的写法无法解析,不能改写' }
  }

  const out = [...lines]
  if (next !== null) {
    // 原位替换:保留裸值的行尾 `# 注释`,与属性改写一致
    out[existing.head] = replacePropertyValue(lines[existing.head], next)
  } else {
    out.splice(existing.head, 1)
  }
  return { ok: true, lines: out }
}

function renderRefEntry(ref: NoteRef, indent: string): string[] {
  const out = [
    `${indent}- type: ${scalar(ref.type)}`,
    `${indent}  key: ${scalar(ref.key)}`,
    `${indent}  label: ${scalar(ref.label)}`
  ]
  if (ref.detail !== undefined) out.push(`${indent}  detail: ${scalar(ref.detail)}`)
  return out
}

/**
 * 复用既有条目的原始行,只替换 type/key/label/detail 的值 —— 条目里的**未知子键因此原样存活**。
 * detail 在新值里没有时删掉那一行;新增的拥有子键补在第一行之后。
 */
function patchRefEntry(lines: string[], entry: RefEntry, ref: NoteRef): string[] {
  const want = new Map<string, string | undefined>([
    ['type', ref.type],
    ['key', ref.key],
    ['label', ref.label],
    ['detail', ref.detail]
  ])
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = entry.start; i < entry.end; i++) {
    const line = lines[i]
    const sub = SUBKEY_RE.exec(line)
    const name = sub?.[1]
    if (name !== undefined && want.has(name)) {
      seen.add(name)
      const value = want.get(name)
      if (value === undefined) continue // detail 被移除
      out.push(replaceValue(line, value))
    } else {
      out.push(line) // 未知子键 / 空行 / 注释行:原样
    }
  }
  const indent = /^(\s*)/.exec(lines[entry.start])?.[1] ?? '  '
  for (const [name, value] of want) {
    if (seen.has(name) || value === undefined) continue
    out.push(`${indent}  ${name}: ${scalar(value)}`)
  }
  return out
}

function renderRefs(lines: string[], b: KeyBlock | undefined, refs: NoteRef[]): string[] {
  const existing = b ? scanRefEntries(lines, b) : []
  const used = new Set<number>()
  const out: string[] = []
  for (const ref of refs) {
    const hit = existing.findIndex(
      (e, i) => !used.has(i) && e.ref && e.ref.type === ref.type && e.ref.key === ref.key
    )
    if (hit >= 0) {
      used.add(hit)
      out.push(...patchRefEntry(lines, existing[hit], ref))
    } else {
      out.push(...renderRefEntry(ref, '  '))
    }
  }
  return out
}

/** 渲染一个拥有键;返回 null 表示「这个键不该出现在文件里」 */
function renderKey(
  lines: string[],
  key: OwnedKey,
  value: unknown,
  existing: KeyBlock | undefined
): string[] | null {
  switch (key) {
    case 'title': {
      const v = typeof value === 'string' ? value.trim() : ''
      return v === '' ? null : [`title: ${scalar(v)}`]
    }
    case 'created':
    case 'updated': {
      const v = typeof value === 'string' ? value.trim() : ''
      return v === '' ? null : [`${key}: ${scalar(v)}`]
    }
    case 'tags': {
      const tags = normalizeTags(value, MAX_TAGS, TAG_MAX)
      // 语义未变 → **原样透传**。这一步不只是省 diff:flow 形态(`tags: [a, b]`)读得懂,
      // 但只有真的改了才改写成块形态,否则一次无关的保存就会重排用户的写法。
      if (existing && tagsEqual(readTags(lines, existing, []), tags)) {
        return lines.slice(existing.head, existing.end)
      }
      if (tags.length === 0) return null
      return ['tags:', ...tags.map((t) => `  - ${scalar(t)}`)]
    }
    case 'pinned':
      return value === true ? ['pinned: true'] : null
    case 'stickyTheme':
    case 'stickyShade': {
      // 空串 = 删掉这篇上的覆盖,回到共用默认。非法值同样不写,避免把坏值落进文件
      const v = typeof value === 'string' ? value.trim() : ''
      if (v === '') return null
      const ok = key === 'stickyTheme' ? isQuickNoteTheme(v) : isQuickNoteShade(v)
      return ok ? [`${key}: ${scalar(v)}`] : null
    }
    case 'refs': {
      const refs = normalizeRefs(value)
      const old = existing ? readRefs(lines, existing) : { refs: undefined, unparsed: false }
      // 同上:未变则原样透传。refsUnparsed 时 old.refs 为 undefined,必然走重写分支 ——
      // 那条路径由 UI 把关(形态不认识时禁用关联编辑,只留显式的「重写 refs 段」按钮)。
      if (existing && !old.unparsed && old.refs && refsEqual(old.refs, refs)) {
        return lines.slice(existing.head, existing.end)
      }
      if (refs.length === 0) return null
      return ['refs:', ...renderRefs(lines, existing, refs)]
    }
  }
}

function tagsEqual(a: string[] | undefined, b: string[]): boolean {
  return a !== undefined && a.length === b.length && a.every((v, i) => v === b[i])
}

function refsEqual(a: NoteRef[], b: NoteRef[]): boolean {
  return (
    a.length === b.length &&
    a.every((r, i) => r.type === b[i].type && r.key === b[i].key && r.label === b[i].label && r.detail === b[i].detail)
  )
}

/**
 * 外科式改写:按原顺序走一遍,拥有的键就地替换,其余行(未知键、空行、注释)逐字节透传。
 * 文件里没有、patch 里有的键按规范顺序追加到末尾。
 */
export function patchFrontmatter(
  split: FrontmatterSplit,
  patch: Partial<FrontmatterFields>
): string[] {
  const lines = split.lines
  const blocks = scanBlocks(lines)
  const replaced = new Set<number>()
  const out: string[] = []

  for (let i = 0; i < lines.length; i++) {
    if (replaced.has(i)) continue
    const owned = OWNED_KEYS.find((k) => blocks.get(k)?.head === i)
    if (owned === undefined) {
      out.push(lines[i])
      continue
    }
    const block = blocks.get(owned)!
    for (let k = block.head; k < block.end; k++) replaced.add(k)
    if (Object.prototype.hasOwnProperty.call(patch, owned)) {
      const rendered = renderKey(lines, owned, patch[owned], block)
      if (rendered) out.push(...rendered)
    } else {
      out.push(...lines.slice(block.head, block.end)) // 未被 patch 触及:原样
    }
  }

  for (const key of OWNED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    if (blocks.has(key)) continue
    const rendered = renderKey(lines, key, patch[key], undefined)
    if (rendered) out.push(...rendered)
  }

  return out
}

/** 新建文件时的完整 frontmatter 区 */
export function renderFrontmatter(fields: FrontmatterFields): string[] {
  return patchFrontmatter(
    { present: false, unclosed: false, bom: false, eol: '\n', lines: [], bodyLines: [], opaque: false },
    fields
  )
}

/**
 * 拼回整份文件。`frontmatterLines` 为 null 表示不写 frontmatter 区(裸正文文件)。
 * 行数组一律以 `\n` 为内部约定,这里按检测到的 eol 统一还原。
 */
export function assembleFile(o: {
  bom: boolean
  eol: '\n' | '\r\n'
  frontmatterLines: string[] | null
  body: string
}): string {
  const bodyLines = o.body.split('\n')
  const all =
    o.frontmatterLines === null ? bodyLines : ['---', ...o.frontmatterLines, '---', ...bodyLines]
  return (o.bom ? '﻿' : '') + all.join(o.eol)
}

/** 正文行 → 字符串(读路径用) */
export function bodyText(split: FrontmatterSplit): string {
  return split.bodyLines.join('\n')
}
