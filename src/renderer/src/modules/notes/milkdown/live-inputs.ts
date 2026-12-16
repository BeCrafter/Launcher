// 键入 Markdown 语法时，实时档也要当场按语法显示。
//
// 标准记号大多由 Milkdown 自带的输入规则处理（`**粗**`、`*斜*`、`` `码` ``、`# `、
// `- `、`> `、```、`---`、`$…$`……）。这里补上它没有、而本应用的源码档认的几样：
//   · 链接 `[文字](地址)` 与 `<https://…>` 自动链接；
//   · 高亮 `==…==`、下标 `~…~`、上标 `^…^` —— 和预览一样收成带私有区记号的
//     占位文字（见 source-marks.ts），由 live-marks 的装饰画出样式，写出时原样还原；
//   · 删除线 `~~…~~` —— GFM 的单波浪线规则会先吃掉 `~…~`，在 host.ts 里把它摘掉后
//     由这里接回双波浪线，单波浪线才轮得到下标；
//   · 提示块 —— 引用里第一段键入 `[!note]`（`[` 后可带空格，也认输入法的
//     `［！note］`）时，把记号收成 callout 占位；粘贴走 live-callout.ts 的兜底；
//   · 行内代码「先打两个反引号、再往中间填字」—— 自带规则只认后打的收尾反引号，
//     这条路上光标停在两个反引号中间时规则永远不会触发，见 liveInlineCode()。
//   · 宽松任务 `-[]` / `- []` / `-[x]文字` —— 自带规则只认列表项里的 `[ ] ` / `[x] `，
//     见 liveLooseTask()。不整篇重解析，只改光标所在的那一块。
//
// 占位里的编号是 0：序列化器写回时不带占位表（见 wrapSourceCodec），
// 只按占位里跟着的那段原文还原，所以编号不参与还原。

import { $inputRule } from '@milkdown/kit/utils'
import { markRule } from '@milkdown/prose'
import { InputRule } from '@milkdown/prose/inputrules'
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction
} from '@milkdown/prose/state'
import type { MarkType, Node as ProseNode, ResolvedPos } from '@milkdown/prose/model'
import { parseListLine } from '../../../lib/md-list-syntax'
import { taskLineNormalize } from '../../../lib/md-list-continuation'
import { linkSchema } from '@milkdown/kit/preset/commonmark'
import { strikethroughSchema } from '@milkdown/kit/preset/gfm'
import { CALLOUT_LITERAL_RE, calloutSlotText, parseCalloutLiteral } from './live-callout'
import { SOURCE_MARK } from './source-marks'

/** 源码档记号 → 占位种类，与 source-slots.ts 同一套字母。 */
function slot(kind: 'm' | 'b' | 'p' | 'c', raw: string): string {
  return `${SOURCE_MARK}${kind}0${SOURCE_MARK}${raw}${SOURCE_MARK}`
}

/**
 * 把输入的那段记号换成占位，光标放到占位之后。
 *
 * 占位两端的记号是隐藏文字（见 notes.css 的 .md-src-hidden）。它们只剩零宽，
 * 但仍留在排版里，光标可以落在闭记号后面；这里再把位置明确写进事务，
 * 不依赖浏览器报回的插入点。
 */
function slotTransaction(state: EditorState, text: string, start: number, end: number): Transaction {
  const tr = state.tr.insertText(text, start, end)
  tr.setSelection(TextSelection.create(tr.doc, start + text.length))
  return tr
}

export function liveInputRules() {
  return [
    // 高亮：==高亮==
    $inputRule(
      () =>
        new InputRule(/==(?!\s)([\s\S]+?)(?<!\s)==$/, (state, match, start, end) => {
          const raw = match[1]
          if (raw === undefined || raw === '') return null
          return slotTransaction(state, slot('m', raw), start, end)
        })
    ),
    // 下标：~下标~（单波浪线；双波浪线先被下面的删除线规则接住）
    $inputRule(
      () =>
        new InputRule(/(?<!~)~(?!\s)([^~\n]+?)(?<!\s)~(?!~)$/, (state, match, start, end) => {
          const raw = match[1]
          if (raw === undefined || raw === '') return null
          return slotTransaction(state, slot('b', raw), start, end)
        })
    ),
    // 上标：^上标^
    $inputRule(
      () =>
        new InputRule(/\^(?!\s)([^\^\n]+?)(?<!\s)\^$/, (state, match, start, end) => {
          const raw = match[1]
          if (raw === undefined || raw === '') return null
          return slotTransaction(state, slot('p', raw), start, end)
        })
    ),
    // 删除线：~~删除~~（接管被摘掉的 GFM 规则，只认双波浪线）
    $inputRule((ctx) => markRule(/~~(?!\s)([^~]+?)(?<!\s)~~$/, strikethroughSchema.type(ctx))),
    // 链接：[文字](地址)。地址不进捕获组，让 markRule 默认取最后一组当可见文字，
    // href 从整段匹配里切出来。
    $inputRule((ctx) =>
      markRule(/(?<!!)\[([^\]\n]+)\]\((?:[^)\s]+)\)$/, linkSchema.type(ctx), {
        getAttr: (match) => {
          const full = match[0]
          const cut = full.lastIndexOf('](')
          return { href: cut < 0 ? '' : full.slice(cut + 2, -1) }
        }
      })
    ),
    // 自动链接：<https://…>
    $inputRule((ctx) =>
      markRule(/<(https?:\/\/[^>\s]+)>$/, linkSchema.type(ctx), {
        getAttr: (match) => ({ href: match[1] })
      })
    ),
    // 提示块：引用里第一段开头键入 `[!note]`（`> ` 由自带规则先变成引用）。
    // 方括号一闭合就收成 callout 占位，不必等后面的空格：标题（若有）接着写在占位后面，
    // 直接回车则在引用里新起正文段。占位里不带尾随空格，避免 `[!NOTE]  标题` 双空格。
    // 正则放在 live-callout.ts：`[ !note]` 的空格、输入法的 `［！note］` 都认。
    $inputRule(
      () =>
        new InputRule(CALLOUT_LITERAL_RE, (state, match, start, end) => {
          const $end = state.doc.resolve(end)
          // 只认「引用里的第一段、光标在段尾」；别的地方保持字面。
          if (start !== $end.start()) return null
          if ($end.parentOffset !== $end.parent.content.size) return null
          if ($end.depth < 2) return null
          if ($end.node($end.depth - 1).type.name !== 'blockquote') return null
          if ($end.index($end.depth - 1) !== 0) return null
          // 刚键入的那个字符还没落盘，按 match[0] 解析（它含 textBefore + 本次输入）。
          const parsed = parseCalloutLiteral(match[0])
          if (parsed === null) return null
          const slot = calloutSlotText(parsed.kind)
          const text = slot + parsed.rest
          const tr = state.tr.insertText(text, start, end)
          // 占位不要继承光标处的粗体 / 斜体，否则写出会变成 `**[!NOTE]**`。
          tr.removeMark(start, start + slot.length)
          tr.setSelection(TextSelection.create(tr.doc, start + text.length))
          return tr
        })
    )
  ]
}

/** 由「两个反引号」转出来的那段码的起止；光标离开就清空。 */
const inlineCodeExtend = new PluginKey<{ start: number; end: number } | null>(
  'live-inline-code-extend'
)

/**
 * 行内代码：先打两个反引号、再回到中间填字，也要按行内代码显示。
 *
 * Milkdown 自带的行内代码规则（`markRule(/(?:`)([^`]+)(?:`)$/`）只在**后打的**
 * 那个反引号落下时匹配一次。两个反引号先写好、光标再挪到中间输入，收尾的那一下
 * 永远不会发生，反引号就留在字面上。这里在每次文档变动后看光标所在的那一段：
 * 光标左右最近的反引号正好夹住一段非空文字时，收掉这对反引号、给中间那段加上
 * 行内代码标记 —— 和逐字打完再收尾的结果一致。
 *
 * 收掉之后还要管住「接着打的后几个字」：行内代码是 `inclusive: false`，
 * 光标停在码字末尾时默认不再继承它，而且浏览器的逐字输入每次都会重置
 * stored marks（见下方 live-inline-code-extend 的注释）。所以把这段码的起止
 * 记进插件状态，光标还搭在码尾时，新插入的字在补一次标记 —— 直到光标离开。
 */
export function liveInlineCode(): Plugin {
  return new Plugin<{ start: number; end: number } | null>({
    key: inlineCodeExtend,
    state: {
      init: () => null,
      apply(tr, prev, _old, newState) {
        // 转换事务自己通过 meta 立起这段码。
        const meta = tr.getMeta(inlineCodeExtend)
        if (meta !== undefined) return meta
        if (prev === null) return null
        // 插入在码尾时 end 向右扩，把新字也算进来；删字则向左收。
        const start = tr.mapping.map(prev.start, -1)
        const end = tr.mapping.map(prev.end, 1)
        const sel = newState.selection
        // 码只在一段里：按回车拆段后光标落在新段，别再把新段续成码。
        const $head = sel.$head
        const $start = newState.doc.resolve(start)
        if ($head.start($head.depth) !== $start.start($start.depth)) return null
        // 光标还在码里（含码尾）才续；点走 / 移走就到此为止。
        return sel.empty && sel.head >= start && sel.head <= end ? { start, end } : null
      }
    },
    appendTransaction(transactions, _prev, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null
      const code = state.schema.marks.inlineCode
      if (code === undefined) return null

      // 一、两个反引号夹住内容：收掉反引号，中间那段变成行内代码。
      const converted = convertPairedBackticks(state, code)
      if (converted !== null) return converted

      // 二、从这条路转出来的码，光标停在码尾接着打字时把新字补进码里。
      const span = inlineCodeExtend.getState(state)
      if (span === null || span === undefined || span.end <= span.start) return null
      const tr = state.tr
      tr.addMark(span.start, span.end, code.create())
      // 都已经带上标记时不再吐事务，否则 appendTransaction 会被自己反复触发。
      return tr.steps.length === 0 ? null : tr
    }
  })
}

function convertPairedBackticks(state: EditorState, code: MarkType): Transaction | null {
  const { selection } = state
  if (!selection.empty) return null
  const $head = selection.$head
  const parent = $head.parent
  // 围栏代码块里反引号是内容，不当定界符。
  if (!parent.isTextblock || parent.type.spec.code === true) return null
  const text = parent.textContent
  const offset = $head.parentOffset
  const openAt = text.lastIndexOf('`', offset - 1)
  const closeAt = text.indexOf('`', offset)
  // 中间至少一个字，才算是「夹住内容」；空的 `|` 继续等输入。
  if (openAt < 0 || closeAt < 0 || closeAt <= openAt + 1) return null
  const base = $head.start($head.depth)
  const openPos = base + openAt
  const closePos = base + closeAt
  // 已经在码里的反引号是打字打进去的字面内容（码里可以再输入反引号），别吃。
  if (state.doc.rangeHasMark(openPos, openPos + 1, code)) return null
  if (state.doc.rangeHasMark(closePos, closePos + 1, code)) return null
  const tr = state.tr
  // 先删靠后的收尾反引号，起点的位置就不会被挪动。
  tr.delete(closePos, closePos + 1)
  tr.delete(openPos, openPos + 1)
  const from = openPos
  const to = openPos + (closeAt - openAt - 1)
  tr.addMark(from, to, code.create())
  tr.setMeta(inlineCodeExtend, { start: from, end: to })
  return tr
}

interface LooseHit {
  checked: boolean
  ordered: boolean
  marker: string
  number: number | null
  /** 从文字块开头删掉这么多个字符，剩下的才是正文。 */
  drop: number
  empty: boolean
}

/** 整段就是一行宽松任务。标准 `- [ ] ` / `- [x] ` 返回 null，不再改。 */
function looseHitOf(text: string): LooseHit | null {
  const norm = taskLineNormalize(text)
  if (norm === null) return null
  const syntax = parseListLine(text)
  if (syntax === null || !syntax.task) return null
  return {
    checked: syntax.checked,
    ordered: syntax.ordered,
    marker: syntax.marker,
    number: syntax.number,
    drop: norm.to,
    empty: norm.empty
  }
}

/**
 * 列表规则已经把 `- ` 吃掉，段落从括号开始（`[] xxx` / `[x]文字`）。
 * 补一个不带空格的 `-` 再认，删的时候不要把这个补上的标记算进去。
 */
function loosePrefixedHit(text: string): LooseHit | null {
  if (!text.startsWith('[')) return null
  const hit = looseHitOf(`-${text}`)
  if (hit === null || hit.drop < 1) return null
  return { ...hit, drop: hit.drop - 1 }
}

/** 只有纯文字才当一行任务。硬换行、图片会把两段粘成一行，不在这里改。 */
function plainBlockText(node: ProseNode): string | null {
  let text = ''
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i)
    if (!child.isText) return null
    text += child.text ?? ''
  }
  return text
}

function sameTextblock($a: ResolvedPos, $b: ResolvedPos): boolean {
  return (
    $a.parent.isTextblock &&
    $b.parent.isTextblock &&
    $a.depth === $b.depth &&
    $a.start() === $b.start()
  )
}

/**
 * 把光标所在的文字块收成任务项。
 *
 * 已经在列表项里：删掉宽松括号，给这一项补上 checked。不要再套一层列表。
 * 还是普通段落：整段换成列表。父节点放不下列表（比如某些格子）就不动。
 *
 * `caret === null` 表示光标已经不在这块里（离开空的 `-[]`）。
 * 光标还停在记号内部，或空记号还没写完，先不改，好让 `- [x](url)` 仍是链接。
 */
function convertLooseTextblock(
  state: EditorState,
  $from: ResolvedPos,
  opts: { allowEmpty: boolean; caret: number | null }
): Transaction | null {
  const block = $from.parent
  if (!block.isTextblock || block.type.spec.code === true) return null
  const text = plainBlockText(block)
  if (text === null) return null

  const depth = $from.depth
  if (depth < 1) return null
  const parent = $from.node(depth - 1)
  const index = $from.index(depth - 1)
  const inItem = parent.type.name === 'list_item'
  const firstInItem = inItem && index === 0
  const direct = looseHitOf(text)
  const hit =
    direct ??
    (firstInItem && parent.attrs.checked == null ? loosePrefixedHit(text) : null)
  if (hit === null || hit.drop <= 0 || hit.drop > block.content.size) return null
  if (hit.empty && !(opts.allowEmpty && opts.caret === null)) return null
  if (opts.caret !== null && opts.caret < hit.drop) return null

  if (firstInItem) return stripLooseInItem(state, $from, hit, opts.caret)
  return wrapLooseParagraph(state, $from, parent, index, hit, opts.caret)
}

function stripLooseInItem(
  state: EditorState,
  $from: ResolvedPos,
  hit: LooseHit,
  caret: number | null
): Transaction | null {
  const start = $from.start()
  const itemPos = $from.before($from.depth - 1)
  const item = $from.node($from.depth - 1)
  const tr = state.tr
  tr.setNodeMarkup(itemPos, undefined, { ...item.attrs, checked: hit.checked })
  tr.delete(start, start + hit.drop)
  if (caret !== null) {
    const next = start + Math.max(0, caret - hit.drop)
    tr.setSelection(TextSelection.create(tr.doc, next))
  }
  return tr.steps.length === 0 ? null : tr
}

function wrapLooseParagraph(
  state: EditorState,
  $from: ResolvedPos,
  parent: ProseNode,
  index: number,
  hit: LooseHit,
  caret: number | null
): Transaction | null {
  const schema = state.schema
  const bullet = schema.nodes.bullet_list
  const ordered = schema.nodes.ordered_list
  const itemType = schema.nodes.list_item
  const paragraphType = schema.nodes.paragraph
  if (bullet === undefined || ordered === undefined || itemType === undefined || paragraphType === undefined) {
    return null
  }
  const listType = hit.ordered ? ordered : bullet
  if (!parent.canReplaceWith(index, index + 1, listType)) return null

  const rest = $from.parent.content.cut(hit.drop)
  const paragraph = paragraphType.create(null, rest)
  const item = itemType.create(
    {
      label: hit.ordered ? hit.marker : '•',
      listType: hit.ordered ? 'ordered' : 'bullet',
      spread: false,
      checked: hit.checked
    },
    paragraph
  )
  const list = hit.ordered
    ? ordered.create({ order: hit.number ?? 1, spread: false }, item)
    : bullet.create({ spread: false }, item)

  const before = $from.before($from.depth)
  const after = $from.after($from.depth)
  const tr = state.tr.replaceWith(before, after, list)
  if (caret !== null) {
    const offset = Math.max(0, Math.min(caret - hit.drop, rest.size))
    tr.setSelection(TextSelection.create(tr.doc, before + 3 + offset))
  }
  return tr.steps.length === 0 ? null : tr
}

/**
 * 文档变了、光标却不在原来那一块：回车把 `-[]` 留在上一行时，把留下的那块收掉。
 * 映射落到隔壁空段上（整段被删）就放弃，避免改到没碰过的行。
 */
function leftBehindBlock(
  transactions: readonly Transaction[],
  oldState: EditorState,
  state: EditorState
): ResolvedPos | null {
  if (!(oldState.selection instanceof TextSelection) || !oldState.selection.empty) return null
  if (!(state.selection instanceof TextSelection) || !state.selection.empty) return null
  const $old = oldState.selection.$head
  if (!$old.parent.isTextblock || $old.parent.type.spec.code === true) return null
  const oldText = plainBlockText($old.parent)
  if (oldText === null) return null
  if (looseHitOf(oldText) === null && loosePrefixedHit(oldText) === null) return null

  let pos = $old.start()
  for (const tr of transactions) pos = tr.mapping.map(pos, -1)
  if (pos < 0 || pos > state.doc.content.size) return null
  const $at = state.doc.resolve(pos)
  if (!$at.parent.isTextblock || $at.parent.type.spec.code === true) return null
  const now = plainBlockText($at.parent)
  if (now === null || now === '') return null
  if (now !== oldText && !oldText.startsWith(now)) return null
  if (sameTextblock($at, state.selection.$head)) return null
  return $at
}

/**
 * 实时档里随手把宽松任务收成复选框。
 *
 * 键入不重走 remark，所以 `-[] SSS` 会停在普通段落，`- [] xxx` 会被 `- ` 收成
 * 圆点、括号留在正文里。这里在文档变动之后看光标那一块：正文已经写出就换成
 * 任务项；空的 `-[]` 还停着光标时不动，离开再收。撤销和外部整篇替换不改。
 * 没有可改的就返回 null，避免 appendTransaction 自己打转。
 */
export function liveLooseTask(): Plugin {
  return new Plugin({
    appendTransaction(transactions, oldState, state) {
      if (
        transactions.some(
          (tr) => tr.getMeta('history') != null || tr.getMeta('addToHistory') === false
        )
      ) {
        return null
      }
      if (!(state.selection instanceof TextSelection) || !state.selection.empty) return null
      if (!(oldState.selection instanceof TextSelection) || !oldState.selection.empty) return null

      const docChanged = transactions.some((tr) => tr.docChanged)
      const $caret = state.selection.$head
      let tr: Transaction | null = null
      if (!docChanged) {
        const $left = state.doc.resolve(oldState.selection.$head.pos)
        if (sameTextblock($left, $caret)) return null
        tr = convertLooseTextblock(state, $caret, { allowEmpty: false, caret: $caret.parentOffset })
        if (tr === null) {
          tr = convertLooseTextblock(state, $left, { allowEmpty: true, caret: null })
        }
      } else {
        tr = convertLooseTextblock(state, $caret, { allowEmpty: false, caret: $caret.parentOffset })
        if (tr === null) {
          const $left = leftBehindBlock(transactions, oldState, state)
          if ($left !== null) tr = convertLooseTextblock(state, $left, { allowEmpty: true, caret: null })
        }
      }
      if (tr === null) return null
      // 纯选区触发的收拢不要并进上一笔输入，否则撤销会把更早的字一起撤掉。
      if (!docChanged) tr.setMeta('closeHistory', true)
      return tr
    }
  })
}
