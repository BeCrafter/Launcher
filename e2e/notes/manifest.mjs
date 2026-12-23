import basics from './cases/basics.mjs'
import markdown from './cases/markdown.mjs'
import toolbar from './cases/toolbar.mjs'
import blockUi from './cases/block-ui.mjs'
import input from './cases/input.mjs'
import drag from './cases/drag.mjs'
import picker from './cases/picker.mjs'
import keyboard from './cases/keyboard.mjs'
import meta from './cases/meta.mjs'
import fileImport from './cases/import.mjs'
import files from './cases/files.mjs'
import find from './cases/find.mjs'
import railMove from './cases/rail-move.mjs'
import railSort from './cases/rail-sort.mjs'
import pin from './cases/pin.mjs'
import canvas from './cases/canvas.mjs'
import resize from './cases/resize.mjs'
import previewOutline from './cases/preview-outline.mjs'
import exportCases from './cases/export.mjs'
import footer from './cases/footer.mjs'
import update from './cases/update.mjs'
import capture from './cases/capture.mjs'
import daily from './cases/daily.mjs'
import live from './cases/live.mjs'
import backlinks from './cases/backlinks.mjs'
import calendar from './cases/calendar.mjs'
import views from './cases/views.mjs'
import properties from './cases/properties.mjs'
import gantt from './cases/gantt.mjs'
import today from './cases/today.mjs'
import command from './cases/command.mjs'
import graph from './cases/graph.mjs'
import service from './cases/service.mjs'

/**
 * 编辑器端到端用例的唯一清单。
 *
 * 规则（见仓库根 CLAUDE.md）:改编辑器的任何交互,必须在对应分组里补充 / 更新用例;
 * 这个清单就是验收来源。新增分组时在这里注册,并在 README 的覆盖表里补一行。
 */
export const CASES = [
  ...basics,
  ...markdown,
  ...toolbar,
  ...blockUi,
  ...input,
  ...drag,
  ...picker,
  ...keyboard,
  ...meta,
  ...fileImport,
  ...files,
  ...find,
  ...railMove,
  ...railSort,
  ...pin,
  ...canvas,
  ...resize,
  ...previewOutline,
  ...exportCases,
  ...footer,
  ...capture,
  ...daily,
  ...live,
  ...backlinks,
  ...calendar,
  ...views,
  ...properties,
  ...gantt,
  ...today,
  ...command,
  ...graph,
  ...service,
  // 放最后:更新用例会把状态机推到 error/available 再恢复,失败时也不该影响笔记用例
  ...update
]

export const AREA_TITLES = {
  basics: '打开 / 编辑 / 保存 / 撤销 / 视图模式',
  markdown: 'Markdown 渲染与链接、标签、媒体、任务项',
  toolbar: '选区浮条与底部工具栏',
  'block-ui': '块手柄、块菜单、折叠、表格设置',
  input: '输入自动化:补全、围栏、列表与引用续行、缩进、列选择',
  drag: '自由拖拽、自动滚动、右侧大纲',
  picker: '「移动到…」选择器',
  keyboard: 'Alt / Shift+Alt 键盘移动',
  meta: '笔记列表、标签、关联',
  import: '拖入本地文件 / 文件夹批量导入、文件行',
  files: '文件查看与编辑:代码、HTML、CSV、图片、PDF/音视频、Office、压缩包、3D、占位与图标',
  find: '编辑器内查找替换、匹配导航、选项与撤销；预览与实时就地查找',
  'rail-move': '左侧目录树拖动移动文件夹、文件和笔记',
  'rail-sort': '左侧目录树自定义排序:同层混排、跨目录插入、取消与搜索时禁用',
  pin: '置顶:置顶区与目录树双份呈现、交互与移动',
  canvas: '白板:Excalidraw 场景文件,文字、画笔、缩放、删除与嵌入',
  resize: '可缩放区块的角柄与描边:图片、音视频、网页、PDF、表格、图表',
  'preview-outline': '预览标题大纲:右缘刻度、悬停目录、滚动跟随、跳转与双向折叠',
  export: '文档导出:笔记 Markdown/HTML/PDF,文本文件原文/HTML/PDF',
  footer: '主区底栏:纯预览 / 空态 / 文件页 / 白板,38px 与仓库入口',
  capture: '快速便签:独立置顶小窗,菜单打开、非空内容自动保存到「便签/」后继续留在桌面且不再闪已保存、再改仍是同一篇、再开是另一张且点掉空的那张后已保存的还在、文件不删、便签入口在底栏且不进文件树、未选中是折角线框、选中换成 FA note-sticky 的实心翻角(14px 槽、accent2 → accent、不再是字体图标、两态墨迹外框一样大)、主区是只读卡片墙而不是一篇一行、哪列更矮下一张就放哪列、滚到才画出下面的卡片、卡片上没有置顶、钉到桌面用小窗那枚图钉且未钉住时是线框、删除也是同一套线框、卡片图钉与删除同大并上移、拖拽换序、新建和删除，并从卡片钉回桌面、正在桌面上的排到墙的最前且图钉按下并变成实心(头上不加文字标识)、再点图钉取消钉住后回到线框和原位且文件还在、空内容不落盘也不报错、空窗收起后再开复用同一窗口、保存失败才显示错误并保留内容、外观有共用默认且单张可覆盖、外观面板的透明度滑块按 0.01 拖动、拖动中窗口逐帧跟手且不写设置、松手 / 方向键才落盘一次、窗口是透明窗 + 8px CSS 圆角、展开时正文贴到窗口顶部(不再为顶栏空出一条),顶部感应条或右上角药丸悬停时淡入一小块药丸(六点拖动手柄 + 外观/收起/图钉)、不铺满整条也不压标题,且不改变高度、正文第一行点得进去、从正文直接移到药丸也会打开、在药丸里移动不闪、药丸上半点得中也不拖窗、未悬停时药丸和六点都看不见、按住六点或感应条可拖窗、图标离边留白、实心图钉取消钉住、边角双向箭头可拖、代码块任意位置点回源码、Tab 与主编辑器一样缩进、正文当前行显源码其余行渲染(含上标下标、代码块、双链、分隔线、折叠块)且文件仍是源码;收起 / 展开是约 200ms 的连续形变(右缘固定),编辑器、标题和按钮都是淡入淡出而不是整块出现/消失,展开 / 收起按钮始终停在最右一格;收起后是 300×26 的小条、图钉与六点宽度收成 0 且不可命中、收起态标题 12px/500、标题与图标都有 12px 边距、整条是抓手(拖动时 grabbing)、只有展开按钮是 pointer、系统级窗口缩放关掉(min/max 夹到同一条)、没有缩放热区、条上仍能拖窗、点标题展开回原尺寸、编辑器与图钉恢复,收起静置时按设置透明度 ×0.4 变淡、悬停恢复、展开不受悬停影响',
  daily: '今天的日记:菜单创建「日记/YYYY-MM-DD.md」、设置里选模板与改目录(模板可与日记同目录)、占位符替换、再点一次打开同一篇不覆盖、清掉模板后正文为空',
  live: '实时档:与预览逐块对位(几何误差 < 1px),点中一块才能改;图、图表、公式、折叠块、带样式的表格与网页嵌入仍用预览那一套画,角柄与双击照常写回源码',
  backlinks: '反向链接:预览文末「链接到这篇」的来源列表、摘要与点击打开、返回上一篇、无来源隐藏、编辑后更新',
  calendar:
    '日历:左栏入口与月网格、按文件名日期与 date 属性聚合、选中日详情、空白日新建当天日记、切月与「今天」、编辑中的草稿即时反映、条目返回日历保留月份与选中日、从笔记再跳双链可逐层返回',
  views:
    '聚合视图:底栏入口、表格的属性列 / 排序 / 筛选 / 清除 / 筛选栏始终单行、看板分组与拖动写回 frontmatter、始终在的未设置列、同列拖动无变化、贴边自动滚动、坏值拒绝与回滚、从文档返回并恢复页签与筛选 / 排序 / 分组 / 滚动、无属性空态',
  properties:
    '文档属性:正文上方独立属性条在四种模式可见、不与标签混排、空笔记不占行、弹层改 / 加 / 删只动对应行、无 frontmatter 时自动长出、date 可改可清空并提示文件名优先、非法输入不落盘、全库键值参考与帮助入口、一键跳到表格筛选',
  gantt:
    '交互式甘特:静态 SVG 默认、手动进入可拖拽视图、缩放、拖动只回写目标任务行、依赖重算、⌘Z 撤销、Esc 取消不落盘',
  today:
    '今日仪表盘:⌘K 命令面板入口、今天 / 逾期 / 接下来 7 天 / 最近编辑分组与排序、点笔记返回今日、新建今天的日记落盘、打开日历',
  command:
    '命令面板:⌘K 全局打开、标题 / 正文检索、↑↓ 高亮、Enter 打开笔记、Esc 还焦点;编辑器 ⌘K 不再插入链接、工具栏链接仍可用',
  graph: '局部关系图:预览文末 1–2 跳关系、入链 / 出链、点击与键盘打开、返回上一篇并恢复阅读位置、自链 / 断链 / 无链接时隐藏',
  'service-card':
    '服务实时卡片:```service 围栏按端口 / 启动项 / 定时任务只读展示实时状态、运行中打开与跳转、进程退出后变未找到、实时模式与便签小窗同样渲染、写错退回代码块、块菜单插入选择器',
  update: '自动检查更新:启动与每 10 分钟检查、应用内横幅、稍后与设置开关、下载走既有机制'
}
