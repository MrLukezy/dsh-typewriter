/**
 * 光照模型的数值自检（不需要浏览器）。
 *
 * 当前模型：宿主那张纸不动，整块压一层薄暗（--tw-veil）；
 * 光是一团贴着**卡片最底边**的暖光（纵向 100%，不做上下位移），
 * 横向跟光标（--tw-lx），从下往上淡出去，所以上半部基本还是原色。
 * 光的颜色来自 --tw-light（设置里可改），派生色（灯芯/热核）在卡片上算。
 *
 * 这里要回答五件事：
 *   1. 贴上沿是不是几乎原色（不能整块染色）
 *   2. 底部光带是不是明显被照亮（离基准色够远）
 *   3. 纵向是不是从下往上淡出去
 *   4. 横向是不是一团、峰值跟着光标走（“动态光源”的判据）
 *   5. 离灯处是不是只暗了一点点
 *
 *   node scripts/light-model.cjs                  # 用 CSS 里的兜底灯位与光源色
 *   node scripts/light-model.cjs 62               # 光标在 62%
 *   node scripts/light-model.cjs 62 "#3366ff"     # 顺便试试蓝色的灯
 */
const fs = require('node:fs')
const path = require('node:path')

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

function modeBlock(name) {
  const match = new RegExp('html\\[data-dsh-typewriter="' + name + '"\\]\\{([\\s\\S]*?)\\n\\}').exec(source)
  if (match === null) throw new Error('找不到 ' + name + ' 档的变量块')
  return match[1]
}

function cardBlock(name) {
  const match = new RegExp('html\\[data-dsh-typewriter="' + name + '"\\] \\[data-composer-card\\]\\{([\\s\\S]*?)\\n\\}').exec(source)
  if (match === null) throw new Error('找不到 ' + name + ' 档的卡片变量块')
  return match[1]
}

const css = modeBlock('lamp')
const cardCss = cardBlock('lamp')
const cssLampX = Number(/--tw-lx:\s*([\d.]+)%/.exec(css)[1]) / 100
const veil = /--tw-veil:\s*(rgba?\([^)]*\))/.exec(css)[1]
const surface = /--tw-surface:\s*([\s\S]*?);/.exec(cardCss)[1]

// --tw-surface 必须声明在卡片上，否则 var(--tw-lx) 会在 html 那层就被兜底值焊死
if (!cardCss.includes('--tw-surface')) throw new Error('--tw-surface 不在卡片块里，灯不会跟着光标动')
if (modeBlock('lamp').includes('--tw-surface')) throw new Error('--tw-surface 被写回了 html，灯会钉死')

// =====================================================================
// 颜色解析：var()、color-mix(in srgb, …)、#hex、rgb()、transparent
// =====================================================================

const cardVars = new Map()
for (const match of cardCss.matchAll(/(--tw-l-[a-z]+)\s*:\s*([^;]+);/g)) cardVars.set(match[1], match[2].trim())

const lightArg = process.argv[3]
const vars = {
  '--tw-light': lightArg && /^#[0-9a-fA-F]{6}$/.test(lightArg) ? lightArg : /--tw-light:\s*(#[0-9a-f]{6})/i.exec(css)[1],
  '--tw-veil': veil,
}

const hexToRgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))

function parseColor(text) {
  if (text.startsWith('#')) {
    const rgb = hexToRgb(text)
    return [rgb[0], rgb[1], rgb[2], 1]
  }
  const numbers = text.slice(text.indexOf('(') + 1, -1).split(',').map((value) => Number(value.trim()))
  return [numbers[0], numbers[1], numbers[2], numbers[3] === undefined ? 1 : numbers[3]]
}

/** 按括号深度切最外层的逗号。 */
function splitTopLevel(text) {
  const parts = []
  let depth = 0
  let start = 0
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, at))
      start = at + 1
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim())
}

/** 解析「颜色 权重%」；没写权重就是 null（另一侧补 100%）。 */
function parseWeighted(text) {
  const match = /^([\s\S]*?)\s+([\d.]+)%$/.exec(text.trim())
  if (match === null) return { color: resolveColor(text), weight: null }
  return { color: resolveColor(match[1]), weight: Number(match[2]) / 100 }
}

/** CSS 的 color-mix：预乘 alpha 后混。 */
function mixColors(first, second) {
  const weightFirst = first.weight === null
    ? (second.weight === null ? 0.5 : 1 - second.weight)
    : first.weight
  const weightSecond = 1 - weightFirst
  const alpha = first.color[3] * weightFirst + second.color[3] * weightSecond
  if (alpha === 0) return [0, 0, 0, 0]
  return [
    (first.color[0] * first.color[3] * weightFirst + second.color[0] * second.color[3] * weightSecond) / alpha,
    (first.color[1] * first.color[3] * weightFirst + second.color[1] * second.color[3] * weightSecond) / alpha,
    (first.color[2] * first.color[3] * weightFirst + second.color[2] * second.color[3] * weightSecond) / alpha,
    alpha,
  ]
}

function resolveColor(raw, depth = 0) {
  if (depth > 8) throw new Error('颜色解析套得太深: ' + raw)
  const text = raw.trim()
  if (text.startsWith('var(')) {
    const name = text.slice('var('.length, -1).trim()
    if (cardVars.has(name)) return resolveColor(cardVars.get(name), depth + 1)
    if (vars[name] !== undefined) return resolveColor(vars[name], depth + 1)
    throw new Error('未知的颜色变量 ' + name)
  }
  if (text.startsWith('color-mix(')) {
    const inner = text.slice('color-mix('.length, -1)
    const parts = splitTopLevel(inner)
    if (parts[0].replace(/\s+/g, ' ') !== 'in srgb') throw new Error('只支持 in srgb: ' + parts[0])
    return mixColors(parseWeighted(parts[1]), parseWeighted(parts[2]))
  }
  if (text === 'transparent') return [0, 0, 0, 0]
  return parseColor(text)
}

// =====================================================================
// 图层
// =====================================================================

function parseLayer(text, lampX) {
  if (text.startsWith('linear-gradient(')) {
    const inner = text.slice('linear-gradient('.length, -1)
    return { kind: 'full', color: resolveColor(splitTopLevel(inner)[1]) }
  }

  const conic = text.startsWith('conic-gradient(')
  const inner = text.slice(text.indexOf('(') + 1, -1)
  const parts = splitTopLevel(inner)
  const head = parts[0]

  let from = 0
  let position
  let sizePart
  if (conic) {
    const match = /^from\s+(-?[\d.]+)deg\s+at\s+([\s\S]+)$/.exec(head.trim())
    if (match === null) throw new Error('解析不了 conic 的起始角: ' + head)
    from = Number(match[1])
    position = match[2].trim()
  } else {
    const at = head.indexOf(' at ')
    position = head.slice(at + 4).trim()
    sizePart = head.slice(0, at).trim()
  }
  position = position.replace(/var\(--tw-lx\)/g, (lampX * 100) + '%')

  const tokens = position.split(/\s+/)
  // 色标也用深度切出来的 parts，别再正则切一次：color-mix() 里面还有 `95%`
  const stops = parts.slice(1).map((part) => {
    const unit = conic ? 'deg' : '%'
    const stop = new RegExp('^([\\s\\S]*?)\\s+([\\d.]+)' + unit + '$').exec(part.trim())
    if (stop === null) throw new Error('解析不了色标: ' + part)
    const at = Number(stop[2]) / (conic ? 360 : 100)
    return { color: resolveColor(stop[1]), at }
  })

  if (conic) return { kind: 'conic', from, px: tokens[0], py: tokens.slice(1).join(' '), stops }

  const [sx, sy] = sizePart.split(/\s+/)
  return { kind: 'radial', sx, sy, px: tokens[0], py: tokens.slice(1).join(' '), stops }
}

/** 把 --tw-surface 切成一层层：层里可能嵌括号，按深度扫。 */
function splitLayers(text) {
  const layers = []
  const marker = /(?:radial|linear|conic)-gradient\(/g
  let match
  while ((match = marker.exec(text)) !== null) {
    const start = match.index
    let depth = 0
    let end = start
    for (; end < text.length; end += 1) {
      const char = text[end]
      if (char === '(') depth += 1
      else if (char === ')') {
        depth -= 1
        if (depth === 0) { end += 1; break }
      }
    }
    layers.push(text.slice(start, end))
    marker.lastIndex = end
  }
  return layers
}

/** 长度：px、%、calc(a% ± b%)。 */
function length(value, axis) {
  if (value === undefined) return 0
  const calc = /^calc\(\s*([\d.]+)(%|px)\s*([+-])\s*([\d.]+)(%|px)\s*\)$/.exec(value.trim())
  if (calc !== null) {
    const left = calc[2] === '%' ? (Number(calc[1]) / 100) * axis : Number(calc[1])
    const right = calc[5] === '%' ? (Number(calc[4]) / 100) * axis : Number(calc[4])
    return calc[3] === '-' ? left - right : left + right
  }
  if (value.endsWith('%')) return (Number(value.slice(0, -1)) / 100) * axis
  return Number(value.replace('px', ''))
}

/** 这一层在 (x,y) 处的“进度”：radial 是归一化距离，conic 是归一化角度。 */
function progressAt(layer, x, y, width, height) {
  const cx = length(layer.px, width)
  const cy = length(layer.py, height)
  if (layer.kind === 'conic') {
    // 0deg 朝上、顺时针：和 CSS conic-gradient 的约定一致
    const degrees = (Math.atan2(x - cx, -(y - cy)) * 180) / Math.PI
    return ((degrees - layer.from + 720) % 360) / 360
  }
  const rx = length(layer.sx, width) || 1
  const ry = length(layer.sy, height) || 1
  return Math.hypot((x - cx) / rx, (y - cy) / ry)
}

/** 两个色标之间按预乘 alpha 插值（CSS 渐变就是这么插的）。 */
function mixPremultiplied(a, b, t) {
  const alpha = a[3] + (b[3] - a[3]) * t
  if (alpha === 0) return [0, 0, 0, 0]
  return [
    (a[0] * a[3] * (1 - t) + b[0] * b[3] * t) / alpha,
    (a[1] * a[3] * (1 - t) + b[1] * b[3] * t) / alpha,
    (a[2] * a[3] * (1 - t) + b[2] * b[3] * t) / alpha,
    alpha,
  ]
}

/** 这一层在 (x,y) 处的颜色（含 alpha）：颜色和 alpha 都要按色标插值。 */
function sampleAt(layer, x, y, width, height) {
  if (layer.kind === 'full') return layer.color
  const d = progressAt(layer, x, y, width, height)
  const { stops } = layer
  if (d <= stops[0].at) return stops[0].color
  for (let at = 1; at < stops.length; at += 1) {
    const previous = stops[at - 1]
    const next = stops[at]
    if (d <= next.at) {
      const t = (d - previous.at) / (next.at - previous.at || 1)
      return mixPremultiplied(previous.color, next.color, t)
    }
  }
  return stops[stops.length - 1].color
}

const cache = new Map()
function layersAt(lampX) {
  const key = lampX.toFixed(4)
  if (cache.has(key)) return cache.get(key)
  const layers = splitLayers(surface).map((text) => parseLayer(text, lampX))
  cache.set(key, layers)
  return layers
}

/** 底色 → 压暗层 → 各层灯光（CSS 里列表末尾先画）。 */
function compose(base, lampX, x, y, width, height) {
  const layers = layersAt(lampX)
  let rgb = base.slice(0, 3).map(Number)
  for (let at = layers.length - 1; at >= 0; at -= 1) {
    const color = sampleAt(layers[at], x, y, width, height)
    const alpha = color[3]
    if (alpha <= 0) continue
    rgb = [
      color[0] * alpha + rgb[0] * (1 - alpha),
      color[1] * alpha + rgb[1] * (1 - alpha),
      color[2] * alpha + rgb[2] * (1 - alpha),
    ]
  }
  return rgb
}

const luminance = (rgb) => {
  const channel = (value) => {
    const scaled = value / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
}
const hex = (rgb) => {
  if (rgb.some((value) => !Number.isFinite(value))) throw new Error('合成出了 NaN，检查图层解析：' + rgb)
  return '#' + rgb.slice(0, 3).map((value) => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, '0')).join('')
}
const warmth = (rgb) => Math.round(rgb[0] - rgb[2])
/** 离基准色多远（三通道绝对差之和）：不挑光源的颜色，蓝色灯也能量。 */
const lift = (rgb, base) => Math.round(Math.abs(rgb[0] - base[0]) + Math.abs(rgb[1] - base[1]) + Math.abs(rgb[2] - base[2]))

const lampX = process.argv[2] === undefined ? cssLampX : Number(process.argv[2]) / 100

const WIDTH = 1500
const HEIGHT = 140
const TEXT_Y = Math.round(HEIGHT * 0.18)
const BAND_Y = Math.round(HEIGHT * 0.62)

console.log('光源色: ' + vars['--tw-light'] + '   压暗层: ' + veil + '   --tw-lx 兜底: ' + Math.round(cssLampX * 100) + '%')
console.log('图层: ' + layersAt(lampX).length + '   画布: ' + WIDTH + '×' + HEIGHT + '   底部光带在 y=' + BAND_Y)
console.log('派生色: ' + [...cardVars.keys()].join(' ') + ' → ' +
  [...cardVars.keys()].map((name) => name + '=' + hex(resolveColor(cardVars.get(name)))).join(' '))

const themes = [
  { name: '浅色主题（表面≈白）', base: [255, 255, 255] },
  { name: '深色主题（表面≈#1e1e1e）', base: [30, 30, 30] },
]

const FAR_X = Math.round(WIDTH * (lampX > 0.5 ? 0.03 : 0.97))
const probe = (theme, x, y) => compose(theme.base, lampX, x, y, WIDTH, HEIGHT)
// 灯外的基准点：180° 的扇子边缘会跑出卡片（卡片 1500×140，±85° 在 140px 高时半宽 1600px），
// 上角其实也吃到扇尾了，所以基准点只能用真正照不到的下角：那里离顶点水平 700px、垂直 6px，
// 夹角 ≈ 89.5°，在扇外。
const OUT_X = Math.round(WIDTH * (lampX > 0.5 ? 0.02 : 0.98))
const OUT_Y = HEIGHT - 6
const atCenter = Math.round(WIDTH * lampX)
const TEXT_ROW = Math.round(HEIGHT * 0.18)
const BAND_ROW = Math.round(HEIGHT * 0.6)

/** 某一高度上，亮度掉到峰值一半的横向距离（占画布宽 %）。 */
function halfWidth(theme, yRatio) {
  const ambient = probe(theme, OUT_X, OUT_Y)
  const y = Math.round(HEIGHT * yRatio)
  const peak = lift(probe(theme, atCenter, y), ambient)
  if (peak <= 2) return { peak, half: 0 }
  for (let dx = 0; dx < WIDTH / 2; dx += 3) {
    const value = lift(probe(theme, atCenter + dx, y), ambient)
    if (value < peak * 0.5) return { peak, half: (dx / WIDTH) * 100 }
  }
  return { peak, half: 50 }
}

const DEFAULT_LIGHT = '#ffd79b'
const strict = String(vars['--tw-light']).toLowerCase() === DEFAULT_LIGHT
let failed = false
for (const theme of themes) {
  console.log('\n=== ' + theme.name)
  const ambient = probe(theme, OUT_X, OUT_Y)
  console.log(`  灯外（下角）        ${hex(ambient)}   暖度 ${String(warmth(ambient)).padStart(4)}   （基准）`)

  const band = probe(theme, atCenter, BAND_ROW)
  const liftBand = lift(band, ambient)
  console.log(`  光扇中段(60%)       ${hex(band)}   离基准 ${String(liftBand).padStart(3)}   ${liftBand >= 40 ? '够亮 ✓' : '✗ 中段太暗'}`)
  if (liftBand < 40) failed = true

  const textRow = probe(theme, atCenter, TEXT_ROW)
  const liftText = lift(textRow, ambient)
  console.log(`  正文那一行(18%)     ${hex(textRow)}   离基准 ${String(liftText).padStart(3)}   ${liftText >= 30 ? '光够得着字 ✓' : '✗ 字那儿太暗'}`)
  if (liftText < 30) failed = true

  const corpus = probe(theme, Math.round(WIDTH * (lampX + (lampX > 0.5 ? -0.28 : 0.28))), TEXT_ROW)
  const liftCorpus = lift(corpus, ambient)
  const corpusRatio = liftCorpus / liftText
  console.log(`  偏 28%（扇尾）      ${hex(corpus)}   离基准 ${String(liftCorpus).padStart(3)}（中心的 ${Math.round(corpusRatio * 100)}%）   ${corpusRatio <= 0.35 ? '明显弱下去 ✓' : '✗ 侧面太亮，中心就没有主次了'}`)
  if (corpusRatio > 0.35) failed = true

  // 170° 之后上角一定吃到扇尾（夹角 ~79°，落在 85° 的羽毛里），所以判据是“只剩一截尾巴”：
  // 不超过中段的 15%
  const corner = probe(theme, Math.round(WIDTH * (lampX + (lampX > 0.5 ? -0.45 : 0.45))), 6)
  const cornerRatio = lift(corner, ambient) / liftBand
  console.log(`  最远的上角          ${hex(corner)}（中段的 ${Math.round(cornerRatio * 100)}%）   ${cornerRatio <= 0.15 ? '只剩扇尾 ✓' : '✗ 角落被染得太重'}`)
  if (cornerRatio > 0.15) failed = true

  const lumNear = luminance(probe(theme, atCenter, Math.round(HEIGHT * 0.95))) * 100
  const lumMid = luminance(band) * 100
  console.log(`  灯根最亮           亮度 ${lumNear.toFixed(0)} vs 中段 ${lumMid.toFixed(0)}   ${lumNear > lumMid + 2 ? '✓' : '✗ 灯根不亮'}`)
  if (!(lumNear > lumMid + 2)) failed = true

  if (!strict) console.log('            （自定义光源色：阈值按默认暖黄校准，这一项只作参考）')
  const dimmed = luminance(ambient)
  const raw = luminance(theme.base)
  console.log(`  压暗检查           原色亮度 ${(raw * 100).toFixed(0)} → 灯外 ${(dimmed * 100).toFixed(0)} ${dimmed < raw + 1e-9 ? '（更暗 ✓）' : '（没变暗 ✗）'}`)
  if (!(dimmed < raw + 1e-9)) failed = true
}

// ---- 三角形：越高越宽，且顶端别宽成半圆 ------------------------
console.log('\n=== 三角形检查（浅色主题，量半宽）')
{
  const low = halfWidth(themes[0], 0.85)
  const mid = halfWidth(themes[0], 0.55)
  const high = halfWidth(themes[0], 0.15)
  console.log(`  y=85% 半宽 ${low.half.toFixed(1)}%    y=55% 半宽 ${mid.half.toFixed(1)}%    y=15% 半宽 ${high.half.toFixed(1)}%`)
  const grows = high.half > low.half * 2.2
  console.log(`  越高越宽: ${grows ? '✓' : '✗ 不像三角形（顶点没在灯珠上）'}（${(high.half / Math.max(low.half, 0.1)).toFixed(1)}×）`)
  if (!grows) failed = true
  const narrow = high.half <= 26
  console.log(`  顶端够聚拢: ${narrow ? '✓' : '✗ 顶端散成了半圆/一片'}（半宽 ${high.half.toFixed(1)}%，要求 ≤ 26%）`)
  if (!narrow) failed = true
}

// ---- 软边：横向平滑落到 0，没有台阶 ----------------------------
console.log('\n=== 横向剖面（浅色主题）')
{
  const ambient = probe(themes[0], OUT_X, OUT_Y)
  const steps = [-0.12, -0.09, -0.06, -0.04, -0.02, 0, 0.02, 0.04, 0.06, 0.09, 0.12]
  const row = (rowY) => steps.map((step) => lift(probe(themes[0], Math.round(WIDTH * (lampX + step)), rowY), ambient))
  const cells = steps.map((step) => ({ step, lift: row(BAND_ROW)[steps.indexOf(step)] }))
  console.log('  位置    ' + cells.map((cell) => (cell.step === 0 ? '光标' : (cell.step > 0 ? '+' : '') + Math.round(cell.step * 100) + '%').padStart(5)).join('  '))
  console.log('  中段 y60% ' + cells.map((cell) => String(cell.lift).padStart(5)).join('  '))
  const upper = row(TEXT_ROW)
  console.log('  正文 y18% ' + upper.map((value) => String(value).padStart(5)).join('  '))
  const stepsAcross = cells.map((cell) => cell.lift)
  const upperSteps = upper
  const worst = [stepsAcross, upperSteps].map((line) => {
    const left = line.slice(0, 6).reverse()
    const right = line.slice(5)
    const jump = (list) => Math.max(...list.slice(1).map((value, index) => Math.abs(value - list[index])))
    return Math.max(jump(left), jump(right))
  })
  const left = cells.filter((cell) => cell.step <= 0).map((cell) => cell.lift).reverse()
  const right = cells.filter((cell) => cell.step >= 0).map((cell) => cell.lift)
  const smooth = (list) => list.every((value, index) => index === 0 || value <= list[index - 1] + 1)
  const maxJump = Math.max(...worst)
  console.log('  平滑落到 0: ' + (smooth(left) && smooth(right) ? '✓' : '✗ 有回跳') + `   最大单步落差 ${maxJump}（≤ 40 才不会看出台阶）`)
  if (!(smooth(left) && smooth(right))) failed = true
  if (maxJump > 40) { console.log('  ✗ 白扇和热扇之间有台阶，羽毛还要加宽'); failed = true }
}

// ---- 动态光源 --------------------------------------------------
let driftOk = true
console.log('\n=== 动态光源检查（把光标挪位置，看光的峰值跟不跟）')
{
  const ambient = probe(themes[0], OUT_X, OUT_Y)
  const peaks = []
  for (const caretX of [0.12, 0.35, 0.5, 0.68, 0.9]) {
    let bestX = 0
    let best = -1
    for (let px = 0; px < WIDTH; px += 5) {
      const value = lift(compose([255, 255, 255], caretX, px, BAND_ROW, WIDTH, HEIGHT), ambient)
      if (value > best) { best = value; bestX = px }
    }
    peaks.push({ caretX, bestX: bestX / WIDTH })
    console.log(`  光标 ${String(Math.round(caretX * 100)).padStart(3)}%  →  实测最亮处 ${String(Math.round((bestX / WIDTH) * 100)).padStart(3)}%（离基准 ${best}）`)
  }
  const drift = Math.max(...peaks.map((peak) => Math.abs(peak.bestX - peak.caretX)))
  console.log('  最大偏差: ' + Math.round(drift * 100) + '%（要求 ≤ 8%）')
  if (drift > 0.08) failed = true
  driftOk = drift <= 0.08
}

if (!strict) {
  console.log('\n注意：光源色不是默认的 ' + DEFAULT_LIGHT + '，上面的形状/对比判据是按默认暖黄校准的，')
  console.log('      这里只保留“峰值仍然跟着光标”这一条硬判据；自定义色相请用眼睛确认。')
  failed = !driftOk
}

console.log('\n' + (failed ? 'FAIL — 见上面带 ✗ 的行' : 'PASS — 一盏三角光扇：顶点在灯珠、越往上越宽、边是软的、峰值跟着光标走'))
process.exitCode = failed ? 1 : 0

// 逐层排查用：DEBUG_AT="0.28 0.04"（画布百分比）看这一点的每层 alpha
if (process.env.DEBUG_AT) {
  const [atX, atY] = process.env.DEBUG_AT.split(/[\s,]+/).map(Number)
  const x = Math.round(WIDTH * atX)
  const y = Math.round(HEIGHT * atY)
  console.log(`\n[debug] (${x}, ${y}) 的画布`)
  layersAt(lampX).forEach((layer, index) => {
    const color = sampleAt(layer, x, y, WIDTH, HEIGHT)
    console.log(`  #${index} ${layer.kind.padEnd(6)} alpha ${color[3].toFixed(3)}  色 ${hex(color)}  ${layer.kind === 'conic' ? 'from ' + layer.from + 'deg' : ''}`)
  })
}