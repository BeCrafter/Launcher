// 静态预览里的模块坐标。
//
// 表格格子、对齐块由 React 一次性重画，里面的图片 / 表格 / 图表 / 代码不是
// ProseMirror 节点，没法用事务删。这里给每个模块根记一份**紧凑坐标**
// （`data-live-frag`），模块层据此生成选中目标，删除时回写正文。
//
// 不存原文：属性里只有行号、段号、地址与一个短签名。大代码块不会把 DOM 撑大，
// 删除前还能拿签名确认「这行还是当初那一行」。

import { removeMediaFromBody } from './note-media-size'
import { deleteTableCellRange } from './note-table-edit'

export const LIVE_FRAG_ATTR = 'data-live-frag'

export type LiveFragmentKind =
  | 'media'
  | 'image'
  | 'table'
  | 'diagram'
  | 'embed'
  | 'math'
  | 'code'
  | 'details'
  | 'align'

const KINDS = new Set<string>([
  'media',
  'image',
  'table',
  'diagram',
  'embed',
  'math',
  'code',
  'details',
  'align'
])

export interface LiveCellAnchor {
  /** 表格起始行的正文绝对行号 */
  tableLine: number
  /** 0 = 表头，1..n = 正文行 */
  row: number
  col: number
  /** 格子值按 `<br>` 切开的段号（含首尾） */
  segFrom: number
  segTo: number
}

export interface LiveFragment {
  kind: LiveFragmentKind
  /** 正文绝对行；格子里是这一行的物理行号 */
  line: number
  /** 整行块的结束行（含）；格子 / 行内媒体没有 */
  to?: number
  /** 表格格子里的块 */
  cell?: LiveCellAnchor
  /** 行内图片 / 视频 / 音频 / PDF */
  media?: { src: string; occurrence: number }
  /** 第一行短签名，删除前校验目标没有漂移 */
  sig?: string
}

/** 渲染器侧的作用域：顶层对齐块是 line，表格格子是 cell。 */
export type FragmentScope =
  | { mode: 'line' }
  | { mode: 'cell'; line: number; tableLine: number; row: number; col: number }

/** 签名只留开头，够认行又不把整段代码写进属性。 */
export function fragmentSignature(line: string | undefined): string | undefined {
  if (line === undefined) return undefined
  const text = line.trim()
  return text === '' ? undefined : text.slice(0, 120)
}

function fragmentJson(f: LiveFragment): string {
  return JSON.stringify({
    k: f.kind,
    l: f.line,
    ...(f.to !== undefined ? { t: f.to } : {}),
    ...(f.cell !== undefined
      ? {
          c: {
            tl: f.cell.tableLine,
            r: f.cell.row,
            c: f.cell.col,
            sf: f.cell.segFrom,
            st: f.cell.segTo
          }
        }
      : {}),
    ...(f.media !== undefined ? { m: { s: f.media.src, o: f.media.occurrence } } : {}),
    ...(f.sig !== undefined ? { g: f.sig } : {})
  })
}

/** 整行块。`from/to` 都是正文物理行号；cell 作用域返回 undefined。 */
export function lineFragment(
  scope: FragmentScope | undefined,
  kind: LiveFragmentKind,
  from: number,
  to: number,
  sig?: string
): string | undefined {
  if (scope?.mode !== 'line') return undefined
  return fragmentJson({ kind, line: from, ...(to !== from ? { to } : {}), sig })
}

/** 表格格子里的块。段号对应格子值按 `<br>` 切开的顺序。 */
export function cellFragment(
  scope: FragmentScope | undefined,
  kind: LiveFragmentKind,
  segFrom: number,
  segTo: number,
  sig?: string
): string | undefined {
  if (scope?.mode !== 'cell') return undefined
  return fragmentJson({
    kind,
    line: scope.line,
    cell: {
      tableLine: scope.tableLine,
      row: scope.row,
      col: scope.col,
      segFrom,
      segTo
    },
    sig
  })
}

/**
 * 行内媒体。格子里的图仍然按**物理行**定位；`occurrence` 由模块层按
 * 同一行里相同地址的出现顺序补上。
 */
export function mediaFragment(
  scope: FragmentScope | undefined,
  kind: 'media' | 'image',
  line: number,
  src: string
): string | undefined {
  if (scope === undefined) return undefined
  return fragmentJson({
    kind,
    line: scope.mode === 'cell' ? scope.line : line,
    media: { src, occurrence: 0 }
  })
}

export function parseFragment(value: string | null): LiveFragment | null {
  if (value === null || value === '') return null
  let raw: unknown
  try {
    raw = JSON.parse(value)
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.k !== 'string' || !KINDS.has(o.k)) return null
  if (typeof o.l !== 'number' || !Number.isInteger(o.l) || o.l < 0) return null
  const frag: LiveFragment = { kind: o.k as LiveFragmentKind, line: o.l }

  if (o.t !== undefined) {
    if (typeof o.t !== 'number' || !Number.isInteger(o.t) || o.t < o.l) return null
    frag.to = o.t
  }
  if (o.g !== undefined) {
    if (typeof o.g !== 'string') return null
    frag.sig = o.g
  }
  if (o.c !== undefined) {
    if (o.c === null || typeof o.c !== 'object') return null
    const c = o.c as Record<string, unknown>
    const nums = [c.tl, c.r, c.c, c.sf, c.st]
    if (nums.some((n) => typeof n !== 'number' || !Number.isInteger(n) || n < 0)) return null
    if ((c.st as number) < (c.sf as number)) return null
    frag.cell = {
      tableLine: c.tl as number,
      row: c.r as number,
      col: c.c as number,
      segFrom: c.sf as number,
      segTo: c.st as number
    }
  }
  if (o.m !== undefined) {
    if (o.m === null || typeof o.m !== 'object') return null
    const m = o.m as Record<string, unknown>
    if (typeof m.s !== 'string' || m.s === '') return null
    if (typeof m.o !== 'number' || !Number.isInteger(m.o) || m.o < 0) return null
    frag.media = { src: m.s, occurrence: m.o }
  }
  return frag
}

/**
 * 按片段坐标删掉正文里对应的源码。任何一项对不上都返回 null ——
 * 宁可这次不删，也不删到别的块 / 把表格行写坏。
 */
export function deleteFragmentFromBody(body: string, frag: LiveFragment): string | null {
  if (frag.media !== undefined) {
    return removeMediaFromBody(body, frag.line, frag.media.src, frag.media.occurrence)
  }
  if (frag.cell !== undefined) {
    const c = frag.cell
    return deleteTableCellRange(body, c.tableLine, c.row, c.col, c.segFrom, c.segTo)
  }
  if (frag.to === undefined) return null

  const lines = body.split('\n')
  if (frag.line < 0 || frag.to >= lines.length || frag.to < frag.line) return null
  if (frag.sig !== undefined && !sigMatches(lines[frag.line]!, frag.sig)) return null
  lines.splice(frag.line, frag.to - frag.line + 1)
  return lines.join('\n')
}

/** 比较前剥掉引用层前缀：对齐块在 `>` 里时，渲染器拿到的是剥过前缀的源码。 */
function sigMatches(line: string, sig: string): boolean {
  const stripped = line.replace(/^\s*(?:>\s?)+/, '').trim()
  return stripped === sig.trim()
}
