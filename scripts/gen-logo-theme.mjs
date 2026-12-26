// 生成 Apple 晴空蓝（macOS Azure）双主题 rocketOrbit2 图标（一次产出全部应用资产）
// 渲染管线：Electron 离屏 1024px 超采样 Canvas（零外部 Python 依赖）
//   → Apple 连续曲率超椭圆（Superellipse n=4.6，80.5% 贴纸基准）
//   → 晴空→宝蓝渐变底板 + 顶部微穹顶漫射 + 精致玻璃内高光边
//   → A1 40° 后仰磨砂液态玻璃椭圆环（轨道连续，盖在尾焰上面）
//   → 3D 圆柱雕塑纯白瓷质火箭 + 苹果极简凹陷玻璃圆窗 + 柔和同色系环境投影
//   → 降采样 512px
// 输出（rocketOrbit2 = 项目唯一图标）：
//   resources/logo/rocketOrbit2/icon-dark.png / icon-light.png（512，Dock 运行时深浅切换）
//   resources/logo/rocketOrbit2/icon.png（512 浅色，静态图标 / README / build-app 现场生成 icns）
//   src/renderer/src/assets/rocketOrbit2Theme.ts（512 双主题 dataURL，Logo 组件主题切换）
// 对比与设计参考页：docs/research/app-icon-orbit-styles.html
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(root, '..')
const resDir = join(repoRoot, 'resources/logo/rocketOrbit2')
const iconDark = join(resDir, 'icon-dark.png')
const iconLight = join(resDir, 'icon-light.png')
const iconPng = join(resDir, 'icon.png')
const tsOut = join(repoRoot, 'src/renderer/src/assets/rocketOrbit2Theme.ts')
const electronBin = join(repoRoot, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')

const THEMES = {
  light: {
    // Apple 晴空蓝 · macOS Azure（对标 TestFlight / App Store / Mail）
    bgStops: [
      [0, '#54CBFF'],
      [0.46, '#1488FF'],
      [1, '#0051D5']
    ],
    domeAlpha: 0.24,
    rimTop: 'rgba(255,255,255,0.52)',
    rimBot: 'rgba(0,28,96,0.28)',
    shadowColor: 'rgba(0, 34, 118, 0.42)',
    hullStops: [
      [0, '#EAF4FF'],
      [0.24, '#FFFFFF'],
      [0.58, '#F2F7FF'],
      [0.86, '#C8DCF6'],
      [1, '#DCEBFF']
    ],
    finLeft: ['#FFFFFF', '#DCEBFF'],
    finRight: ['#BCD5F5', '#8EB4E8'],
    noseTint: 'rgba(0, 92, 230, 0.14)',
    windowFill: ['#0D6EFD', '#0042B8'],
    windowRim: 'rgba(255,255,255,0.65)',
    nozzle: ['#A9C6EB', '#6E99D4'],
    flameOuter: 'rgba(186, 238, 255, 0.78)',
    flameMid: 'rgba(232, 249, 255, 0.96)',
    flameCore: '#FFFFFF',
    orbitBody: ['rgba(225, 244, 255, 0.42)', 'rgba(255, 255, 255, 0.92)'],
    orbitSpec: 'rgba(255, 255, 255, 0.85)',
    orbitEdge: 'rgba(0, 56, 168, 0.16)'
  },
  dark: {
    // 深色模式同源晴空蓝：底板略微沉稳一档，在深色 Dock / 深色侧栏上不刺眼且保持完全一致的品牌识别
    bgStops: [
      [0, '#3BB8FF'],
      [0.48, '#0D77F2'],
      [1, '#0041B8']
    ],
    domeAlpha: 0.2,
    rimTop: 'rgba(210,238,255,0.44)',
    rimBot: 'rgba(0,18,74,0.38)',
    shadowColor: 'rgba(0, 24, 96, 0.50)',
    hullStops: [
      [0, '#E6F2FF'],
      [0.24, '#FFFFFF'],
      [0.58, '#EEF5FF'],
      [0.86, '#BDD5F5'],
      [1, '#D5E7FF']
    ],
    finLeft: ['#F8FBFF', '#D4E6FF'],
    finRight: ['#AECAF0', '#7FA7E0'],
    noseTint: 'rgba(0, 78, 210, 0.15)',
    windowFill: ['#1677FF', '#0038A8'],
    windowRim: 'rgba(220,240,255,0.62)',
    nozzle: ['#9EBFEC', '#638FCE'],
    flameOuter: 'rgba(164, 230, 255, 0.78)',
    flameMid: 'rgba(224, 247, 255, 0.96)',
    flameCore: '#FFFFFF',
    orbitBody: ['rgba(204, 236, 255, 0.38)', 'rgba(245, 251, 255, 0.92)'],
    orbitSpec: 'rgba(255, 255, 255, 0.84)',
    orbitEdge: 'rgba(0, 42, 138, 0.22)'
  }
}

const renderPageHtml = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<script>
const S = 1024;
const OUT = 512;

function traceAppleSquircle(ctx, cx, cy, halfSize, n = 4.6, steps = 160) {
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = (Math.PI * 2 * i) / steps;
    const c = Math.cos(t), s = Math.sin(t);
    const x = cx + Math.sign(c) * Math.pow(Math.abs(c), 2 / n) * halfSize;
    const y = cy + Math.sign(s) * Math.pow(Math.abs(s), 2 / n) * halfSize;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function ellipseFrame(cx, cy, rx, ry, cosT, sinT, theta) {
  const ct = Math.cos(theta), st = Math.sin(theta);
  const lx = rx * ct, ly = ry * st;
  const x = cx + lx * cosT - ly * sinT;
  const y = cy + lx * sinT + ly * cosT;
  const tx = -rx * st * cosT - ry * ct * sinT;
  const ty = -rx * st * sinT + ry * ct * cosT;
  const tl = Math.hypot(tx, ty) || 1;
  const ux = tx / tl, uy = ty / tl;
  return { x, y, ux, uy, nx: uy, ny: -ux, z: st };
}

function roundedPolyPath(pts, rad) {
  const path = new Path2D();
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const v1 = [prev[0] - curr[0], prev[1] - curr[1]];
    const v2 = [next[0] - curr[0], next[1] - curr[1]];
    const l1 = Math.hypot(v1[0], v1[1]) || 1, l2 = Math.hypot(v2[0], v2[1]) || 1;
    const r = Math.min(rad, l1 * 0.35, l2 * 0.35);
    const pA = [curr[0] + (v1[0] / l1) * r, curr[1] + (v1[1] / l1) * r];
    const pB = [curr[0] + (v2[0] / l2) * r, curr[1] + (v2[1] / l2) * r];
    if (i === 0) path.moveTo(pA[0], pA[1]); else path.lineTo(pA[0], pA[1]);
    path.quadraticCurveTo(curr[0], curr[1], pB[0], pB[1]);
  }
  path.closePath();
  return path;
}

function drawSculptedOrbit(ctx, p) {
  ctx.clearRect(0, 0, S, S);
  const cx = 508, cy = 508;
  const rx = 336, ry = rx * 0.72;
  const radT = (40 * Math.PI) / 180;
  const cosT = Math.cos(radT), sinT = Math.sin(radT);
  const dnx = -sinT, dny = cosT;
  const span = ry * 1.1;
  const sRad = (-60 * Math.PI) / 180, eRad = (223 * Math.PI) / 180;
  const baseW = 48, persp = 0.14, steps = 160;

  const outer = [], inner = [], specA = [], specB = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const th = sRad + (eRad - sRad) * u;
    const f = ellipseFrame(cx, cy, rx, ry, cosT, sinT, th);
    const tailTaper = u < 0.08 ? 0.86 + 0.14 * (u / 0.08) : 1;
    const w = baseW * (1 + persp * f.z) * tailTaper;
    outer.push([f.x + f.nx * 0.5 * w, f.y + f.ny * 0.5 * w]);
    inner.push([f.x - f.nx * 0.5 * w, f.y - f.ny * 0.5 * w]);
    specA.push([f.x - f.nx * 0.34 * w, f.y - f.ny * 0.34 * w]);
    specB.push([f.x - f.nx * 0.02 * w, f.y - f.ny * 0.02 * w]);
  }

  const fs = ellipseFrame(cx, cy, rx, ry, cosT, sinT, sRad);
  const ws = baseW * (1 + persp * fs.z) * 0.86;
  const bodyPath = new Path2D();
  bodyPath.moveTo(outer[0][0], outer[0][1]);
  for (let i = 1; i < outer.length; i++) bodyPath.lineTo(outer[i][0], outer[i][1]);
  for (let i = inner.length - 1; i >= 0; i--) bodyPath.lineTo(inner[i][0], inner[i][1]);
  for (let k = 1; k < 14; k++) {
    const a = Math.PI + (Math.PI * k) / 14;
    bodyPath.lineTo(
      fs.x + fs.nx * Math.cos(a) * ws * 0.5 + fs.ux * Math.sin(a) * ws * 0.5,
      fs.y + fs.ny * Math.cos(a) * ws * 0.5 + fs.uy * Math.sin(a) * ws * 0.5
    );
  }
  bodyPath.closePath();

  const fe = ellipseFrame(cx, cy, rx, ry, cosT, sinT, eRad);
  const we = baseW * (1 + persp * fe.z);
  const pt = (along, across) => [fe.x + fe.ux * along + fe.nx * across, fe.y + fe.uy * along + fe.ny * across];
  const arrowPath = roundedPolyPath([
    pt(we * 1.72, 0),
    pt(-we * 0.42, we * 1.06),
    pt(-we * 0.04, 0),
    pt(-we * 0.42, -we * 1.06)
  ], 11);

  const bodyGrad = ctx.createLinearGradient(cx - dnx * span, cy - dny * span, cx + dnx * span, cy + dny * span);
  bodyGrad.addColorStop(0, p.orbitBody[0]);
  bodyGrad.addColorStop(1, p.orbitBody[1]);
  ctx.fillStyle = bodyGrad;
  ctx.fill(bodyPath);
  ctx.fill(arrowPath);

  ctx.save();
  ctx.clip(bodyPath);
  const specPath = new Path2D();
  specPath.moveTo(specA[0][0], specA[0][1]);
  for (let i = 1; i < specA.length; i++) specPath.lineTo(specA[i][0], specA[i][1]);
  for (let i = specB.length - 1; i >= 0; i--) specPath.lineTo(specB[i][0], specB[i][1]);
  specPath.closePath();
  ctx.filter = 'blur(5px)';
  ctx.fillStyle = p.orbitSpec;
  ctx.globalAlpha = 0.62;
  ctx.fill(specPath);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = p.orbitEdge;
  ctx.lineWidth = 2;
  ctx.stroke(bodyPath);
  ctx.stroke(arrowPath);
  ctx.restore();
}

function drawSculptedFlame(ctx, p) {
  ctx.clearRect(0, 0, S, S);
  ctx.save();
  ctx.translate(526, 484);
  ctx.rotate((40.2 * Math.PI) / 180);

  // 喷口底大约在 168。焰根从 196 起，火焰不贴箭体。
  // 尾焰收细，轨道盖在上面时交叉处仍能看出火焰从环下穿出。
  const flameRoot = 196;
  const drawPlumeShape = (sx, len, topY) => {
    ctx.beginPath();
    ctx.moveTo(-36 * sx, topY);
    ctx.bezierCurveTo(-46 * sx, topY + len * 0.28, -20 * sx, topY + len * 0.70, 0, topY + len);
    ctx.bezierCurveTo(20 * sx, topY + len * 0.70, 46 * sx, topY + len * 0.28, 36 * sx, topY);
    ctx.closePath();
  };

  ctx.save();
  ctx.filter = 'blur(7px)';
  const gOuter = ctx.createLinearGradient(0, flameRoot, 0, flameRoot + 290);
  gOuter.addColorStop(0, p.flameMid);
  gOuter.addColorStop(0.55, p.flameOuter);
  gOuter.addColorStop(1, 'rgba(255,255,255,0)');
  drawPlumeShape(0.74, 286, flameRoot);
  ctx.fillStyle = gOuter;
  ctx.fill();
  ctx.restore();

  const gMain = ctx.createLinearGradient(0, flameRoot, 0, flameRoot + 272);
  gMain.addColorStop(0, p.flameCore);
  gMain.addColorStop(0.35, p.flameMid);
  gMain.addColorStop(0.82, p.flameOuter);
  gMain.addColorStop(1, 'rgba(255,255,255,0)');
  drawPlumeShape(0.56, 272, flameRoot);
  ctx.fillStyle = gMain;
  ctx.fill();

  const gCore = ctx.createLinearGradient(0, flameRoot, 0, flameRoot + 148);
  gCore.addColorStop(0, p.flameCore);
  gCore.addColorStop(0.75, p.flameMid);
  gCore.addColorStop(1, 'rgba(255,255,255,0)');
  drawPlumeShape(0.28, 148, flameRoot);
  ctx.fillStyle = gCore;
  ctx.fill();
  ctx.restore();
}

function drawSculptedRocket(ctx, p) {
  ctx.clearRect(0, 0, S, S);
  ctx.save();
  ctx.translate(526, 484);
  ctx.rotate((40.2 * Math.PI) / 180);

  function drawFin(side) {
    ctx.beginPath();
    ctx.moveTo(side * 68, 20);
    ctx.bezierCurveTo(side * 124, 52, side * 144, 96, side * 142, 150);
    ctx.quadraticCurveTo(side * 140, 174, side * 118, 166);
    ctx.bezierCurveTo(side * 96, 156, side * 80, 142, side * 56, 134);
    ctx.closePath();
    const grad = ctx.createLinearGradient(side * 60, 20, side * 144, 168);
    const stops = side < 0 ? p.finLeft : p.finRight;
    grad.addColorStop(0, stops[0]);
    grad.addColorStop(1, stops[1]);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = side < 0 ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.08)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  drawFin(-1);
  drawFin(1);

  ctx.beginPath();
  ctx.moveTo(-42, 126);
  ctx.lineTo(42, 126);
  ctx.quadraticCurveTo(50, 146, 46, 158);
  ctx.quadraticCurveTo(0, 168, -46, 158);
  ctx.quadraticCurveTo(-50, 146, -42, 126);
  ctx.closePath();
  const gNoz = ctx.createLinearGradient(-48, 140, 48, 140);
  gNoz.addColorStop(0, p.nozzle[0]);
  gNoz.addColorStop(0.35, p.hullStops[1][1]);
  gNoz.addColorStop(1, p.nozzle[1]);
  ctx.fillStyle = gNoz;
  ctx.fill();

  const hull = new Path2D();
  hull.moveTo(0, -342);
  hull.bezierCurveTo(64, -264, 92, -148, 86, -10);
  hull.bezierCurveTo(82, 62, 68, 110, 56, 134);
  hull.quadraticCurveTo(0, 144, -56, 134);
  hull.bezierCurveTo(-68, 110, -82, 62, -86, -10);
  hull.bezierCurveTo(-92, -148, -64, -264, 0, -342);
  hull.closePath();

  const gHull = ctx.createLinearGradient(-92, 0, 92, 0);
  for (const [stop, col] of p.hullStops) gHull.addColorStop(stop, col);
  ctx.fillStyle = gHull;
  ctx.fill(hull);

  ctx.save();
  ctx.clip(hull);
  const gVert = ctx.createLinearGradient(0, -340, 0, 145);
  gVert.addColorStop(0, 'rgba(255,255,255,0.22)');
  gVert.addColorStop(0.45, 'rgba(255,255,255,0)');
  gVert.addColorStop(1, 'rgba(0,0,0,0.12)');
  ctx.fillStyle = gVert;
  ctx.fillRect(-110, -350, 220, 510);

  ctx.beginPath();
  ctx.moveTo(-100, -350);
  ctx.lineTo(100, -350);
  ctx.lineTo(100, -184);
  ctx.quadraticCurveTo(0, -168, -100, -184);
  ctx.closePath();
  ctx.fillStyle = p.noseTint;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(-88, -184);
  ctx.quadraticCurveTo(0, -168, 88, -184);
  ctx.strokeStyle = 'rgba(0,0,0,0.08)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  const gEdge = ctx.createLinearGradient(-92, 0, 92, 0);
  gEdge.addColorStop(0, 'rgba(255,255,255,0.56)');
  gEdge.addColorStop(0.45, 'rgba(255,255,255,0.16)');
  gEdge.addColorStop(1, 'rgba(0,0,0,0.08)');
  ctx.strokeStyle = gEdge;
  ctx.lineWidth = 4;
  ctx.stroke(hull);
  ctx.restore();

  // 苹果极简凹陷玻璃圆窗 + 下方微型平衡指示灯
  const wy = -74, wr = 34;
  const gRim = ctx.createLinearGradient(-wr, wy - wr, wr, wy + wr);
  gRim.addColorStop(0, 'rgba(0,0,0,0.14)');
  gRim.addColorStop(1, p.windowRim);
  ctx.beginPath();
  ctx.arc(0, wy, wr + 5, 0, Math.PI * 2);
  ctx.fillStyle = gRim;
  ctx.fill();

  const gWin = ctx.createRadialGradient(-wr * 0.3, wy - wr * 0.3, 3, 0, wy, wr * 1.15);
  gWin.addColorStop(0, p.windowFill[0]);
  gWin.addColorStop(1, p.windowFill[1]);
  ctx.beginPath();
  ctx.arc(0, wy, wr, 0, Math.PI * 2);
  ctx.fillStyle = gWin;
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(-9, wy - 10, 12, 7, -0.55, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.44)';
  ctx.fill();

  ctx.beginPath();
  ctx.roundRect(-14, -14, 28, 12, 6);
  ctx.fillStyle = p.windowFill[0];
  ctx.globalAlpha = 0.42;
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.restore();
}

window.renderIconDataUrl = function(p) {
  const work = document.createElement('canvas'); work.width = S; work.height = S;
  const wctx = work.getContext('2d');
  const orbitBuf = document.createElement('canvas'); orbitBuf.width = S; orbitBuf.height = S;
  const flameBuf = document.createElement('canvas'); flameBuf.width = S; flameBuf.height = S;
  const rocketBuf = document.createElement('canvas'); rocketBuf.width = S; rocketBuf.height = S;
  const half = S * 0.4025;

  wctx.save();
  traceAppleSquircle(wctx, S / 2, S / 2, half);
  const gBg = wctx.createLinearGradient(0, S / 2 - half, 0, S / 2 + half);
  for (const [st, col] of p.bgStops) gBg.addColorStop(st, col);
  wctx.fillStyle = gBg;
  wctx.fill();
  wctx.clip();

  const gDome = wctx.createRadialGradient(S * 0.44, S * 0.16, 20, S * 0.5, S * 0.28, half * 1.35);
  gDome.addColorStop(0, 'rgba(255,255,255,' + p.domeAlpha + ')');
  gDome.addColorStop(1, 'rgba(255,255,255,0)');
  wctx.fillStyle = gDome;
  wctx.fillRect(0, 0, S, S);

  // 尾焰在下层。轨道保持完整，盖在尾焰上面。箭体最后画，仍在轨道前面。
  drawSculptedFlame(flameBuf.getContext('2d'), p);
  wctx.save();
  wctx.shadowColor = p.shadowColor;
  wctx.shadowBlur = 28;
  wctx.shadowOffsetY = 14;
  wctx.drawImage(flameBuf, 0, 0);
  wctx.restore();

  drawSculptedOrbit(orbitBuf.getContext('2d'), p);
  wctx.save();
  wctx.shadowColor = p.shadowColor;
  wctx.shadowBlur = 32;
  wctx.shadowOffsetY = 18;
  wctx.drawImage(orbitBuf, 0, 0);
  wctx.restore();

  drawSculptedRocket(rocketBuf.getContext('2d'), p);
  wctx.save();
  wctx.shadowColor = p.shadowColor;
  wctx.shadowBlur = 38;
  wctx.shadowOffsetY = 22;
  wctx.drawImage(rocketBuf, 0, 0);
  wctx.restore();

  const gRim = wctx.createLinearGradient(0, S / 2 - half, 0, S / 2 + half);
  gRim.addColorStop(0, p.rimTop);
  gRim.addColorStop(0.5, 'rgba(255,255,255,0.06)');
  gRim.addColorStop(1, p.rimBot);
  traceAppleSquircle(wctx, S / 2, S / 2, half - 2.5);
  wctx.strokeStyle = gRim;
  wctx.lineWidth = 5;
  wctx.stroke();
  wctx.restore();

  const out = document.createElement('canvas'); out.width = OUT; out.height = OUT;
  const octx = out.getContext('2d');
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(work, 0, 0, OUT, OUT);
  return out.toDataURL('image/png');
};
</script>
</body></html>`

const work = mkdtempSync(join(tmpdir(), 'launcher-logo-'))
try {
  const htmlPath = join(work, 'render.html')
  const runnerPath = join(work, 'runner.cjs')
  const profileDir = join(work, 'profile')
  writeFileSync(htmlPath, renderPageHtml)
  writeFileSync(
    runnerPath,
    `const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { pathToFileURL } = require('node:url')

if (process.platform === 'darwin' && app.dock) app.dock.hide()
app.setActivationPolicy?.('accessory')

const THEMES = ${JSON.stringify(THEMES)}
const TARGETS = {
  light: ${JSON.stringify(iconLight)},
  dark: ${JSON.stringify(iconDark)}
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 64,
    height: 64,
    show: false,
    webPreferences: { offscreen: true, contextIsolation: false, nodeIntegration: false }
  })
  await win.loadURL(pathToFileURL(${JSON.stringify(htmlPath)}).href)
  for (const [key, outPath] of Object.entries(TARGETS)) {
    const dataUrl = await win.webContents.executeJavaScript('window.renderIconDataUrl(' + JSON.stringify(THEMES[key]) + ')')
    const base64 = dataUrl.replace(/^data:image\\/png;base64,/, '')
    writeFileSync(outPath, Buffer.from(base64, 'base64'))
  }
  app.quit()
}).catch((err) => {
  console.error(err)
  app.exit(1)
})
`
  )

  execFileSync(electronBin, [runnerPath, `--user-data-dir=${profileDir}`], { stdio: 'inherit' })
  copyFileSync(iconLight, iconPng)

  // renderer 双主题 dataURL（供 Logo.tsx 主题切换：Apple 晴空蓝双主题）
  const b64 = (p) => `'data:image/png;base64,${readFileSync(p).toString('base64')}'`
  const ts = `// 自动生成：scripts/gen-logo-theme.mjs（Apple 晴空蓝双主题 512，A1 椭圆轨道）
export const ROCKET_ORBIT2_DARK_DATAURL = ${b64(iconDark)}
export const ROCKET_ORBIT2_LIGHT_DATAURL = ${b64(iconLight)}
`
  writeFileSync(tsOut, ts)
  console.log(`written Apple Azure dock icons & ${tsOut.split('/').pop()}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
