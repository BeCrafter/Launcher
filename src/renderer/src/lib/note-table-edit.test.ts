import { describe, expect, it } from 'vitest'
import {
  addTableColumn,
  cellFromEditText,
  cellToEditText,
  addTableRow,
  deleteTableCellRange,
  findTableMetaAtLine,
  isTableRow,
  isTableSep,
  moveEntry,
  moveTableColumn,
  moveTableRow,
  parseTableBlock,
  readTableMeta,
  removeTableColumn,
  removeTableRow,
  renderTableBlock,
  setTableAlignInBody,
  setTableCell,
  setTableColumnAlignInBody,
  setTableOptionInBody,
  setTableOptionsInBody,
  setTableWidthInBody,
  splitRow
} from './note-table-edit'

const TABLE = ['| 端口 | 进程 |', '|:--|--:|', '| 8080 | node |', '| 6379 | redis |'].join('\n')
const BODY = `前言\n\n${TABLE}\n\n后记`

describe('GFM 省略首尾竖线', () => {
  it('isTableRow 认行内有未转义的竖线', () => {
    expect(isTableRow('| 甲 | 乙 |')).toBe(true)
    expect(isTableRow('甲 | 乙')).toBe(true)
    expect(isTableRow('没有竖线的行')).toBe(false)
    // 格子里的字面竖线是 `\|`，不能拿来当分隔符
    expect(isTableRow('a \\| b')).toBe(false)
  })

  it('isTableSep 首尾竖线可省，但纯 `---` 是 Setext 下划线', () => {
    expect(isTableSep('|---|---|')).toBe(true)
    expect(isTableSep('---|---')).toBe(true)
    expect(isTableSep(':-- | :-: | --:')).toBe(true)
    expect(isTableSep('---')).toBe(false)
  })

  it('读得出省略首尾竖线的表', () => {
    const lines = ['甲 | 乙', '---|---', '1 | 2']
    const t = parseTableBlock(lines, 0)!
    expect(t.header).toEqual(['甲', '乙'])
    expect(t.rows).toEqual([['1', '2']])
    expect(t.to).toBe(2)
  })
})

describe('parseTableBlock', () => {
  it('读出表头、对齐与正文行', () => {
    const t = parseTableBlock(BODY.split('\n'), 2)!
    expect(t.header).toEqual(['端口', '进程'])
    expect(t.aligns).toEqual(['left', 'right'])
    expect(t.rows).toEqual([
      ['8080', 'node'],
      ['6379', 'redis']
    ])
    expect(t.from).toBe(2)
    expect(t.to).toBe(5)
  })

  it('没有分隔行就不是表格', () => {
    expect(parseTableBlock(['| a | b |', '| c | d |'], 0)).toBeNull()
  })

  it('起点不是表格行 → null', () => {
    expect(parseTableBlock(BODY.split('\n'), 0)).toBeNull()
  })

  it('单元格里的 \\| 是字面竖线,不算分隔', () => {
    expect(splitRow('| a \\| b | c |')).toEqual(['a | b', 'c'])
  })

  it('行尾越界不炸', () => {
    expect(parseTableBlock(['| a |'], 0)).toBeNull()
    expect(parseTableBlock([], 0)).toBeNull()
  })
})

describe('renderTableBlock', () => {
  it('列宽按最长内容对齐,分隔行跟着变长', () => {
    const out = renderTableBlock({
      from: 0,
      to: 0,
      header: ['a', 'bbbb'],
      aligns: [null, null],
      rows: [['ccc', 'd']]
    })
    expect(out.split('\n')).toEqual(['| a    | bbbb |', '| ---- | ---- |', '| ccc  | d    |'])
  })

  it('正文行缺列时补齐(源文允许少写几格)', () => {
    const out = renderTableBlock({ from: 0, to: 0, header: ['a', 'b'], aligns: [null, null], rows: [['x']] })
    expect(out.split('\n')[2]).toBe('| x    |      |')
  })

  it('对齐标记写回分隔行', () => {
    const out = renderTableBlock({
      from: 0,
      to: 0,
      header: ['a', 'b', 'c'],
      aligns: ['left', 'center', 'right'],
      rows: []
    })
    expect(out.split('\n')[1]).toBe('| :--- | :--: | ---: |')
  })

  it('单元格里的裸竖线会被转义回去(否则写回时把行拆坏)', () => {
    const out = renderTableBlock({ from: 0, to: 0, header: ['a'], aligns: [null], rows: [['x|y']] })
    expect(out).toContain('x\\|y')
  })

  it('解析 → 序列化 → 再解析,内容不变', () => {
    const t1 = parseTableBlock(TABLE.split('\n'), 0)!
    const t2 = parseTableBlock(renderTableBlock(t1).split('\n'), 0)!
    expect(t2.header).toEqual(t1.header)
    expect(t2.rows).toEqual(t1.rows)
    expect(t2.aligns).toEqual(t1.aligns)
  })
})

describe('setTableCell', () => {
  it('改表头', () => {
    const out = setTableCell(BODY, 2, 0, 1, '程序')!
    expect(parseTableBlock(out.split('\n'), 2)!.header).toEqual(['端口', '程序'])
  })

  it('改正文(row 从 1 起)', () => {
    const out = setTableCell(BODY, 2, 2, 0, '9999')!
    expect(parseTableBlock(out.split('\n'), 2)!.rows[1][0]).toBe('9999')
  })

  it('**只动表格那几行**,前后文逐字节不变', () => {
    const out = setTableCell(BODY, 2, 1, 1, 'node2')!
    const lines = out.split('\n')
    expect(lines.slice(0, 2)).toEqual(['前言', ''])
    expect(lines.slice(-2)).toEqual(['', '后记'])
  })

  it('坐标越界 → null(不猜)', () => {
    expect(setTableCell(BODY, 2, 9, 0, 'x')).toBeNull()
    expect(setTableCell(BODY, 2, 0, 9, 'x')).toBeNull()
    expect(setTableCell(BODY, 99, 0, 0, 'x')).toBeNull()
  })

  it('清空一个单元格(删掉内容,格子还在)', () => {
    const out = setTableCell(BODY, 2, 1, 1, '')!
    expect(parseTableBlock(out.split('\n'), 2)!.rows[0][1]).toBe('')
  })
})

describe('增删行列', () => {
  it('在某行之后插一行', () => {
    const out = addTableRow(BODY, 2, 1)!
    const t = parseTableBlock(out.split('\n'), 2)!
    expect(t.rows).toHaveLength(3)
    expect(t.rows[1]).toEqual(['', ''])
  })

  it('row=0 插在表头之后、正文最前', () => {
    const out = addTableRow(BODY, 2, 0)!
    expect(parseTableBlock(out.split('\n'), 2)!.rows[0]).toEqual(['', ''])
  })

  it('row 超过行数时插到末尾', () => {
    const out = addTableRow(BODY, 2, 99)!
    expect(parseTableBlock(out.split('\n'), 2)!.rows[2]).toEqual(['', ''])
  })

  it('删一行', () => {
    const out = removeTableRow(BODY, 2, 1)!
    const t = parseTableBlock(out.split('\n'), 2)!
    expect(t.rows).toEqual([['6379', 'redis']])
  })

  it('**表头删不得** —— 删了这张表就不成立了', () => {
    expect(removeTableRow(BODY, 2, 0)).toBeNull()
  })

  it('在某列之后插一列', () => {
    const out = addTableColumn(BODY, 2, 0)!
    const t = parseTableBlock(out.split('\n'), 2)!
    expect(t.header).toEqual(['端口', '', '进程'])
    expect(t.rows[0]).toEqual(['8080', '', 'node'])
  })

  it('删一列', () => {
    const out = removeTableColumn(BODY, 2, 0)!
    const t = parseTableBlock(out.split('\n'), 2)!
    expect(t.header).toEqual(['进程'])
    expect(t.rows[0]).toEqual(['node'])
  })

  it('**只剩一列时拒绝再删**', () => {
    const one = ['| a |', '|---|', '| 1 |'].join('\n')
    expect(removeTableColumn(one, 0, 0)).toBeNull()
  })

  it('删列时正文行比表头短也不会错位', () => {
    const ragged = ['| a | b | c |', '|---|---|---|', '| 1 |'].join('\n')
    const out = removeTableColumn(ragged, 0, 1)!
    const t = parseTableBlock(out.split('\n'), 0)!
    expect(t.header).toEqual(['a', 'c'])
    expect(t.rows[0]).toEqual(['1', ''])
  })

  it('增删之后表格仍然解析得回来(结构没坏)', () => {
    let body = BODY
    body = addTableRow(body, 2, 1)!
    body = addTableColumn(body, 2, 1)!
    body = removeTableRow(body, 2, 2)!
    body = removeTableColumn(body, 2, 0)!
    const t = parseTableBlock(body.split('\n'), 2)!
    expect(t).not.toBeNull()
    expect(t.header).toHaveLength(2)
    expect(t.rows).toHaveLength(2)
  })
})

describe('引用 / 提示块里的表格:整段重排那条路也认前缀', () => {
  // 引用里每一行都带 `> `。这些函数以前只认行首是 `|` 的行,于是引用里的表格
  // 连「是不是表格」都判不出来 —— 双击改格子、加行加列在那边全都做不了。
  const Q = ['> 前言', '>', '> | a | b |', '> |---|---|', '> | 1 | 2 |', '>', '> 后记'].join('\n')

  /** 重排会补对齐空白,所以断言一律「剥前缀 → 解析回来」,不比对字面 */
  const parseQuoted = (out: string, line = 2) =>
    parseTableBlock(
      out.split('\n').slice(line).map((l) => l.replace(/^>\s?/, '')),
      0
    )!

  it('改一格:只动那一格,前缀与前后文都留着', () => {
    const out = setTableCell(Q, 2, 1, 1, 'x')!
    const lines = out.split('\n')
    expect(parseQuoted(out).rows[0]).toEqual(['1', 'x'])
    // 每一行都还带着前缀
    expect(lines[2]!.startsWith('> ')).toBe(true)
    expect(lines[4]!.startsWith('> ')).toBe(true)
    expect(lines.slice(0, 2)).toEqual(['> 前言', '>'])
    expect(lines.slice(-2)).toEqual(['>', '> 后记'])
  })

  it('改表头', () => {
    const out = setTableCell(Q, 2, 0, 0, '端口')!
    expect(parseQuoted(out).header).toEqual(['端口', 'b'])
    expect(out.split('\n')[2]!.startsWith('> ')).toBe(true)
  })

  it('加一行 / 删一行:每一行都带前缀', () => {
    const added = addTableRow(Q, 2, 1)!
    expect(added.split('\n').filter((l) => l.startsWith('> |')).length).toBe(4)
    const removed = removeTableRow(Q, 2, 1)!
    expect(removed.split('\n').filter((l) => l.startsWith('> |')).length).toBe(2)
  })

  it('加一列 / 删一列', () => {
    const added = addTableColumn(Q, 2, 0)!
    expect(parseQuoted(added).header).toEqual(['a', '', 'b'])
    expect(added.split('\n')[2]!.startsWith('> ')).toBe(true)
    const removed = removeTableColumn(Q, 2, 0)!
    expect(parseQuoted(removed).header).toEqual(['b'])
  })

  it('**嵌套引用**里的表格同样认(`> > `)', () => {
    const body = ['> > | a | b |', '> > |---|---|', '> > | 1 | 2 |'].join('\n')
    const out = setTableCell(body, 0, 1, 0, 'x')!
    expect(out.split('\n')[2]!.startsWith('> > ')).toBe(true)
    expect(
      parseTableBlock(
        out.split('\n').map((l) => l.replace(/^> >\s?/, '')),
        0
      )!.rows[0]
    ).toEqual(['x', '2'])
  })

  it('引用后面紧跟的正文不会被吃掉', () => {
    const out = setTableCell(Q, 2, 1, 1, 'x')!
    expect(out.endsWith('> 后记')).toBe(true)
  })

  it('正文里的表格一字不改(回归)', () => {
    const out = setTableCell(BODY, 2, 1, 1, 'node2')!
    expect(parseTableBlock(out.split('\n'), 2)!.rows[0]).toEqual(['8080', 'node2'])
    // 前缀是空的,所以不该凭空多出 `> `
    expect(out.split('\n').some((l) => l.startsWith('>'))).toBe(false)
  })
})

describe('单元格里的换行(<br>)', () => {
  it('源文 → 编辑框:各种写法的 <br> 都还原成换行', () => {
    expect(cellToEditText('甲<br>乙')).toBe('甲\n乙')
    expect(cellToEditText('甲<br/>乙')).toBe('甲\n乙')
    expect(cellToEditText('甲<BR />乙')).toBe('甲\n乙')
  })

  it('没有 <br> 时原样', () => {
    expect(cellToEditText('甲')).toBe('甲')
  })

  it('编辑框 → 源文:换行变 <br>,逐行去空白', () => {
    expect(cellFromEditText('甲\n乙')).toBe('甲<br>乙')
    expect(cellFromEditText('  甲  \n  乙  ')).toBe('甲<br>乙')
  })

  it('三行以上', () => {
    expect(cellFromEditText('甲\n乙\n丙')).toBe('甲<br>乙<br>丙')
  })

  it('往返一致(编辑两次不会越改越乱)', () => {
    for (const src of ['甲<br>乙', '甲', '甲<br>乙<br>丙']) {
      expect(cellFromEditText(cellToEditText(src))).toBe(src)
    }
  })

  it('写进去的 <br> 不会把表格拆散 —— 它仍然是一行', () => {
    const out = setTableCell('| a |\n|---|\n| x |', 0, 1, 0, cellFromEditText('甲\n乙'))!
    expect(out.split('\n')).toHaveLength(3)
    expect(parseTableBlock(out.split('\n'), 0)!.rows[0][0]).toBe('甲<br>乙')
  })
})

describe('setTableWidthInBody(宽度写在表头上方的样式注释里)', () => {
  const PLAIN = ['前言', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '后记'].join('\n')

  it('没有注释的表:在表头上方插一行注释,宽度写进选项', () => {
    const out = setTableWidthInBody(PLAIN, { line: 2, to: 4 }, 520)!
    expect(out.split('\n').slice(2, 6)).toEqual([
      '<!-- table: width=520 -->',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |'
    ])
    // 前后文逐字节不变
    expect(out.split('\n').slice(0, 2)).toEqual(['前言', ''])
    expect(out.split('\n').slice(-1)).toEqual(['后记'])
  })

  it('已经有注释:只改/加 width,别的选项原样保留', () => {
    const body = ['<!-- table: border=none -->', '| a |', '|---|'].join('\n')
    expect(setTableWidthInBody(body, { line: 1, to: 2 }, 400)).toBe(
      ['<!-- table: border=none width=400 -->', '| a |', '|---|'].join('\n')
    )
  })

  it('已有 width 时替换,而不是叠加', () => {
    const body = ['<!-- table: width=300 -->', '| a |', '|---|'].join('\n')
    expect(setTableWidthInBody(body, { line: 1, to: 2 }, 500)).toBe(
      ['<!-- table: width=500 -->', '| a |', '|---|'].join('\n')
    )
  })

  it('宽度夹到合理区间', () => {
    const body = ['<!-- table: -->', '| a |', '|---|'].join('\n')
    expect(setTableWidthInBody(body, { line: 1, to: 2 }, 5)).toContain('width=160')
    expect(setTableWidthInBody(body, { line: 1, to: 2 }, 1e9)).toContain('width=2400')
  })

  it('没注释又没宽度 → null(没什么可改的,不凭空加一行)', () => {
    expect(setTableWidthInBody(PLAIN, { line: 2, to: 4 }, null)).toBeNull()
  })

  it('区间对不上 → null', () => {
    expect(setTableWidthInBody(PLAIN, { line: 2, to: 99 }, 400)).toBeNull()
  })
})

describe('setTableOptionInBody(列宽 / 行高与宽度走同一条路)', () => {
  const PLAIN = ['前言', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '后记'].join('\n')

  it('没有注释的表:在表头上方插一行注释,列宽写进选项', () => {
    const out = setTableOptionInBody(PLAIN, { line: 2, to: 4 }, 'cols', '220,auto')!
    expect(out.split('\n').slice(2, 6)).toEqual([
      '<!-- table: cols=220,auto -->',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |'
    ])
    expect(out.split('\n').slice(0, 2)).toEqual(['前言', ''])
    expect(out.split('\n').slice(-1)).toEqual(['后记'])
  })

  it('**改列宽不会把 border=none 抹掉** —— 只动自己那个键', () => {
    const body = ['<!-- table: border=none width=520 -->', '| a |', '|---|'].join('\n')
    expect(setTableOptionInBody(body, { line: 1, to: 2 }, 'cols', '200,300')).toBe(
      ['<!-- table: border=none width=520 cols=200,300 -->', '| a |', '|---|'].join('\n')
    )
  })

  it('已有同一个键时替换,而不是叠加', () => {
    const body = ['<!-- table: cols=100,100 -->', '| a |', '|---|'].join('\n')
    expect(setTableOptionInBody(body, { line: 1, to: 2 }, 'cols', '220,180')).toBe(
      ['<!-- table: cols=220,180 -->', '| a |', '|---|'].join('\n')
    )
  })

  it('宽度与列宽互不干扰', () => {
    const body = ['<!-- table: cols=100,100 -->', '| a |', '|---|'].join('\n')
    expect(setTableOptionInBody(body, { line: 1, to: 2 }, 'width', '600')).toBe(
      ['<!-- table: cols=100,100 width=600 -->', '| a |', '|---|'].join('\n')
    )
  })

  it('删掉最后一个键(value=null)时把整行注释也拿掉', () => {
    const body = ['<!-- table: width=400 -->', '| a |', '|---|'].join('\n')
    expect(setTableOptionInBody(body, { line: 1, to: 2 }, 'width', null)).toBe(
      ['| a |', '|---|'].join('\n')
    )
  })

  it('行高同样走这条路', () => {
    const body = ['<!-- table: -->', '| a |', '|---|', '| 1 |'].join('\n')
    expect(setTableOptionInBody(body, { line: 1, to: 3 }, 'rows', '48,120')).toBe(
      ['<!-- table: rows=48,120 -->', '| a |', '|---|', '| 1 |'].join('\n')
    )
  })

  it('没注释又没值 → null(不凭空加一行)', () => {
    expect(setTableOptionInBody(PLAIN, { line: 2, to: 4 }, 'cols', null)).toBeNull()
  })

  it('一次写多个键(列宽 + 整表宽度)—— 没注释时也只加一行', () => {
    const out = setTableOptionsInBody(PLAIN, { line: 2, to: 4 }, [
      ['cols', '200,300'],
      ['width', '500']
    ])!
    expect(out.split('\n').slice(2, 6)).toEqual([
      '<!-- table: cols=200,300 width=500 -->',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |'
    ])
  })

  it('**引用里的表格**:插进去的注释必须带 `> ` 前缀,否则会插到引用外面', () => {
    const body = ['前言', '', '> | a | b |', '> |---|---|', '> | 1 | 2 |', '', '后记'].join('\n')
    const out = setTableOptionsInBody(body, { line: 2, to: 4 }, [['cols', '100,200']])!
    expect(out.split('\n').slice(2, 6)).toEqual([
      '> <!-- table: cols=100,200 -->',
      '> | a | b |',
      '> |---|---|',
      '> | 1 | 2 |'
    ])
    // 前缀一路带着,前后文一字不动
    expect(out.split('\n').slice(0, 2)).toEqual(['前言', ''])
    expect(out.split('\n').slice(-1)).toEqual(['后记'])
  })

  it('**嵌套引用**里的表格:`> > ` 也要带着', () => {
    const body = ['> > | a |', '> > |---|', '> > | 1 |'].join('\n')
    const out = setTableOptionsInBody(body, { line: 0, to: 2 }, [['width', '300']])!
    expect(out.split('\n')[0]).toBe('> > <!-- table: width=300 -->')
    expect(out.split('\n')).toHaveLength(4)
  })

  it('引用里**已经有注释**的表:改选项时前缀不丢', () => {
    const body = ['> <!-- table: border=none -->', '> | a |', '> |---|'].join('\n')
    expect(setTableOptionsInBody(body, { line: 1, to: 2 }, [['cols', '100,200']])).toBe(
      ['> <!-- table: border=none cols=100,200 -->', '> | a |', '> |---|'].join('\n')
    )
  })

  it('**连写两次不会叠出第二行注释**(这正是之前把源码写坏的那个形态)', () => {
    const body = ['> | a | b |', '> |---|---|', '> | 1 | 2 |'].join('\n')
    const once = setTableOptionsInBody(body, { line: 0, to: 2 }, [['width', '300']])!
    // 注释插在表头上方,表格下移一行 —— 再改一次应该只改那一行
    const twice = setTableOptionsInBody(once, { line: 1, to: 3 }, [['width', '400']])!
    expect(twice.split('\n').filter((l) => l.includes('<!-- table:'))).toHaveLength(1)
    expect(twice.split('\n')[0]).toBe('> <!-- table: width=400 -->')
    expect(twice.split('\n')).toHaveLength(4)
  })

  it('前缀对不上时不动上面那行注释,只在表头上方补一行带前缀的', () => {
    const body = ['<!-- table: width=300 -->', '> | a |', '> |---|'].join('\n')
    // 上面那行没前缀 → 不属于这张引用里的表;引用里再写一行,原注释原样留着
    expect(setTableOptionsInBody(body, { line: 1, to: 2 }, [['width', '400']])).toBe(
      ['<!-- table: width=300 -->', '> <!-- table: width=400 -->', '> | a |', '> |---|'].join('\n')
    )
  })

  it('缩进的表格照样带缩进', () => {
    const body = ['  | a |', '  |---|', '  | 1 |'].join('\n')
    const out = setTableOptionsInBody(body, { line: 0, to: 2 }, [['width', '300']])!
    expect(out.split('\n')[0]).toBe('  <!-- table: width=300 -->')
  })

  it('多键写时,已有的同键被替换、别的键保留', () => {
    const body = ['<!-- table: border=none cols=100,100 -->', '| a |', '|---|'].join('\n')
    expect(
      setTableOptionsInBody(body, { line: 1, to: 2 }, [
        ['cols', '220,180'],
        ['width', '400']
      ])
    ).toBe(['<!-- table: border=none cols=220,180 width=400 -->', '| a |', '|---|'].join('\n'))
  })
})

describe('容器矩阵:回写要落在容器**里面**', () => {
  // 表格住的那一层可能是引用(`> `)、嵌套引用(`> > `)、折叠块、对齐块……
  // 插注释时前缀要带上、行号要准 —— 少一样都会把源码写乱。
  const CASES: Array<[string, string[], number]> = [
    [
      '折叠块(两行形态)',
      ['<details>', '<summary>t</summary>', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '</details>'],
      3
    ],
    [
      '折叠块(一行形态)',
      ['<details><summary>t</summary>', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '</details>'],
      2
    ],
    ['提示块', ['> [!NOTE]', '> 正文', '>', '> | a | b |', '> |---|---|', '> | 1 | 2 |'], 3],
    ['引用', ['> | a | b |', '> |---|---|', '> | 1 | 2 |'], 0],
    ['嵌套引用', ['> > | a | b |', '> > |---|---|', '> > | 1 | 2 |'], 0],
    ['对齐块', ['<div align="center">', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '</div>'], 2],
    ['正文', ['| a | b |', '|---|---|', '| 1 | 2 |'], 0]
  ]

  it.each(CASES)('%s:注释插在容器里面,容器自己没被撑破', (_name, lines, at) => {
    const out = setTableOptionsInBody(lines.join('\n'), { line: at, to: at + 2 }, [['width', '300']])!
    const got = out.split('\n')
    expect(got[at]!.endsWith('<!-- table: width=300 -->')).toBe(true) // 注释在表头上方(前缀在不在都认)
    expect(got[at + 1]).toBe(lines[at]) // 表头原样在后面一行
    expect(got.filter((l) => l.includes('<!-- table:'))).toHaveLength(1) // 只插了一行
  })

  it.each(CASES)('%s:再改一次不叠第二行', (_name, lines, at) => {
    const body = lines.join('\n')
    const once = setTableOptionsInBody(body, { line: at, to: at + 2 }, [['width', '300']])!
    // 注释插在表头上方,表格下移一行
    const twice = setTableOptionsInBody(once, { line: at + 1, to: at + 3 }, [['width', '400']])!
    expect(twice.split('\n').filter((l) => l.includes('<!-- table:'))).toHaveLength(1)
    expect(twice.split('\n')[at]!.endsWith('<!-- table: width=400 -->')).toBe(true)
  })
})

describe('layout 是唯一的裸词开关', () => {
  const STYLED = ['<!-- table: border=none -->', '| a |', '|---|'].join('\n')

  it('打开时写成裸词 layout,不是 layout=true', () => {
    const out = setTableOptionsInBody(STYLED, { line: 1, to: 2 }, [['layout', '']])!
    expect(out.split('\n')[0]).toBe('<!-- table: border=none layout -->')
  })

  it('关闭时连同裸词一起删掉,别的选项保留', () => {
    const on = ['<!-- table: border=none layout -->', '| a |', '|---|'].join('\n')
    const out = setTableOptionsInBody(on, { line: 1, to: 2 }, [['layout', null]])!
    expect(out.split('\n')[0]).toBe('<!-- table: border=none -->')
  })
})

describe('readTableMeta(块菜单的定位入口)', () => {
  it('普通表:读出行区间、对齐、行列数与空选项', () => {
    const meta = readTableMeta(BODY, 2)!
    expect(meta).toMatchObject({
      line: 2,
      to: 5,
      styled: false,
      aligns: ['left', 'right'],
      cols: 2,
      rows: 2
    })
    expect(meta.options).toEqual({
      border: null,
      color: null,
      head: null,
      fill: null,
      width: null,
      cols: null,
      rows: null,
      layout: false
    })
  })

  it('带注释的表:从表头 / 注释那一行都能读到全部选项', () => {
    const body = [
      '前言',
      '<!-- table: border=none head=#8b5cf6 fill=#f5f3ff width=480 -->',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '后记'
    ].join('\n')
    for (const anchor of [1, 2]) {
      const meta = readTableMeta(body, anchor)!
      expect(meta.styled).toBe(true)
      expect(meta.line).toBe(2)
      expect(meta.to).toBe(4)
      expect(meta.options).toMatchObject({
        border: 'none',
        head: '#8b5cf6',
        fill: '#f5f3ff',
        width: 480
      })
    }
  })

  it('引用里的表:前缀不影响读出选项', () => {
    const body = ['> <!-- table: border=thick -->', '> | a |', '> |---|'].join('\n')
    const meta = readTableMeta(body, 0)!
    expect(meta.styled).toBe(true)
    expect(meta.line).toBe(1)
    expect(meta.options.border).toBe('thick')
  })

  it('给普通表补注释后,同一个块起始行仍然指向这张表', () => {
    // 菜单连续设置时行号会漂,靠的正是「注释开在表头上方、读的时候两头都认」
    const wrapped = setTableOptionsInBody(BODY, { line: 2, to: 5 }, [['border', 'none']])!
    const meta = readTableMeta(wrapped, 2)!
    expect(meta.styled).toBe(true)
    expect(meta.line).toBe(3)
    expect(meta.rows).toBe(2)
    expect(meta.options.border).toBe('none')
  })
})

describe('setTableAlignInBody(整表列对齐)', () => {
  it('全部列设成同一档,再清回默认', () => {
    const centered = setTableAlignInBody(BODY, 2, 'center')!
    expect(parseTableBlock(centered.split('\n'), 2)!.aligns).toEqual(['center', 'center'])

    const cleared = setTableAlignInBody(centered, 2, null)!
    expect(parseTableBlock(cleared.split('\n'), 2)!.aligns).toEqual([null, null])
  })

  it('引用里的表也认前缀', () => {
    const body = ['> | a | b |', '> |---|---|', '> | 1 | 2 |'].join('\n')
    const out = setTableAlignInBody(body, 0, 'right')!
    expect(out.split('\n').every((l) => l.startsWith('> '))).toBe(true)
  })

  it('不是表格时返回 null', () => {
    expect(setTableAlignInBody('普通段落', 0, 'center')).toBeNull()
  })
})

describe('setTableColumnAlignInBody(单列对齐)', () => {
  it('只动目标那一列,其它列保持原样', () => {
    // BODY 的表本来就是 `|:--|--:|` —— 第一列 left、第二列 right
    const out = setTableColumnAlignInBody(BODY, 2, 1, 'center')!
    expect(parseTableBlock(out.split('\n'), 2)!.aligns).toEqual(['left', 'center'])
    const back = setTableColumnAlignInBody(out, 2, 1, null)!
    expect(parseTableBlock(back.split('\n'), 2)!.aligns).toEqual(['left', null])
  })

  it('left / right 写回分隔行', () => {
    const left = setTableColumnAlignInBody(BODY, 2, 0, 'left')!
    expect(left.split('\n')[3]).toMatch(/\|\s*:---+\s*\|/)
    const right = setTableColumnAlignInBody(BODY, 2, 0, 'right')!
    expect(right.split('\n')[3]).toMatch(/\|\s*---+\s*:\s*\|/)
  })

  it('引用里的表也认前缀;越界列返回 null', () => {
    const body = ['> | a | b |', '> |---|---|', '> | 1 | 2 |'].join('\n')
    const out = setTableColumnAlignInBody(body, 0, 0, 'center')!
    expect(out.split('\n').every((l) => l.startsWith('> '))).toBe(true)
    expect(parseTableBlock(out.split('\n').map((l) => l.replace(/^> /, '')), 0)!.aligns).toEqual([
      'center',
      null
    ])
    expect(setTableColumnAlignInBody(body, 0, 2, 'center')).toBeNull()
  })
})

describe('findTableMetaAtLine(引用里的表格也能开设置)', () => {
  const QUOTED = ['> 引用正文', '>', '> | a | b |', '> |---|---|', '> | 1 | 2 |', '', '后记'].join('\n')

  it('表行 / 分隔行都能反查到同一张表', () => {
    for (const line of [2, 3, 4]) {
      const meta = findTableMetaAtLine(QUOTED, line)!
      expect(meta.anchor).toBe(2)
      expect(meta.line).toBe(2)
      expect(meta.rows).toBe(1)
      expect(meta.cols).toBe(2)
    }
  })

  it('注释行 / 表行 / 分隔行都能反查到同一张表', () => {
    const body = [
      '> <!-- table: border=none -->',
      '> | a | b |',
      '> |---|---|',
      '> | 1 | 2 |'
    ].join('\n')
    for (const line of [0, 1, 2, 3]) {
      const meta = findTableMetaAtLine(body, line)!
      expect(meta.anchor).toBe(1)
      expect(meta.line).toBe(1)
      expect(meta.rows).toBe(1)
      expect(meta.cols).toBe(2)
      expect(meta.styled).toBe(true)
      expect(meta.options.border).toBe('none')
    }
  })

  it('表格下面的空行不算(免得在引用里随便点一下就出表格设置)', () => {
    const body = ['> | a |', '> |---|', '>', '> 后记'].join('\n')
    expect(findTableMetaAtLine(body, 2)).toBeNull()
    expect(findTableMetaAtLine(body, 3)).toBeNull()
  })

  it('注释行自己就是锚点(菜单先记下这一行,补注释后还认)', () => {
    const body = ['<!-- table: width=480 -->', '| a |', '|---|'].join('\n')
    expect(findTableMetaAtLine(body, 0)).toMatchObject({ anchor: 1, line: 1, styled: true })
  })
})

describe('多行样式注释(选项多时按行写)', () => {
  const MULTI = ['<!-- table:', '  border=none', '  width=400', '-->', '| a |', '|---|'].join('\n')

  it('表头 / 注释里的任意一行都能读出选项', () => {
    for (const anchor of [0, 1, 2, 3, 4]) {
      const meta = readTableMeta(MULTI, anchor)!
      expect(meta.styled).toBe(true)
      expect(meta.line).toBe(4)
      expect(meta.options).toMatchObject({ border: 'none', width: 400 })
    }
  })

  it('点注释中间一行也能反查到表格', () => {
    expect(findTableMetaAtLine(MULTI, 1)).toMatchObject({ line: 4, styled: true })
    expect(findTableMetaAtLine(MULTI, 2)).toMatchObject({ line: 4, styled: true })
    expect(findTableMetaAtLine(MULTI, 3)).toMatchObject({ line: 4, styled: true })
  })

  it('改一个键时保持多行形态,其它键不动', () => {
    expect(setTableOptionsInBody(MULTI, { line: 4, to: 5 }, [['cols', '100,200']])).toBe(
      ['<!-- table:', '  border=none', '  width=400', '  cols=100,200', '-->', '| a |', '|---|'].join(
        '\n'
      )
    )
  })

  it('原本是多行,删到只剩一个键也仍然保持多行(不悄悄压回一行)', () => {
    const body = ['<!-- table:', '  width=400', '  cols=100,200', '-->', '| a |', '|---|'].join('\n')
    expect(setTableOptionsInBody(body, { line: 4, to: 5 }, [['width', null]])).toBe(
      ['<!-- table:', '  cols=100,200', '-->', '| a |', '|---|'].join('\n')
    )
  })

  it('删掉所有键时整段移除', () => {
    const body = ['<!-- table:', '  width=400', '-->', '| a |', '|---|'].join('\n')
    expect(setTableOptionsInBody(body, { line: 3, to: 4 }, [['width', null]])).toBe(
      ['| a |', '|---|'].join('\n')
    )
  })

  it('选项多到一行放不下时自动写成多行', () => {
    const body = ['| a |', '|---|'].join('\n')
    const out = setTableOptionsInBody(body, { line: 0, to: 1 }, [
      ['border', 'none'],
      ['color', '#8b5cf6'],
      ['cols', '200,100,auto,320,180,240'],
      ['rows', '80,40,48,56,64'],
      ['width', '1200']
    ])!
    const got = out.split('\n')
    expect(got[0]).toBe('<!-- table:')
    expect(got[1]).toBe('  border=none')
    expect(got[got.length - 3]).toBe('-->')
    expect(got[got.length - 2]).toBe('| a |')
    expect(got[got.length - 1]).toBe('|---|')
  })

  it('引用里的多行注释:每一行都带前缀', () => {
    const body = ['> <!-- table:', '>   width=400', '> -->', '> | a |', '> |---|'].join('\n')
    expect(setTableOptionsInBody(body, { line: 3, to: 4 }, [['cols', '100,200']])).toBe(
      ['> <!-- table:', '>   width=400', '>   cols=100,200', '> -->', '> | a |', '> |---|'].join('\n')
    )
  })

  it('表头与注释之间隔一个空行仍然算样式注释(实时档写回会补空行)', () => {
    const body = ['<!-- table: width=400 -->', '', '| a |', '|---|'].join('\n')
    expect(readTableMeta(body, 2)).toMatchObject({ styled: true, options: { width: 400 } })
    expect(setTableOptionsInBody(body, { line: 2, to: 3 }, [['cols', '100,200']])).toBe(
      ['<!-- table: width=400 cols=100,200 -->', '', '| a |', '|---|'].join('\n')
    )
  })

  it('中间夹着空行 / 没闭合就不当样式注释(避免误吞正文)', () => {
    const broken = ['<!-- table:', '', '  width=400', '-->', '| a |', '|---|'].join('\n')
    expect(readTableMeta(broken, 4)).toMatchObject({ styled: false })
    const unclosed = ['<!-- table:', '  width=400', '| a |', '|---|'].join('\n')
    expect(readTableMeta(unclosed, 2)).toMatchObject({ styled: false })
  })
})


describe('移动行 / 列', () => {
  const T = ['| a | b | c |', '|:--|:-:|--:|', '| 1 | 2 | 3 |', '| 4 | 5 | 6 |', '| 7 | 8 | 9 |'].join('\n')
  const read = (body: string) => parseTableBlock(body.split('\n'), 0)!

  it('moveTableRow 只动正文行,表头不动', () => {
    const t = read(moveTableRow(T, 0, 0, 3)!)
    expect(t.header).toEqual(['a', 'b', 'c'])
    expect(t.rows).toEqual([
      ['4', '5', '6'],
      ['7', '8', '9'],
      ['1', '2', '3']
    ])
  })

  it('moveTableRow 往上移', () => {
    const t = read(moveTableRow(T, 0, 2, 0)!)
    expect(t.rows).toEqual([
      ['7', '8', '9'],
      ['1', '2', '3'],
      ['4', '5', '6']
    ])
  })

  it('moveTableRow 落在自己身上 / 自己下方 = 不动', () => {
    expect(moveTableRow(T, 0, 1, 1)).toBeNull()
    expect(moveTableRow(T, 0, 1, 2)).toBeNull()
  })

  it('moveTableColumn 表头、对齐、每一行一起动', () => {
    const t = read(moveTableColumn(T, 0, 0, 3)!)
    expect(t.header).toEqual(['b', 'c', 'a'])
    expect(t.aligns).toEqual(['center', 'right', 'left'])
    expect(t.rows).toEqual([
      ['2', '3', '1'],
      ['5', '6', '4'],
      ['8', '9', '7']
    ])
  })

  it('moveTableColumn 参差行先补齐再移动', () => {
    const body = ['| a | b | c |', '|---|---|---|', '| 1 |', '| 4 | 5 | 6 |'].join('\n')
    const t = read(moveTableColumn(body, 0, 2, 0)!)
    expect(t.header).toEqual(['c', 'a', 'b'])
    expect(t.rows).toEqual([
      ['', '1', ''],
      ['6', '4', '5']
    ])
  })

  it('引用里的表格:移动后每一行仍带前缀', () => {
    const body = ['> | a | b |', '> |---|---|', '> | 1 | 2 |', '> | 3 | 4 |'].join('\n')
    const out = moveTableColumn(body, 0, 0, 2)!
    expect(out.split('\n').every((l) => l.startsWith('> '))).toBe(true)
    expect(out).toContain('> | b')
  })

  it('moveEntry 的 before 是移动前下标', () => {
    expect(moveEntry(['a', 'b', 'c'], 0, 3)).toEqual(['b', 'c', 'a'])
    expect(moveEntry(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
  })
})

describe('deleteTableCellRange（格子里的块级片段）', () => {
  const body = ['| 头 | x |', '| --- | --- |', '| 甲<br>乙<br/>丙 | y |', '| 丁 | z |'].join('\n')

  it('删中间段：保留前后段，只少一个分隔节', () => {
    const out = deleteTableCellRange(body, 0, 1, 0, 1, 1)!
    expect(out).toContain('甲<br/>丙')
    expect(out).not.toContain('乙')
    expect(out).toContain('| y')
    expect(out).toContain('丁')
  })

  it('删首段 / 末段', () => {
    expect(deleteTableCellRange(body, 0, 1, 0, 0, 0)!).toContain('乙<br/>丙')
    expect(deleteTableCellRange(body, 0, 1, 0, 2, 2)!).toContain('甲<br>乙')
  })

  it('删整格的所有段：格子留空，行列不坏', () => {
    const out = deleteTableCellRange(body, 0, 1, 0, 0, 2)!
    expect(out).toContain('| 头')
    expect(out).toContain('| y')
    expect(out).not.toContain('甲')
    expect(out).not.toContain('乙')
    expect(out).not.toContain('丙')
  })

  it('转义竖线和非首格不受影响', () => {
    const escaped = ['| a | b |', '|---|---|', '| x \\| y<br>z | keep |'].join('\n')
    const out = deleteTableCellRange(escaped, 0, 1, 0, 0, 0)!
    expect(out).toContain('z')
    expect(out).toContain('keep')
    expect(out).not.toContain('x \\| y')
  })

  it('引用里的表格仍带前缀', () => {
    const quoted = ['> | a | b |', '> |---|---|', '> | 1<br>2 | x |'].join('\n')
    const out = deleteTableCellRange(quoted, 0, 1, 0, 0, 0)!
    expect(out.split('\n').every((line) => line.startsWith('> '))).toBe(true)
    expect(out).toContain('2')
  })

  it('行 / 列 / 段越界与找不到表格返回 null', () => {
    expect(deleteTableCellRange(body, 0, 3, 0, 0, 0)).toBeNull()
    expect(deleteTableCellRange(body, 0, 1, 9, 0, 0)).toBeNull()
    expect(deleteTableCellRange(body, 0, 1, 0, 0, 9)).toBeNull()
    expect(deleteTableCellRange('普通段落', 0, 1, 0, 0, 0)).toBeNull()
  })
})
