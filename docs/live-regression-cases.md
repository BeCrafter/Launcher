# 实时档用户反馈回归集

这 25 条端到端用例覆盖实时档（Milkdown 实时编辑）和表格格子上**用户实际反馈过并已修复**的问题，
重点是 2026-12-08 ~ 12-10 最后一轮稳定化里反馈的 16 类现象。
每条用例都带 `regression` 标签，其余功能标签保持原样。

更早的实时档反馈已经分别由 `live/` 下的功能用例守住；需要把整个实时档一起回归时，
`node e2e/notes/run.mjs --filter live/`（107 条）就是完整集合。

## 怎么跑

```bash
npm run build                              # 改过源码时先构建
node e2e/notes/run.mjs --filter regression # 默认静默，不抢桌面
node e2e/notes/run.mjs --list --filter regression  # 只列出回归集
```

跑的是 `out/` 构建产物；默认静默（窗口 1×1、透明、不抢焦点），同一时间只跑一份。
失败时会保留 `e2e/notes/.tmp/run-*/`，截图和 `report.json` 直接对应到具体断言。

## 反馈与用例对照

| 时间 | 用户反馈的现象 | 用例 | 守住的最终效果 |
| --- | --- | --- | --- |
| 12-08 | 指针还没进入表格外侧留白，行 / 列手柄和高亮框就先出现了 | `live/table-hover-handles` | 指针在格子里时手柄与高亮框都不出现；只有进入行 / 列留白才亮对应手柄；移出表格全部收起 |
| 12-08 | 在提示块标题里输入高亮工具的调用，出现 `m0` 和无字形方块（乱码） | `live/callout-title-inline-marks`、`live/callout-title-highlight-tool`、`live/callout-title-leaked-repair` | 键入 `==…==` 当场渲染并原样写回；浮条高亮工具作用在标题里；已写坏的笔记打开即自愈；预览标题同样渲染 |
| 12-08 | 实时档里上标文字选不中；同类内容也一并排查 | `live/script-short-drag`、`live/slot-boundary-caret`、`live/inline-atom-neighbors`、`live/readonly-selection-ownership` | 单字上 / 下标内部 ≤8px 的拖选松手后仍保留并可替换；隐藏闭记号边界的光标高度非零、输入不写进私有区；上标紧邻公式时替换不吞公式；框选只读文字后打字 / 快捷键不改源码 |
| 12-08 | 选中上标 / 下标文字后，浮条对应按钮不高亮 | `live/bubble-active-slot-edges` | 从字形左右边缘拖选（端点落进零宽藏记号）对应按钮仍 `aria-pressed=true`，其它按钮不误亮；换记号按整段占位替换；拖动过程中浮条不出、松手后按最终选区摆出 |
| 12-08 | 便捷工具条被遮挡；右侧大纲目录优先级不够 | `live/chrome-stacking` | 预览栏 `isolation:isolate`；浮条 / 块手柄 / 链接浮层高于正文里所有定位控件；右缘大纲卡片压过正文 `z-index:999` 的探针 |
| 12-09 | 光标在第一张表格里，指针 hover 另一张表格时两块同时高亮 | `live/module-hover-while-selected` | 同一时刻只有指针所在的那一块有外框；选中状态保留；指针离开组件盒后外框 / 角标 / 缩放柄一起收 |
| 12-09 | 光标在单元格里时缩放角柄先消失，删除按钮和边框还挂着（显隐不一致） | `live/module-hover-while-selected`、`live/table-cell-edit-handle-pairing` | 三者同进同出：指针离开表格时一起收起，回到格内又一起出现；行 / 列选中与悬停同理 |
| 12-09 | 格子输入框里回车不换行、退格删不掉 | `live/table-cell-newline` | 回车在格内插入 `\n`；退格删字；⌘ / Ctrl + 回车提交后写回 `<br>`，表格结构不变 |
| 12-09 | 所有表格都不支持换行，嵌套容器和「表格里套表格」尤其明显 | `live/table-cell-newline-blocks` | 正文 / 引用 / 提示块 / 折叠块 / 对齐块 / 列表 / 嵌套引用 / 嵌套表格 8 种容器逐一遍历；ProseMirror 根上的 `keypress` 探针收不到格子按键，回车仍换行、退格、提交正常 |
| 12-09 | 单击格子能编辑，但换行必须双击，交互不一致 | `live/table-single-click-edit`、`live/table-click-edit-guards` | 单击直接进编辑、光标落在点击位置（点空白处才到末尾），回车换行、⌘↵ 提交；整表改为点框边留白选中，拖选文字不编辑；格内代码 / 图表 / 嵌套表仍优先选内层；预览档保持单击不编辑、双击编辑 |
| 12-09 | 格子里换行后，格子的框没有跟着高度实时变化 | `live/table-frame-follows-edit`、`markdown/table-cell-edit-fits` | 输入框 / 单元格 / 表格同步长高，模块外框实时等高、顶边不动、删除角标仍贴外框顶边；预览档同样实时长高 |
| 12-09 | 拖动角柄还在，但边框没有了（行 / 列操作与格内模块） | `live/module-table-row-frame`、`live/module-handle-needs-frame` | 行 / 列手柄悬停或选中时，模块外框、删除角标、格内模块角柄一起收起；取消后一起恢复；预览档没有模块外框，原生描边 + 角柄仍成对 |
| 12-09 | 点击单元格之后，单元格宽度自动变宽 | `live/table-cell-edit-keeps-width`、`markdown/table-cell-edit-keeps-width` | 点开前后表格宽 / 各列宽 / 行高不变（±2px）；输入长文、回车只增高不增宽；Esc 取消后完全复原 |
| 12-09 | 格子里换行 → 删除 → 再移动鼠标，边框和删除按钮消失，只剩缩放角柄 | `live/table-cell-edit-handle-pairing` | 指针在格内输入框上、换行退格后、⌘↵ 提交后指针未移动时，外框 / 删除角标 / 缩放角柄始终一起在；指针移出表格时三者一起收、移回一起回；预览档描边 + 角柄成对 |
| 12-08 | 模块外框在指针未落到组件盒时就出现；外框与原生缩放框双描边 | `live/module-hover-frame`、`live/module-hover-frame-only` | 浮层外框与原生缩放框像素级重合，只剩一圈描边；外框和角标只由组件盒触发，图片 / PDF 包裹层的空白不算，表格 / 引用等整块模块照旧 |
| 12-10 | 点开表格格子进编辑后，光标总是跳到内容末尾；点中间的字也要先按方向键挪过去 | `live/table-cell-caret-at-click` | 单击多字格子时光标落在点到的字前后（折叠光标，不选中整词），输入插在字旁边；点格子右侧空白才到末尾；预览档双击同样按落点放光标 |

## 维护规则

- 用户反馈过的问题 = 一条（或多条）带 `regression` 标签的用例；修复前先让用例红，修复后转绿。
- 新增回归用例要同时更新本文件、`docs/case-catalog.md` 和 `docs/case-catalog.html` 的计数。
- 只改交互、不修 bug 的用例不加 `regression`；新功能按原分组标签过滤即可。
- 静默跑法下滚轮类用例（`drag/wheel-retargets-drop-target` 等）受环境限制，不在本回归集里；需要验证时加 `--visible`。
