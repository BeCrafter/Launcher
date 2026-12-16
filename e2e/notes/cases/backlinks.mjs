// 反向链接:预览文末的「链接到这篇」。
//
// 只统计真实 `[[wikilink]]`:自链、未解析、围栏代码里的都不算。
// 来源笔记直接写进隔离 profile 的笔记目录(watcher 会拾起),不经过界面创建;
// 每个用例开始/结束都按文件名前缀清一遍,避免污染其它分组。

import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { seedNotes } from '../lib/app.mjs'
import { eq, includes, ok } from '../lib/assert.mjs'

/** 这些笔记只属于本分组,用文件名前缀区分,结束时直接删 */
const PREFIX = '反向链接E2E-'
const MAIN_TITLE = 'E2E 主笔记'

function seeded(file, title, body) {
  return { file: `${PREFIX}${file}.md`, title, body }
}

function clearSeeded(ctx) {
  const dir = join(ctx.profileDir, 'notes')
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (name.startsWith(PREFIX)) rmSync(join(dir, name), { force: true })
  }
}

async function waitRow(ctx, title, present = true) {
  const check = `[...document.querySelectorAll('.notes-row-main')].some((el) => el.textContent?.includes(${JSON.stringify(
    title
  )}))`
  await ctx.cdp.waitFor(`${check} === ${present}`, {
    timeout: 10_000,
    message: `${present ? '出现' : '消失'}:${title}`
  })
}

async function openRow(ctx, title) {
  await ctx.cdp.eval(
    `[...document.querySelectorAll('.notes-row-main')].find((el) => el.textContent?.includes(${JSON.stringify(
      title
    )}))?.click()`
  )
  await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === ${JSON.stringify(title)}`, {
    timeout: 10_000,
    message: `打开「${title}」`
  })
}

/** 读文末区块;不存在返回 null */
function readSection(ctx) {
  return ctx.cdp.json(`(() => {
    const box = document.querySelector('[data-note-backlinks]')
    if (box === null) return null
    return {
      head: box.querySelector('.note-backlinks-head span')?.textContent ?? '',
      count: box.querySelector('.note-backlinks-head b')?.textContent ?? '',
      rows: [...box.querySelectorAll('.note-backlink')].map((el) => ({
        id: el.dataset.backlink ?? '',
        title: el.querySelector('.note-backlink-title')?.textContent ?? '',
        snippet: el.querySelector('.note-backlink-snippet')?.textContent ?? ''
      }))
    }
  })()`)
}

export default [
  {
    id: 'backlinks/shows-and-opens',
    area: 'backlinks',
    title:
      '预览文末列出链接到当前笔记的来源(标题+含链接的摘要),围栏代码里的不算;点一行打开来源笔记,来源自己文末不出现这块',
    tags: ['backlinks'],
    async run(ctx) {
      clearSeeded(ctx)
      seedNotes(ctx.profileDir, [
        seeded('中心', '反向链接 中心', '# 反向链接 中心\n\n被引用的笔记。\n'),
        seeded('来源一', '反向链接 来源一', '# 反向链接 来源一\n\n先看 [[反向链接 中心]] 的顺序。\n'),
        seeded('来源二', '反向链接 来源二', '# 反向链接 来源二\n\n- 别名写法 [[反向链接 中心|中心]]\n'),
        seeded('围栏', '反向链接 围栏', '# 反向链接 围栏\n\n```\n[[反向链接 中心]]\n```\n')
      ])
      await waitRow(ctx, '反向链接 中心')
      await openRow(ctx, '反向链接 中心')

      await ctx.cdp.waitFor(`document.querySelector('[data-note-backlinks]') !== null`, {
        message: '文末出现「链接到这篇」'
      })
      const section = await readSection(ctx)
      ok(section !== null, '反链区块存在')
      eq(section.head, '链接到这篇', '头部文案')
      eq(section.count, '2', '只算围栏外的两条来源')
      eq(
        section.rows.map((row) => row.title),
        ['反向链接 来源一', '反向链接 来源二'],
        '来源标题按 updated/id 稳定排序'
      )
      ok(
        section.rows.every((row) => row.snippet.includes('[[反向链接 中心')),
        '每行摘要都是包含链接的那一行'
      )
      ok(
        section.rows.every((row) => !row.title.includes('围栏')),
        '围栏代码里的 [[…]] 不算反向链接'
      )

      // 点第一行:打开来源笔记,且来源自己没有反向链接
      await ctx.cdp.eval(`document.querySelector('[data-note-backlinks] .note-backlink')?.click()`)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === '反向链接 来源一'`,
        { timeout: 10_000, message: '点击打开来源笔记' }
      )
      await ctx.cdp.waitFor(`document.querySelector('[data-note-backlinks]') === null`, {
        message: '来源笔记文末没有反链区块'
      })

      // 从来源打开会记下「上一篇」:返回后应回到中心,反链区块重新出现
      await ctx.cdp.waitFor(
        `document.querySelector('[data-doc-back][data-doc-back-kind="note"]') !== null`,
        { timeout: 5000, message: '来源页出现返回上一篇的 chip' }
      )
      const back = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-doc-back]')
        return el === null
          ? null
          : {
              name: el.querySelector('.notes-doc-back-name')?.textContent?.trim() ?? '',
              title: el.getAttribute('title') ?? ''
            }
      })()`)
      eq(back?.name ?? '', '反向链接 中心', 'chip 写的是来源页标题')
      includes(back?.title ?? '', '反向链接 中心', 'chip 提示里带来源页标题')
      includes(back?.title ?? '', 'Esc', 'chip 提示里写了 Esc')
      await ctx.cdp.eval(`document.querySelector('[data-doc-back]')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-title')?.value === '反向链接 中心'`, {
        timeout: 10_000,
        message: '返回中心笔记'
      })
      await ctx.cdp.waitFor(`document.querySelector('[data-note-backlinks]') !== null`, {
        message: '回到中心后反链区块重新出现'
      })
      await ctx.cdp.waitFor(`document.querySelector('[data-doc-back]') === null`, {
        message: '返回后不再显示 chip'
      })

      await ctx.ensureMainNote()
      clearSeeded(ctx)
    }
  },

  {
    id: 'backlinks/hidden-when-none',
    area: 'backlinks',
    title: '没有来源(自链、指向不存在的笔记、围栏内链接)时文末不出现「链接到这篇」,正文照常渲染',
    tags: ['backlinks'],
    fixture: [
      '# 自链',
      '',
      '[[E2E 主笔记]] 指向自己。',
      '',
      '[[不存在的笔记]]',
      '',
      '```',
      '[[E2E 主笔记]]',
      '```'
    ].join('\n'),
    async run(ctx) {
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-preview-body')?.textContent?.includes('不存在的笔记') === true`,
        { message: '预览渲染完成' }
      )
      ok(
        await ctx.cdp.eval(`document.querySelector('.notes-preview-body a.md-wikilink.unresolved') !== null`),
        '断链仍渲染为未解析链接'
      )
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-note-backlinks]') === null`),
        true,
        '自链/断链/围栏内链接都不产生反向链接'
      )
    }
  },

  {
    id: 'backlinks/updates-after-edit',
    area: 'backlinks',
    title: '来源笔记编辑并自动保存后,反向链接即时出现并带新摘要;删掉链接并保存后消失',
    tags: ['backlinks'],
    async run(ctx) {
      clearSeeded(ctx)
      seedNotes(ctx.profileDir, [
        seeded('来源三', '反向链接 来源三', '# 反向链接 来源三\n\n还没有链接。\n')
      ])
      await waitRow(ctx, '反向链接 来源三')
      await ctx.cdp.waitFor(`document.querySelector('.notes-preview-body') !== null`, {
        message: '预览已挂载'
      })
      eq(
        await ctx.cdp.eval(`document.querySelector('[data-note-backlinks]') === null`),
        true,
        '初始没有来源,区块不出现'
      )

      await openRow(ctx, '反向链接 来源三')
      await ctx.replaceBody('# 反向链接 来源三\n\n补一句 [[E2E 主笔记]]。')
      await ctx.waitSaved()

      await openRow(ctx, MAIN_TITLE)
      await ctx.cdp.waitFor(`document.querySelector('[data-note-backlinks]') !== null`, {
        message: '编辑保存后出现反向链接'
      })
      const row = await ctx.cdp.json(`(() => {
        const el = document.querySelector('[data-note-backlinks] .note-backlink')
        return el === null ? null : {
          title: el.querySelector('.note-backlink-title')?.textContent ?? '',
          snippet: el.querySelector('.note-backlink-snippet')?.textContent ?? ''
        }
      })()`)
      eq(row?.title, '反向链接 来源三', '来源标题')
      includes(row?.snippet ?? '', '[[E2E 主笔记]]', '摘要带新加的那一行')

      await openRow(ctx, '反向链接 来源三')
      await ctx.replaceBody('# 反向链接 来源三\n\n链接删掉了。')
      await ctx.waitSaved()

      await openRow(ctx, MAIN_TITLE)
      await ctx.cdp.waitFor(`document.querySelector('[data-note-backlinks]') === null`, {
        message: '删掉链接并保存后反向链接消失'
      })

      clearSeeded(ctx)
    }
  }
]
