import { eq, includes, ok } from '../lib/assert.mjs'
import { sleep } from '../lib/cdp.mjs'
import { BASIC, LONG } from '../lib/fixtures.mjs'

export default [
  {
    id: 'meta/rail-search',
    area: 'meta',
    title: '笔记列表搜索:按标题过滤,清空后恢复',
    tags: ['rail', 'search'],
    fixture: BASIC,
    async run(ctx, t) {
      await ctx.cdp.eval(
        `document.querySelector('.notes-rail-search input')?.focus()`
      )
      await ctx.cdp.type('链接目标')
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('.notes-row-main')].some((el) => el.textContent?.includes('E2E 链接目标'))`,
        { message: '搜索命中目标笔记' }
      )
      const rows = await ctx.cdp.json(
        `[...document.querySelectorAll('.notes-row-main')].map((el) => el.textContent ?? '')`
      )
      ok(!rows.some((row) => row.includes('E2E 主笔记')), '不匹配的主笔记被过滤')
      await ctx.clearRailFilters()
      await ctx.cdp.waitFor(
        `[...document.querySelectorAll('.notes-row-main')].some((el) => el.textContent?.includes('E2E 主笔记'))`,
        { message: '清空搜索后主笔记回来' }
      )
    }
  },

  {
    id: 'meta/tags-add-remove',
    area: 'meta',
    title: '笔记标签:输入回车添加 chip,点 × 移除',
    tags: ['meta', 'tags'],
    fixture: BASIC,
    async run(ctx, t) {
      await ctx.cdp.eval(`document.querySelector('.notes-tag-input')?.focus()`)
      await ctx.cdp.type('e2e元标签')
      await ctx.press('Enter')
      await ctx.cdp.waitFor(`document.querySelector('.notes-tag-chip')?.textContent?.includes('e2e元标签')`, {
        message: '标签 chip 出现'
      })
      await ctx.cdp.eval(`document.querySelector('.notes-tag-chip button')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('.notes-tag-chip') === null`, {
        message: '标签 chip 被移除'
      })
    }
  },

  {
    id: 'meta/refs-picker-add',
    area: 'meta',
    title: '勾选后按钮显示已关联',
    tags: ['meta', 'refs'],
    fixture: BASIC,
    async run(ctx, t) {
      // 「＋ 属性」也带着 notes-add-ref。没有属性时它排在前面,点它打开的是属性弹层,不是关联选择器。
      await ctx.cdp.eval(`document.querySelector('.notes-add-ref:not(.notes-prop-open)')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#noteRefPicker.open') !== null`, {
        message: '关联选择器打开'
      })
      // 选择器的壳一直留在 DOM 里,关掉只是去掉 .open。列的是本机真实对象,
      // 不能假设某一条一定在。勾第一项还没选上的,勾上就关联,不用再点「添加」。
      const label = await ctx.cdp.eval(`(() => {
        const panel = document.querySelector('#noteRefPicker.open')
        const row = [...(panel?.querySelectorAll('.note-ref-picker-row') ?? [])].find((el) => !el.querySelector('input')?.checked)
        if (!row) return null
        row.querySelector('input')?.click()
        return row.querySelector('.note-ref-picker-label')?.textContent ?? null
      })()`)
      ok(label !== null, '选择器里至少有一项可添加对象')
      await ctx.cdp.waitFor(
        `(() => {
          const text = document.querySelector('.notes-add-ref:not(.notes-prop-open)')?.textContent ?? ''
          return text.includes('已关联') && [...text].some((ch) => ch >= '0' && ch <= '9')
        })()`,
        { message: '按钮带上已关联的数量' }
      )
      const needle = JSON.stringify(label)
      const checked = await ctx.cdp.eval(`(() => {
        const row = [...document.querySelectorAll('#noteRefPicker.open .note-ref-picker-row')].find((el) => el.querySelector('.note-ref-picker-label')?.textContent === ${needle})
        return row?.querySelector('input')?.checked === true
      })()`)
      ok(checked === true, `列表里 ${label} 保持勾选`)
      const separate = await ctx.cdp.eval(`document.querySelector('#noteRefPicker.open .note-ref-picker-linked') !== null`)
      ok(separate === false, '没有单独的已关联分组')
      // 选择器只认遮罩点击关闭。不关掉的话,下一条用例的点击和滚轮会落在遮罩上。
      await ctx.cdp.eval(`document.querySelector('#noteRefPicker.open')?.click()`)
      await ctx.cdp.waitFor(`document.querySelector('#noteRefPicker.open') === null`, {
        message: '关联选择器关闭'
      })
    }
  },

  {
    id: 'meta/scroll-sync-toggle',
    area: 'meta',
    title: '分栏滚动同步:按钮可切换激活态',
    tags: ['meta', 'scroll'],
    fixture: BASIC,
    async run(ctx, t) {
      const before = await ctx.cdp.eval(
        `document.querySelector('.notes-sync-btn')?.classList.contains('active') ?? null`
      )
      ok(before !== null, '存在滚动同步按钮')
      await ctx.cdp.eval(`document.querySelector('.notes-sync-btn')?.click()`)
      await sleep(150)
      const after = await ctx.cdp.eval(
        `document.querySelector('.notes-sync-btn')?.classList.contains('active') ?? null`
      )
      eq(after, !before, '激活态被切换')
      await ctx.cdp.eval(`document.querySelector('.notes-sync-btn')?.click()`)
    }
  },

  {
    id: 'meta/scroll-sync-both-ways',
    area: 'meta',
    title: '分栏滚动同步:从预览离开再切回后,编辑与预览互相带动',
    tags: ['meta', 'scroll'],
    fixture: LONG,
    async run(ctx) {
      // 滚动回调曾经把挂载那一刻的视图模式关进闭包。先在预览下卸掉笔记页再回来,
      // 然后切到分栏:旧实现里编辑区滚动会直接被丢掉,预览停在原处。
      const syncWasOn = await ctx.cdp.eval(
        `document.querySelector('.notes-sync-btn')?.classList.contains('active') === true`
      )
      const leave = `document.querySelectorAll('.sidebar-nav .nav-item')[0]?.click()`
      const back = `[...document.querySelectorAll('.sidebar-nav .nav-item')].find((el) => el.textContent?.includes('随心手记'))?.click()`
      try {
        await ctx.setMode('live')
        await ctx.cdp.eval(leave)
        await ctx.cdp.waitFor(`document.querySelector('.notes-shell') === null`, {
          message: '离开笔记页'
        })
        await ctx.cdp.eval(back)
        await ctx.cdp.waitFor(`document.querySelector('.notes-shell') !== null`, {
          message: '回到笔记页'
        })
        await ctx.setMode('split')
        await ctx.cdp.waitFor(
          `document.querySelectorAll('.notes-preview [data-line]').length > 10`,
          { message: '预览源行锚点已挂上' }
        )
        const linked = await ctx.cdp.eval(
          `document.querySelector('.notes-sync-btn')?.classList.contains('active') === true`
        )
        if (linked !== true) {
          await ctx.cdp.eval(`document.querySelector('.notes-sync-btn')?.click()`)
          await sleep(50)
        }

        await ctx.cdp.eval(`(() => {
          const el = document.querySelector('.notes-editor-pane .cm-scroller')
          const pv = document.querySelector('.notes-preview')
          if (el === null || pv === null) return false
          el.scrollTop = 0
          el.dispatchEvent(new Event('scroll'))
          pv.scrollTop = 0
          pv.dispatchEvent(new Event('scroll'))
          return true
        })()`)
        await sleep(80)

        const editorTop = await ctx.cdp.eval(`(() => {
          const el = document.querySelector('.notes-editor-pane .cm-scroller')
          if (el === null) return 0
          el.scrollTop = 960
          el.dispatchEvent(new Event('scroll'))
          return el.scrollTop
        })()`)
        await sleep(80)
        const previewTop = await ctx.previewScrollTop()
        ok(editorTop > 200, '编辑区滚离顶部')
        ok(previewTop > 40, '编辑区滚动带动预览')

        await ctx.previewScrollTo(previewTop + 700)
        const editorLater = await ctx.scrollTop()
        ok(Math.abs(editorLater - editorTop) > 20, '预览滚动带动编辑区')
      } finally {
        await ctx.cdp.eval(back)
        if (syncWasOn !== true) {
          const on = await ctx.cdp.eval(
            `document.querySelector('.notes-sync-btn')?.classList.contains('active') === true`
          )
          if (on === true) await ctx.cdp.eval(`document.querySelector('.notes-sync-btn')?.click()`)
        }
      }
    }
  },

  {
    id: 'meta/scroll-sync-subline',
    area: 'meta',
    // 整行号会让预览在同一源码行内停住:40px 大约两行,只跳两次。
    // 行内小数几乎每 4px 都让预览往下走。
    title: '分栏滚动同步:源码在一行内滚动时预览连续跟着走',
    tags: ['meta', 'scroll'],
    fixture: LONG,
    async run(ctx) {
      await ctx.setMode('split')
      await ctx.cdp.waitFor(
        `document.querySelectorAll('.notes-preview [data-line]').length > 10`,
        { message: '预览源行锚点已挂上' }
      )
      const syncWasOn = await ctx.cdp.eval(
        `document.querySelector('.notes-sync-btn')?.classList.contains('active') === true`
      )
      if (syncWasOn !== true) {
        await ctx.cdp.eval(`document.querySelector('.notes-sync-btn')?.click()`)
        await sleep(50)
      }
      try {
        const steps = await ctx.cdp.json(`(() => {
          const el = document.querySelector('.notes-editor-pane .cm-scroller')
          const pv = document.querySelector('.notes-preview')
          if (el === null || pv === null) return null
          const tops = []
          for (let top = 300; top <= 340; top += 4) {
            el.scrollTop = top
            el.dispatchEvent(new Event('scroll'))
            tops.push(pv.scrollTop)
          }
          return tops
        })()`)
        ok(Array.isArray(steps) && steps.length === 11, '采到每 4px 的预览位置')
        let moved = 0
        for (let i = 1; i < steps.length; i += 1) {
          if (steps[i] > steps[i - 1] + 0.5) moved += 1
        }
        ok(moved >= 6, `预览跟着行内位置连续下移(${moved}/10)`)
      } finally {
        if (syncWasOn !== true) {
          const on = await ctx.cdp.eval(
            `document.querySelector('.notes-sync-btn')?.classList.contains('active') === true`
          )
          if (on === true) await ctx.cdp.eval(`document.querySelector('.notes-sync-btn')?.click()`)
        }
      }
    }
  }
]
