# 随心手记能力扩展调研

> 调研时间：2026-11-23 ｜ 对象：Launcher v0.3.5 的笔记模块（`src/renderer/src/modules/notes/`）
> 方法：先读本仓库实现，再对候选开源项目/库的一手来源（仓库 LICENSE、npm registry、官方文档）核实。
> 文中「现状」均指本仓库当前代码；「候选」的许可证与版本以查询当日的一手来源为准。

## 0. 结论先行

当前笔记模块已经不是一个「记事本」，而是一个**以 Markdown 文件为真相的本地工作台**：编辑器、预览、白板、draw.io、Mermaid、附件预览、五种同步协议、AI 读写笔记都已具备。继续扩展时，最值得投入的不是再加几个编辑器小按钮，而是三块**结构性能力**：

1. **便签 / 快速捕捉**：把 Launcher 作为 macOS 常驻应用的入口优势用起来（全局快捷键、置顶小窗、菜单栏），这是别的 Markdown 编辑器很难复制的差异点。
2. **视图层（甘特 / 看板 / 日历 / 表格）**：不要为每种视图造一套数据模型，而是先有「笔记属性 + 任务行」的统一查询层，再挂不同布局。Obsidian Bases 的 `.base` YAML 是目前最值得对标的文件格式。
3. **内容互操作**：数学公式、反向链接、模板/日记、版本历史。这些成本低、对日常写作收益直接，而且能保持「文件拿到 Obsidian/GitHub 仍然能看」。

| 能力 | 用户价值 | 实现成本 | 主要风险 | 建议优先级 |
| --- | --- | --- | --- | --- |
| 便签 / 全局快捷捕捉 | 高（差异化） | 中 | 多窗口写入冲突、E2E 成本 | **P0** |
| 数学公式（KaTeX） | 高 | 低 | 与「不注入 HTML」的安全纪律冲突，需用 DOM 渲染 | **P0** |
| 反向链接 / 未链接提及 | 高 | 低 | 需要扩展扫描索引 | **P0** |
| 模板 + 日记 | 中高 | 低 | 无 | **P0** |
| 视图引擎 + 看板 | 高 | 高 | 属性索引、YAML 解析、文件格式取舍 | **P1** |
| 交互式甘特图 | 中高 | 中高 | Mermaid 语法回写、拖拽细节 | **P1** |
| 日历视图 | 中高 | 中 | 日期来源不统一 | **P1** |
| 版本历史 | 中高 | 中低 | 存储增长、同步排除 | **P1** |
| 知识图谱 | 中 | 中 | 大图性能、信息密度低 | **P2** |
| 网页剪藏 | 中高 | 中 | 联网行为与登录态 | **P2** |
| OCR / 语音转写 | 中 | 中高 | 模型体积、隐私 | **P2** |
| 图表围栏（ECharts 等） | 中 | 中 | 体积、声明式数据模型 | **P2** |
| 实时协作 / CRDT | 低（当前产品形态） | 很高 | 与「文件即真相」冲突 | **暂不做** |
| 插件系统 | 中 | 很高 | 安全、API 稳定性、维护 | **暂不做** |

---

## 1. 现状：已经有什么，扩展点在哪里

### 1.1 能力清单

| 域 | 已具备 | 缺口 |
| --- | --- | --- |
| 编辑 | CodeMirror 6 源码模式、自动保存、撤销、查找替换、块手柄/块菜单/折叠、自由拖拽、键盘移动、列选择、wikilink 补全、列表/引用/围栏/表格输入自动化 | 无数学公式；源码模式不是 WYSIWYG（这是定位选择，不建议改） |
| 预览 | 自定义 React 渲染器（不使用 `dangerouslySetInnerHTML`）、H1–H10、表格与表格样式、任务勾选、Callout、Mermaid 8 类图、网页嵌入、图片/音视频/PDF、wikilink 嵌入、标题大纲、可缩放区块 | 无公式、无交互式甘特、无图表围栏、无看板/日历视图 |
| 组织 | 真实目录、置顶、正文搜索、frontmatter 标签、服务关联、移动到、批量导入、废纸篓 | 无反向链接、无图谱、无模板、无日记、无版本历史 |
| 文件 | 文本/代码/HTML/CSV/图片/PSD/TIFF/HEIC/PDF/音视频/Office/压缩包/3D/白板/draw.io 的应用内查看与编辑 | 无 PDF 标注、无结构化视图文件 |
| 白板 | Excalidraw、嵌入笔记/文件/PDF/子白板、素材库、小地图、嵌套预览、导出 | 便签形态只存在于画布元素，不是桌面便签 |
| 图表 | Mermaid（流程图/脑图/时序/类图/状态/ER/饼图/**甘特图**）、draw.io | 甘特图只读、无拖拽；图表不可从数据生成 |
| AI | 6 个笔记工具（列/读/看图/写/关联/删除）、引用笔记/选中片段、上下文预算 | 无跨笔记语义检索、无自动整理 |
| 同步 | GitHub / GitLab / WebDAV / SMB / S3，忽略规则、冲突检测 | 无版本历史/回滚；无实时协作 |
| 平台 | Tray、菜单栏模式、单实例、自动更新、全局广播 `notesChanged` | 无全局快捷键、无置顶便签窗、无提醒 |

### 1.2 两条扩展轨道

这个仓库已经形成了清晰的扩展模式，新能力应先选轨道：

- **轨道 A：笔记内联块**。以围栏语法出现，由 `src/renderer/src/lib/markdown.tsx` 分发，例如 ```` ```mermaid ````、```` ```embed ````、```` ```table ````。优点：内容跟着笔记走、可导出；缺点：受 Markdown 兼容性与预览宽度限制。
- **轨道 B：独立文件类型 + 专用视图**。以文件后缀区分，由 `src/shared/notes.ts` 的 `noteFileKind()` 分类，`src/renderer/src/modules/notes/FileView.tsx` 分发到 `file-views/`，例如 `.excal`（白板）、`.drawio`（图表）。优点：结构化状态、独立编辑器；缺点：多一种文件、外部工具不一定能打开。

> 判断规则：**能在标准 Markdown 里表达、且需要与 Obsidian/GitHub 互操作的，走轨道 A；需要画布/拖拽/大量结构化状态的，走轨道 B。**
> 两种轨道都不应该产生第二份真相：文件永远是唯一数据源，视图只做投影与回写。

### 1.3 四条硬约束

1. **文件即真相（file over app）**：笔记是磁盘上的 `.md` + frontmatter，用户可能同时用 Obsidian、iCloud、git 修改。新增格式必须能被外部工具「至少不破坏地打开」；frontmatter 的未知键要原样保留（`src/main/domains/frontmatter.ts` 的外科式改写是结构性保证）。
2. **不注入 HTML**：预览渲染器明确规定绝不使用 `dangerouslySetInnerHTML`（见 `markdown.tsx` 顶部注释与 `code-highlight.ts` 的取舍）。引入任何渲染库都要回答「它的输出怎么变成 React/DOM 节点」。
3. **本地优先、无遥测**：网络请求只应发生在用户明确嵌入远程内容时（远程图片、网页嵌入是仅有的两处）。新增能力如果默认联网（例如远程字体、CDN 脚本、云 OCR），需要产品级决策。
4. **交互改动必须带 E2E**：仓库根 `CLAUDE.md` 规定 `e2e/notes/` 是交互行为的唯一验收来源。任何新视图/新按钮都要在 `e2e/notes/cases/` 增加完整路径用例并在 `manifest.mjs` 注册；这是估算工作量时必须算进去的成本。

### 1.4 关键代码入口

| 要改的东西 | 入口 |
| --- | --- |
| 新文件类型 | `src/shared/notes.ts`（`NoteFileKind`、`EXT_KIND`、`noteFileKind`）、`src/renderer/src/lib/note-file.ts`（图标）、`FileView.tsx`（分发）、`file-views/` |
| 新围栏块 | `src/renderer/src/lib/markdown.tsx`（`lang === ...` 分支）、`NoteBlockMenus.tsx`（插入菜单）、`note-media-size.ts`（尺寸回写可复用） |
| 笔记列表/搜索/索引 | `src/main/services/notes-service.ts`（`scan()`、`search()`、CAS 写入）、`src/shared/notes.ts`（`NoteMeta`） |
| 属性/frontmatter | `src/main/domains/frontmatter.ts`（只解析少数自有键；任意属性需要新增只读解析） |
| 多窗口/系统集成 | `src/main/index.ts`（`broadcast()`、`mainWindow`、Tray）、`src/preload/index.ts`（`additionalArguments`） |
| 验收 | `e2e/notes/cases/*.mjs`、`e2e/notes/manifest.mjs`、`e2e/notes/README.md` 的覆盖矩阵 |

---

## 2. 甘特图：现状、数据模型与选型

### 2.1 现状

- 已经有 **Mermaid 甘特图**：`DiagramDialog.tsx` 的 `DIAGRAM_KINDS` 包含 `gantt`，模板与快捷片段都在；预览里由 `MermaidBlock` 渲染成 SVG。语法是标准的 Mermaid gantt（`section`、`task :id, start, duration`、`after`、`milestone` 等），官方语法见 [Mermaid Gantt 文档](https://github.com/mermaid-js/mermaid/blob/develop/packages/mermaid/src/docs/syntax/gantt.md)。
- 局限：它是一张**静态图**。不能拖任务条、不能改日期、不能展开/收起、不能按资源筛选；所有修改都要回到源码里改文本。对「看一眼项目排期」够用，对「排期」本身不够。

### 2.2 三种数据模型，先选真相在哪

| 方案 | 数据长什么样 | 互操作性 | 实现成本 | 适合 |
| --- | --- | --- | --- | --- |
| **A. 复用 Mermaid gantt 源码** | 仍是 ```` ```mermaid gantt ```` 围栏；交互视图解析并回写其中的任务行 | 最高：Obsidian/GitHub 仍渲染成静态甘特 | 中高：要写窄解析器 + 回写 | 单篇笔记里的项目排期 |
| **B. Markdown 表格 + 甘特视图** | 一张标准表格：任务/开始/结束/进度/依赖 | 高：任何 Markdown 工具都能读 | 中：复用现有表格解析器，视图是投影 | 简单任务表、GitHub 可读 |
| **C. 结构化文件 / `.base`** | `.gantt` JSON/YAML 或 `.base` 的 `type: gantt` | 低到中：外部工具只能看到源码 | 中：类似 `.excal` 的文件类型 | 跨多篇笔记的项目管理 |

**建议**：先做 **A**，再做 **C 的跨笔记版本**。

- A 的关键优势是「加能力但不换格式」：用户可以继续在 Obsidian 里看到同一张图，Launcher 只是多了一个可拖拽的编辑层。回写时只改它能识别的任务行，其他行（注释、未知语法）原样保留；遇到不支持的语法就降级为只读。
- 如果一开始就做 C，会立刻遇到「同一份排期在 Obsidian 里打不开」的问题，和这个产品「笔记是普通文件」的定位冲突。
- B 适合作为 A 的补充（表格编辑比在 Mermaid 文本里改日期直观），但不建议作为唯一格式：表格表达不了 `after` 依赖、里程碑、周末排除。

### 2.3 组件选型

截至 2026-11-23 查询 npm registry：

| 库 | 版本 | 许可证 | 最近发布 | 评价 |
| --- | --- | --- | --- | --- |
| [frappe-gantt](https://www.npmjs.com/package/frappe-gantt) | 1.2.2 | MIT | 2026-02-25 | 轻量、原生 JS、支持拖拽/进度/依赖/视图切换；DOM/CSS 是它自己的，主题要覆盖 |
| [@svar-ui/react-gantt](https://www.npmjs.com/package/@svar-ui/react-gantt) | 2.8.3 | MIT | 2026-11-17 | React 原生、维护活跃、功能全；包体和样式体系更重 |
| [dhtmlx-gantt](https://www.npmjs.com/package/dhtmlx-gantt) | 10.0.4 | **MIT（Community Edition）** | 2026-11-19 | 项目/里程碑/依赖/进度/拖拽都齐；自动排程、关键路径、资源管理在商业 PRO 版；自带 UI 较重，导出功能走其在线服务，离线场景要避开 |
| [gantt-task-react](https://www.npmjs.com/package/gantt-task-react) | 0.3.9 | MIT | 2022-07-10 | React 老牌但久未更新，不建议新项目采用 |

**建议**：原型阶段用 **frappe-gantt** 验证「解析 Mermaid → 拖拽 → 回写」这条链路，它的体量和可定制性最适合现有 UI。若希望尽量少写交互、且能接受一个成熟组件自带的 DOM/CSS，**DHTMLX Gantt Community（MIT）** 是功能最完整的选项（注意 PRO 功能与在线导出服务不要误用）。如果连样式体系也不想迁就，退化为**自绘 SVG 条形图**（只做拖拽 + 依赖连线，不做它全部功能）；自绘成本大致是 frappe 集成的 2–3 倍，但可控性和主题一致性最好。`@svar-ui/react-gantt` 适合 React 技术栈且愿意接受其样式体系的场景。

### 2.4 集成设计（方案 A）

1. 新增 ```` ```mermaid gantt ```` 的**交互视图**开关（默认仍渲染 Mermaid SVG，避免改变现有行为）。用户点「编辑排期」后，`MermaidBlock` 换成 `GanttView`。
2. `GanttView` 接收围栏的 `from/to` 与 `ctx.body`，用 `parseMermaidGantt()` 解析出 `sections[]`、`tasks[]`（id、标题、开始、时长、进度、依赖、milestone）。
3. 拖拽/缩放后，用 `serializeMermaidGantt()` 只重写被修改的任务行，其余行逐字节保留；写回走现有的 `NoteEditor` 正文替换路径（与 `setFenceWidthInBody` 同一个模式），一次撤销可回退。
4. 不支持的语法（例如自定义 `axisFormat`、复杂 `excludes`）标记为只读，并给出提示，不静默丢行。
5. 单测覆盖解析/序列化往返；E2E 覆盖「打开 → 拖动任务 → 保存 → 重开 → 位置不变 → 撤销恢复」。

**成本估算**：解析/序列化 2–3 人日，视图与拖拽 3–5 人日，E2E 2–3 人日。若改用 `.base`/独立文件，另算文件类型、渲染分发与同步测试。

---

## 3. 便签 / 快速捕捉

### 3.1 现状与可行性

- 已有 **Tray** 与「关闭窗口只隐藏」的菜单栏模式（`src/main/settings/appliers/tray.ts`、`src/main/index.ts`），单实例锁也已存在（`app.requestSingleInstanceLock()`）。
- 已有 **跨窗口广播**：`broadcast(IPC_EVENTS.notesChanged, { ids })` 会发给所有 `BrowserWindow`（`src/main/index.ts:154`），笔记写盘有 sha1 CAS 冲突检测（`notes-service.ts`）。这意味着第二个窗口不需要新建一套同步机制。
- 目前只有一个主窗口（外加 PDF 导出用的临时窗口）；**没有** `globalShortcut`、没有置顶小窗、没有便签的概念。

### 3.2 三种「便签」形态

| 形态 | 交互 | 数据落点 | 适合 |
| --- | --- | --- | --- |
| **快速捕捉窗** | 全局快捷键 → 300×400 无边框置顶小窗，写一段就收起 | 每次一个独立 `.md`，落到 `便签/` 或 `inbox/` | 临时想法、剪贴板内容、待整理 |
| **桌面便签** | 任意笔记「钉在桌面」→ 置顶小窗，实时显示/编辑同一篇笔记 | 原笔记文件，主窗口与小窗共享 | 常用清单、值班备忘、写作素材 |
| **画布便签** | 在白板里放一张便签卡 | 白板元素或嵌入的笔记 | 头脑风暴、空间化整理 |

**建议顺序**：先做**快速捕捉窗**（成本最低、差异最大），再做**桌面便签**（复用同一套窗口管理），画布便签不着急（Excalidraw 已有矩形+文字，可作为后续皮肤）。

### 3.3 Electron 能力边界

- 置顶与跨 Space：`BrowserWindow.setAlwaysOnTop(true, 'floating')`、`setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`；无边框/透明/`skipTaskbar` 都可配。[BrowserWindow 文档](https://www.electronjs.org/docs/latest/api/browser-window)
- 全局快捷键：`globalShortcut.register('Alt+Command+N', ...)`；注册失败要提示被占用，退出时 `unregisterAll()`。[globalShortcut 文档](https://www.electronjs.org/docs/latest/api/global-shortcut)
- 菜单栏入口：`Tray` 的 context menu 加「新建便签」；`app.dock.hide()` 的菜单栏模式已有现成开关。[Tray 文档](https://www.electronjs.org/docs/latest/api/tray)
- 提醒：`new Notification({ title, body })`，点击回到对应便签。[Notification 文档](https://www.electronjs.org/docs/latest/api/notification)
- 开机自启已有 `app.setLoginItemSettings` 相关设置（设置里的登录项 applier）。

### 3.4 多窗口写入冲突

这是便签功能真正的技术风险，不是窗口本身：

- 主窗口与小窗同时编辑同一篇笔记时，现有 CAS 会让**后写的一方拿到 `conflict`**，不会静默覆盖；渲染层已有冲突横幅（「用磁盘版本 / 保留我的版本」）。
- 对「快速捕捉」：**每次捕捉新建独立文件**，根本没有并发写同一文件的问题；列表通过 `notesChanged` 广播刷新。
- 对「桌面便签」：建议允许编辑，但复用同一冲突 UI；或者在便签窗里默认只读，点「在主窗口编辑」再切换。更稳妥的做法是**主进程持有文档写锁**（同一路径同一时刻只有一个渲染进程可写），但这会增加 IPC 状态机，第一版不必做。
- `notes-service` 的 `onExternalChange` 已经会 `scan()` 并通过 `broadcast` 通知所有窗口；小窗只要订阅 `notesChanged` 并重载即可。

### 3.5 窗口与路由

- 第二窗口加载同一个 renderer，通过 `additionalArguments` 或 URL query 传 `window=sticky&note=<id>`；`App.tsx` 按参数渲染 `StickyApp`（不加载完整三栏外壳）。
- 每个便签窗的位置/尺寸/是否置顶持久化到设置或 `localStorage`；关闭时销毁窗口，不退出应用。
- 菜单栏模式（`app.dock.hide()`）下，Tray 菜单应同时提供「新建便签」和「打开主窗口」，否则用户只剩 Tray 一个入口。
- E2E：现有 runner 只 attach 主页面，需要扩展 `lib/cdp.mjs` 以列出/attach 第二个 target；全局快捷键本身难以在 E2E 里真实触发，可通过「Tray 菜单/IPC 命令」走同一条创建路径，快捷键只做单元/手动验证。

### 3.6 可借鉴的开源项目

| 项目 | 许可证 | 技术栈 | 与本需求的接近度 | 可借鉴 / 不可借鉴 |
| --- | --- | --- | --- | --- |
| [PinSlip](https://github.com/homerious/pinslip) | MIT | Electron + React + Go 本地服务 | **最高**：桌面便签、每篇笔记就是文件夹里的普通 Markdown、Obsidian 可读、git 同步、内置 MCP、网页剪藏（Readability） | 可借鉴：置顶/贴边/折叠成标题条、便签组吸附、Markdown 即文件、剪藏落点；注意它多一个 Go 服务，本项目不需要照搬 |
| [Tada](https://github.com/gztchan/tada) | GPL-3.0 | Electron + React 19 + SQLite | 高：每篇笔记一个常驻置顶小窗 | 可借鉴：多窗口与窗口状态管理；**代码不可复制**（GPL） |
| [Memos](https://github.com/usememos/memos) | MIT | Go + React Web | 中高：极简快速捕捉 + 时间线 | 可借鉴：一句话即一条、时间线回看、标签；不适合它的服务端形态 |
| [AFFiNE](https://github.com/toeverything/AFFiNE) | 客户端 MIT | BlockSuite + React | 中：画布上的便签元素 | 可借鉴：便签作为画布块的视觉与交互；不借鉴其块/CRDT 模型 |
| macOS 便签（Stickies） | 专有 | — | 行为基准 | 置顶、可折叠标题条、多张便签、颜色区分；不涉及代码 |

**落地建议**：

1. **快速捕捉**（P0）：全局快捷键打开一个无边框置顶小窗，Markdown 编辑 + `⌘Enter` 保存并收起；每次落到 `便签/YYYY-MM-DD-HHmm.md`，通过 `notesChanged` 广播出现在主列表。参考 Memos 的心智与 PinSlip 的「不用想存哪」。
2. **桌面便签**（P1）：把任意笔记「钉到桌面」，小窗显示正文（可编辑），复用主窗口的保存/冲突逻辑；窗口位置、置顶、折叠状态持久化。参考 PinSlip 的贴边/折叠，不照搬它的 Go 服务。
3. **画布便签**（P2）：在白板里提供「便签」卡片类型，本质是嵌入一篇笔记并套用便签视觉；Excalidraw 已支持嵌入笔记，成本主要是样式与新建流程。

---

## 4. 视图层：看板 / 日历 / 表格 / 图谱

### 4.1 为什么先做「视图层」而不是逐个做功能

看板、日历、甘特、表格本质上是**同一批数据的四种投影**：

- 看板 = 按某个属性分组的卡片；
- 日历 = 按日期属性放置的条目；
- 甘特 = 带开始/结束/依赖的条形；
- 表格 = 属性列 + 排序/筛选。

如果每个功能各自解析 Markdown、各自存状态，会出现四套真相、四种筛选语法、四次 E2E。正确顺序是：**属性索引 → 查询/筛选 → 布局渲染器**。

### 4.2 对标：Obsidian Bases

Obsidian 的 Bases 是目前最接近「文件即真相 + 数据库视图」的公开设计：

- 一个 `.base` 文件是**合法 YAML**，包含 `filters`、`formulas`、`properties`、`views`；视图有 `table` / `list` / `cards` / `kanban` / `map` 布局。[Bases 语法](https://github.com/obsidianmd/obsidian-help/blob/master/en/Bases/Bases%20syntax.md)、[Views](https://github.com/obsidianmd/obsidian-help/blob/master/en/Bases/Views.md)
- 也可以把同样的 YAML 放进 ```` ```base ```` 代码块，直接嵌在笔记里。[Create a base](https://github.com/obsidianmd/obsidian-help/blob/master/en/Bases/Create%20a%20base.md)
- Kanban 视图要求选一个属性分组，拖动卡片会改写该笔记的属性值；分组依据是 `file.folder` 时，拖动会移动文件。[Kanban view](https://github.com/obsidianmd/obsidian-help/blob/master/en/Bases/Layouts/Kanban%20view.md)
- **没有** calendar / gantt 布局（截至本文调研），所以这两项是 Launcher 可以扩展的差异点。

这套设计的启发不是「照抄公式语言」，而是：

1. **视图定义也是文件**，可同步、可版本化、可被外部工具看到；
2. **卡片就是笔记**，拖动卡片 = 改 frontmatter 属性，不产生新数据库；
3. **多视图共享同一份筛选**。

### 4.3 推荐架构（分三期）

**第一期：只读属性索引 + 表格视图**

- 在 `notes-service` 的 `scan()` 里，对每篇笔记额外解析一份**只读属性包**（frontmatter 的标量/数组，限制深度与总大小），缓存按 `(mtimeMs, size)` 失效。
- 新增 IPC（例如 `notes.query`）按筛选/排序返回「笔记 + 选中属性」，不要把全部属性塞进现有 `NoteMeta` 列表，避免 2000 篇 × 16KB frontmatter 把列表撑爆。
- 渲染一个只读表格（TanStack Table 或自绘），支持按标签/目录/属性筛选。先不做公式。

**第二期：看板 + 日历布局**

- 看板：按属性分组（`status`、`priority`…），拖动卡片写回该属性；这是 Bases Kanban 的语义，文件仍是普通 `.md`。
- 日历：按日期属性放置笔记；点击空白日期可创建日记。月份网格可以自绘，周/日视图和拖拽再考虑 FullCalendar/Schedule-X。
- 两者共用第一期的查询层。

**第三期：`.base` 兼容 + 甘特布局**

- 支持读取 `.base` YAML 的一个子集（`filters` + `views`，不做 `formulas`），把 Launcher 的视图定义暴露成可移植文件。
- 甘特作为 `type: gantt` 的扩展（Launcher 特有），或者继续走第 2 节的 Mermaid 方案。
- `.base` 是 YAML 而不是 Markdown，写入时**不要**复用 `frontmatter.ts` 的外科式改写；用只读 `yaml` 解析 + 独立序列化，避免把用户的 `.base` 改乱。

**为什么不建议直接上 Obsidian Kanban 的单文件看板格式**：它把「列」写成 `##` 标题、卡片写成列表项，整个看板在一篇 `.md` 里；适合单文件板，但不利于跨笔记查询，也无法复用日历/甘特。该插件本身是 [GPL-3.0](https://github.com/mgmeyers/obsidian-kanban/blob/main/LICENSE.md)，且 README 顶部写明正在寻找新维护者；可以实现**格式兼容**（格式本身不是代码），但不要复制它的源码。

### 4.4 组件选型（截至 2026-11-23 的 npm 元数据）

| 能力 | 候选 | 许可证 / 版本 / 最近发布 | 适配度 | 备注 |
| --- | --- | --- | --- | --- |
| 表格 | [@tanstack/react-table](https://www.npmjs.com/package/@tanstack/react-table) 9.3.1 | MIT · 2026-10-12 | 高 | 无头表格，样式完全自控，适合现有设计体系 |
| 表格（重） | [ag-grid-community](https://www.npmjs.com/package/ag-grid-community) 36.3.0 | MIT · 2026-11-04 | 中 | 功能全但体量大、样式重；社区版够用 |
| 看板拖拽 | [@hello-pangea/dnd](https://www.npmjs.com/package/@hello-pangea/dnd) 18.0.1 | Apache-2.0 · 2025-02-09 | 高 | react-beautiful-dnd 的维护分支，看板语义成熟 |
| 看板拖拽 | [@dnd-kit/core](https://www.npmjs.com/package/@dnd-kit/core) 6.3.1 | MIT · 2024-12-05 | 中高 | 更底层、可组合；近期发布放缓 |
| 看板拖拽 | [@atlaskit/pragmatic-drag-and-drop](https://www.npmjs.com/package/@atlaskit/pragmatic-drag-and-drop) 4.0.0 | Apache-2.0 · 2026-09-24 | 中高 | Atlassian 出品、活跃；API 偏底层 |
| 日历 | [@fullcalendar/core](https://www.npmjs.com/package/@fullcalendar/core) 7.1.5 | MIT · 2026-11-12 | 中高 | 核心 MIT，但部分高级视图/资源时间线是商业插件，需确认用到的模块 |
| 日历 | [@schedule-x/calendar](https://www.npmjs.com/package/@schedule-x/calendar) 4.9.1 | MIT · 2026-09-29 | 中高 | 现代、轻量，React 包在；生态比 FullCalendar 小 |
| 日历 | [react-big-calendar](https://www.npmjs.com/package/react-big-calendar) 1.20.0 | MIT · 2026-06-01 | 中 | 老牌稳定，样式较传统 |
| 时间线 | [vis-timeline](https://www.npmjs.com/package/vis-timeline) 8.5.6 | MIT 或 Apache-2.0 · 2026-10-26 | 中 | 时间线/甘特混合场景；体量偏大 |
| 图谱 | [cytoscape](https://www.npmjs.com/package/cytoscape) 3.35.0 | MIT · 2026-11-10 | 高 | 已有 `cytoscape.esm` 随 Mermaid 进入产物（约 961KB），可直接复用布局生态 |
| 图谱 | [d3-force](https://www.npmjs.com/package/d3-force) 3.x | ISC | 中 | 自绘 Canvas 力导向图，控制力强、实现成本高 |

> 体积提示：当前 `out/renderer` 约 75MB（含字体、Excalidraw、Mermaid、PDF.js）。新增图表/图谱/日历库应**动态 import 按需加载**，不要进首屏 bundle。

**关于「电子表格」**：如果目标只是把 frontmatter/表格投影成只读或轻编辑视图，TanStack Table 足够，不要引入完整电子表格引擎。[@univerjs/core](https://www.npmjs.com/package/@univerjs/core) 1.6.1（Apache-2.0，2026-11-23）活跃但体量大；[luckysheet](https://www.npmjs.com/package/luckysheet) 最后发布停留在 2021-01-19，不建议新项目采用。真的要做 Excel 式编辑，应作为独立产品目标评估，而不是笔记页的顺手扩展。

### 4.5 思维导图

- 现状：Mermaid 的 `mindmap` 已能画静态脑图（`DiagramDialog` 里有模板）；不能展开/收起、不能拖动节点。
- 两条路线：
  - **Markdown → 脑图（只读）**：[markmap-lib](https://www.npmjs.com/package/markmap-lib) 0.18.13（MIT，2026-11-06）把标题层级直接渲染成可折叠脑图。文件仍是普通 Markdown，零迁移成本；适合「换个视角看一篇笔记」。
  - **独立脑图编辑器**：[mind-elixir](https://www.npmjs.com/package/mind-elixir) 6.0.3（MIT，2026-11-17）或 [simple-mind-map](https://www.npmjs.com/package/simple-mind-map) 0.14.0（MIT，2026-07-07）。前者轻、框架无关；后者功能更全、中文资料多。需要自己的文件格式（或回写成标题层级）。
- **建议**：先做 markmap 的「脑图视图」——成本最低、不引入新文件格式；交互式脑图等有明确需求再做。不要为了脑图引入第二套内容模型。

---

## 5. 内容增强：低成本、高收益的一组

### 5.1 数学公式（KaTeX）

- **语法兼容**：GitHub 支持 `$...$`、`` $`...`$ ``、`$$...$$` 和 ```` ```math ```` 围栏。[GitHub 数学表达式文档](https://github.com/github/docs/blob/main/content/get-started/writing-on-github/working-with-advanced-formatting/writing-mathematical-expressions.md)
- **选型**：[KaTeX](https://www.npmjs.com/package/katex) 0.19.1，MIT，2026-10-23；比 MathJax 小、同步渲染快。MathJax 4.1.3（Apache-2.0）宏支持更全，但体积和初始化成本更高。
- **安全纪律的解法**：不要用 `katex.renderToString()` + `dangerouslySetInnerHTML`。用 `katex.render(tex, element, { throwOnError: false, trust: false, strict: 'ignore' })` 渲染进一个 `ref` 管理的 DOM 节点——既保留「不注入 HTML」的规则，又能用 KaTeX。输入是用户自己的公式，KaTeX 默认不信任 `\html*` 命令。
- **解析规则**：行内 `$` 要求开符号后不是空白、闭符号前不是空白，且不跨空行；`\$` 转义；`$$` 块级；```math 围栏。货币文本（`$5`）保持普通文本。
- **成本**：解析 1 人日、渲染 1 人日、字体与主题 0.5 人日、单测/E2E 1–2 人日。KaTeX 字体约 1MB，可只打包用到的字形或用 `woff2` 子集。

### 5.2 反向链接与「未链接提及」

- 反向链接：扫全库时把 `[[wikilink]]` 解析成 `links: string[]`（限制数量，避免病态文件），存进索引；打开笔记时反查「哪些笔记链接到我」。现有 `wikilinks.ts` 已有解析与消歧逻辑，复用即可。
- 未链接提及：按标题/别名在正文里搜索（可按需、限量），结果单独分组，不要和真正的链接混在一起。
- 顺带支持 frontmatter 的 `aliases`：wikilink 解析时把别名也算作可命中目标。现在未知键会原样保留但不参与解析；接上这一条能显著改善从 Obsidian 迁过来的体验，成本很低。
- **不需要新依赖**；成本主要在索引结构与 UI，2–3 人日。
- 图谱是它的自然延伸：节点=笔记，边=wikilink；先做「当前笔记的局部图（1–2 跳）」，不要一上来做全库毛线球。

### 5.3 模板与日记

- 模板：设置里指定模板笔记（或模板目录），新建时复制 frontmatter + 正文，替换 `{{date}}`、`{{time}}`、`{{title}}` 等少量变量。**不要引入 Handlebars/Eta**：变量少、语法越简单越不会和 Markdown 冲突。
- 日记：命令「打开今天的日记」→ 按 `日记/YYYY-MM-DD.md`（可配置目录/文件名格式）查找或创建；与日历视图共用日期规则。
- 成本：模板 1–2 人日，日记 1–2 人日；E2E 覆盖「新建 → 变量替换 → 已存在则打开」。
- 这是日历视图的前置能力：先有「日期 → 笔记」的约定，日历才有意义。

### 5.4 版本历史

- 方案：保存时把上一版写到笔记目录下的 `.history/<note-id>/<timestamp>.md`，按时间/数量保留；`.history` 以点开头，现有默认同步忽略规则 `.*` 会自动排除，不会污染同步。
- 去重：按 sha1 判断，内容没变不写；节流（例如同一篇 5 分钟内只留一份）。
- UI：笔记标题栏「历史」→ 侧栏列出时间点 → 选中显示 diff（[diff](https://www.npmjs.com/package/diff) 9.0.0，BSD-3-Clause，2026-04-13）→ 「恢复此版本」走正常保存与冲突检测。
- 成本：3–5 人日。比引入 git 简单得多，也不要求用户有仓库。

### 5.5 搜索索引

- 现状：`notes-service.search()` 每次 `scan()` 后线性遍历索引里的正文，`limit` 默认 50；对 2000 篇以内够用，但每次击键都全量 `toLowerCase()` 不划算。
- 候选：[MiniSearch](https://www.npmjs.com/package/minisearch) 7.2.0（MIT）、[FlexSearch](https://www.npmjs.com/package/flexsearch) 0.8.212（Apache-2.0）、[Orama](https://www.npmjs.com/package/@orama/orama) 3.1.18（Apache-2.0）。
- **中文注意**：三者默认分词都偏西文；中文需要 n-gram/单字索引或自定义 tokenizer，否则「端口」搜不到「本地端口服务」。在引入索引前先用现有语料做一次中文召回对比；如果差距不明显，继续用扫描式搜索更省事。
- 索引持久化：可以放到 userData 的缓存目录（不要放进笔记目录，避免同步）；启动时按 mtime 增量更新。

### 5.6 网页剪藏

- 链路：用户输入 URL → 主进程抓取 HTML（`session` 可控 cookie/登录态）→ `@mozilla/readability` 0.6.0（Apache-2.0，2025-03-03）抽正文 → `turndown` 7.2.5（MIT，2026-11-04）转 Markdown；`defuddle` 0.19.13（MIT，2026-11-20）是更现代的替代（Obsidian Web Clipper 同源），可优先评估。
- 产品问题大于技术问题：这是默认联网行为，需要明确提示；登录态/反爬/付费墙要给出失败态，不要静默存半篇。
- 成本：3–5 人日 + E2E（用本地 HTTP 夹具，不访问真实站点）。

### 5.7 OCR / 语音转写 / 抽认卡（P2）

- OCR：[tesseract.js](https://www.npmjs.com/package/tesseract.js) 7.0.0（Apache-2.0，2025-12-15），wasm + 语言包约十几 MB；适合「截图 → 文字」和扫描 PDF。macOS 原生 Vision 更快，但需要原生模块/Swift 桥，维护成本另算。
- 语音转写：`whisper.cpp`（MIT）本地模型，或调用现有 AI 服务。模型分发（几十 MB 到几 GB）要用户显式下载，符合离线优先。
- 抽认卡：[ts-fsrs](https://www.npmjs.com/package/ts-fsrs) 6.0.1（MIT，2026-11-22）实现 FSRS 调度；用 `#flashcard` 或 frontmatter 标记卡片，复习界面可复用看板/日历的视图层。这是小众但忠诚度高的能力。

### 5.8 图表围栏（按需）

- 如果要在笔记里写「数据 → 图」，候选：[ECharts](https://www.npmjs.com/package/echarts) 6.1.0（Apache-2.0，2026-05-19，功能最全）、[Chart.js](https://www.npmjs.com/package/chart.js) 4.6.1（MIT，2026-10-22，轻）、[Vega-Lite](https://www.npmjs.com/package/vega-lite) 6.5.0（BSD-3-Clause，2026-10-08，声明式）、[uPlot](https://www.npmjs.com/package/uplot) 1.6.32（MIT，2025-03-14，时间序列最快）。
- 建议用 ```` ```chart ```` 围栏 + JSON/YAML 配置，渲染成 SVG/Canvas；**不要**允许执行任意 JS 配置函数，保持声明式与安全边界。
- 成本：1–2 周（含图表类型、主题、导出、E2E）。不是首批必做。

### 5.9 协作 / CRDT：暂缓

- Yjs 13.6.33（MIT）、Automerge 3.5.0（MIT）、Loro 1.19.0（MIT）都成熟，但它们假设「文档状态由 CRDT 拥有」。本产品的事实是磁盘上的 Markdown 文件，外部编辑器随时会改；引入 CRDT 会需要额外的合并/落盘策略，和现有 CAS 冲突模型并存会很复杂。
- 在多设备场景，现有五种同步 + 冲突提示已经覆盖「偶尔同时改」的需求。实时协作是另一个产品，不是笔记页面的自然扩展。

### 5.10 与 Launcher 领域能力结合（真正的差异化）

这一节是通用笔记应用**抄不走**的部分。Launcher 的主线是 macOS 本地服务管理（launchd / crontab / 端口），笔记已经能「关联服务」。顺着这条线扩展，比再做一个 Notion 更有价值：

| 能力 | 形态 | 价值 | 成本 |
| --- | --- | --- | --- |
| **实时服务卡片** | ```` ```service ```` 围栏，嵌入一个 LaunchAgent / cron / 端口，显示运行状态、PID、端口、最近退出码；只读，操作按钮走现有授权流程 | 笔记从「事后记录」变成「运维面板」；排查记录与现场在一起 | 中（主进程已有服务发现与 IPC） |
| **日志片段卡片** | 选中日志区间 → 插入带来源与时间范围的代码块，可「刷新为最新」 | 排障记录可复现，而不是复制一段会过时的日志 | 中低 |
| **Runbook 模板** | 从某个服务一键新建笔记，预填「服务链接 + 常用命令 + 回滚步骤」模板 | 把零散经验变成可复用流程 | 低 |
| **今日 / 仪表盘** | 一个落地页：今天的日记、到期任务、运行中的服务/端口、最近笔记 | 给「打开应用先看什么」一个答案；也把日历/任务/服务串起来 | 中 |
| **统一命令面板（⌘K）** | 跨笔记、文件、服务、动作的搜索与跳转 | Launcher 的「启动器」定位；比在每个模块里各放一个搜索框更顺 | 中 |

**边界**：

- 笔记里的「操作按钮」必须是**声明式 + 二次确认**，绝不能让 Markdown 直接执行任意 shell；否则一篇从网上剪藏来的笔记就能变成攻击载荷。
- 实时卡片的数据由主进程推送（现有 `agentsChanged` / `agentsRuntime` / `servicesUpdated` 等事件），预览层只做展示；不要让渲染层直接 `exec`。
- 这些卡片默认只读；「重启服务 / 运行任务」仍然走现有的授权卡与提权流程。
- **AI 的放大器**：现有 AI 已经能写笔记。视图层完成后，AI 可以直接生成/更新 Mermaid 甘特、`.base` 视图和看板属性，形成「自然语言 → 结构化视图」的闭环——不需要新的模型能力，只需要稳定的文件格式与工具。

---

## 6. 开源笔记应用对标

> 对标的目的不是「找代码抄」，而是看清哪些能力在成熟产品里已经被验证、它们各自付出了什么数据模型代价。**完整应用不适合直接嵌进本项目**：它们要么是 AGPL 全栈，要么自带数据库/服务端/块模型，接入成本远高于自己实现一个小视图。

| 项目 | 许可证 | 数据模型 | 值得借鉴 | 不适合直接拿来 |
| --- | --- | --- | --- | --- |
| [AFFiNE](https://github.com/toeverything/AFFiNE) | 客户端 MIT，后端另许（见 LICENSE） | BlockSuite 块 + edgeless 画布 | 文档与白板合并、**画布便签**、多视图数据库、卡片/看板交互 | 块级 CRDT 数据模型；整套前端栈 |
| [AppFlowy](https://github.com/AppFlowy-IO/AppFlowy) | AGPL-3.0 | 数据库/文档 + 服务端 | 数据库属性、看板/日历视图的 UX、跨端一致 | AGPL 代码；Flutter/Rust 栈 |
| [Logseq](https://github.com/logseq/logseq) | AGPL-3.0 | 大纲块 + Markdown/Org 文件 | 反向链接、日记、任务、PDF 标注、图谱的日常化用法 | 大纲块模型；插件运行时；DB 版（beta） |
| [Joplin](https://github.com/laurent22/joplin) | AGPL-3.0（子树另有许可） | Markdown + 笔记本/标签 | **Web Clipper**、全文搜索、插件/主题生态、同步与 E2EE | AGPL 代码；自有同步服务 |
| [SiYuan](https://github.com/siyuan-note/siyuan) | AGPL-3.0 | 块引用 + Markdown | 功能清单几乎就是一份需求表：公式、图表、流程图、**甘特图**、网页剪藏、数据库、AI、Tesseract OCR、模板 | AGPL 代码；块级数据库 |
| [TriliumNext](https://github.com/TriliumNext/Trilium) | AGPL-3.0 | 树 + 多种笔记类型（文本/代码/脑图/表格/画布） | **笔记类型**的划分方式；Web Clipper；Markdown 导入导出 | 数据库后端；AGPL 代码 |
| [Memos](https://github.com/usememos/memos) | MIT | 单条 memo + 标签 + 时间线 | **快速捕捉**的极简形态：一句话就是一条，时间线回看；MCP/API 集成 | 服务端形态；不适合作为本地文件模型 |
| [Anytype](https://github.com/anyproto/anytype-ts) | **Any Source Available 1.0（非 OSI 开源）** | 对象 + 类型 + 关系 | 对象/属性/关系的 UX、图谱、local-first 体验 | 许可证限制商用；代码不可直接复用 |
| Obsidian（闭源，免费） | 专有软件 | 本地 Markdown + 插件 | **Bases 的 `.base` 格式**、Canvas 的 JSON 格式、插件生态的能力边界 | 不是开源项目；只做格式/行为对标 |

### 6.1 在「文件即真相」下，哪些能力可保留

| 能力 | 可行性 | 说明 |
| --- | --- | --- |
| 反向链接 / 未链接提及 | 高 | 只需扩展索引；不需要改文件格式 |
| 局部图谱 | 高 | 由 wikilink 派生，视图不落盘 |
| 数据库/表格/看板/日历 | 高 | 属性放 frontmatter；视图定义放 `.base` 或围栏；卡片就是笔记 |
| 模板 / 日记 | 高 | 文件命名约定 + 变量替换 |
| 数学公式 | 高 | 标准 `$...$` / `$$...$$`，与 GitHub/Obsidian 兼容 |
| Web 剪藏 | 高 | 抓取 → Readability/Defuddle → Markdown，落到普通 `.md` |
| 版本历史 | 高 | 隐藏目录快照；默认同步忽略 `.*` |
| PDF 标注 | 中 | 标注数据需要 sidecar（如 `.pdf.annotations.json`）或可逆的 PDF 写入，成本高 |
| OCR / 语音转写 | 中 | 模型体积与分发是主要成本；结果写成普通文本 |
| 块级引用 | 中低 | 需要给块加稳定 ID（如 Obsidian 的 `^block-id`），并维护移动/重命名后的引用；不是不能做，是收益/成本比不如反向链接 |
| 实时协作 / CRDT | 低 | 与「外部编辑器随时改文件」的模型冲突，见 5.9 |
| 插件系统 | 低（当前阶段） | 需要稳定 API、权限沙箱、版本兼容；先把核心能力做扎实 |

### 6.2 对标后的判断

- **SiYuan / Logseq / Joplin 的能力清单证明**：公式、剪藏、OCR、甘特、图谱都不是「新奇功能」，而是成熟笔记产品的常见面。Launcher 不需要一次全做，应该按「文件兼容性」和「日常使用频率」筛。
- **AFFiNE / AppFlowy 证明了**：数据库视图（表格/看板/日历）的真正价值在**同一批数据多视图切换**，而不是某个单一视图。因此先做查询层、再做布局，是对的方向。
- **Memos 证明了**：快速捕捉不需要复杂 UI，一个输入框 + 时间线就能形成习惯；Launcher 的差异是可以用**全局快捷键 + 桌面置顶**把它做得更顺。
- **Anytype 提醒**：source-available 不等于开源，不能因为「能看到代码」就复制；对标时只看行为与交互。

---

## 7. 路线图与验收

### 7.1 建议排期

**P0（先把「每天都会用」的补齐，约 2–3 周）**

1. 数学公式（KaTeX）：1 周内可交付，立即提升技术笔记可读性。
2. 反向链接 + 未链接提及：复用 wikilink 索引，2–3 人日。
3. 模板 + 日记：把「新建」从空白提升到可复用，3–4 人日。
4. 快速捕捉便签：全局快捷键 + 置顶小窗 + `便签/` 落点，5–8 人日（含多窗口与 E2E）。

**P1（视图层，约 4–8 周）**

5. 属性索引 + 只读表格视图（可筛选/排序），1–2 周。
6. 看板视图（按属性分组、拖动写回），1–2 周。
7. 日历视图 + 日记联动，1–2 周。
8. 交互式甘特（优先复用 Mermaid 源码），2–3 周。
9. 版本历史，1 周。
10. （可选）今日 / 仪表盘页 + 统一命令面板（⌘K），复用视图层与服务数据。

**P2（按兴趣/用户反馈）**

11. 局部知识图谱、脑图视图、图表围栏、网页剪藏、OCR/转写、抽认卡、桌面便签窗、PDF 标注。
12. 服务 / 日志实时卡片、Runbook 模板（与 Launcher 主业务结合，优先级可提前）。

### 7.2 每个功能的验收清单

按仓库根 `CLAUDE.md`，新增交互必须同时交付：

- `npm run typecheck` 通过；
- 覆盖改动的单测（解析器、store、纯函数）；
- `e2e/notes/cases/` 新增完整路径用例（操作 → 中间态 → 最终结果 → 撤销/重开）；
- 在 `e2e/notes/manifest.mjs` 注册新分组，更新 `e2e/notes/README.md` 的目录与覆盖矩阵；
- 若涉及新文件类型/新窗口，补「隔离 profile、不碰真实笔记目录、不驱动用户浏览器」的约束。

### 7.3 风险清单

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 许可证传染 | GPL/AGPL 的库或代码不能直接进 MIT 项目 | 只选 MIT/Apache/BSD/ISC；GPL 项目只做格式兼容或行为参考 |
| 数据模型分叉 | 每个视图一套 JSON/状态，最后文件不再可移植 | 视图定义与数据都落在 Markdown/frontmatter/`.base`；视图只做投影 |
| frontmatter 被改乱 | 引入完整 YAML 序列化会重排键、改引号 | 写入继续用 `frontmatter.ts` 的外科式改写；`.base` 只读解析、独立写入 |
| 体积膨胀 | ECharts/图谱/Office 等大库进首屏 | 动态 import、按需加载；不要进主 chunk |
| 安全 | 公式/图表/剪藏都可能成为注入入口 | 不用 `dangerouslySetInnerHTML`；KaTeX `trust:false`；图表只接受声明式配置；剪藏内容走现有纯文本/Markdown 渲染 |
| 同步冲突 | 新文件类型、新隐藏目录参与同步 | `.history` 用点开头（默认忽略）；新文件类型纳入 mtime/size 扫描与 CAS；不要同步缓存/索引 |
| E2E 成本被低估 | 新窗口/全局快捷键难自动化 | 把创建路径抽成 IPC/命令，E2E 走命令；快捷键只做单元/手动验证 |

---

## 8. 来源

- 本仓库：`src/shared/notes.ts`、`src/main/services/notes-service.ts`、`src/main/domains/frontmatter.ts`、`src/renderer/src/lib/markdown.tsx`、`src/renderer/src/modules/notes/`、`e2e/notes/README.md`、`docs/help.md`。
- Mermaid Gantt 语法：<https://github.com/mermaid-js/mermaid/blob/develop/packages/mermaid/src/docs/syntax/gantt.md>
- GitHub 数学表达式：<https://github.com/github/docs/blob/main/content/get-started/writing-on-github/working-with-advanced-formatting/writing-mathematical-expressions.md>
- Obsidian Bases：<https://github.com/obsidianmd/obsidian-help/blob/master/en/Bases/Bases%20syntax.md>、<https://github.com/obsidianmd/obsidian-help/blob/master/en/Bases/Views.md>、<https://github.com/obsidianmd/obsidian-help/blob/master/en/Bases/Layouts/Kanban%20view.md>
- Obsidian Kanban 插件（GPL-3.0）：<https://github.com/mgmeyers/obsidian-kanban>
- Electron：<https://www.electronjs.org/docs/latest/api/browser-window>、<https://www.electronjs.org/docs/latest/api/global-shortcut>、<https://www.electronjs.org/docs/latest/api/tray>、<https://www.electronjs.org/docs/latest/api/notification>
- npm registry（版本、许可证、发布时间均按 2026-11-23 查询）：各库链接已在正文表格中给出。
