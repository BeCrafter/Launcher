# 便签 / 置顶按钮的图钉样式调研

日期：2026-12-08
范围：快速便签小窗、便签卡片墙、左栏置顶区里的「图钉」类按钮；只讨论视觉与交互，不改业务语义。

## 1. 现状盘点

| 位置 | 当前图形 | 尺寸 / 样式 | 状态表达 | 倾斜 |
| --- | --- | --- | --- | --- |
| 快速便签小窗头部「取消钉住」 | 自绘描边图钉，14px，1.8px 线宽 | 26×26 透明按钮，`--muted` → hover `--text` + `--hover` 底 | 只有 hover；没有 pressed 态 | 无 |
| 便签卡片墙「置顶排序」 | Font Awesome solid `thumbtack` | 22×22 透明按钮，`--dim` → pressed `--accent` | 颜色变化 | 无 |
| 便签卡片墙「钉到桌面」 | Font Awesome solid `note-sticky`（便签纸，不是图钉） | 同上，和「置顶排序」并排 | 颜色变化 | 无 |
| 左栏置顶行标记 | Font Awesome solid `thumbtack` | 9px，`--accent2` | 常显标记 | 无 |
| 左栏行内「置顶」动作 | Font Awesome solid `thumbtack` | 行内小按钮 | hover / active | 无 |

观察：

- 同一个「钉住」语义在三个地方用了三种画法（描边钉 / 实心钉 / 便签纸），其中卡片墙两颗按钮并排，语义一个是「排序置顶」、一个是「钉到桌面」，但视觉上后者完全不像钉子。
- 所有图钉都是正立的，没有倾斜，也没有「钉进去 / 拔出来」的触感。
- 卡片墙按钮 22×22，低于 WCAG 2.2 对指针目标建议的 24×24（2.5.8 Target Size Minimum，AA）。

## 2. 图标库里的两种基本朝向

### 2.1 正立、左右对称

- **Material Symbols `push_pin` / Material Icons outlined**：平顶帽、直针向下，左右对称，24×24 网格；状态靠 `fill` 轴（描边 ↔ 实心）而不是旋转。
- **Lucide `pin`**：24×24、`stroke-width: 2`、圆头圆角，针尖垂直向下；另有 `pin-off`。
- **Font Awesome `thumbtack`**：实心、384×512，帽在顶部、针垂直向下；另有 `thumbtack-slash`。
- **SF Symbols `pin` / `pin.fill`**：朝向固定，用 `fill` 变体表达「已钉住」；Apple Notes 官方文档只确认置顶是一个会跨设备同步的分区，具体用哪一枚符号以系统版本为准。

特点：像「工具 / 动作」，在 10–14px 的密集界面里最稳；缺点是缺少物理感，和「便签」这个物件本身联系弱。

### 2.2 预倾斜 35–45°

- **Phosphor `push-pin`**：45° 斜钉，针尖指向左下，256×256，单一 `currentColor`，有 regular / fill / duotone 等 6 种字重。
- **Keyline `pin`**：官方描述就是 "a push pin at a slant"，24×24，stroke / two-tone / duotone / fill 四套同几何，MIT。
- **ReUI `pin`**：针尖指向左下的斜钉，提供 outline / solid / duotone / filled；页面明确建议配 `aria-label="Pin to top"`。
- **IconPark `pushpin`**：ByteDance 的多色斜钉（蓝色钉帽），Apache 2.0，适合笔记 / 看板 / 标注工具。

特点：一眼就是「钉在表面上的实物」，不需要再写 CSS 旋转；但 45° 在紧凑工具栏里会显得方向性很强，和旁边的线性图标不一定合拍。

### 2.3 组合图形：便签 + 钉

- Infyicon 的 "Pinned Sticky Note" 系列：倾斜的便签纸 + 圆头图钉，有描边 / 实心两套；实心版还会在纸后加一个旋转的方形阴影，形成纸堆层次。
- Keyline 同一套里同时有 `sticky-note`、`sticky-note-check`、`pin-off`，几何风格可以对齐。

特点：语义最强，特别适合「把这张便签钉到桌面」。但 14px 时纸 + 钉两个形状会糊在一起；更适合 20–24px 的卡片角落、空态插图或拖拽预览。

## 3. 倾斜的使用方式：不是把图标转一下这么简单

参考 [AIMRAN「Sticky notes pinned to cork」](https://library.aimran.es/blocks/uv-mi27-pin-note) 的实现（HTML/CSS，`aria-pressed` 切换）：

- 每张便签有轻微随机倾斜：`--r: -5deg / 4deg / -2deg`；
- 未钉住：`rotate(var(--r)) translateY(-.2em)`，阴影较大，像松放在桌面上；
- hover：倾角 ×1.4、再抬高 `.2em`，阴影更大，像被手指捏起；
- 钉住：倾角收到 ×0.25（几乎摆正），阴影变小，图钉从上方 `translateY(-2.2em) scale(1.6)` 落下来；
- 取消钉住：图钉向 `translate(.6em, -2em) rotate(40deg)` 弹出，便签再左右摆一下（`pin-sw` 关键帧）。

[Envato Tuts+ 的经典便签教程](https://webdesign.tutsplus.com/create-a-sticky-note-effect-in-5-easy-steps-with-css3-and-html5--net-13934t) 同样用 `rotate(-6deg)`、`rotate(4deg)`、`rotate(-3deg)` 制造手放上去的随机感，hover 时 `scale` 放大。
[Codepen 的 pushpin 示例](https://codepen.io/jayenne/pen/qrKmer) 把「钉子的倾斜」和「便签的倾斜」拆成两个 class，两者角度不同，看起来才像钉在纸上而不是印在纸上。

可量化的建议：

| 对象 | 角度 | 说明 |
| --- | --- | --- |
| 便签卡片本体 | 2–6° | 每张略有差异（`nth-child` 或由 id 派生），不要统一角度 |
| 图钉图标 | 12–20° | 「手放上去」的幅度；45° 属于预倾斜图标，不要再叠加旋转 |
| hover | 倾角 ×1.2–1.4 + 上移 1–2px | 表现「被捏起」，不要同时放大太多 |
| 已钉住 | 倾角收到 0–5° + 阴影变小 | 表现「按平、固定住」 |
| 拔出 | 反向 30–45° + 上移 | 一次性的 keyframe，不要常驻 |

> 旋转原点：图标按钮以中心为原点即可；如果要表现「针尖扎进纸里」，把 `transform-origin` 放到针尖（左下 / 底部），让钉帽绕着针尖倒下去。

## 4. 状态与语义

- **最稳的状态组合**：未钉住 = 描边 / 灰色 / 倾斜；已钉住 = 实心或双色 / accent / 摆正 + 轻阴影。颜色不是唯一信号，形状和角度也变。
- **不要用 `pin-slash` 表示「未钉住」**：斜杠在图标语义里通常是「禁用 / 不可用」，不是「当前未选中」。
- **卡片墙并排两颗按钮的风险**：如果「置顶排序」和「钉到桌面」都用图钉，用户很难区分。建议：
  - 置顶排序：正立实心图钉（或改成「置顶」箭头 / 列表顶部线条）；
  - 钉到桌面：倾斜的圆头双色图钉；
  - 两者用不同朝向 + 不同颜色，tooltip 仍然写清楚。
- **快速便签头部的「取消钉住」**：它本质是「把钉子拔出来」。可以保留描边钉，hover 时向上抬 + 逆时针转 15–20°，点下去时做一次弹出；不要给它常驻大倾角，否则和「已钉住」的状态语言相反。
- **左栏 9px 置顶标记**：保持正立。这个尺寸下倾斜只会变成噪点。

## 5. 四种可选方案

### A. 正立图钉（Material / Lucide / FA）

- 优点：稳定、紧凑、和现有线性图标一致；10–14px 都清楚。
- 缺点：像工具栏动作，不像便签物件；「钉到桌面」和「置顶」仍然难区分。
- 适合：左栏标记、列表行内动作、密集工具栏。

### B. 预倾斜斜钉（Phosphor / Keyline / ReUI）

- 优点：一眼是实物，不需要 CSS 旋转；有现成的 two-tone / duotone 版本。
- 缺点：45° 方向感强；在 14px 的线性按钮组里可能显得「歪」；需要引入新图标集或复制 path。
- 适合：空态、卡片角落、强调「钉在桌面上」的单个动作。

### C. 自绘圆头双色斜钉（推荐）

- 结构：圆钉帽（accent / 红 / 黄）+ 短颈 + 细针（`--muted`），整体 12–15°。
- 优点：比 45° 更克制，能融入现有 14px 线性图标；钉帽可以用 accent 表达状态，针保持中性；和 app 的紫色主题一致。
- 缺点：需要自绘 SVG；14px 下要控制好钉帽和针的粗细，否则糊成一团。
- 适合：卡片墙「钉到桌面」、快速便签头部。

### D. 便签 + 图钉组合

- 优点：语义最完整，「一张被钉住的便签」不需要文字解释。
- 缺点：14px 太挤；和「置顶排序」并排时更像两枚不同的贴纸图标，而不是两个动作。
- 适合：20–24px 的卡片角落、空态、拖拽预览、设置项插图。

## 6. 给 Launcher 的建议

1. **「钉到桌面」换成 C 号：圆头、双色、12–15° 倾斜。**
   - 钉帽用 `--accent2`（已钉住时 `--accent`），针用 `--muted`；
   - 未钉住 12°，hover 16° + 上移 1px，已钉住摆正到 4–6°、加一层 1px 的 `drop-shadow`；
   - 点击时 `scale(.94)` + 下移 1px，像按进去。
2. **「置顶排序」保留正立实心图钉，或换成「置顶」箭头。** 不要在同一行放两颗斜钉。
3. **快速便签头部**保留现有描边钉；hover 时逆时针 15° + 上移 1px，表示「拔出来」，点击后窗口收起。
4. **左栏 9px 标记不倾斜**，保持正立实心钉。
5. **卡片本体不要整体旋转。** 卡片墙是瀑布流 + 拖拽排序，整体旋转会影响命中区域、落点线和拖拽手感。想要「纸感」，只在卡片角落的装饰层或空态插图上做 1–2°。
6. **可访问性**：保持 `aria-pressed` + `aria-label`/`title`；卡片按钮从 22×22 提到至少 24×24；`prefers-reduced-motion: reduce` 下关闭落钉 / 弹出 / 摆动动画，只保留即时状态。

## 7. 实现草图

```html
<button class="pin-btn" aria-pressed="false" aria-label="钉到桌面" title="钉到桌面">
  <svg class="pin-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <circle class="pin-head" cx="14.4" cy="8.1" r="4.1" />
    <path class="pin-neck" d="M12.1 11.3 10.1 13.3" />
    <path class="pin-needle" d="M10.1 13.3 6.2 20.8" />
  </svg>
</button>
```

```css
.pin-btn { width: 26px; height: 26px; display: grid; place-items: center; }
.pin-glyph {
  width: 14px; height: 14px;
  transform: rotate(var(--pin-tilt, 12deg));
  transform-origin: 62% 78%; /* 略靠针尖：转动时钉帽绕针尖摆 */
  transition: transform 160ms cubic-bezier(.2,.8,.25,1.1), filter 160ms ease;
  filter: drop-shadow(0 1px 1px rgb(0 0 0 / .35));
}
.pin-head { fill: var(--muted); transition: fill 120ms ease; }
.pin-neck { stroke: var(--muted); stroke-width: 3.2; stroke-linecap: round; }
.pin-needle { stroke: var(--muted); stroke-width: 1.7; stroke-linecap: round; }
.pin-btn:hover .pin-glyph { transform: rotate(calc(var(--pin-tilt) * 1.35)) translateY(-1px); }
.pin-btn[aria-pressed='true'] .pin-glyph { transform: rotate(calc(var(--pin-tilt) * .4)); }
.pin-btn[aria-pressed='true'] .pin-head { fill: var(--accent2); }
.pin-btn:active .pin-glyph { transform: rotate(calc(var(--pin-tilt) * .6)) translateY(1px) scale(.94); }
@media (prefers-reduced-motion: reduce) {
  .pin-glyph { transition: none; }
}
```

> 如果做「落钉」：外层按钮不动，内层 SVG 用 keyframes 从 `translateY(-6px) scale(1.5) rotate(-30deg)` 落到最终角度；取消时向 `translate(2px,-6px) rotate(35deg)` 淡出。只做一次，不要循环。

## 8. 参考资料

- Material Symbols / Material Icons `push_pin`：<https://fonts.google.com/icons?selected=Material+Symbols+Outlined:push_pin>
- Material Symbols 轴（weight / fill / grade / optical size）：<https://material-web.dev/components/icon/>
- Lucide `pin` / `pin-off`：<https://lucide.dev/icons/pin>
- Phosphor `push-pin`（regular / fill / duotone，6 字重）：<https://phosphoricons.com/?q=push-pin>
- Font Awesome `thumbtack` / `thumbtack-slash`：<https://fontawesome.com/icons/thumbtack>
- Keyline `pin`（斜钉，MIT，four styles）：<https://keylineicons.com/icons/pin>
- ReUI `pin`（斜钉，四种风格，shadcn 安装）：<https://reui.io/icons/preview/pin>
- IconPark `pushpin`（多色斜钉，Apache 2.0）：<https://plainicons.com/icons/icon-park/pin>
- Apple SF Symbols `pin` / `pin.fill`：<https://developer.apple.com/sf-symbols/>
- Apple Notes 置顶：<https://support.apple.com/guide/notes/pin-notes-apdb54e469b6/mac>
- AIMRAN「Sticky notes pinned to cork」：<https://library.aimran.es/blocks/uv-mi27-pin-note>
- Envato Tuts+ 便签倾斜教程：<https://webdesign.tutsplus.com/create-a-sticky-note-effect-in-5-easy-steps-with-css3-and-html5--net-13934t>
- Codepen pushpin + tilted note：<https://codepen.io/jayenne/pen/qrKmer>
- WCAG 2.2 Target Size Minimum：<https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html>
