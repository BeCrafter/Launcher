// 预览档 / 实时档的「大屏」快照：每个顶层块取几何 + 一份规范化的结构。
//
// 结构按内容取，不按 DOM 取：
//   · 段落、标题 → 可见文字；
//   · 列表 → 层级、有序 / 无序、标记、每项自己的文字（去掉子列表与标记）；
//   · 表格 → 行列的格子文字、表头、边框 / 版式 class、对齐；
//   · 代码 → 语言、代码正文、出现过的 tk-* 词；
//   · 折叠 / 对齐 / 提示块 → 展开状态、对齐方向、类型与文字；
//   · 媒体 / 嵌入 → 类型、地址、渲染宽高。
// 两边 DOM 形状本来不同（实时档是 ProseMirror 节点 + 预览画出来的 widget），
// 所以先用两套 class 映射到同一份规范，再逐块比。

export function snapshotScript(selector) {
  return `(() => {
    const root = document.querySelector(${JSON.stringify(selector)})
    if (!(root instanceof Element)) return { ok: false, blocks: [] }

    const SKIP = [
      '.md-src-hidden',
      '.md-live-fence-src',
      '.md-live-html-src',
      '.md-live-media-src',
      '.md-live-table-src',
      '.label-wrapper',
      '.milkdown-icon',
      'button',
      'svg',
      '.katex-mathml',
      '.md-code-bar',
      '.cm-gutters',
      '.md-table-guides',
      '.md-table-add-col',
      '.md-table-add-row',
      '.md-table-row-handle',
      '.md-table-col-handle',
      '.md-table-handle',
      '.md-table-selection-menu',
      '.md-table-selection-band',
      '.md-table-hover-frame',
      '.md-table-drop-line',
      '.md-resize-handle',
      '.md-live-hidden',
      '.milkdown-latex-inline-edit',
      '.crepe-drop-cursor',
      '.milkdown-tooltip',
      '.handle',
      '.button-group',
      '.md-embed-open',
      '.md-embed-bar',
      // 编辑器给最后一个文字块补的换行占位（光标画在卡片行尾时也会出现），
      // 预览里没有对应的 <br>，不算两边渲染差异。
      '.ProseMirror-trailingBreak',
      '.ProseMirror-separator'
    ]

    const norm = (value) =>
      (value === null || value === undefined ? '' : String(value))
        .replace(/\\u00a0/g, ' ')
        .replace(/[ \\t]+/g, ' ')
        .replace(/ *\\n */g, '\\n')
        .replace(/\\n{2,}/g, '\\n')
        .trim()

    /**
     * 段落里行内标记的「形状」：粗体 / 斜体 / 删除线 / 代码 / 链接 / 高亮 /
     * 下标 / 上标 / 双链 / 公式 / 图。两边的标签名与 class 不同（预览用 mark 标签、
     * 实时档是 span.md-hl；预览用 sub，实时档是 span.md-sub），这里映射成同一组记号。
     * 只比结构，不比颜色字号 —— 那两项由几何与截图兜底。
     */
    const shapeKind = (el) => {
      if (el.querySelector('.katex') !== null || el.classList.contains('katex')) return 'math'
      if (el.classList.contains('md-math-inline')) return 'math'
      if (el.getAttribute('data-type') === 'math_inline') return 'math'
      if (el.classList.contains('md-wikilink')) return 'wiki'
      if (el.classList.contains('md-hl') || el.tagName === 'MARK') return 'mark'
      if (el.classList.contains('md-sub') || el.tagName === 'SUB') return 'sub'
      if (el.classList.contains('md-sup') || el.tagName === 'SUP') return 'sup'
      const tag = el.tagName
      if (tag === 'BR') return 'br'
      if (tag === 'STRONG' || tag === 'B') return 'b'
      if (tag === 'EM' || tag === 'I') return 'em'
      if (tag === 'DEL' || tag === 'S') return 'del'
      if (tag === 'CODE') return 'code'
      if (tag === 'A' && el.classList.contains('md-link')) return 'a'
      if (tag === 'IMG') return 'img'
      return null
    }

    const inlineShape = (el) => {
      const shapeOf = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          const text = norm(node.textContent ?? '')
          return text === '' ? [] : [text]
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return []
        if (SKIP.some((sel) => node.matches(sel))) return []
        if (node.classList.contains('md-src-hidden')) return []
        const kind = shapeKind(node)
        if (kind === 'br') return ['\\n']
        if (kind === 'img') {
          // 空的 img 是编辑器内部占位（没有地址，画不出来），不算行内结构。
          return node.getAttribute('src') === null || node.getAttribute('src') === ''
            ? []
            : ['img']
        }
        if (kind === 'math') return [kind]
        if (kind !== null) {
          const inner = [...node.childNodes].flatMap(shapeOf).join('')
          // 只有图标的空包裹（预览外链后面的小箭头）不参与结构对拍。
          return inner === '' ? [] : [kind + '(' + inner + ')']
        }
        return [...node.childNodes].flatMap(shapeOf)
      }
      return [...el.childNodes]
        .flatMap(shapeOf)
        .join('')
        // 段落首尾的换行不画出来（预览的文字本身也没有）。
        .replace(/^\\n+|\\n+$/g, '')
        // 三星号粗斜体两边都拆成粗 + 斜，只是嵌套顺序相反；画出来是同一个东西。
        .replaceAll('em(b(', 'b(em(')
    }

    const visibleText = (el) => {
      const clone = el.cloneNode(true)
      for (const sel of SKIP) clone.querySelectorAll(sel).forEach((node) => node.remove())
      // 预览的软换行是文字里的换行符；实时档落成 br。按换行算，两边文字才同级。
      clone.querySelectorAll('br').forEach((node) => node.replaceWith('\\n'))
      return norm(clone.textContent)
    }

    const unwrap = (el) => {
      if (
        el.classList.contains('md-live-fence') ||
        el.classList.contains('md-live-html') ||
        el.classList.contains('md-live-media') ||
        el.classList.contains('md-live-table')
      ) {
        return el.firstElementChild ?? el
      }
      return el
    }

    const kindOf = (el) => {
      if (el.closest('.md-live-media') !== null) return 'media'
      const tag = el.tagName
      if (/^H([1-9]|10)$/.test(tag)) return 'h'
      if (el.classList.contains('md-h') || /(^|\\s)md-h\\d/.test(el.className ?? '')) return 'h'
      if (el.classList.contains('md-callout')) return 'callout'
      if (el.classList.contains('md-details')) return 'details'
      if (el.classList.contains('md-align')) return 'align'
      if (el.classList.contains('md-code-block') || el.classList.contains('milkdown-code-block')) return 'code'
      if (el.classList.contains('md-diagram')) return 'diagram'
      if (el.classList.contains('md-math-block')) return 'math'
      if (el.classList.contains('md-embed')) return 'embed'
      if (el.classList.contains('md-table-block') || el.classList.contains('milkdown-table-block')) return 'table'
      if (el.classList.contains('md-table-scope')) return 'table'
      if (tag === 'BLOCKQUOTE') return 'quote'
      if (tag === 'UL' || tag === 'OL') return 'list'
      if (tag === 'HR') return 'hr'
      if (tag === 'P')
        return el.querySelector('.md-media-box, img.md-img, video, audio, iframe') === null ? 'p' : 'media'
      return 'other'
    }

    const alpha = (n) => {
      let out = ''
      let value = n
      while (value > 0) {
        value -= 1
        out = String.fromCharCode(97 + (value % 26)) + out
        value = Math.floor(value / 26)
      }
      return out
    }

    const roman = (n) => {
      const map = [
        [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
        [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']
      ]
      let out = ''
      let value = n
      for (const [size, token] of map) {
        while (value >= size) {
          out += token
          value -= size
        }
      }
      return out
    }

    const listCanon = (el, depth) => {
      const ordered = el.tagName === 'OL'
      const type = el.getAttribute('type') ?? (ordered ? '1' : '')
      const items = []
      for (const child of [...el.children]) {
        const li = child.tagName === 'LI' ? child : child.querySelector(':scope > li')
        if (li === null) continue
        const wrapper = child.tagName === 'LI' ? li : child
        const task =
          li.classList.contains('md-task') ||
          li.querySelector('input[type="checkbox"]') !== null ||
          li.querySelector('.label-wrapper .label.checked, .label-wrapper .label.unchecked') !== null
        const labelEl = wrapper.querySelector('.label-wrapper .md-list-num')
        let marker = null
        if (ordered && !task) {
          if (labelEl !== null) {
            marker = norm(labelEl.textContent).replace(/[.)]$/, '')
          } else {
            const value = Number(li.getAttribute('value')) || 1
            marker = type === 'a' ? alpha(value) : type === 'i' ? roman(value) : String(value)
          }
        } else if (!ordered && !task) {
          const live = /md-li-(disc|circle|square)/.exec(wrapper.className ?? '')
          marker = live !== null ? live[1] : getComputedStyle(li).listStyleType || 'disc'
        }
        const own = li.cloneNode(true)
        own.querySelectorAll('ul, ol, input, .label-wrapper').forEach((node) => node.remove())
        const sublists = [...li.querySelectorAll('ul, ol')].filter((sub) => sub.closest('li') === li)
        items.push({
          marker,
          task,
          text: norm(own.textContent),
          h: Math.round(li.getBoundingClientRect().height * 2) / 2,
          fs: getComputedStyle(li).fontSize,
          lh: getComputedStyle(li).lineHeight,
          lists: sublists.map((sub) => listCanon(sub, depth + 1))
        })
      }
      return { ordered, items }
    }

    const tableCanon = (el) => {
      // 实时档的表格节点里有一个空的辅助表（列拖柄用），真正的表带 children 类。
      const scope = el.matches('.md-table-scope') ? el : el.closest('.md-table-scope') ?? el
      const table =
        el.tagName === 'TABLE'
          ? el
          : (el.querySelector('table.children') ??
            [...el.querySelectorAll('table')].sort(
              (a, b) => b.querySelectorAll('tr').length - a.querySelectorAll('tr').length
            )[0] ??
            null)
      if (table === null) return { rows: [], head: false, layout: false }
      const rows = [...table.querySelectorAll('tr')].map((tr) =>
        [...tr.children]
          .filter((cell) => cell.tagName === 'TH' || cell.tagName === 'TD')
          .map((cell) => ({
            text: visibleText(cell),
            align: getComputedStyle(cell).textAlign
          }))
      )
      return {
        rows,
        head: table.querySelector('thead') !== null || table.querySelector('tr[data-is-header]') !== null,
        layout: scope.hasAttribute?.('data-layout') ?? false
      }
    }

    const codeCanon = (el) => {
      const langEl = el.querySelector('.md-code-lang, .language-button')
      const codeEl = el.querySelector('.md-code code, pre.md-code code, .cm-content, pre code')
      // CodeMirror 的每一行是一个 div，textContent 里没有换行。
      const cm = el.querySelector('.cm-content')
      const code =
        cm !== null
          ? [...cm.querySelectorAll('.cm-line')].map((line) => line.textContent ?? '').join('\\n')
          : (codeEl?.textContent ?? '')
      const tokens = new Set()
      for (const span of el.querySelectorAll('[class]')) {
        for (const name of span.classList) {
          if (name.startsWith('tk-')) tokens.add(name)
        }
      }
      return {
        // Crepe 对没有语言的代码块把语言按钮画成兜底文案「Text」(大写 T);
        // 预览没有对应的角标。显式写 text 语言时按钮是源码里的 text(小写),
        // 所以只在「language-button 且恰好是大写 Text」时按「没有语言」算。
        lang:
          langEl !== null &&
          langEl.classList.contains('language-button') &&
          (langEl.textContent ?? '').trim() === 'Text'
            ? ''
            : norm(langEl?.textContent ?? '').toLowerCase(),
        code: norm(code),
        tokens: [...tokens].sort()
      }
    }

    const MEDIA_KIND = { img: 'image', iframe: 'embed' }

    const mediaCanon = (el) => {
      const box = el.querySelector('.md-media-box') ?? el.closest('.md-media-box') ?? el
      const inner = box.querySelector('img, video, audio, iframe, embed, object') ?? box
      const rect = (box.querySelector('img, video, audio, iframe, embed, object') ?? box).getBoundingClientRect()
      const src = inner.getAttribute('src') ?? inner.querySelector?.('source')?.getAttribute('src') ?? ''
      const tag = inner.tagName.toLowerCase()
      return {
        kind: box.getAttribute?.('data-kind') ?? MEDIA_KIND[tag] ?? tag,
        src: String(src).split('/').pop(),
        w: Math.round(rect.width),
        h: Math.round(rect.height)
      }
    }

    const canon = (raw) => {
      const el = unwrap(raw)
      const kind = kindOf(el)
      switch (kind) {
        case 'h':
          return {
            kind,
            level: /^H\\d+$/.test(el.tagName)
              ? Number(el.tagName.slice(1))
              : Number(el.getAttribute('aria-level')) || Number(/md-h(\\d+)/.exec(el.className)?.[1] ?? 0),
            text: visibleText(el)
          }
        case 'p':
          return { kind, text: visibleText(el), shape: inlineShape(el) }
        case 'hr':
          return { kind }
        case 'list':
          return { kind, list: listCanon(el, 0) }
        case 'quote':
          return {
            kind,
            text: visibleText(el),
            blocks: [...el.children]
              .filter((child) => !/(^|\\s)md-live-(fence|html|media|table)-src(\\s|$)/.test(child.className ?? ''))
              .filter((child) => getComputedStyle(child).display !== 'none')
              .map((child) => canon(child))
          }
        case 'callout':
          return {
            kind,
            tone: [...el.classList].find((name) => name.startsWith('md-callout-')) ?? '',
            text: visibleText(el),
            parts: {
              // 实时档把每张 GFM 表都换成预览渲染的 widget；原生的表节点藏在
              // md-live-table-src 里，高度为 0，不算画出来的表。
              table: [...el.querySelectorAll('.md-table-block, .milkdown-table-block')]
                .filter((node) => node.closest('.md-live-table-src') === null)
                .filter((node) => {
                  const r = node.getBoundingClientRect()
                  return r.width > 0 && r.height > 0
                })
                .map((node) => Math.round(node.getBoundingClientRect().height * 2) / 2),
              list: [...el.querySelectorAll('.md-list')].map((node) =>
                Math.round(node.getBoundingClientRect().height * 2) / 2
              ),
              diagram: [...el.querySelectorAll('.md-diagram')].map((node) =>
                Math.round(node.getBoundingClientRect().height * 2) / 2
              ),
              media: [...el.querySelectorAll('.md-media-box')]
                // 藏起来的源段落里也有媒体盒子（图片节点的视图），高度为 0，
                // 不算画出来的那一份；和上面表格的过滤同一口径。
                .filter((node) => node.closest('.md-live-media-src') === null)
                .map((node) => Math.round(node.getBoundingClientRect().height * 2) / 2)
            }
          }
        case 'details': {
          // 实时档的标题是可编辑的输入框，值不在 textContent 里；预览是原生 <summary>。
          const title = el.querySelector('.md-live-details-title')
          const summary = norm(
            title !== null ? title.value : (el.querySelector('summary')?.textContent ?? '')
          )
          const text = visibleText(el)
          return {
            kind,
            open: el.hasAttribute('open'),
            summary,
            // 预览的 text 以 summary 开头；实时档的输入框值不在 textContent 里，补上再比。
            text: title !== null ? norm(summary + text) : text
          }
        }
        case 'align':
          return { kind, align: getComputedStyle(el).textAlign, text: visibleText(el) }
        case 'code':
          return { kind, code: codeCanon(el) }
        case 'diagram':
          return {
            kind,
            labels: norm(
              [...el.querySelectorAll('svg .nodeLabel, svg text')]
                .map((node) => node.textContent ?? '')
                .filter((text) => text.trim() !== '')
                .join('|')
            )
          }
        case 'math':
          return { kind, text: visibleText(el) }
        case 'embed':
          return {
            kind,
            src: String(el.querySelector('iframe')?.getAttribute('src') ?? '').split('/').pop(),
            w: Math.round(el.getBoundingClientRect().width),
            inner: Math.round(
              (el.querySelector('.md-embed') ?? el).getBoundingClientRect().height
            ),
            bar: Math.round(
              (el.querySelector('.md-embed-bar') ?? el).getBoundingClientRect().height
            ),
            frame: Math.round(
              (el.querySelector('iframe') ?? el).getBoundingClientRect().height
            )
          }
        case 'table':
          return { kind, table: tableCanon(el) }
        case 'media':
          return { kind, media: mediaCanon(el) }
        default:
          return { kind, tag: el.tagName, text: visibleText(el) }
      }
    }

    const blocks = [...root.children]
      .filter((el) => {
        if (/md-live-(fence|html|media|table)-src/.test(el.className ?? '')) return false
        if (el.classList.contains('md-src-hidden')) return false
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') return false
        // 实时档常在文末补一个空的段落（ProseMirror 要一个可落光标的位置）；
        // 预览不会排这种空段。它不算一块。
        if (
          el.tagName === 'P' &&
          el.querySelector('img, video, audio, iframe, embed, object, .md-media-box') === null &&
          norm(el.textContent) === ''
        ) {
          return false
        }
        const rect = el.getBoundingClientRect()
        return rect.width > 0 || rect.height > 0
      })
      .map((el) => {
        const rect = el.getBoundingClientRect()
        return {
          x: rect.x,
          y: rect.y,
          w: rect.width,
          h: rect.height,
          canon: canon(el)
        }
      })

    // 正文可用的栏宽。短文档时预览可能没有滚动条、实时档有，两档会差一个滚动条；
    // 流式块（段落 / 标题 / 列表 / 表格）的宽度按「距栏宽多少」比，固定宽度的媒体仍按绝对值比。
    const scroller = root.closest('.notes-preview') ?? root.parentElement ?? root
    const scs = getComputedStyle(scroller)
    const avail =
      scroller.clientWidth - (parseFloat(scs.paddingLeft) || 0) - (parseFloat(scs.paddingRight) || 0)

    return { ok: true, avail, blocks }
  })()`
}

/** 数字按 0.5px 取整，避免亚像素抖动把对拍弄成 flaky。 */
function round(value) {
  return Math.round(value * 2) / 2
}

function normCanon(value) {
  return JSON.parse(
    JSON.stringify(value, (_key, item) => (typeof item === 'number' ? round(item) : item))
  )
}

/**
 * 逐块对比。返回失败说明；空数组表示两边一致。
 * 纵向比相对位置：两档的滚动位置不必相同。
 */
export function compareSnapshots(preview, live) {
  const failures = []
  if (!preview.ok || !live.ok) {
    failures.push(`两边都要量到正文（预览 ${preview.ok} / 实时 ${live.ok}）`)
    return failures
  }
  if (preview.blocks.length !== live.blocks.length) {
    failures.push(
      `可见顶层块数量不一致（预览 ${preview.blocks.length} / 实时 ${live.blocks.length}）`
    )
  }
  const origin = { preview: preview.blocks[0]?.y ?? 0, live: live.blocks[0]?.y ?? 0 }
  const avail = { preview: preview.avail, live: live.avail }
  const count = Math.min(preview.blocks.length, live.blocks.length)
  for (let i = 0; i < count; i += 1) {
    const a = preview.blocks[i]
    const b = live.blocks[i]
    const label = `第 ${i + 1} 块`
    if (Math.abs(b.x - a.x) > 1) {
      failures.push(`${label} 左缘不一致（预览 ${a.x.toFixed(1)} / 实时 ${b.x.toFixed(1)}）`)
    }
    // 宽度两种比法取其一：绝对宽度相等；或两边都撑到各自栏宽（流式块），
    // 只是滚动条有没有让栏宽差了几个像素。
    const fluid =
      typeof avail.preview === 'number' &&
      typeof avail.live === 'number' &&
      Math.abs(a.w - avail.preview - (b.w - avail.live)) <= 1
    if (Math.abs(b.w - a.w) > 1 && !fluid) {
      failures.push(`${label} 宽度不一致（预览 ${a.w.toFixed(1)} / 实时 ${b.w.toFixed(1)}）`)
    }
    if (Math.abs(b.y - origin.live - (a.y - origin.preview)) > 1) {
      failures.push(
        `${label} 纵向位置不一致（预览 ${(a.y - origin.preview).toFixed(1)} / 实时 ${(b.y - origin.live).toFixed(1)}）`
      )
    }
    if (Math.abs(b.h - a.h) > 1) {
      failures.push(`${label} 高度不一致（预览 ${a.h.toFixed(1)} / 实时 ${b.h.toFixed(1)}）`)
    }
    const left = normCanon(a.canon)
    const right = normCanon(b.canon)
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      failures.push(
        `${label} 结构不一致（${left.kind}）\n  预览：${JSON.stringify(left)}\n  实时：${JSON.stringify(right)}`
      )
    }
  }
  return failures
}
