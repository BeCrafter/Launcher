// 文档属性（frontmatter 顶层单行标量）的校验、差异与候选。
//
// 这里不碰 store / React，供属性面板与单测共用。校验规则必须和主进程的
// `patchForeignProperties` / `patchNoteDate` 保持一致 —— 界面先拦一次，
// 主进程再拒绝一次；两边任何一侧放宽都会让「看起来能填、保存却失败」重新出现。

import type { NoteMeta } from '@shared/notes'
import {
  MAX_NOTE_PROPERTIES,
  MAX_NOTE_PROPERTY_KEY,
  MAX_NOTE_PROPERTY_VALUE,
  NOTE_SYSTEM_KEYS
} from '@shared/notes'
import { normalizeNoteDate } from '@shared/note-date'
import { propertyFacets } from './notes-views'

/**
 * 属性面板不可写的系统键。**唯一来源**是 `@shared/notes` 的 NOTE_SYSTEM_KEYS,
 * 主进程的 OWNED_KEYS + date 由单测与它对表。
 */
export const SYSTEM_PROPERTY_KEYS: readonly string[] = NOTE_SYSTEM_KEYS

const SYSTEM_KEYS = new Set(SYSTEM_PROPERTY_KEYS)
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const PROPERTY_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/

/** 库里还没有任何属性时的起始参考（值与聚合视图的状态词一致）。 */
const STARTER_VALUES: Record<string, string[]> = {
  status: ['待办', '进行中', '已完成']
}

export type PropertyIssue =
  | 'keyEmpty'
  | 'keyShape'
  | 'keyTooLong'
  | 'keySystem'
  | 'keyDuplicate'
  | 'tooMany'
  | 'valueEmpty'
  | 'valueTooLong'
  | 'dateInvalid'

export type PropertyCheck = { ok: true } | { ok: false; issue: PropertyIssue }

const OK: PropertyCheck = { ok: true }

export function validatePropertyKey(
  key: string,
  existing: Record<string, string>
): PropertyCheck {
  const trimmed = key.trim()
  if (trimmed === '') return { ok: false, issue: 'keyEmpty' }
  if (!PROPERTY_KEY_RE.test(trimmed) || RESERVED_KEYS.has(trimmed)) {
    return { ok: false, issue: 'keyShape' }
  }
  if (trimmed.length > MAX_NOTE_PROPERTY_KEY) return { ok: false, issue: 'keyTooLong' }
  if (SYSTEM_KEYS.has(trimmed)) return { ok: false, issue: 'keySystem' }
  if (Object.prototype.hasOwnProperty.call(existing, trimmed)) {
    return { ok: false, issue: 'keyDuplicate' }
  }
  if (Object.keys(existing).length >= MAX_NOTE_PROPERTIES) {
    return { ok: false, issue: 'tooMany' }
  }
  return OK
}

export function validatePropertyValue(value: string): PropertyCheck {
  const trimmed = value.trim()
  if (trimmed === '') return { ok: false, issue: 'valueEmpty' }
  if (trimmed.length > MAX_NOTE_PROPERTY_VALUE) return { ok: false, issue: 'valueTooLong' }
  return OK
}

/** 新增一条属性时的完整校验（键 + 值）。 */
export function validateNewProperty(
  key: string,
  value: string,
  existing: Record<string, string>
): PropertyCheck {
  const k = validatePropertyKey(key, existing)
  return k.ok ? validatePropertyValue(value) : k
}

/** `''` 表示清除日期（合法）；其余必须是真实日历日。 */
export function validateNoteDate(value: string): PropertyCheck {
  if (value.trim() === '') return OK
  return normalizeNoteDate(value) === null ? { ok: false, issue: 'dateInvalid' } : OK
}

/**
 * 只含差异的属性补丁：新增 / 改值为正串，删除为 null。
 * 没有差异时返回 undefined，调用方据此不把 `properties` 塞进 meta。
 */
export function propertyPatchOf(
  properties: Record<string, string>,
  base: Record<string, string>
): Record<string, string | null> | undefined {
  const patch: Record<string, string | null> = {}
  for (const [key, value] of Object.entries(properties)) {
    if (base[key] !== value) patch[key] = value
  }
  for (const key of Object.keys(base)) {
    if (!Object.prototype.hasOwnProperty.call(properties, key)) patch[key] = null
  }
  return Object.keys(patch).length > 0 ? patch : undefined
}

/** date 的差异补丁：`''` → null（删除）；没有变化返回 undefined。 */
export function datePatchOf(date: string, base: string): string | null | undefined {
  if (date === base) return undefined
  return date === '' ? null : date
}

export interface PropertySuggestions {
  /** 库里出现过、当前这篇还没有的键（按出现篇数降序） */
  keys: string[]
  /** 选中键在库里出现过的值（按出现次数 / 状态序） */
  values: string[]
  /** values 是起始参考而不是库里真实出现过的值 */
  starter: boolean
}

/**
 * 属性面板的候选：
 *   · 键：全库 facets 里已存在的键，去掉已写过的与系统键；
 *   · 值：选中键在全库里的取值；库里还没有这个键时用起始参考。
 */
export function propertySuggestions(
  notes: NoteMeta[],
  current: Record<string, string>,
  key: string
): PropertySuggestions {
  const facets = propertyFacets(notes)
  const keys = facets
    .map((facet) => facet.key)
    .filter(
      (k) =>
        !Object.prototype.hasOwnProperty.call(current, k) &&
        !SYSTEM_KEYS.has(k)
    )
  const facet = facets.find((f) => f.key === key)
  const starterValues = STARTER_VALUES[key] ?? []
  const starter = facet === undefined && starterValues.length > 0
  const values = facet !== undefined ? facet.values.map((v) => v.value) : starterValues
  return { keys, values, starter }
}
