// 「打开或新建某一天的日记」——左栏「今天的日记」和日历上的「新建当天日记」共用。
//
// 只负责落盘与打开所需的数据;弹 toast、切文档由调用方做,这样菜单和日历
// 的提示语气可以各自贴合上下文。

import { useNotesStore } from '../state/notes-store'
import { useSettingsStore } from '../state/settings-store'
import { dailyNoteForDate, renderNoteTemplate, resolveDailyDir } from './note-template'

export interface DailyOpenResult {
  /** 这篇日记的完整 id(目录 + 日期) */
  id: string
  /** true = 这次刚按模板创建;false = 本来就有,直接打开 */
  created: boolean
  /** 设置里选了模板,但模板笔记已经不在了;正文按空模板建 */
  templateMissing: boolean
}

/**
 * 已存在就打开(绝不覆盖);不存在才按设置里的模板创建。
 * `date` 是 `YYYY-MM-DD`;`now` 只影响 `{{time}}`。
 */
export async function openOrCreateDaily(
  date: string,
  now: Date = new Date()
): Promise<DailyOpenResult> {
  const settings = useSettingsStore.getState().settings
  const dir = resolveDailyDir(settings?.dailyNoteDir)
  const templateId = (settings?.dailyNoteTemplate ?? '').trim()
  const { id, vars } = dailyNoteForDate(dir, date, now)

  const existing = await window.launcher.notes.read(id)
  if (existing !== null) return { id: existing.id, created: false, templateMissing: false }

  const template = templateId === '' ? null : await window.launcher.notes.read(templateId)
  // 模板被删/改名时不阻断创建:照常建空正文日记,只回报给调用方去提示
  const templateMissing = templateId !== '' && template === null
  const body = template === null ? '' : renderNoteTemplate(template.body, vars)
  const note = await window.launcher.notes.create({
    id,
    parent: dir,
    title: date,
    body,
    // 模板自己的标签/关联跟着日记走(模板正文就是一篇普通笔记)
    tags: template?.tags,
    refs: template?.refs
  })
  // notes:changed 广播会刷新列表;这里再 load 一次,避免广播还没到时调用方去 open 找不到这篇
  await useNotesStore.getState().load()
  return { id: note.id, created: true, templateMissing }
}
