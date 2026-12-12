// 实时档源码占位的「哨兵」字符与历史损坏自愈。
//
// 实时档把 `==高亮==` / `~下标~` / `^上标^` 与提示块记号收成私有区占位文字：
//   U+E000 + 种类 + 编号 + U+E000 + 原文 + U+E000
// 占位只应该活在编辑器内部；一旦因为旧的嵌套写法（提示块整行连标题一起收进
// `c` 占位，标题里的 `m` 占位被吞掉）写进磁盘，界面上就会看到 `m0` 和没有字形的
// 方块（U+E000）。这里做两件事：
//   1. 把「丢了开头哨兵」的残片还原成合法 Markdown 记号（`m`→`==…==` 等）；
//   2. 清掉其余所有哨兵，保证任何界面都不会再出现方块。
//
// 口径：U+E000 是本应用保留字符，正常笔记里不会出现；清理它不会误伤用户内容。
// 唯一的取舍是：代码块里如果有人粘贴了 U+E000，也会被清掉（可接受）。
//
// 注意：残片的开头哨兵通常已经被上一个占位的匹配吃掉了，所以匹配残片时**不能**
// 用 `(?<!哨兵)` 之类的回看 —— 要允许它紧跟在别的内容（包括另一个哨兵）后面。

/** U+E000，Unicode 私有使用区，正常文本里不会出现。 */
export const SOURCE_SENTINEL = String.fromCharCode(0xe000)

/** 与 `releaseSourceMarks` 还原 raw 时同一套反转义。 */
const ESCAPED = /\\([\\[\]!#~^=])/g

function unescapeRaw(raw: string): string {
  return raw.replace(ESCAPED, '$1')
}

/**
 * 格子占位的原文编码：只留 URL 安全字符，避免反引号 / `<br>` / `\|`
 * 再被 Markdown 解析一遍。
 */
export function encodeSourceCell(raw: string): string | null {
  try {
    const bytes = new TextEncoder().encode(raw)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  } catch {
    return null
  }
}

export function decodeSourceCell(payload: string): string | null {
  if (payload === '') return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

/**
 * 占位：完整形状 `哨兵 种类 编号 哨兵 原文 哨兵`；
 * 残片：`种类 编号 哨兵 原文 哨兵`（开头哨兵已被上一个占位吃掉）。
 * 两个分支合并成一个正则，靠「左到右 + 完整形状优先」保证完整占位先被认走。
 */
function slotPattern(): RegExp {
  const m = SOURCE_SENTINEL
  return new RegExp(
    `${m}([mbpct])(\\d+)${m}([\\s\\S]*?)${m}` +
      '|' +
      `([mbpct])(\\d+)${m}([\\s\\S]*?)${m}`,
    'g'
  )
}

export function repairSourceSentinels(text: string): string {
  if (!text.includes(SOURCE_SENTINEL)) return text
  const restored = text.replace(
    slotPattern(),
    (
      _all: string,
      kindA: string | undefined,
      _nA: string,
      rawA: string | undefined,
      kindB: string | undefined,
      _nB: string,
      rawB: string | undefined
    ) => {
      const kind = kindA ?? kindB ?? ''
      const raw = unescapeRaw((kindA !== undefined ? rawA : rawB) ?? '')
      switch (kind) {
        case 'm':
          return `==${raw}==`
        case 'b':
          return `~${raw}~`
        case 'p':
          return `^${raw}^`
        case 't':
          return decodeSourceCell(raw) ?? ''
        default:
          // c：raw 本身就是 `[!TIP] …`，原样放回。
          return raw
      }
    }
  )
  return restored.split(SOURCE_SENTINEL).join('')
}
