# 笔记用例总览

全部 381 条端到端用例，按 23 个分组整理。每条用例描述一个可复现的交互或渲染效果。

运行某一组：`node e2e/notes/run.mjs --filter live/`

用户反馈回归集（跨分组，25 条）：`node e2e/notes/run.mjs --filter regression`；逐条对应关系见 [live-regression-cases.md](live-regression-cases.md)。

本轮已跑通：live 107/107、用户反馈回归集 regression 25/25；单元测试 3510 通过（2026-12-10）。drag 组沿用上一轮的 12/13（1 条滚轮用例受静默环境限制）。
`drag/wheel-retargets-drop-target` 未过是静默跑法的环境限制：1×1 透明窗口下原生滚轮不产生合成器滚动（`files/pdf-and-audio`、`markdown/embedded-doc-scrollbar` 同样卡在滚动断言），验证滚轮类用例要加 `--visible`。

## 目录

- 基础流程（basics）· 20 条
- Markdown 渲染（markdown）· 25 条
- 工具栏（toolbar）· 12 条
- 块菜单与表格（block-ui）· 15 条
- 输入自动化（input）· 22 条
- 拖拽与大纲（drag）· 13 条
- 移动到…（picker）· 6 条
- 键盘移动（keyboard）· 12 条
- 列表与标签（meta）· 5 条
- 文件导入（import）· 4 条
- 文件查看（files）· 26 条
- 查找替换（find）· 10 条
- 目录拖动（rail-move）· 4 条
- 置顶（pin）· 11 条
- 白板（canvas）· 24 条
- 缩放角柄（resize）· 6 条
- 预览大纲（preview-outline）· 23 条
- 导出（export）· 3 条
- 主区底栏（footer）· 3 条
- 快速便签（capture）· 26 条
- 反向链接（backlinks）· 3 条
- 实时档（live）· 107 条
- 自动更新（update）· 1 条

## 基础流程（basics）· 20 条

- **basics/open-note-split** — 打开笔记:分栏下源码与只读排版同时在,底栏分栏按下,右栏不是第二个实时编辑器  <sub>smoke</sub>
- **basics/rail-note-suffix** — 左侧目录:笔记行显示完整文件名(标题 + .md),与文件行一样带后缀  <sub>smoke · rail</sub>
- **basics/autosave** — 输入后自动保存:内容落盘、保存状态回到已保存  <sub>smoke · persistence</sub>
- **basics/undo-redo** — 撤销 / 重做:一次输入可整体撤销并重做  <sub>smoke · history</sub>
- **basics/view-modes** — 视图:实时只见排版,源码只见源码,源码下才能开分栏对照  <sub>smoke</sub>
- **basics/header-align** — 头部对齐:拖动带 12px + 标题行/工具条合计 54px(24+30),标题与目录名同字号,rail 右线为渐变、搜索行底线通栏  <sub>smoke · header · layout</sub>
- **basics/header-drag-title** — 标题行是窗口拖动区,标题输入框与按钮 no-drag:点标题仍能聚焦并输入  <sub>smoke · header · layout</sub>
- **basics/rail-search-look** — 搜索框视觉:复用 .search-wrap,聚焦出现紫色环,输入后清除按钮一键清空  <sub>smoke · header · layout · search</sub>
- **basics/pick-empty-bg** — 「选一篇笔记开始」空页与左栏目录树同底色(--surface):新建笔记并删掉后落到空态,背景与 rail 一致、不再是 --bg  <sub>smoke · layout</sub>
- **basics/switch-note-resets-and-doesnt-rewrite** — 切换笔记:不回写、不标脏,编辑/预览回到顶部,撤销不跨笔记  <sub>smoke · persistence · history</sub>
- **basics/switch-while-dirty-saves-previous** — 脏笔记立刻切走:保存转到后台,最后输入仍然落盘  <sub>smoke · persistence</sub>
- **basics/switch-back-cancels-pending** — 连点:先点别的再点回当前笔记,挂起的打开被取消  <sub>smoke</sub>
- **basics/rail-row-hit-area** — 左侧目录:整行可点(缩进、上下留白、悬停动作浮层背景),轻移点击不丢  <sub>smoke</sub>
- **basics/rail-opening-spinner-slot** — 打开笔记较慢时:转圈替换行首类型图标(同一槽位),标题全程不位移,完成后图标恢复  <sub>smoke</sub>
- **basics/rail-opening-fast-no-spinner** — 打开笔记很快时:全程保留类型图标,不闪转圈,标题不位移  <sub>smoke</sub>
- **basics/rail-indent-compact** — 左侧目录树:去掉折叠三角后目录与文件同列,父子步进 12px、图标/标题同层对齐,点目录名仍可开合  <sub>rail · layout</sub>
- **basics/rail-hover-glide** — 左侧目录树:悬停底色在行间快速滑动,活动/打开行不叠悬停层,离开行与列表时淡出  <sub>rail · motion</sub>
- **basics/rail-selection-glide** — 左侧目录树:点击笔记/文件时选中底色从旧活动行滑到新行;行自身不铺底,目录选中不参与滑动  <sub>rail · motion</sub>
- **basics/rail-new-menu** — 左侧目录只有一颗「新增」:二级菜单列出笔记/白板/图表/快速便签/文件夹,portal 定位、键盘与关闭都对  <sub>rail · menu</sub>
- **basics/rail-new-targets** — 「新增」的落点:根层建四种类型都给对应默认名,目录行只剩 3 个动作且建在目录内  <sub>rail · menu</sub>

## Markdown 渲染（markdown）· 25 条

- **markdown/headings-h1-h10** — 标题:H1–H10 在预览中逐级变小变淡、各级前面有层级标,7 级以上在编辑器里也有着色  <sub>render</sub>
- **markdown/inline-marks** — 行内标记:加粗/斜体/删除线/高亮/代码/上下标预览正确,编辑器高亮有着色  <sub>render</sub>
- **markdown/wikilink-resolved** — 已解析 wikilink:预览可点击并打开目标笔记  <sub>links</sub>
- **markdown/wikilink-unresolved-creates** — 未解析 wikilink:点击新建同名笔记并打开  <sub>links · create</sub>
- **markdown/tag-panel-filters-rail** — 标签面板:frontmatter 标签可点选筛选列表,正文 #标签 不进面板  <sub>tags</sub>
- **markdown/media-embed-and-lightbox** — 媒体嵌入:![[sample.png]] 渲染图片,点击打开全屏查看器  <sub>media</sub>
- **markdown/table-and-mermaid** — 表格与图表:mermaid 渲染出 SVG,表格呈现为表格  <sub>render</sub>
- **markdown/table-style-comment-hidden** — 表格样式注释按 HTML 注释处理:注释不露字,和表头隔了空行也照样生效  <sub>render · table</sub>
- **markdown/table-cell-image-resize** — 表格内嵌图片:悬停时缩放角柄贴着图片框右下角,不被表格的新增条留白推离;拖动角柄改宽并写回源码  <sub>media · table</sub>
- **markdown/table-cell-edit-fits** — 预览里双击表格格子:输入框按列宽换行,并填满这一行的高度,文字不被裁掉  <sub>render · table · regression</sub>
- **markdown/table-cell-edit-keeps-width** — 预览里双击窄表的格子:编辑期间列宽与行高保持双击前的自由态,输入只换行不把列撑宽  <sub>render · table · regression</sub>
- **markdown/embedded-doc-scrollbar** — 嵌入的网页 / PDF:滚动条是应用的细条(10px 槽),平时透明、滚动时才显形  <sub>media · embed · pdf</sub>
- **markdown/mermaid-lightbox** — 预览图表:点击图表画布打开全屏查看器,Escape 关闭  <sub>render · diagram</sub>
- **markdown/nested-task-list-vertical** — 嵌套任务清单:子项在父项下方缩进排列,不会被排成横向多列  <sub>task · preview · list</sub>
- **markdown/list-marker-glyphs** — 无序标记按源码符号渲染:同缩进 - ● / + ▪ / * ○ 且不额外缩进,嵌套项也各用各的符号  <sub>render · preview · list</sub>
- **markdown/loose-nested-list-stays-nested** — 空行不打断嵌套:子项之间、父项与子项之间的空行后仍留在原来的层级  <sub>render · preview · list</sub>
- **markdown/multiple-lists-grouping** — 多个列表:同缩进混符号合并为一组;段落与有序种类各自分组,组间留出间距  <sub>render · preview · list</sub>
- **markdown/normalized-nesting** — 嵌套归一:4 / 2 空格子项都挂在同一父项下,反向缩进归到最近父项,不按绝对宽度分层  <sub>render · preview · list · indent</sub>
- **markdown/two-blank-lines-split-groups** — 连续两个空行断组:单空行仍聚合,两空行后更深的行另起根组、不挂在上一个父项下  <sub>render · preview · list · blank-line</sub>
- **markdown/preview-task-toggle** — 预览勾选任务项:源码 - [ ] ↔ - [x] 双向同步  <sub>task · preview</sub>
- **markdown/preview-task-toggle-preview-only** — 分栏右栏勾选任务项:只读排版上的勾选也写回源码  <sub>task · preview</sub>
- **markdown/preview-external-link-opens** — 预览外链:点外部链接交给系统浏览器,不把预览窗导航走  <sub>link · preview</sub>
- **markdown/math-preview** — 公式:行内、块级与 math 围栏在预览里渲染,样式跟 notes.css 一致,切走再切回仍在  <sub>render · math</sub>
- **markdown/math-code-stays-code** — 代码里的 $ 不当公式:行内代码与代码块保持原样  <sub>render · math</sub>
- **markdown/math-invalid-shows-source** — 非法公式:预览显示错误态和原文,不留空白  <sub>render · math</sub>

## 工具栏（toolbar）· 12 条

- **toolbar/bubble-actions-plain** — 选中普通文字:浮条出现,显示套格式动作、隐藏「清除格式」  <sub>selection</sub>
- **toolbar/bubble-bold-wraps** — 浮条加粗:给选区套 ** 并在预览里生效  <sub>selection · format</sub>
- **toolbar/bubble-highlight-wraps** — 浮条高亮:套 == 并渲染为 mark  <sub>selection · format</sub>
- **toolbar/bubble-clear-removes-marks** — 清除格式:去掉包住选区的一对标记,文本保留  <sub>selection · format</sub>
- **toolbar/bubble-inline-code-only-clear** — 选中行内代码:浮条只保留「清除格式」  <sub>selection · format</sub>
- **toolbar/bubble-hidden-in-code-fence** — 选中围栏代码块里的文字:不弹浮条  <sub>selection · code</sub>
- **toolbar/heading-picker-h10** — 工具栏标题选择器:H10 作用于当前行  <sub>toolbar · heading</sub>
- **toolbar/list-picker-multi-line** — 工具栏列表选择器:选中多行时一次改成有序列表  <sub>toolbar · list</sub>
- **toolbar/list-picker-ordered-and-task** — 工具栏列表选择器:有序 / 任务列表都能加到当前行,预览分别是 ol 与勾选框  <sub>toolbar · list · task</sub>
- **toolbar/quote-picker** — 工具栏引用选择器:当前行变成普通引用  <sub>toolbar · quote</sub>
- **toolbar/table-picker** — 工具栏表格选择器:插入 3×3 表格骨架并在预览渲染  <sub>toolbar · table</sub>
- **toolbar/source-every-button** — 源码档底栏逐颗点一遍:加粗 / 斜体 / 行内代码 / 高亮 / 链接 / 上下标 / 缩进 / 代码块 / 分隔线 / 三种对齐 / 图片 / 五种提示块 / 嵌入与图表入口都落到位  <sub>toolbar · format · block · media · callout</sub>

## 块菜单与表格（block-ui）· 15 条

- **block-ui/hover-handle** — 悬停块:出现手柄;标题块还有折叠抓手  <sub>handle · smoke</sub>
- **block-ui/menu-items** — 点击手柄:块菜单打开,包含移动到…等 8 个行操作  <sub>menu · smoke</sub>
- **block-ui/menu-duplicate** — 块菜单「复制区块」:正文出现两份  <sub>menu</sub>
- **block-ui/menu-delete** — 块菜单「删除」:整块从正文移除  <sub>menu</sub>
- **block-ui/menu-insert-rule** — 块菜单「分隔线」:在块后插入 ---  <sub>menu</sub>
- **block-ui/heading-level-conversion** — 块菜单标题层级:H1 一键改成 H10  <sub>menu · heading</sub>
- **block-ui/fold-toggle** — 折叠抓手:折叠隐藏子树,再点展开  <sub>fold</sub>
- **block-ui/list-marker-to-task** — 列表项块菜单:无序列表改成任务项  <sub>menu · list</sub>
- **block-ui/menu-indent-follows-parent** — 列表项块菜单「增加缩进」:只缩进这一项,标记跟随上一级变成 *,焦点回到编辑器  <sub>menu · list · indent</sub>
- **block-ui/table-menu** — 表格块菜单:显示表格设置(边框/对齐/行列)  <sub>menu · table</sub>
- **block-ui/table-add-column** — 表格设置「末尾加列」:表头/分隔行/数据行同时多一列  <sub>menu · table</sub>
- **block-ui/menu-insert-below-text** — 块菜单「插入到下方」→ 文本:在块后新起一段并聚焦  <sub>menu · insert</sub>
- **block-ui/menu-diagram-dialog** — 块菜单「图表」:打开图表对话框,插入 mermaid 围栏  <sub>menu · diagram</sub>
- **block-ui/menu-insert-below-heading** — 块菜单「插入到下方」→ 标题:新标题独占一行,不粘住后一个块  <sub>menu · insert · heading</sub>
- **block-ui/menu-embed-dialog** — 块菜单「嵌入」:输入相对地址后插入 embed 围栏  <sub>menu · embed</sub>

## 输入自动化（input）· 22 条

- **input/wiki-autocomplete-insert** — 输入 [[ 查询笔记:补全弹层出现,回车插入 [[标题]]  <sub>input · completion</sub>
- **input/no-tag-autocomplete** — 正文输入 #:不再弹标签补全(标签只在元数据行维护)  <sub>input · completion</sub>
- **input/fence-autopair** — 空行连续输入三个反引号:自动补出成对围栏,光标在开头围栏之后  <sub>input · fence</sub>
- **input/fence-upgrade-from-selection** — 选中文字连按三次反引号:行内代码 → 双反引号 → 围栏代码块  <sub>input · fence</sub>
- **input/list-continuation-enter** — 列表项行尾回车:下一行自动续上同样的列表标记  <sub>input · list</sub>
- **input/loose-task-normalized-enter** — 宽松任务写法 -[] 行尾回车:当前行规整为标准任务,并续出新任务  <sub>input · task</sub>
- **input/quote-exit-enter** — 引用块回车:第一次续出空引用行,第二次回车就清掉 > 只留一个空行,随后输入落在普通段落  <sub>input · quote</sub>
- **input/quote-exit-nested** — 嵌套引用回车:每次只退最内层一层,`> > 内层甲` → `> > ` → `> ` → 空行  <sub>input · quote</sub>
- **input/tab-indents-list** — Tab / Shift+Tab:列表项整行增减一级缩进,无序标记跟随上一级  <sub>input · list · tab</sub>
- **input/tab-marker-after-two-blank-lines** — Tab 换标记:跨 1 个空行仍跟随上一级,连续 2 个空行后按无上级回退 -  <sub>input · list · tab · blank-line</sub>
- **input/enter-after-two-blank-lines-no-continuation** — 两空行后的 a. 行回车:不再按前一组的有序上级续出 b.,只插入普通换行  <sub>input · list · blank-line</sub>
- **input/tab-after-escape-indents-list** — 刚按过 Escape 后的 Tab / Shift+Tab:仍在编辑器内缩进,焦点不跑到工具栏  <sub>input · list · tab · focus</sub>
- **input/tab-marker-follows-parent-chain** — 选中多级列表按 Tab:每层的标记跟随它的上一级,- → * → + 逐层递进  <sub>input · list · tab</sub>
- **input/tab-marker-follows-parent** — 同级 `*` 列表上按 Tab:新标记跟随上一级 `*` 变为 `+`  <sub>input · list · tab</sub>
- **input/tab-caret-follows-content** — Tab 缩进列表项时光标跟着文字走,不会被挤到行首  <sub>input · list · tab · caret</sub>
- **input/tab-quoted-list** — 引用里的列表 Tab:缩进加在 > 之后,标记跟随引用内的上一级  <sub>input · list · tab · quote</sub>
- **input/tab-task-and-ordered-markers** — 任务只缩进不换标记;没有有序上级的有序项也只缩进  <sub>input · list · tab · task</sub>
- **input/tab-ordered-marker-follows-level** — 选中多级有序列表按 Tab:标记按有序上级换成 1. → a. → i. → 1.,再 Shift+Tab 退回  <sub>input · list · tab</sub>
- **input/enter-ordered-alpha** — 字母有序项行尾回车:下一行续出同一档的下一个序号  <sub>input · list</sub>
- **input/tab-code-block-list-like-line** — 代码块里的列表样文本 Tab:只缩进,不换标记(那是代码)  <sub>input · list · tab · code</sub>
- **input/tab-paragraph-stays-in-editor** — 普通段落 Tab:在光标处插空格,焦点不离开编辑器;有选区时整行缩进  <sub>input · tab · focus</sub>
- **input/column-cursors** — Cmd+Alt+C 多行选区:在每一行同一列放光标,一次输入同时生效  <sub>input · column</sub>

## 拖拽与大纲（drag）· 13 条

- **drag/paragraph-across-blocks** — 拖拽段落跨过多个块:落点线/目标标签可见,松手后顺序正确  <sub>drag · smoke</sub>
- **drag/before-heading-enters-section** — 拖到标题上方:成为该节的第一个块  <sub>drag · heading</sub>
- **drag/table-block** — 拖动表格块:整块移动,表格结构不被拆散  <sub>drag · table</sub>
- **drag/mermaid-block** — 拖动流程图块:围栏整体移动,首尾围栏成对  <sub>drag · mermaid</sub>
- **drag/escape-cancels** — 拖拽中按 Escape:取消移动、清掉落点线与大纲  <sub>drag · cancel</sub>
- **drag/nested-list-constrained** — 嵌套列表拖动:只在同层内换序,不出现右侧大纲  <sub>drag · nested</sub>
- **drag/wheel-retargets-drop-target** — 拖拽中滚动滚轮:落点按滚动后的内容重新计算  <sub>drag · scroll</sub>
- **drag/edge-auto-scroll** — 拖到视口底边:自动滚动持续进行,目标标签跟随  <sub>drag · scroll</sub>
- **drag/outline-lock-and-drop** — 长文档大纲:悬停标题锁定落点并跳转,松手落在该标题之前  <sub>drag · outline</sub>
- **drag/outline-leave-unlocks** — 大纲锁定后把指针移出面板:解除锁定,恢复自由落点  <sub>drag · outline</sub>
- **drag/outline-start-edge** — 大纲「文首」:拖到文档最前  <sub>drag · outline</sub>
- **drag/outline-end-edge** — 大纲「文末」:拖到文档最后  <sub>drag · outline</sub>
- **drag/fold-preserved** — 移动其他块后,折叠节的折叠状态保持  <sub>drag · fold</sub>

## 移动到…（picker）· 6 条

- **picker/open-and-list** — 块菜单「移动到…」:列出文首、所有标题、文末,搜索框自动聚焦  <sub>picker · smoke</sub>
- **picker/search-enter-moves** — 选择器搜索 + 回车:块移动到目标标题之前,面板关闭,焦点回到正文  <sub>picker · move</sub>
- **picker/escape-no-change** — 选择器按 Escape:关闭且不改动正文  <sub>picker · cancel</sub>
- **picker/nested-shows-hint** — 嵌套列表项:没有跨节目标,显示提示而不是空白  <sub>picker · nested</sub>
- **picker/undo-restores** — 选择器移动后撤销:正文顺序恢复  <sub>picker · undo</sub>
- **picker/table-target-shows-type** — 没有标题的文档:选择器列出顶层块,并标注类型  <sub>picker · fallback</sub>

## 键盘移动（keyboard）· 12 条

- **keyboard/alt-arrow-sibling** — Alt+↓ / Alt+↑:块在兄弟之间下移、上移  <sub>keyboard · move</sub>
- **keyboard/alt-down-past-heading** — Alt+↓ 跨过标题:落到下一节顶部,而不是跳过整节  <sub>keyboard · heading</sub>
- **keyboard/shift-alt-down-enters-section** — Shift+Alt+↓:普通块进入下一节顶部  <sub>keyboard · cross-section</sub>
- **keyboard/shift-alt-down-heading-section** — Shift+Alt+↓ 在标题上:整节移动到下一节之后  <sub>keyboard · cross-section · heading</sub>
- **keyboard/shift-alt-up-before-own-heading** — Shift+Alt+↑:普通块从本节移到本节标题之前  <sub>keyboard · cross-section</sub>
- **keyboard/boundary-consumes-key** — 块已到边界:Alt+↓ 不生效,也不退回按行移动  <sub>keyboard · boundary</sub>
- **keyboard/nested-sibling-only** — 嵌套列表项:Alt+↓ 只换同层顺序,Shift+Alt+↓ 无跨节目标  <sub>keyboard · nested</sub>
- **keyboard/caret-follows-block** — 移动后光标跟随块内相对位置,继续输入落在被移动块里  <sub>keyboard · caret</sub>
- **keyboard/table-structure-preserved** — Alt+↓ 移动表格块:表格三行整体移动,结构不拆  <sub>keyboard · table</sub>
- **keyboard/undo-restores** — 键盘移动后撤销:Cmd+Z 恢复原顺序  <sub>keyboard · undo</sub>
- **keyboard/heading-subtree-moves-as-one** — Alt+↓ 移动顶层标题:整棵子树一起移动  <sub>keyboard · heading</sub>
- **keyboard/heading-without-sibling-noop** — Alt+↓ 在无同层兄弟的标题上:不移动、不吞掉正文  <sub>keyboard · heading · boundary</sub>

## 列表与标签（meta）· 5 条

- **meta/rail-search** — 笔记列表搜索:按标题过滤,清空后恢复  <sub>rail · search</sub>
- **meta/tags-add-remove** — 笔记标签:输入回车添加 chip,点 × 移除  <sub>meta · tags</sub>
- **meta/refs-picker-add** — 勾选后按钮显示已关联  <sub>meta · refs</sub>
- **meta/scroll-sync-toggle** — 分栏滚动同步:按钮可切换激活态  <sub>meta · scroll</sub>
- **meta/scroll-sync-both-ways** — 分栏滚动同步:从预览离开再切回后,编辑与预览互相带动  <sub>meta · scroll</sub>

## 文件导入（import）· 4 条

- **import/drop-folder-recursive** — 拖入文件夹:递归保留结构，Markdown 成笔记、其它文件成文件行，toast 计数  <sub>import · rail · drag</sub>
- **import/drop-on-note-and-root** — 拖到笔记行落到它的父目录，拖到 rail 空白落到最外层  <sub>import · rail · drag</sub>
- **import/collision-suffix** — 重复导入同名目录:自动加 -2 序号，原文件夹内容不被覆盖  <sub>import · collision</sub>
- **import/file-row-open-delete** — 文件行:单击在应用内打开、目录里不再挂外部打开,打开后从页面右上角交给默认应用;删除确认后文件与行一起消失  <sub>import · file-row</sub>

## 文件查看（files）· 26 条

- **files/code-edit-autosave** — 代码文件:单击应用内打开、高亮编辑器、输入自动保存、切走再切回内容仍在  <sub>files · editor · autosave</sub>
- **files/html-edit-preview** — HTML:源码可改;预览在无同源沙箱里执行脚本、读到兄弟 CSS / fetch;保存后预览刷新;分栏同时显示  <sub>files · html · iframe</sub>
- **files/csv-table** — CSV / TSV:源码与表格切换、引号与制表符解析、超上限时如实提示截断  <sub>files · csv</sub>
- **files/image-zoom** — 图片:滚轮 / 按钮缩放夹在 0.2–8 倍,重置与双击回到 1 / 2.5 倍  <sub>files · image · zoom</sub>
- **files/decoded-images** — PSD / TIFF 解码后进入图片查看器;无法解码的 HEIC 给原因占位  <sub>files · image · decode</sub>
- **files/pdf-and-audio** — PDF 在应用内画成页面,底色跟着主题,页宽跟容器走且可缩放可选中,能翻页并按目录或页列表跳转,工具条可收起;音频用原生控件且不自动播放  <sub>files · pdf · media</sub>
- **files/office-preview** — DOCX 渲染正文、XLSX 显示工作表与单元格并支持切换、损坏的 PPTX 给占位  <sub>files · office</sub>
- **files/archive-preview** — 压缩包:条目栏可拖,文本行号列不透明;条目树、文本/图片预览、HTML 条目脚本执行、嵌套压缩包、TAR.GZ  <sub>files · archive</sub>
- **files/model-view** — 3D 模型:STL 与内嵌 GLTF 都进入 three.js 画布并报告已加载  <sub>files · model</sub>
- **files/unknown-binary** — 旧版 Office / RAR / 损坏 ZIP:不能预览时给占位,「用默认应用打开」走 IPC 并给出绝对路径  <sub>files · placeholder · external</sub>
- **files/create-default-md** — 新建:一个输入框,默认「未命名.md」,只选中主名,直接打字回车建成 Markdown 笔记  <sub>files · rail · create</sub>
- **files/create-other-type** — 新建:在同一格里把后缀改成 js 后按文件创建(以前类型是另一格,名字里的后缀不算数)  <sub>files · rail · create</sub>
- **files/create-inside-folder** — 新建:目录行的 + 也能建任意类型,文件落在该目录并展开显示  <sub>files · rail · create</sub>
- **files/icons** — 左栏按类型换图形图标:代码/图片/PDF/Office/压缩包/3D/CSV 各有自己的符号,md 笔记行也有文件图标  <sub>files · rail · icons</sub>
- **files/rename-keeps-type** — 重命名文件:输入框是完整文件名(以前后缀锁在外面),只改主名时后缀还在;磁盘与打开中的标题一起改名;同名拒绝且不覆盖  <sub>files · rail · rename</sub>
- **files/rename-changes-type** — 重命名文件:同一格里改后缀,磁盘、左栏与打开中的类型一起变;改成 .md 则变成笔记且正文不动(以前会被拒绝,因为打开中的文件视图跟不上)  <sub>files · rail · rename</sub>
- **files/rename-note-extension** — 笔记改名:输入框是完整文件名(以前不显示后缀);只改主名仍是笔记,改成非 .md 后缀则变成文件且正文还在  <sub>files · rail · rename</sub>
- **files/opening-spinner-slot** — 打开文件较慢时:转圈替换类型图标(同一槽位),标题不位移,完成后图标恢复  <sub>files · rail · spinner</sub>
- **files/drawio-open-edit** — draw.io 图表:文件行是图表图标,文件页挂 draw.io iframe(E2E 用 stub),编辑后自动保存,重开读到已保存的 XML  <sub>files · drawio · autosave</sub>
- **files/drawio-invalid-fallback** — 图表内容不是 draw.io XML:先给错误页且原文件不动;点「用空白图表替换」后进编辑器,空白图写回磁盘  <sub>files · drawio · invalid</sub>
- **files/drawio-theme-chrome** — draw.io 界面配色跟随应用主题:configure 握手下发 customCss,深浅两套变量同源,不碰图形内容色  <sub>files · drawio · theme</sub>
- **files/create-drawio** — 新建:「新增 → 图表」预填 未命名.drawio,建成后直接进编辑器,空文件由 draw.io 自己补空白图  <sub>files · rail · create · drawio</sub>
- **files/drawio-rename-types** — 图表改名:换成 .dio 仍是图表;改成 .md 变成笔记;再改回 .drawio 又是图表且正文还在  <sub>files · rail · rename · drawio</sub>
- **files/header-external-guard** — 目录行不再显示外部打开;打开普通文件后页面右上角仍可交给默认应用,白板和图表没有这个按钮  <sub>files · external</sub>
- **files/header-delete** — 文件页右上角也有删除:二次确认可取消,确认后离开视图、左栏行消失、磁盘文件进废纸篓并回到空态  <sub>files · header</sub>
- **files/header-actions-by-kind** — 标题行按钮按类型收敛:编辑类没有重新加载,只读预览保留;占位页头部不再重复外部打开/访达;白板图表没有外部打开  <sub>files · header</sub>

## 查找替换（find）· 10 条

- **find/open-shortcut-focus** — ⌘F 打开查找:焦点进查询框,再按一次只全选不重复打开,正文不变  <sub>find · shortcut</sub>
- **find/count-next-prev** — 计数与上下导航:回车下一个、Shift+回车上一个,活动高亮跟着走  <sub>find · navigate</sub>
- **find/options** — 选项:Aa 区分大小写、全词排除词内命中、正则多命中,无效正则给出错误态  <sub>find · options · regex</sub>
- **find/replace-one-all-undo** — 替换:单次替换只改一处;全部替换后无匹配;撤销整体恢复正文  <sub>find · replace · undo</sub>
- **find/escape-focus** — Esc 关闭面板:高亮清除、焦点回正文、正文不变  <sub>find · escape</sub>
- **find/preview-in-place** — 实时档按 ⌘F 不切视图:面板在排版栏里,可见命中铺在排好版的正文上  <sub>find · preview</sub>
- **find/live-in-place** — 实时档按 ⌘F 不切视图:可见字高亮,记号只计数;替换写回源文,查询框里的 ⌘Z 不改正文  <sub>find · live · replace</sub>
- **find/preview-replace** — 实时档里替换:计数含表格格子,全部替换后排版同步,Esc 再 ⌘Z 恢复且不离开实时档  <sub>find · preview · replace</sub>
- **find/scroll-offscreen-match** — 命中文末时滚动到目标:编辑区发生滚动且活动匹配进入视口  <sub>find · scroll</sub>
- **find/shortcut-only** — 标题栏不再挂搜索按钮(入口只有 ⌘F / ⌘⌥F);快捷键仍打开面板并聚焦查询框  <sub>find · header</sub>

## 目录拖动（rail-move）· 4 条

- **rail-move/folder-into-folder** — 把展开的文件夹拖到另一个文件夹:先在原位收起,再滑到目标,落地后仍展开,磁盘路径已变  <sub>rail · drag · folder</sub>
- **rail-move/file-into-folder** — 把文件拖进文件夹:路径更新、字节不变;打开中的文本跟着换路径并保存到新位置  <sub>rail · drag · file</sub>
- **rail-move/note-to-root** — 把目录里的笔记拖到「移到最外层」条,笔记回到根层  <sub>rail · drag · note</sub>
- **rail-move/folder-onto-self** — 把文件夹拖到它自己身上不出现落点色块,也不移动  <sub>rail · drag · folder</sub>

## 置顶（pin）· 11 条

- **pin/two-copies-and-collapse** — 置顶后顶部置顶栏与真实目录各一份;折叠置顶栏后目录里那份仍在,取消置顶只剩一份  <sub>pin · rail · collapse</sub>
- **pin/flat-search-single-hit** — 搜索时置顶命中只在置顶栏出现一次;清空搜索后恢复两处显示  <sub>pin · rail · search</sub>
- **pin/click-each-copy-selection** — 两份副本点哪份,选中色块就落在哪份(同一篇已打开时也要移动)  <sub>pin · rail · selection</sub>
- **pin/rename-only-clicked-copy** — 置顶笔记改名:输入框只出现在被点的那一份,提交后两份一起更新  <sub>pin · rail · rename</sub>
- **pin/drag-from-tree-copy** — 从目录副本拖走置顶笔记:只有它进入拖拽态,飞行落地在目录树副本上  <sub>pin · rail · drag</sub>
- **pin/drag-from-pinned-copy** — 从置顶副本拖走置顶笔记:起点是置顶栏那份(指针拖拽),落地仍量目录树副本  <sub>pin · rail · drag</sub>
- **pin/files-all-kinds** — 文本、图片、白板和图表文件行都能置顶;置顶区与目录各一份,点置顶的白板进入白板,取消置顶只剩目录那份,改名后 pin 跟着走  <sub>pin · file · canvas</sub>
- **pin/files-reorder** — 置顶文件用指针拖拽排序:跟手卡片与插入线可见,松手后顺序与 localStorage 同步,拖进目录仍走移动,Escape 取消、阈值内仍是普通点击  <sub>pin · file · drag · reorder</sub>
- **pin/files-reorder-cross-folder** — 置顶文件跨目录排序:来自不同文件夹的文件在置顶区混排,拖动不受来源目录限制,排序后目录树位置不变  <sub>pin · file · drag · reorder</sub>
- **pin/notes-reorder** — 置顶区是笔记与各类文件的一条混排顺序:笔记、txt、白板可跨类型任意交错拖动,顺序按 n:/f: token 写回 localStorage,阈值内仍是点击、Escape 取消  <sub>pin · note · file · drag · reorder</sub>
- **pin/rail-only-entry** — 置顶入口只在左栏:标题行不再挂图钉;打开已置顶的笔记后标题行仍没有,状态看左栏图钉与置顶区  <sub>pin · rail · header</sub>

## 白板（canvas）· 24 条

- **canvas/create-and-text** — 从目录建白板:行是 canvas,窗格是画布;文字写完离开再打开还在,画笔与缩放也落盘  <sub>canvas · create · save</sub>
- **canvas/delete** — 两块文字分别用 Backspace 和 Delete 删掉,保存后没有未删除的元素  <sub>canvas · delete</sub>
- **canvas/invalid-json** — 解不开的 .excalidraw 和旧的 JSON Canvas 都显示错误,文件字节不变  <sub>canvas · error</sub>
- **canvas/embed** — 嵌进白板的笔记按渲染样式显示,库内图片也显示,离开再打开还在  <sub>canvas · embed</sub>
- **canvas/image** — 插入图像接受图片并放到画布上,普通 PNG 不替换场景  <sub>canvas · image</sub>
- **canvas/library-open** — 素材库的打开只接受素材库文件,图片不读内容并提示不支持  <sub>canvas · library</sub>
- **canvas/drop** — 拖到画布上的场景不替换白板,库外文本跟着原文件,图片可以放上去  <sub>canvas · drop</sub>
- **canvas/embed-external** — 工具栏按类型选库外 PDF,卡片跟着原文件,删掉后显示找不到;「从电脑选择」紧跟「笔记和文件」不在类型中间  <sub>canvas · embed · external</sub>
- **canvas/embed-fallback** — 原文件不在时卡片读项目副本,原文件还在就读它,记的是哪台电脑不影响  <sub>canvas · embed · external</sub>
- **canvas/embed-kinds** — 图片、文档、表格、压缩包、模型和视频嵌进卡片后,点一下都能操作  <sub>canvas · embed · external</sub>
- **canvas/embed-path** — 引入的笔记和文件点选后,链接气泡里路径前写着「笔记 / 库内」,卡片上不再另放角标  <sub>canvas · embed · path</sub>
- **canvas/embed-badge-scope** — 链接气泡的角标跟着选中的卡片走:换卡片会换、网页卡片不带、取消选中与离开白板后都不残留  <sub>canvas · embed · badge</sub>
- **canvas/embed-ref-popup** — 旧白板的编码引用打开后,链接气泡显示可读中文路径,并在前面标出笔记、库内、库外  <sub>canvas · embed · path · legacy</sub>
- **canvas/embed-ref-rename** — 改名笔记 / 文件 / 所在目录后,白板里的引用跟着改,卡片换名字仍能照常渲染  <sub>canvas · embed · rename</sub>
- **canvas/minimap** — 小地图默认收起,手动打开后记住;地图画的是白板内容的缩略图,点击和滚轮都带动视口,关掉后滚轮不再带动白板  <sub>canvas · minimap</sub>
- **canvas/minimap-embeds** — 小地图把嵌入卡片按类型画进缩略图:笔记正文、图片、PDF 首页、子白板是内容快照,网页是类型卡;重开白板仍然如此  <sub>canvas · minimap · embed</sub>
- **canvas/footer-anchor** — 右下角的帮助按钮和小地图开关是我们自己的一簇,始终贴白板右缘;帮助对话框照常打开;侧栏浮上来时整簇收起;内容越过右缘也不挤布局  <sub>canvas · minimap · layout</sub>
- **canvas/root-scroll** — 网页卡片里的页面抢到焦点后,折叠导航 / 收起目录树 / 改窗口尺寸都不许把白板滚走:画布始终填满白板,右侧不露白板底色  <sub>canvas · layout · embed</sub>
- **canvas/embed-drawio-file** — 白板嵌入图表:类型列表有「图表」,库外 .drawio 卡片点一下可交互,重开白板卡片仍在  <sub>canvas · embed · drawio</sub>
- **canvas/embed-drawio-library** — 白板嵌入库内图表:笔记和文件第二级能选 .drawio,卡片 link 是库内文件地址  <sub>canvas · embed · drawio · library</sub>
- **canvas/embed-open-doc** — 卡片右上角的编辑入口默认隐藏,选中或进入交互后出现,并把笔记和库内文件送回各自的编辑器  <sub>canvas · embed · edit</sub>
- **canvas/embed-back-to-board** — 从卡片跳到文档后,头部返回按钮与 Esc 都能回到来源白板并恢复缩放/滚动;文档页自己的 Esc 不被抢,普通目录打开没有返回  <sub>canvas · embed · back</sub>
- **canvas/embed-copy** — 激活嵌入卡片后能框选正文并复制,Cmd+X 和 Delete 不会把整张卡片毁掉  <sub>canvas · embed · copy</sub>
- **canvas/embed-board** — 白板嵌入库内白板:卡片里挂只读画布,子白板嵌的图片是真内容,更深一层退回静态 SVG;右上角统一「编辑白板」入口选中后出现,嵌套层不重复挂;空白/坏文件/自嵌/引用丢失各有状态  <sub>canvas · embed · board</sub>

## 缩放角柄（resize）· 6 条

- **resize/image-handle** — 图片:悬停出描边与右下角角柄,拖角柄改宽并写回 alt;定宽后不再被栏宽卡住,角柄仍贴图片右下角  <sub>resize · media · image</sub>
- **resize/audio-video-handle** — 音视频:铺满一栏时角柄仍贴右下角;拖音频角柄改宽并写回 alt  <sub>resize · media</sub>
- **resize/embed-card-handle** — 网页嵌入:描边画在整张卡片上而不是里面的 iframe,角柄贴卡片右下角;拖两轴改宽高并写回围栏,卡片跟着内容收缩  <sub>resize · media · embed</sub>
- **resize/pdf-handle** — PDF:悬停出描边与右下角角柄,两轴拖动改宽高并写回 alt 的 |宽x高  <sub>resize · media · pdf</sub>
- **resize/table-handle** — 表格:角柄贴在表格右下角(不被外层 24px 新增条留白推偏),描边画在表格上;拖角柄改宽并写回样式注释 width=  <sub>resize · table</sub>
- **resize/diagram-handle** — 图表:悬停出描边与右下角角柄,拖角柄改宽并写回围栏的 width=,图不被栏宽卡住  <sub>resize · diagram</sub>

## 预览大纲（preview-outline）· 23 条

- **preview-outline/rail-and-card** — 预览右上角默认只有短刻度;悬停展开完整层级目录,移开收起;编辑模式不出现  <sub>preview-outline · hover</sub>
- **preview-outline/rail-top-right** — 刻度条固定在预览右上角;悬停时白底浮层出现在刻度条左侧 1px、顶边对齐,最宽 200px,高度随内容而不是铺满整栏  <sub>preview-outline · layout</sub>
- **preview-outline/rail-top-right-split** — 分栏模式的窄预览栏里:悬停时白底浮层同样出现在刻度条左侧 1px,不往左飘  <sub>preview-outline · layout · split</sub>
- **preview-outline/card-shifts-with-layout** — 浮层与刻度条共用 CSS 锚定:预览栏整体被挪动时,白底面板仍在刻度条左侧 1px  <sub>preview-outline · layout · shift</sub>
- **preview-outline/active-marker** — 滚到第 6 节后展开目录:只有当前行带标识,标识与刻度条高亮同色,并落在卡片里  <sub>preview-outline · active</sub>
- **preview-outline/long-list-keeps-active-visible** — 目录很长时浮层内部滚动;定位到很靠下的节,展开后当前项自动落在浮层可见范围内  <sub>preview-outline · scroll · long</sub>
- **preview-outline/indent-three-levels** — 分栏模式下三级标题目录:缩进依次 0 / 12 / 24px,当前节跟随预览滚动  <sub>preview-outline · split</sub>
- **preview-outline/active-follows-scroll** — 滚动预览时当前标题跟着变:滚到第 6 节时目录与刻度一起高亮,回到顶部恢复首节  <sub>preview-outline · scroll</sub>
- **preview-outline/click-jump** — 点目录里的「第 9 节」:预览滚到该标题,当前项同步高亮  <sub>preview-outline · jump</sub>
- **preview-outline/jump-sticks-when-short** — 最后几节顶不上去时,点目录仍把当前项停在那一节,正文标题短暂高亮;自己滚动后改跟滚动  <sub>preview-outline · jump</sub>
- **preview-outline/level-then-caret** — 标题前方平时不显示;鼠标停在标题上才出现随层级缩放的 H,再移到前面只剩折叠箭头,已折叠时停在标题上换成 H、箭头让位,连点不闪回  <sub>preview-outline · fold · level</sub>
- **preview-outline/fold-first-heading-hit** — 第一个标题(H1)前方的标记用真实鼠标点中就能折叠、再点展开;点之前先断言命中的确实是这枚按钮  <sub>preview-outline · fold</sub>
- **preview-outline/fold-first-heading-ink-hit** — 第一个标题(H2,正文第一行就是 ##)的 H 上沿与标记底边都要能点中折叠按钮:字形带 line-height 0.8,会画出自己的行盒,命中区只按字形盒子中心量是不够的  <sub>preview-outline · fold</sub>
- **preview-outline/fold-in-preview** — 预览标题旁的折叠箭头:收起本节正文与子节,再点恢复;箭头在折叠时保持可见  <sub>preview-outline · fold</sub>
- **preview-outline/navigation-only** — 浮层只做展示与定位:没有折叠箭头,点条目只跳转、不改正文;折叠仍只在预览标题旁  <sub>preview-outline · navigate</sub>
- **preview-outline/fold-nested** — 嵌套折叠:先折子节再折父节,展开父节后子节仍保持折叠,展开子节才恢复  <sub>preview-outline · fold · nested</sub>
- **preview-outline/split-jump-syncs-editor** — 分栏模式点目录:预览滚到目标节,编辑器跟随滚动到同一处  <sub>preview-outline · split · jump</sub>
- **preview-outline/traps** — 代码围栏与引用里的 # 不算标题:目录只有真正的三节,重复标题也不混  <sub>preview-outline · trap</sub>
- **preview-outline/keyboard** — 键盘聚焦刻度即展开目录;ArrowDown 进入第一个条目,Escape 收起  <sub>preview-outline · keyboard</sub>
- **preview-outline/note-switch-resets-folds** — 换到另一篇笔记再回来:预览折叠重置,正文重新完整显示  <sub>preview-outline · fold · note</sub>
- **preview-outline/reapply-after-edit** — 分栏里继续编辑正文后:预览仍保持折叠,折叠箭头也没有重复叠加  <sub>preview-outline · fold · edit</sub>
- **preview-outline/ticks-edge-scroll** — 刻度太多时栏高封顶,贴上下缘自动滚;换节时高亮滑到下一根,快出窗口才一起滚;不改正文也不滚预览  <sub>preview-outline · scroll</sub>
- **preview-outline/fold-after-note-switch** — 换过笔记之后,新笔记正文第一行的标题也能折叠:首块的 .md-h 按位置复用,折叠按钮的点击回调不能还留在上一篇笔记的闭包里  <sub>preview-outline · fold</sub>

## 导出（export）· 3 条

- **export/note-menu-markdown** — 笔记头部导出:菜单三项 Markdown/HTML/PDF,Escape 与外点关闭;导出的 .md 保留未知 frontmatter 键与 updated,未保存的正文也一起导出  <sub>export · note · markdown</sub>
- **export/note-html-pdf** — 笔记导出 HTML 与 PDF:HTML 自带样式与渲染结果(标题/段落),PDF 是真实 PDF 文件并记录日志  <sub>export · note · html · pdf</sub>
- **export/file-formats** — 文件按类型给格式:text 三项且原文保留 BOM/CRLF;HTML 文件直接预览、没有导出入口;图片也没有入口  <sub>export · file · text · html</sub>

## 主区底栏（footer）· 3 条

- **footer/preview-and-edit** — 底栏:实时 / 源码 / 分栏都是排版工具条,不出现通用底栏;空态和文件页才用 38px 底栏  <sub>footer · layout</sub>
- **footer/empty-state** — 未选笔记的空态:首次引导在上方内容区居中,底部是同款 38px 底栏并贴主区下边,链接契约一致  <sub>footer · layout</sub>
- **footer/file-pages** — 文件页也算主区:文本文件底栏贴编辑区下边;白板同样有应用底栏,Excalidraw 自带工具条仍在画布内(两条并存)  <sub>footer · layout · files · canvas</sub>

## 快速便签（capture）· 27 条

- **capture/rail-entry** — 左栏底栏常驻「便签」按钮:点它打开卡片墙,目录为空时按钮仍在  <sub>capture</sub>
- **capture/rail-icon** — 左栏便签入口图标分两态:未选中折角线框、accent2;选中换实心翻角、accent,14px 槽,两态墨迹外框一样大,读屏跳过。2026-12 起便签不再是目录行,入口移到底栏  <sub>capture</sub>
- **capture/rail-shortcuts** — 便签和日记不再出现在列表里:日历和便签都在底栏,搜索时底栏入口仍在,便签入口打开卡片墙  <sub>capture · daily · rail</sub>
- **capture/save-from-menu** — 从「新增」打开便签小窗,两行内容自动保存到「便签/」并出现在左栏(不再要点保存)  <sub>capture</sub>
- **capture/empty-keeps-draft** — 空内容不自动落盘,也不再因为空而报错  <sub>capture</sub>
- **capture/reuses-window** — 空窗收起再开仍是同一个窗口;写过字会落盘,不再当未保存草稿留着  <sub>capture</sub>
- **capture/save-failure-keeps-text** — 便签目录只读时保存失败,窗内保留内容并显示错误  <sub>capture</sub>
- **capture/stays-on-desktop** — 自动保存后继续留在桌面:再改仍是同一篇,再开一张是空的,点掉空的之后已保存的那张还在  <sub>capture</sub>
- **capture/pin-from-rail** — 卡片墙上可以把这篇再钉到桌面,同一篇不另开,改完仍是同一文件  <sub>capture</sub>
- **capture/appearance** — 外观有共用默认,单张可以自己覆盖;改共用默认时,单独设过的那张不动  <sub>capture</sub>
- **capture/opacity-drag** — 透明度滑块按 0.01 拖动:窗口逐帧跟手、拖动中不写设置,松手和方向键各只提交一次  <sub>capture · qn-style</sub>
- **capture/live-markdown** — 光标离开的行渲染成标题和任务,落盘仍是 Markdown 源码  <sub>capture</sub>
- **capture/live-syntax** — 上标下标、代码块、双链、分隔线和折叠块离开光标后渲染,落盘仍是源码  <sub>capture</sub>
- **capture/wall** — 便签是只读卡片墙:没有逐篇的行,点底栏便签入口后张数与文件一致,卡片上没有置顶、钉到桌面用小窗那枚图钉且未钉住时是线框、删除也是同一套线框、卡片图钉与删除同大并上移,矮列先接下一张,这一页没有编辑器  <sub>capture</sub>
- **capture/wall-drag** — 按住卡片拖到另一张左侧会换序,拖动中有插入线,这一下不打开小窗;Escape 松开时顺序不变  <sub>capture</sub>
- **capture/wall-lazy** — 卡片墙往下滚才把还没进入视口的卡片画出来,出现时带淡入  <sub>capture</sub>
- **capture/wall-desktop** — 正在桌面上的便签排到卡片墙最前且图钉按下并变成实心(不另加文字标识),再点图钉取消钉住后回到线框、顺序回到钉之前、小窗收起,文件仍在  <sub>capture</sub>
- **capture/chrome-hover** — 展开时正文贴到窗口顶部,悬停顶部或右上角时只出现药丸(六点拖动手柄 + 外观 / 收起 / 图钉)、不改变高度,第一行点得进去;药丸上半点得中、在药丸上拖动不拖窗,从正文直接移到药丸也会打开且不闪;按住六点或感应条可拖动窗口,图钉上不行  <sub>capture · qn-style</sub>
- **capture/collapse** — 收起成 300×26 的小条:标题 12px 单行截断、六点与图钉收起(宽度 0 / 不可命中)、展开按钮留在最右一格,整条是抓手(拖动时 grabbing)、只有展开按钮是 pointer,系统窗口缩放关掉;点标题展开回原尺寸和正文、编辑器淡入、图钉恢复,销毁后再钉是展开的  <sub>capture · qn-style</sub>
- **capture/morph** — 收起 / 展开是一段连续过渡:切换瞬间编辑器、标题和按钮上都有正在跑的过渡,展开 / 收起按钮始终停在最右一格不横跳,落定后两侧终态正确、正文不丢  <sub>capture · qn-style</sub>
- **capture/collapse-dim** — 收起条静置按设置透明度 ×0.4 变淡,悬停恢复设置值,展开不受悬停影响  <sub>capture · qn-style</sub>
- **capture/unpin** — 图钉代替关闭且是实心:点它收起窗口但不删文件,再从卡片钉回仍是展开的原文  <sub>capture · qn-style</sub>
- **capture/save-silent** — 自动保存不再出现「保存中」或「已保存」,只有失败才占底栏  <sub>capture · qn-style</sub>
- **capture/code-click** — 代码块预览上点内边距、高亮词和语言标签都回到源码,点复制只复制  <sub>capture · qn-style</sub>
- **capture/tab-list** — 便签里 Tab 缩进列表并换上一级标记,Shift-Tab 退回;刚把 Tab 交给浏览器之后仍然缩进  <sub>capture · qn-style</sub>
- **capture/tab-paragraph** — 便签普通段落 Tab 在光标处加两格,Shift-Tab 删掉;有选区时整行缩进,焦点不跳到按钮  <sub>capture · qn-style</sub>
- **capture/resize** — 边和角显示双向箭头,拖右边和右下角改内容尺寸,小于最小尺寸时停住;收起后没有热区、系统缩放也关掉,固定成 300×26  <sub>capture · qn-style</sub>

## 反向链接（backlinks）· 3 条

- **backlinks/shows-and-opens** — 预览文末列出链接到当前笔记的来源(标题+含链接的摘要),围栏代码里的不算;点一行打开来源笔记,来源自己文末不出现这块  <sub>backlinks</sub>
- **backlinks/hidden-when-none** — 没有来源(自链、指向不存在的笔记、围栏内链接)时文末不出现「链接到这篇」,正文照常渲染  <sub>backlinks</sub>
- **backlinks/updates-after-edit** — 来源笔记编辑并自动保存后,反向链接即时出现并带新摘要;删掉链接并保存后消失  <sub>backlinks</sub>

## 实时档（live）· 107 条

- **live/renders-like-preview** — 实时档:源码区隐藏,标题是排好的标题而不是以 # 开头的源码行  <sub>live · smoke</sub>
- **live/typed-markdown** — 实时档:直接键入 Markdown 语法(行内记号 / 标题 / 列表)就按语法显示  <sub>live</sub>
- **live/typed-inline-code-backticks-first** — 实时档:先打两个反引号、再回中间填字,也显示成行内代码并写回 `…`  <sub>live</sub>
- **live/typed-markdown-more** — 实时档:键入高亮 / 下标 / 上标 / 删除线 / 链接 / 提示块也按语法显示,且写回原记号  <sub>live</sub>
- **live/typed-callout** — 实时档:键入 > [!note]（不带尾随空格）当场变成提示卡片,回车后在卡片里写正文  <sub>live</sub>
- **live/typed-callout-spaced** — 实时档:引用里键入带空格的 [ !note] 也当场变成提示卡片  <sub>live</sub>
- **live/typed-callout-fullwidth** — 实时档:输入法全角括号 ［！tip］ 也收成提示卡片,源码规范成 ASCII  <sub>live</sub>
- **live/typed-callout-real-keys** — 实时档:真实按键逐字键入 > [!note] 也当场变成提示卡片  <sub>live</sub>
- **live/typed-callout-multichar** — 实时档:一次提交整段 [!note]（输入法 / 粘贴形态）也当场变成提示卡片  <sub>live</sub>
- **live/callout-menu** — 实时档:引用里打 [ 弹出提示块菜单，方向键 + 回车采用  <sub>live</sub>
- **live/callout-menu-click** — 实时档:提示块菜单可以用鼠标点选，焦点留在正文  <sub>live</sub>
- **live/callout-click-edit** — 实时档:点在提示块卡片的空白处不会把占位写坏,能接着写标题和换行  <sub>live</sub>
- **live/callout-caret-edit** — 实时档:空提示块标题行不塞提示文字,点标签/空白立刻出现光标,可直接写标题  <sub>live</sub>
- **live/edit-paragraph** — 实时档:点进段落输入后写回源码,撤销恢复,切回编辑档能看到源码  <sub>live</sub>
- **live/enter-at-soft-break** — 实时档:在源码软换行处回车拆段,写回正常空行而不是 HTML 换行符 &#xA;  <sub>live</sub>
- **live/blank-line-persists** — 实时档:段尾回车新起空行写回源码,切到预览 / 回到实时档空行都还在  <sub>live</sub>
- **live/callout-list-tab** — 实时档:提示块里空列表项后的段落按 Tab,仍留在提示块里  <sub>live</sub>
- **live/sup-enter** — 实时档:行尾上标后输入内容再回车,源码写回完整 ^…^,不露占位符  <sub>live</sub>
- **live/source-escapes** — 实时档:Setext / 裸网址 / 引用定义 / 脚注写回后,预览里不露反斜杠  <sub>live</sub>
- **live/caret-at-click** — 实时档:点在一段文字中间,光标落在点中的那个字,而不是这一段的末尾  <sub>live</sub>
- **live/task-checkbox** — 实时档:任务项勾选仍写回源码  <sub>live</sub>
- **live/quote-edit** — 实时档:引用里的一段能直接改,加粗只作用在选中的字上  <sub>live</sub>
- **live/quote-multi-format** — 实时档:引用里能加标题 / 三种列表 / 代码块 / 表格 / 分隔线 / 对齐 / 图片 / 折叠块 / 提示块,都留在引用里  <sub>live · quote · format · block</sub>
- **live/quote-enter-multi-paragraph** — 实时档:引用里回车另起一段仍留在引用里,空段落再回车才退出引用  <sub>live · quote · enter</sub>
- **live/callout-enter-list** — 实时档:提示块里连按回车仍在卡片内,新行加任务列表也留在提示块里  <sub>live · callout · enter · toolbar · task</sub>
- **live/callout-header-command** — 实时档:列表 / 标题 / 引用改写落在提示块标题行上时不破坏卡片  <sub>live · callout · toolbar · list</sub>
- **live/callout-title-inline-marks** — 实时档:提示块标题里键入 ==高亮== 当场渲染,写回原文记号,预览也一致  <sub>live · callout · highlight · preview · regression</sub>
- **live/callout-title-highlight-tool** — 实时档:选中提示块标题里的字点浮条高亮,当场高亮且写回 ==…==  <sub>live · callout · highlight · selection · regression</sub>
- **live/callout-title-leaked-repair** — 实时档:已写坏的提示块标题(占位残片 + 私有区方块)打开即自愈,写回变成正常高亮  <sub>live · callout · highlight · repair · regression</sub>
- **live/quote-nested-style** — 实时档:引用样式与阅读档一致,嵌套引用只留淡竖条、不再叠一层底色  <sub>live · quote · parity</sub>
- **live/fence-edit** — 实时档:代码块正文能改,围栏和语言标记不动  <sub>live</sub>
- **live/toolbar** — 实时档:斜体只包住选区，标题和列表作用在当前这一块  <sub>live</sub>
- **live/toolbar-every-button** — 实时档底栏逐颗点一遍:加粗 / 斜体 / 行内代码 / 高亮 / 链接 / 上下标 / 缩进 / 代码块 / 分隔线 / 三种对齐 / 五种提示块 / 嵌入与图表入口都作用到正文  <sub>live · toolbar · format · block · callout</sub>
- **live/image-insert** — 实时档:图片按钮开浮层,贴链接 / 粘贴图片都写入 assets/  <sub>live · media · image</sub>
- **live/table-edit** — 实时档:表格双击格子能改,写回仍是 GFM 表格  <sub>live</sub>
- **live/table-cell-newline** — 实时档:格子输入框里回车换行、退格能删,换行提交后写回 `<br>`  <sub>live · table · cell · keyboard · regression</sub>
- **live/table-cell-newline-blocks** — 实时档:表格在引用 / 嵌套引用 / 提示块 / 折叠块 / 对齐块 / 列表 / 嵌套格子里,回车换行、退格、⌘↵ 提交与 `<br>` 写回都正常  <sub>live · table · cell · keyboard · quote · callout · details · align · list · regression</sub>
- **live/table-single-click-edit** — 实时档:单击格子直接进编辑,回车换行,⌘↵ 提交;整表改成点框边留白选中;拖选文字不编辑  <sub>live · table · cell · click · keyboard · select · regression</sub>
- **live/table-cell-caret-at-click** — 实时档:单击格子时光标落在点到的字旁边,点空白处才到末尾;预览双击同样按落点放光标  <sub>live · table · cell · click · caret · preview · regression</sub>
- **live/table-frame-follows-edit** — 实时档:格子里回车换行变高时,模块外框与删除角标实时跟着表格长高  <sub>live · table · cell · keyboard · module · resize · regression</sub>
- **live/table-cell-edit-keeps-width** — 实时档:单击进编辑不改变格子宽度和行高,输入只在格内换行;回车变高但宽度不变  <sub>live · table · cell · click · resize · regression</sub>
- **live/table-click-edit-guards** — 实时档:格子里点代码 / 图表 / 嵌套表仍选内层模块,不打开外层格子;预览档单击不编辑、双击仍可编辑  <sub>live · table · cell · click · nested · preview · regression</sub>
- **live/table-column-align** — 实时档:选中一列后按列改对齐,只动这一列的分隔行  <sub>live · table</sub>
- **live/table-row-plus** — 实时档:表格横线上不再出现 +,加行只用表格下方的「加一行」按钮  <sub>live · table</sub>
- **live/table-add-strip-look** — 实时档:加行 / 加列条的外框与表格外框同宽同色、严丝合缝,外侧两角收圆、内侧直线相接  <sub>live · table</sub>
- **live/table-blocks-survive-edit** — 实时档:改别处之后整篇写回，表格格子里的围栏 / 图表仍原样保留并继续渲染  <sub>live</sub>
- **live/widget-text-select** — 实时档:预览画出来的表格文字能框选复制，但框选后打字不会改源码  <sub>live</sub>
- **live/parity** — 实时档:与预览档逐块对位,块的数量、种类与几何(位置 / 宽高)误差都在 1px 内  <sub>live · parity</sub>
- **live/outline-jump** — 实时档:目录按源码行定位,点哪一节滚到哪一节,滚动时当前项跟着变  <sub>live · outline</sub>
- **live/details-toggle** — 实时档:折叠块是可编辑节点,标题能改,点三角展开 / 收起,正文仍在源码里  <sub>live · details</sub>
- **live/details-edit** — 实时档:折叠块从空块插入,标题 / 正文 / 换行 / 组件都能逐项编辑  <sub>live · details</sub>
- **live/details-multi-enter** — 实时档:折叠块正文里连按回车只加空段,不会多出新的折叠块  <sub>live · details · enter</sub>
- **live/details-toolbar-list** — 实时档:折叠块正文里用底栏加列表能写回 details 里面,不是加不进去  <sub>live · details · toolbar · list</sub>
- **live/toolbar-list-styles** — 实时档底栏列表:无序 / 有序 / 任务三种样式都能加到当前行,画出来也是对应样子  <sub>live · toolbar · list · task</sub>
- **live/details-toolbar-empty** — 实时档:折叠块正文里新起一段就点列表,无序 / 有序 / 任务都能加到空段落上,不碰 details 标签  <sub>live · details · toolbar · list · task</sub>
- **live/details-toolbar-blocks** — 实时档:折叠块正文里插代码块 / 分隔线 / 表格 / 嵌套折叠块都落在里面,光标也留在里面  <sub>live · details · toolbar · block</sub>
- **live/details-toolbar-format** — 实时档:折叠块正文里逐颗验证底栏——标题 / 引用 / 高亮 / 上下标 / 链接 / 行内代码 / 缩进 / 图片 / 对齐  <sub>live · details · toolbar</sub>
- **live/details-toolbar-embed** — 实时档:折叠块正文里插入网页嵌入,并能就地点铅笔改地址  <sub>live · details · toolbar · embed</sub>
- **live/align-block** — 实时档:对齐包裹块按预览的画法居中,标签行不露出来,几何与预览一致  <sub>live · align</sub>
- **live/align-edit** — 实时档:对齐块右上角的铅笔能改里面的正文,开闭标签与方向保持不变  <sub>live · align</sub>
- **live/image-lightbox** — 实时档:双击图片打开全屏查看,标题用图片别名,Esc 关闭  <sub>live · media · image</sub>
- **live/image-resize** — 实时档:图片的缩放角柄和预览一样,拖它改宽后写回 alt  <sub>live · media · image · resize</sub>
- **live/inline-image-resize** — 实时档:夹在文字中间的图片也有媒体盒子和缩放角柄,拖完写回 alt  <sub>live · media · image · resize</sub>
- **live/styled-table** — 实时档:带多行样式注释的表格按预览画出来,注释本身不露字,拖宽与双击改格子都只写回这一段,不吞掉整篇  <sub>live · table</sub>
- **live/table-style-comment-gap** — 实时档:注释和表头隔了空行,表格样式照样生效;样式注释与普通 HTML 注释都不露字(预览同口径)  <sub>live · table</sub>
- **live/fenced-diagram** — 实时档:图表围栏按预览画出来,拖角柄改宽写回围栏的 width=,不吞掉整篇  <sub>live · diagram</sub>
- **live/diagram-edit** — 实时档:图表右上角的铅笔能改 Mermaid 源码,写回同一段围栏  <sub>live · diagram</sub>
- **live/embed-resize** — 实时档:网页嵌入按预览画出来,拖角柄改宽高写回围栏里的 width: / height: 行  <sub>live · media · embed</sub>
- **live/embed-edit** — 实时档:嵌入地址栏上的铅笔能改地址与高度,写回同一段围栏,前后内容不动  <sub>live · media · embed</sub>
- **live/embed-bar-actions-look** — 实时档:地址栏「在浏览器打开」「编辑嵌入」是两个小方块按钮 —— 有命中区、平时有底色,悬停提亮  <sub>live · media · embed</sub>
- **live/math-edit** — 实时档:块级公式(```math 与 $$ 块)右上角的铅笔能改 TeX,写回同一段  <sub>live · math</sub>
- **live/blank** — 实时档:标题可以折叠  <sub>live</sub>
- **live/switch-note** — 实时档:在实时档下切到另一篇再切回来,编辑器不报错、正文跟着换,还能接着改  <sub>live</sub>
- **live/table-hover-handles** — 实时档:行 / 列拖动手柄只在指针进入表格外侧留白时显形,指针在格子里时不出现  <sub>live · table · drag · regression</sub>
- **live/table-drag-reorder** — 实时档:拖动表格的行 / 列改顺序，写回源码（与 Milkdown 的表格拖动一致）  <sub>live · table · drag</sub>
- **live/block-handle** — 实时档:正文前出现源码档同款的块手柄；点它开块菜单，拖它移动整块  <sub>live · chrome</sub>
- **live/selection-bubble** — 实时档:选中文字出现源码档同款浮条，加粗只作用在选中的字上  <sub>live · chrome</sub>
- **live/link-edit** — 实时档:浮条上的链接按 Milkdown 的方式编辑 —— 输入框回车确认、悬停看地址 / 移除、Esc 取消  <sub>live · chrome · link</sub>
- **live/link-open** — 实时档:外部链接能交给系统浏览器打开 —— 悬停浮层按钮与 ⌘ / Ctrl 点击两条路  <sub>live · chrome · link</sub>
- **live/source-mark-switch** — 实时档:上下标 / 高亮互相切换时替换记号，正文里不露出 ^ / ~；同一种再点一次取消  <sub>live · chrome</sub>
- **live/script-short-drag** — 实时档:单字上下标内部几像素的拖选在松手后仍保留，可以直接输入替换  <sub>live · selection · mark · sup · sub · regression</sub>
- **live/bubble-active-slot-edges** — 实时档:从上标 / 下标 / 高亮字形边缘拖选，浮条对应按钮亮起，换记号按整段占位替换  <sub>live · chrome · selection · mark · sup · sub · regression</sub>
- **live/slot-boundary-caret** — 实时档:点上标右缘的光标不是零高隐藏记号，能直接接着输入且不写进私有区占位  <sub>live · selection · mark · sup · caret · regression</sub>
- **live/inline-atom-neighbors** — 实时档:上标紧挨行内公式时，替换公式后面的字不会吞掉公式或上标  <sub>live · selection · mark · sup · math · inline · regression</sub>
- **live/readonly-selection-ownership** — 实时档:正文有旧选区时再框选表格里的只读文字，格式 / 剪切快捷键不会改动正文  <sub>live · selection · table · readonly · regression</sub>
- **live/module-select-delete** — 实时档:单击选中图片 / 表格 / 图表,Delete 删掉整块并写回源码  <sub>live · module · media · table · diagram</sub>
- **live/module-hover-delete** — 实时档:引用块 / 折叠块 / 普通代码块悬停出外框与右上角角标,点角标整块删除  <sub>live · module · quote · details · code</sub>
- **live/module-hover-frame** — 实时档:浮层外框与原生缩放框像素级重合,不再出现双描边  <sub>live · module · table · frame · regression</sub>
- **live/module-hover-frame-only** — 实时档:模块外框与删除角标只在指针落到组件盒时出现,图片 / PDF 包裹层的空白处不算  <sub>live · module · media · pdf · hover · regression</sub>
- **live/module-hover-while-selected** — 实时档:选中第一张表格后悬停另一张表格,同时只高亮指针所在的那块,外框与角标和缩放柄同进同出  <sub>live · module · table · hover · select · regression</sub>
- **live/chrome-stacking** — 实时档:选中浮条 / 块手柄压过正文里所有定位控件(模块外框、缩放角柄、表格手柄、代码语言菜单),右缘大纲又整层压过正文  <sub>live · chrome · outline · stack · regression</sub>
- **live/module-table-row-frame** — 实时档:选中表格行 / 列时,模块外框与删除角标和原生表格框一起收起  <sub>live · module · table · frame · regression</sub>
- **live/module-nested-cell** — 实时档:表格格子里的嵌套表格 / 图表 / 代码 / 图片都能选中并只删自己  <sub>live · module · table · nested</sub>
- **live/module-handle-needs-frame** — 实时档:选中表格行后,格子里模块的缩放角柄和外框 / 删除角标一起收起,取消选中后一起恢复;预览档保留原生描边 + 角柄  <sub>live · module · table · frame · resize · regression</sub>
- **live/table-cell-edit-handle-pairing** — 实时档:格子编辑时表格外框 / 删除角标 / 缩放角柄始终一起在;指针移出一起收、移回一起回;⌘↵ 提交后不移动鼠标也不掉;预览档描边 + 角柄保持成对  <sub>live · module · table · cell · frame · resize · regression</sub>
- **live/module-align-inner** — 实时档:对齐块里的表格 / 图表可选中删除,`<div align>` 包裹保留  <sub>live · module · align · nested</sub>
- **live/module-image-click** — 实时档:行内图片单击只选中、不打开全屏;双击才查看  <sub>live · module · image</sub>
- **live/module-adjacent-backspace** — 实时档:图片后面一段的开头按退格,删掉整张图片,段落文字保留  <sub>live · module · media</sub>
- **live/corpus-edge** — 实时档:语料「edge」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-inline** — 实时档:语料「inline」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-headings** — 实时档:语料「headings」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-lists** — 实时档:语料「lists」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-blocks** — 实时档:语料「blocks」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-code** — 实时档:语料「code」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-tables** — 实时档:语料「tables」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-media** — 实时档:语料「media」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>
- **live/corpus-matrix** — 实时档:语料「matrix」与预览档逐块对位（文字 / 结构 / 几何误差都在 1px 内）  <sub>live · parity · corpus</sub>

## 自动更新（update）· 1 条

- **update/auto-check** — 自动检查:启动后与每 10 分钟检查一次,发现新版本弹右下角横幅(版本号、下载、稍后);稍后只静音该版本,设置里的开关关掉后不再检查,点下载走已有下载机制  <sub>update · banner · settings</sub>
