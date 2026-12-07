/**
 * Headless smoke test for dsh-typewriter/client.js.
 *
 * 没有浏览器也能验的部分全在这儿：模块装载、皮肤属性、样式表、
 * 设置行的三颗立方与音效开关、提示行的逐字状态机、以及卸载清理。
 * 需要真 DOM 的部分（几何测量、灯池跟随）只验「不抛异常」。
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

const assert = (condition, message) => { if (!condition) throw new Error('FAIL: ' + message) }

// =====================================================================
// DOM 桩：只做本插件真正用到的那几个动作
// =====================================================================

class Element {}
class HTMLElement extends Element {}

const attrIndex = new Map()
const index = (name, el) => {
  if (!attrIndex.has(name)) attrIndex.set(name, new Set())
  attrIndex.get(name).add(el)
}
const unindex = (name, el) => {
  const set = attrIndex.get(name)
  if (set) set.delete(el)
}

function makeEl(tag) {
  const el = new HTMLElement()
  el.tagName = String(tag).toUpperCase()
  el.attrs = {}
  el.cssVars = {}
  el.children = []
  el.parentElement = null
  el.dataset = {}
  el.textContent = ''
  el.style = {
    setProperty: (name, value) => { el.cssVars[name] = value },
    removeProperty: (name) => { delete el.cssVars[name] },
  }
  el.setAttribute = (name, value) => { el.attrs[name] = String(value); index(name, el) }
  el.getAttribute = (name) => (name in el.attrs ? el.attrs[name] : null)
  el.hasAttribute = (name) => name in el.attrs
  el.removeAttribute = (name) => { delete el.attrs[name]; unindex(name, el) }
  el.appendChild = (child) => { el.children.push(child); child.parentElement = el; return child }
  el.addEventListener = () => {}
  el.removeEventListener = () => {}
  el.remove = () => {
    if (el.parentElement !== null) {
      const at = el.parentElement.children.indexOf(el)
      if (at >= 0) el.parentElement.children.splice(at, 1)
      el.parentElement = null
    }
    for (const name of Object.keys(el.attrs)) unindex(name, el)
  }
  el.closest = () => null
  el.querySelector = () => null
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 })
  return el
}

const documentElement = makeEl('html')
const head = makeEl('head')
const body = makeEl('body')
const document = {
  documentElement,
  head,
  body,
  createElement: (tag) => makeEl(tag),
  getSelection: () => null,
  querySelector(selector) {
    const match = /^\[([^\]=]+)\]$/.exec(selector)
    if (match === null) return null
    const set = attrIndex.get(match[1])
    if (set === undefined || set.size === 0) return null
    return [...set][0]
  },
  addEventListener: () => {},
  removeEventListener: () => {},
}

// ---- 定时器：可手动推进 ----
let timers = []
let intervals = []
let nextId = 1
const localStorageData = new Map()

const window = {
  localStorage: {
    getItem: (key) => (localStorageData.has(key) ? localStorageData.get(key) : null),
    setItem: (key, value) => { localStorageData.set(key, value) },
    removeItem: (key) => { localStorageData.delete(key) },
  },
  setTimeout(fn) { const id = nextId++; timers.push({ id, fn }); return id },
  clearTimeout(id) { timers = timers.filter((timer) => timer.id !== id) },
  setInterval(fn) { const id = nextId++; intervals.push({ id, fn }); return id },
  clearInterval(id) { intervals = intervals.filter((timer) => timer.id !== id) },
  requestAnimationFrame(fn) { const id = nextId++; timers.push({ id, fn }); return id },
  cancelAnimationFrame(id) { timers = timers.filter((timer) => timer.id !== id) },
  matchMedia: () => ({ matches: false }),
}
window.window = window

// =====================================================================
// React 桩：最小 hooks 运行时（够跑通 useState/useRef/effect/store）
// =====================================================================

const dirty = new Set()
let current = null

function createElement(type, props, ...children) {
  return { type, props: props || {}, children: children.flat(Infinity) }
}

function createInstance(component) {
  const cells = []
  const instance = {
    vnode: null,
    render() {
      dirty.delete(instance)
      let cursor = 0
      const effects = []
      const cellAt = (at) => { if (cells[at] === undefined) cells[at] = {}; return cells[at] }
      const dispatcher = {
        useState(initial) {
          const at = cursor++
          const cell = cellAt(at)
          if (!('value' in cell)) cell.value = typeof initial === 'function' ? initial() : initial
          const set = (next) => {
            const value = typeof next === 'function' ? next(cell.value) : next
            if (Object.is(value, cell.value)) return
            cell.value = value
            dirty.add(instance)
          }
          return [cell.value, set]
        },
        useRef(initial) {
          const at = cursor++
          const cell = cellAt(at)
          if (!('ref' in cell)) cell.ref = { current: initial }
          return cell.ref
        },
        useSyncExternalStore(subscribe, getSnapshot) {
          const at = cursor++
          const cell = cellAt(at)
          if (cell.unsubscribe === undefined) cell.unsubscribe = subscribe(() => dirty.add(instance))
          return getSnapshot()
        },
        useEffect(fn, deps) { const at = cursor++; effects.push({ at, fn, deps }) },
        useLayoutEffect(fn, deps) { const at = cursor++; effects.push({ at, fn, deps }) },
      }
      const previous = current
      current = dispatcher
      try {
        instance.vnode = component({})
      } finally {
        current = previous
      }
      for (const effect of effects) {
        const cell = cellAt(effect.at)
        const same = cell.deps !== undefined && Array.isArray(effect.deps)
          && effect.deps.length === cell.deps.length
          && effect.deps.every((value, at) => Object.is(value, cell.deps[at]))
        if (same) continue
        if (typeof cell.cleanup === 'function') cell.cleanup()
        cell.deps = effect.deps
        cell.cleanup = effect.fn() || null
      }
      return instance.vnode
    },
  }
  return instance
}

function flush(maxRounds = 40) {
  for (let round = 0; round < maxRounds && dirty.size > 0; round += 1) {
    const pending = [...dirty]
    dirty.clear()
    for (const instance of pending) instance.render()
  }
}

function advance(count) {
  for (let at = 0; at < count; at += 1) {
    if (timers.length === 0) return false
    const next = timers.shift()
    next.fn()
    flush()
  }
  return true
}

const React = {
  createElement,
  useState: (...args) => current.useState(...args),
  useRef: (...args) => current.useRef(...args),
  useEffect: (...args) => current.useEffect(...args),
  useLayoutEffect: (...args) => current.useLayoutEffect(...args),
  useSyncExternalStore: (...args) => current.useSyncExternalStore(...args),
}

// =====================================================================
// 装载模块
// =====================================================================

let exported
const sandbox = {
  window,
  document,
  Element,
  HTMLElement,
  console,
  Math,
  Object,
  JSON,
  Array,
}
window.__ModuleLoader__ = { load: ({ id, factory }) => { exported = { id, factory } } }
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })

assert(exported !== undefined, 'module registered through the loader')
assert(exported.id === 'dsh-typewriter', 'loader id equals the package name, got ' + exported.id)

const mod = exported.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require ' + name)
})
assert(mod.isPlugin === true, 'isPlugin flag')
assert(Array.isArray(mod.inject) && mod.inject.includes('slots'), 'injects slots')

// =====================================================================
// apply + ctx 桩
// =====================================================================

const registrations = []
const slots = {
  inject(key, callback) { callback() },
  register(registration, component) { registrations.push({ registration, component }) },
}
const localeDicts = []
const locale = {
  register(ns, tag, dict) { localeDicts.push({ ns, tag, dict }); return () => {} },
  bind(ns) {
    return (key) => {
      const zh = localeDicts.find((entry) => entry.tag === 'zh')
      return zh === undefined ? key : (zh.dict[key] || key)
    }
  },
}
const effects = []
const ctx = {
  slots,
  effect(fn, label) { const disposer = fn(); effects.push({ label, disposer }); return disposer },
  get(name) { return name === 'locale' ? locale : undefined },
}

mod.apply(ctx)

// ---- 皮肤默认值 ----
assert(documentElement.getAttribute('data-dsh-typewriter') === 'lamp',
  'default skin is lamp, got ' + documentElement.getAttribute('data-dsh-typewriter'))

// ---- 样式表 ----
const styleTag = head.children.find((el) => el.textContent && el.textContent.includes('[data-composer-card]'))
assert(styleTag !== undefined, 'stylesheet injected into head')
const css = styleTag.textContent
assert(css.includes('html[data-dsh-typewriter="lamp"]'), 'lamp variables present')
assert(css.includes('html[data-dsh-typewriter="paper"]'), 'paper variables present')
assert(css.includes('--tw-surface:'), 'surface gradient indirection present')
assert(css.includes('@property --tw-lx'), 'the lamp position is a registered animatable property')
assert(css.includes('transition:--tw-lx'), 'the lamp glides instead of jumping')
assert(css.includes('var(--tw-lx) 100%'), 'the lamp is pinned to the card bottom edge')
// 回归保护：--tw-surface 一旦被写回 html 上，var() 就会在 html 那层把
// --tw-lx 用兜底值焊死，卡片再改也不生效（灯不动）——这个坑踩过一次。
const lampVarBlock = /html\[data-dsh-typewriter="lamp"\]\{([\s\S]*?)\n\}/.exec(css)[1]
assert(!lampVarBlock.includes('--tw-surface'),
  'surface gradients must not live on html (var() would bake the fallback in)')
const lampCardBlock = /html\[data-dsh-typewriter="lamp"\] \[data-composer-card\]\{([\s\S]*?)\n\}/.exec(css)
assert(lampCardBlock !== null && lampCardBlock[1].includes('--tw-surface'),
  'surface gradients are declared on the card so --tw-lx stays live')
assert(css.includes('--dsh-composer-text-max-height'), 'the draft area is allowed to grow past the host 14-line cap')
assert(css.includes('@keyframes dsh-tw-ink'), 'keystroke flash keyframes present')
assert(!css.includes('data-dsh-tw-hint'), 'no self-typing hint rules left in the stylesheet')
assert(!css.includes('dsh-tw-blink'), 'no block-caret blink left in the stylesheet')
assert(css.includes('prefers-reduced-motion'), 'reduced-motion fallback present')
// 光是一把三角光扇：两档都要有 ±55° 的 conic，且不能再退回整块半圆
assert((css.match(/conic-gradient\(from -75deg at var\(--tw-lx\) 100%/g) || []).length === 2,
  'both modes draw the triangular fan')
assert(!/radial-gradient\(65% 150%/.test(css), 'the old semicircular pool is gone')
assert((css.match(/132deg,transparent 150deg/g) || []).length === 2,
  'both fans open to 150 degrees (±75°)')
// 中心要白、外围要淡：三层同顶点的锥形缺一层就退化成一片均匀的黄
assert((css.match(/conic-gradient\(from -45deg at var\(--tw-lx\) 100%/g) || []).length === 2,
  'both modes draw the white core cone (±45°)')
assert((css.match(/conic-gradient\(from -60deg at var\(--tw-lx\) 100%/g) || []).length === 2,
  'both modes draw the hot transition cone (±60°)')
// 光标左右移动也要出声：移动检测 + 节流必须都在
assert(source.includes('moved >= 0.8') && source.includes('const tick = ()'),
  'caret moves retrigger the click through the throttled tick()')
assert(source.includes('!inputJustFired && moved >= 0.8'),
  'the input path does not double-fire with the caret-move path')
assert(source.includes('if (snapshot.sound) clack()'),
  'typing keeps its own unthrottled click')

// ---- 颜色配置：光源 / 背景 / 字体 ----
assert(/--tw-light:#[0-9a-f]{6}/i.test(lampVarBlock), 'lamp mode declares a default light colour')
const paperVarsMatch = /html\[data-dsh-typewriter="paper"\]\{([\s\S]*?)\n\}/.exec(css)
assert(paperVarsMatch !== null, 'paper mode still has its own token block')
assert(/--tw-light:#[0-9a-f]{6}/i.test(paperVarsMatch[1]),
  'paper mode declares a default light colour')
assert(!lampVarBlock.includes('--tw-l-'),
  'derived light colours must be computed on the card, not on html (same var() trap)')
assert(lampCardBlock[1].includes('--tw-l-white'), 'derived light colours live next to the surface gradients')
assert(css.includes('color-mix(in srgb,var(--tw-light)'), 'the fan is tinted by the configured light colour')
// paper 档的 token 块曾经被整段切掉过：必须两步都在
const paperVars = /html\[data-dsh-typewriter="paper"\]\{([\s\S]*?)\n\}/.exec(css)
assert(paperVars !== null && paperVars[1].includes('--tw-lx') && paperVars[1].includes('--tw-veil'),
  'paper mode keeps its own --tw-lx / --tw-veil tokens')
assert(!css.includes('--tw-halo') && !css.includes('--tw-dot'), 'caret glow and keystroke flash follow --tw-light')
assert(css.includes('html[data-dsh-tw-bg] [data-composer-card]'), 'custom background only applies when set')
assert(css.includes('html[data-dsh-tw-ink] [data-composer-input]'), 'custom ink only applies when set')

// ---- 落墨层 ----
const layer = body.children.find((el) => el.hasAttribute('data-dsh-tw-layer'))
assert(layer !== undefined, 'ink layer appended to body')
assert(layer.children.some((el) => el.hasAttribute('data-dsh-tw-glow')), 'caret glow inside the layer')

// ---- 槽：只剩设置行，不再往输入框里塞任何文字 ----
const rowRegistration = registrations.find((entry) => entry.registration.name === 'settings.general.item')
assert(rowRegistration !== undefined, 'settings row registered')
assert(rowRegistration.registration.id === 'typewriter', 'settings row id')
assert(registrations.every((entry) => entry.registration.name !== 'conversation.input.overlay'),
  'composer overlay slot is no longer touched')

// =====================================================================
// 设置行
// =====================================================================

const row = createInstance(rowRegistration.component)
let tree = row.render()
const cubeRow = tree.children.find((child) => child && child.props && child.props.className === 'dtw-row')
assert(cubeRow !== undefined, 'row renders the cube row')
const cubes = cubeRow.children.filter((child) => child.props && child.props.className === 'dtw-cube')
const sound = cubeRow.children.find((child) => child.props && child.props.className === 'dtw-sound')
assert(cubes.length === 3, 'three cubes, got ' + cubes.length)
assert(sound !== undefined, 'sound toggle present')
assert(cubes[0].props['data-selected'] === 'true', 'lamp selected by default')

cubes[1].props.onClick()
assert(documentElement.getAttribute('data-dsh-typewriter') === 'paper', 'paper cube switches the skin')
assert(localStorageData.get('dsh-typewriter.mode') === 'paper', 'paper persisted')
flush()

cubes[2].props.onClick()
assert(!documentElement.hasAttribute('data-dsh-typewriter'), 'off cube removes the skin attribute')
assert(localStorageData.get('dsh-typewriter.mode') === 'off', 'off persisted')
flush()

cubes[0].props.onClick()
assert(documentElement.getAttribute('data-dsh-typewriter') === 'lamp', 'back to lamp')
flush()

sound.props.onClick()
assert(localStorageData.get('dsh-typewriter.sound') === 'on', 'sound on persisted')
flush()
sound.props.onClick()
assert(localStorageData.get('dsh-typewriter.sound') === 'off', 'sound off persisted')
flush()

// ---- 颜色配置：三个色块 + 默认按钮 ----
const colorRows = () => {
  const block = tree.children.find((child) => child && child.props && child.props.className === 'dtw-colors')
  return block === undefined ? [] : block.children.filter((child) => child.props && child.props.className === 'dtw-color-row')
}
const swatches = () => colorRows().map((line) => line.children.find((child) => child.props && child.props.type === 'color'))
const resets = () => colorRows().map((line) => line.children.find((child) => child.props && child.props.className === 'dtw-reset'))

assert(colorRows().length === 3, 'three colour rows (light / surface / ink)')
assert(swatches().every((input) => input !== undefined && /^#[0-9a-f]{6}$/i.test(input.props.value)),
  'every swatch starts on a real #rrggbb value')
assert(resets().every((button) => button !== undefined && button.props.disabled === true),
  'reset is disabled while the colour still follows the theme')

// 光源色：写进 --tw-light 与 localStorage
swatches()[0].props.onChange({ target: { value: '#3366ff' } })
assert(localStorageData.get('dsh-typewriter.light') === '#3366ff', 'light colour persisted')
assert(documentElement.cssVars['--tw-light'] === '#3366ff', 'light colour overrides the root variable')
flush()
tree = row.render()
assert(resets()[0].props.disabled === false, 'reset turns available once a colour is set')

// 非法值当“跟随”：不能把垃圾写进样式
swatches()[1].props.onChange({ target: { value: 'red' } })
assert(!localStorageData.has('dsh-typewriter.surface'), 'a non #rrggbb value is ignored, not stored')
flush()
tree = row.render()

// 背景色 / 字体色：设了才挂属性，没设完全不碰宿主
swatches()[1].props.onChange({ target: { value: '#101418' } })
assert(documentElement.hasAttribute('data-dsh-tw-bg'), 'custom background flips its attribute')
assert(documentElement.cssVars['--tw-bg'] === '#101418', 'custom background written to --tw-bg')
flush()
tree = row.render()
swatches()[2].props.onChange({ target: { value: '#f5e6c8' } })
assert(documentElement.hasAttribute('data-dsh-tw-ink'), 'custom ink flips its attribute')
assert(documentElement.cssVars['--tw-ink'] === '#f5e6c8', 'custom ink written to --tw-ink')
flush()
tree = row.render()

// 默认按钮：清存储 + 撤变量
resets()[1].props.onClick()
assert(!localStorageData.has('dsh-typewriter.surface'), 'reset clears the stored background')
assert(!documentElement.hasAttribute('data-dsh-tw-bg'), 'reset drops the background attribute')
assert(!('--tw-bg' in documentElement.cssVars), 'reset removes the background variable')
flush()
tree = row.render()

// 关灯时颜色覆盖一起撤掉，不留一个字节在宿主身上
cubes[2].props.onClick()
assert(!documentElement.hasAttribute('data-dsh-tw-ink'), 'off drops the ink override')
assert(!('--tw-light' in documentElement.cssVars), 'off drops the light override')
flush()
tree = row.render()
cubes[0].props.onClick()
assert(documentElement.cssVars['--tw-light'] === '#3366ff', 'switching back re-applies the stored light colour')
flush()
tree = row.render()

// =====================================================================
// 卸载：每一项资源都要能收干净
// =====================================================================

for (const { disposer } of effects) if (typeof disposer === 'function') disposer()
assert(!documentElement.hasAttribute('data-dsh-typewriter'), 'teardown removes the skin attribute')
assert(body.children.length === 0, 'teardown removes the ink layer')
assert(!head.children.includes(styleTag), 'teardown removes the stylesheet')
assert(intervals.length === 0, 'teardown leaves no timer running')

// 重新装回来仍然从本地存的模式起步
localStorageData.set('dsh-typewriter.mode', 'paper')
const reload = exported.factory((name) => (name === 'react' ? React : null))
reload.apply(ctx)
assert(documentElement.getAttribute('data-dsh-typewriter') === 'paper', 'stored skin is restored on reload')

console.log('PASS — all dsh-typewriter client.js smoke assertions held')
console.log('  skin: lamp/paper/off switching, stylesheet + ink layer + settings row only')
console.log('  hint: none — the composer overlay slot is left alone')