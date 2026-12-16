// 全局命令面板(⌘K)。
//
// 打开 / 检索 / ↑↓ 选择 / Enter 导航 / Esc 关闭并还焦点,都在这里验。
// 另一条锁住键位改动:编辑器里的 ⌘K 不再插入链接,而是打开面板;链接仍在工具栏。

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { eq, includes, ok } from '../lib/assert.mjs'
import { BASIC } from '../lib/fixtures.mjs'
import { sleep } from '../lib/cdp.mjs'

const CMD = 4
const LINK_BODY = ['# 链接快捷键', '', '选中这段文字。'].join('\n')

function notesDir(ctx) {
  return join(ctx.profileDir, 'notes')
}

function notePath(ctx, id) {
  return join(notesDir(ctx), `${id}.md`)
}

function writeNote(ctx, id, content) {
  const full = notePath(ctx, id)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

function removeNote(ctx, id) {
  const full = notePath(ctx, id)
  if (existsSync(full)) rmSync(full)
}

async function waitRailTitle(ctx, title) {
  await ctx.cdp.waitFor(
    `[...document.querySelectorAll('.notes-row-title')].some((el) => el.textContent?.includes(${JSON.stringify(title)}))`,
    { timeout: 12_000, message: `左栏出现「${title}」` }
  )
}

async function waitPalette(ctx) {
  await ctx.cdp.waitFor(`document.querySelector('[data-command-input]') !== null`, {
    timeout: 5000,
    message: '命令面板打开'
  })
}

/** 受控 input:走原生 value setter + input 事件,才进 React 的 onChange */
async function setQuery(ctx, value) {
  const applied = await ctx.cdp.eval(`(() => {
    const el = document.querySelector('[data-command-input]')
    if (el === null) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  ok(applied === true, '找到命令面板输入框')
  await sleep(120)
}

function resultTitles() {
  return `[...document.querySelectorAll('[data-command-item] .command-item-title')].map((el) => el.textContent)`
}

async function activeTitle(ctx) {
  return ctx.cdp.eval(
    `document.querySelector('[data-command-item][data-active="true"] .command-item-title')?.textContent ?? null`
  )
}

async function waitPaletteClosed(ctx) {
  await ctx.cdp.waitFor(`document.querySelector('[data-command-palette]') === null`, {
    timeout: 5000,
    message: '命令面板关闭'
  })
}

export default [
  {
    id: 'command/opens-and-navigates',
    area: 'command',
    title:
      '⌘K 全局打开命令面板:输入标题即时过滤,↑↓ 切换高亮,Enter 打开对应笔记;Esc 关闭并把焦点还给编辑器',
    tags: ['command', 'keyboard'],
    fixture: BASIC,
    async run(ctx) {
      // 放在根目录:目录树里折叠的文件夹不会渲染子行,写进子目录就等不到左栏出现。
      // 这里要等的只是「笔记库索引到这两篇」,标题仍来自 frontmatter。
      const newer = '命令甲'
      const older = '命令乙'
      for (const id of [newer, older]) removeNote(ctx, id)
      writeNote(
        ctx,
        newer,
        `---\ntitle: E2E 命令甲\nupdated: 2026-05-02T10:00:00+08:00\n---\n\n第一篇。\n`
      )
      writeNote(
        ctx,
        older,
        `---\ntitle: E2E 命令乙\nupdated: 2026-05-01T10:00:00+08:00\n---\n\n第二篇。\n`
      )
      await waitRailTitle(ctx, 'E2E 命令甲')
      await waitRailTitle(ctx, 'E2E 命令乙')

      await ctx.focus()
      await ctx.pressLetter('k', CMD)
      await waitPalette(ctx)
      eq(
        await ctx.cdp.eval(
          `document.activeElement?.hasAttribute('data-command-input') === true`
        ),
        true,
        '打开后焦点在输入框'
      )

      await setQuery(ctx, 'E2E 命令')
      await ctx.cdp.waitFor(
        `${resultTitles()}.join(',') === ${JSON.stringify('E2E 命令甲,E2E 命令乙')}`,
        { timeout: 8000, message: '面板按标题过滤出两篇笔记,较新的在前' }
      )
      eq(await activeTitle(ctx), 'E2E 命令甲', '默认高亮第一项')

      await ctx.press('ArrowDown')
      eq(await activeTitle(ctx), 'E2E 命令乙', '↓ 把高亮移到第二项')
      await ctx.press('ArrowUp')
      eq(await activeTitle(ctx), 'E2E 命令甲', '↑ 回到第一项')
      await ctx.press('ArrowDown')

      await ctx.press('Enter')
      await waitPaletteClosed(ctx)
      await ctx.cdp.waitFor(
        `document.querySelector('.notes-title')?.value === 'E2E 命令乙'`,
        { timeout: 10_000, message: 'Enter 打开高亮的那篇笔记' }
      )

      // Esc:关闭面板、焦点还回编辑器
      await ctx.focus()
      await ctx.pressLetter('k', CMD)
      await waitPalette(ctx)
      await ctx.cdp.key('Escape', 'Escape', 27)
      await waitPaletteClosed(ctx)
      await ctx.cdp.waitFor(
        `document.activeElement?.closest('.cm-editor') !== null`,
        { timeout: 3000, message: 'Esc 后焦点回到编辑器' }
      )
    }
  },

  {
    id: 'command/editor-k-no-longer-link',
    area: 'command',
    title:
      '编辑器里的 ⌘K 打开命令面板而不是插入链接;工具栏的「链接」按钮仍能把选区包成 Markdown 链接',
    tags: ['command', 'toolbar'],
    fixture: LINK_BODY,
    async run(ctx) {
      await ctx.selectRange('选中这段文字。', 0, 2)
      const before = await ctx.body()

      await ctx.pressLetter('k', CMD)
      await waitPalette(ctx)
      eq(await ctx.body(), before, '⌘K 不再插入链接,正文不变')
      await ctx.cdp.key('Escape', 'Escape', 27)
      await waitPaletteClosed(ctx)
      eq(await ctx.body(), before, '关闭面板后正文仍不变')

      // 工具栏第 5 颗格式按钮是「链接」(加粗/斜体/代码/高亮/链接)
      const linkButton = await ctx.cdp.json(`(() => {
        const el = document.querySelectorAll('.notes-toolbar-fmt > .notes-fmt-btn')[4]
        return el === null || el === undefined
          ? null
          : { title: el.getAttribute('title') ?? '', label: el.getAttribute('aria-label') ?? '' }
      })()`)
      ok(linkButton !== null, '找到工具栏链接按钮')
      ok(!linkButton.title.includes('⌘K'), '链接按钮不再显示 ⌘K 快捷键提示')
      eq(linkButton.label, '链接', '第 5 颗按钮确实是链接')

      await ctx.cdp.eval(
        `document.querySelectorAll('.notes-toolbar-fmt > .notes-fmt-btn')[4]?.click()`
      )
      await ctx.cdp.waitFor(
        `(() => { const v = document.querySelector('.notes-editor-pane .cm-content')?.cmTile?.root?.view ?? null;
          return v !== null && v.state.doc.toString().includes('[选中](https://)') })()`,
        { timeout: 5000, message: '工具栏链接包住选区' }
      )
      includes(await ctx.body(), '[选中](https://)这段文字。', '链接只包住选中的两个字')
    }
  }
]
