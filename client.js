/**
 * dsh-typewriter — 打字机输入框（浏览器半区）。
 *
 * 目标：把输入框做成「一小盏灯照着打字」—— 底色不动，只压一点点暗，一束手电筒似的光贴在底边跟着光标左右扫。
 * 分三层，本文件逐层对应：
 *   1. 光（压暗层 + 灯珠 + 光锥 + 热核）
 *                                          → 宿主卡片 [data-composer-card] 的 background-image
 *                                            光锥用 conic-gradient 画，贴卡片底边（纵向 100%），
 *                                            只做左右移动（--tw-lx），底色一个字节都不改。
 *                                            注意这些渐变必须声明在卡片上，理由见 GLOBAL_CSS 的注释
 *                                            （写在 html 上灯就不动）。
 *   2. 打字机字体（等宽衬线）              → [data-composer-input] 的字面（字色也不动）
 *   3. 每敲一下，光标处闪一下暖光          → body 上的落墨层 + 光标光晕
 *
 * 为什么这样接：宿主输入框不是 textarea，而是 Lexical 管的 contenteditable
 * （dsh-client-ui-conversation/src/client/input/editor/ComposerContentEditable.tsx）。
 * 它带着三个稳定属性钩子：`data-composer-card`（卡片）、`data-composer-input`
 * （正文面）、`data-composer-placeholder`（占位符）。本插件只依赖这三个属性，
 * 不读别的插件的 DOM，也不改宿主的 React 状态。
 *
 * 不动正文：正文是 Lexical 的文本节点，从插件侧包装每个字符会被 Lexical 的
 * reconciler 判成脏 DOM 并回滚；也不在 overlay 槽里渲染任何提示文字，
 * 输入框空着就让它空着，占位符用宿主自己那句。
 */
window.__ModuleLoader__.load({
  id: 'dsh-typewriter',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useSyncExternalStore } = React

    /** 语言命名空间（带包前缀，避免和宿主/其它插件撞名）。 */
    const NS = 'dshTypewriter'
    /** 皮肤挂点：挂在 <html> 上，值就是模式；关闭时整块 CSS 失效。 */
    const ATTR = 'data-dsh-typewriter'
    /** 落墨层 / 提示行 / 光标的自有钩子，全部带 dsh-tw 前缀，不和宿主撞。 */
    const LAYER_TAG = 'data-dsh-tw-layer'
    const GLOW_TAG = 'data-dsh-tw-glow'
    const INK_TAG = 'data-dsh-tw-ink'
    /** 用户选择存本地：'lamp' | 'paper' | 'off'；声音是独立开关。 */
    const STORAGE_MODE = 'dsh-typewriter.mode'
    const STORAGE_SOUND = 'dsh-typewriter.sound'
    /** 三项自定义颜色；空串 = 跟随（光源跟档位默认，背景/字体跟宿主主题）。 */
    const STORAGE_LIGHT = 'dsh-typewriter.light'
    const STORAGE_SURFACE = 'dsh-typewriter.surface'
    const STORAGE_INK = 'dsh-typewriter.ink'
    /** 只认 #rrggbb：色板控件给的就是这个，别的一律当没设。 */
    const HEX = /^#[0-9a-fA-F]{6}$/
    /** 设了自定义背景色 / 字体色才挂这两个属性，没设就一个字节都不碰宿主。 */
    const ATTR_BG = 'data-dsh-tw-bg'
    const ATTR_INK = 'data-dsh-tw-ink'
    /** 「跟随」时色块里显示的兜底值（只用于 UI，不写进样式）。 */
    const COLOR_FALLBACK = { light: '#ffd79b', surface: '#ffffff', ink: '#1a1a1a' }
    /** 三项颜色 → 各自的 localStorage 键。 */
    const STORAGE_COLOR = { light: STORAGE_LIGHT, surface: STORAGE_SURFACE, ink: STORAGE_INK }
    /** 三档。lamp = 暖黄灯光，paper = 同一盏灯调白（几乎不压暗），off = 关。 */
    const MODES = ['lamp', 'paper', 'off']

    // =====================================================================
    // 样式表 — 全部收在 <html data-dsh-typewriter> 下面，切走即整块失效
    // =====================================================================

    const GLOBAL_CSS = `
/* 灯的位置是 JS 按光标写进来的；注册成 <percentage> 才吃 transition，
   否则自定义属性不能动画，灯会一格一格跳。 */
@property --tw-lx{syntax:'<percentage>';inherits:true;initial-value:28%}

/* ---------- 两档灯光：暖黄 / 柔白 ---------- */
/*
 * 颜色模型：底色不换。
 * 宿主那张纸（--dsw-specific-input-major）保持不动，只整体压一层很薄的暗，
 * 让灯有东西可以照；黄色只出现在“灯照到的那一块”，画在暗层上面。
 * 所以关灯以后颜色完全回到宿主原样，不会留下任何米黄底色。
 */
html[data-dsh-typewriter="lamp"]{
  --tw-lx:28%;                          /* 横向：光标位置，JS 写进来的兜底值 */
  --tw-light:#ffd79b;                   /* 光源颜色：暖黄（设置里可改） */
  --tw-veil:rgba(26,18,7,.26);          /* 整块压暗：灯外要沉下去，扇形才显得亮 */
  --tw-caret:#b2651c;
  --tw-selection:rgba(214,160,70,.30);
}
/*
 * ⚠️ --tw-surface 必须声明在【卡片】上，不能声明在 html 上。
 * var() 是在“声明它的那个元素”上就代换成具体值的：写在 html 上，
 * 里面的 var(--tw-lx) 会被兜底值 28% 固定进那串渐变里，再继承给卡片；
 * 之后卡片把 --tw-lx 改成 74%，background-image 用的还是那串已经固定成
 * 28% 的文本 —— 灯一动不动。前几版“灯不跟光标走”就是栽在这儿。
 * --tw-light 也同理：派生色必须在这里算，才能吃到设置里改过的光源色。
 *
 * 形态照参考图：一盏小灯夹在边缘，光从灯珠往上张开成一把扇子 —— 三角形，不是半圆，
 * 也不是一整片糊开的光晕；边是软的，扇外回到原色，灯根最亮。
 * 六层，从上到下：
 *   1 灯珠：贴底边的过曝发光面，最亮最小
 *   2 灯根白斑：灯珠正上方那一团过曝（圆的，但很小，只当灯的眩光）
 *   3 白芯扇 ±42°  —— “中心白”就是它
 *   4 热扇   ±64°  —— 把白接到暖，避免交界硬边
 *   5 外扇   ±85°  —— 整把扇子 170°，决定三角形有多宽
 *   6 压暗：整块薄薄一层，垫在灯光下面（四角靠它沉回原色）
 * 3/4/5 共顶点，所以“中心白 → 外围暖 → 再往外淡出”是角度上的渐变，形状始终是三角；
 * 白芯不能用圆做：圆的底边比扇子宽，三角形会塌成一片
 * （踩过一次：32% 宽的白芯把 y=85% 处的半宽从 3.8% 撑到 20.6%，宽高比例掉到 0.9×）。
 * 纵向固定 100%（卡片底边），只做左右移动，不做上下位移。
 * 灯珠在最上，永不被压暗；白斑接着它，所以“灯根最亮”这件事一直成立。
 */
html[data-dsh-typewriter="lamp"] [data-composer-card]{
  /* 由光源色派生：灯芯近白 → 热 → 光源本色，越往外越暖 */
  --tw-l-white:color-mix(in srgb,var(--tw-light) 14%,#ffffff);
  --tw-l-hot:color-mix(in srgb,var(--tw-light) 62%,#ffffff);
  --tw-surface:
    /* 1 灯珠：贴底边的过曝发光面 */
    radial-gradient(72px 30px at var(--tw-lx) 100%,color-mix(in srgb,var(--tw-l-white) 96%,transparent) 0%,color-mix(in srgb,var(--tw-l-hot) 50%,transparent) 55%,transparent 100%),
    /* 2 灯根白斑：灯珠正上方那一团过曝，压住“灯根最亮” */
    radial-gradient(150px 70px at var(--tw-lx) 100%,color-mix(in srgb,var(--tw-l-white) 52%,transparent) 0%,color-mix(in srgb,var(--tw-l-hot) 28%,transparent) 50%,transparent 100%),
    /* 3 白芯扇：±42°，锥心那一竖条近白 —— “中心白”就是它 */
    conic-gradient(from -42deg at var(--tw-lx) 100%,transparent 0deg,color-mix(in srgb,var(--tw-l-white) 58%,transparent) 24deg,color-mix(in srgb,var(--tw-l-white) 58%,transparent) 60deg,transparent 84deg,transparent 360deg),
    /* 4 热扇：±64°，白芯外面那圈过渡，暖白 */
    conic-gradient(from -64deg at var(--tw-lx) 100%,transparent 0deg,color-mix(in srgb,var(--tw-l-hot) 48%,transparent) 22deg,color-mix(in srgb,var(--tw-l-hot) 48%,transparent) 106deg,transparent 128deg,transparent 360deg),
    /* 5 外扇：±85°（整扇 170°），最外那层，纯光源本色、最淡 */
    conic-gradient(from -85deg at var(--tw-lx) 100%,transparent 0deg,color-mix(in srgb,var(--tw-light) 42%,transparent) 18deg,color-mix(in srgb,var(--tw-light) 42%,transparent) 152deg,transparent 170deg,transparent 360deg),
    linear-gradient(0deg,var(--tw-veil),var(--tw-veil));
}
html[data-dsh-typewriter="paper"]{
  /* 柔白那档：同样三层锥形，只是更白、压暗更浅。 */
  --tw-lx:42%;
  --tw-light:#fff3d8;
  --tw-veil:rgba(22,18,10,.15);
  --tw-caret:#a8701f;
  --tw-selection:rgba(200,170,90,.24);
}
html[data-dsh-typewriter="paper"] [data-composer-card]{
  --tw-l-white:color-mix(in srgb,var(--tw-light) 10%,#ffffff);
  --tw-l-hot:color-mix(in srgb,var(--tw-light) 52%,#ffffff);
  --tw-surface:
    radial-gradient(68px 28px at var(--tw-lx) 100%,color-mix(in srgb,var(--tw-l-white) 90%,transparent) 0%,color-mix(in srgb,var(--tw-l-hot) 44%,transparent) 55%,transparent 100%),
    radial-gradient(140px 66px at var(--tw-lx) 100%,color-mix(in srgb,var(--tw-l-white) 44%,transparent) 0%,color-mix(in srgb,var(--tw-l-hot) 24%,transparent) 50%,transparent 100%),
    conic-gradient(from -42deg at var(--tw-lx) 100%,transparent 0deg,color-mix(in srgb,var(--tw-l-white) 48%,transparent) 24deg,color-mix(in srgb,var(--tw-l-white) 48%,transparent) 60deg,transparent 84deg,transparent 360deg),
    conic-gradient(from -64deg at var(--tw-lx) 100%,transparent 0deg,color-mix(in srgb,var(--tw-l-hot) 40%,transparent) 22deg,color-mix(in srgb,var(--tw-l-hot) 40%,transparent) 106deg,transparent 128deg,transparent 360deg),
    conic-gradient(from -85deg at var(--tw-lx) 100%,transparent 0deg,color-mix(in srgb,var(--tw-light) 36%,transparent) 18deg,color-mix(in srgb,var(--tw-light) 36%,transparent) 152deg,transparent 170deg,transparent 360deg),
    linear-gradient(0deg,var(--tw-veil),var(--tw-veil));
}
html[data-dsh-typewriter]{
  --tw-font:"Courier New","Nimbus Mono PS","Cousine","Cascadia Mono",Consolas,"Noto Sans Mono CJK SC","Noto Sans Mono",monospace;
}

/* ---------- 第 1 层：宿主那张纸 + 一层灯 ---------- */
html[data-dsh-typewriter] [data-composer-card]{
  /* 背景色不写：卡片保持宿主自己的表面色，这里只往上面叠图。 */
  background-image:var(--tw-surface);
  /* 灯跟着光标横向滑：--tw-lx 注册过，这里给一段过渡，
     打字时灯是滑过去的，不是一格一格跳。（纵向不动，永远贴底边） */
  transition:--tw-lx 220ms cubic-bezier(.22,.61,.36,1);
  /* 提示行的字号要和正文一致；比宿主默认大一档 —— Courier 字面偏小，
     同一字号看着会“瘦”一圈。 */
  font-size:calc(var(--dsh-content-font-size,14px) + 1px);
  /* 宿主默认把草稿区封在 336px（14 行）就内部滚动；这盏灯永远贴着卡片底边，
     正文越长卡片越高，灯才一直在最下面那层。放到 60vh（最多 720px），
     再长才滚动 —— 不封顶会把整屏吃掉。 */
  --dsh-composer-text-max-height:min(60vh,720px);
}

/* ---------- 第 2 层：打字机字面（颜色不动，还是宿主的字色） ---------- */
html[data-dsh-typewriter] [data-composer-input],
html[data-dsh-typewriter] [data-composer-placeholder]{
  font-family:var(--tw-font);
  font-weight:600;
  letter-spacing:.012em;
}
html[data-dsh-typewriter] [data-composer-input]{
  caret-color:var(--tw-caret);
}
html[data-dsh-typewriter] [data-composer-input]::selection{
  background:var(--tw-selection);
}
/* 设置里改过背景色 / 字体色才生效；没改就完全不碰宿主（连声明都不出现）。 */
html[data-dsh-tw-bg] [data-composer-card]{
  background-color:var(--tw-bg);
}
html[data-dsh-tw-ink] [data-composer-input],
html[data-dsh-tw-ink] [data-composer-placeholder]{
  color:var(--tw-ink);
}

/* ---------- 第 3 层：落墨层（固定在视口，坐标由 JS 给） ---------- */
[data-dsh-tw-layer]{
  position:fixed;
  inset:0;
  pointer-events:none;
  z-index:60;
}
[data-dsh-tw-glow]{
  position:fixed;
  left:0;
  top:0;
  width:16px;
  height:20px;
  margin-left:-8px;
  border-radius:50%;
  background:radial-gradient(closest-side,color-mix(in srgb,var(--tw-light,#ffd79b) 45%,transparent),rgba(0,0,0,0) 78%);
  opacity:0;
  transition:opacity 160ms ease;
  will-change:transform;
}
[data-dsh-tw-glow][data-visible]{
  opacity:.9;
}
[data-dsh-tw-ink]{
  position:fixed;
  left:0;
  top:0;
  width:26px;
  height:26px;
  margin:-13px 0 0 -13px;
  border-radius:50%;
  background:radial-gradient(closest-side,color-mix(in srgb,var(--tw-light,#ffd79b) 55%,transparent),rgba(0,0,0,0) 72%);
  animation:dsh-tw-ink 360ms ease-out forwards;
}
@keyframes dsh-tw-ink{
  from{opacity:.85;transform:scale(.35)}
  to{opacity:0;transform:scale(1.5)}
}

@media (prefers-reduced-motion:reduce){
  html[data-dsh-typewriter] [data-composer-card]{transition:none}
  [data-dsh-tw-ink]{animation-duration:1ms}
  [data-dsh-tw-glow]{transition:none}
}
`

    /** 设置行自带的样式（React 元素渲染，卸载即消失）。 */
    const ROW_CSS = `
.dtw-group{display:flex;flex-direction:column;gap:8px}
.dtw-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dtw-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dtw-cube{display:inline-flex;align-items:center;gap:6px;padding:5px 11px 5px 8px;border:0;border-radius:999px;
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:12px;
  font-weight:500;cursor:pointer;transition:background-color 140ms ease,color 140ms ease,box-shadow 140ms ease}
.dtw-cube:hover{background:var(--dsw-alias-interactive-bg-hover-solid);color:var(--dsw-alias-label-primary)}
.dtw-cube[data-selected="true"]{background:color-mix(in srgb,#e0872e 18%,transparent);color:var(--dsw-alias-label-primary);
  box-shadow:inset 0 0 0 1px color-mix(in srgb,#e0872e 60%,transparent)}
.dtw-dot{width:9px;height:9px;border-radius:50%;flex:none}
.dtw-dot[data-tone="lamp"]{background:radial-gradient(circle at 35% 35%,#ffd08a,#c2581c)}
.dtw-dot[data-tone="paper"]{background:radial-gradient(circle at 35% 35%,#fff8e8,#c8ac83)}
.dtw-dot[data-tone="off"]{background:var(--dsw-alias-border-l3)}
.dtw-sound{padding:5px 11px;border:0;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;cursor:pointer;transition:background-color 140ms ease,color 140ms ease}
.dtw-sound:hover{background:var(--dsw-alias-interactive-bg-hover-solid);color:var(--dsw-alias-label-primary)}
.dtw-sound[data-on="true"]{background:color-mix(in srgb,#e0872e 18%,transparent);color:var(--dsw-alias-label-primary);
  box-shadow:inset 0 0 0 1px color-mix(in srgb,#e0872e 60%,transparent)}
.dtw-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dtw-colors{display:flex;flex-direction:column;gap:6px;padding-top:10px;margin-top:2px;
  border-top:1px solid var(--dsw-alias-border-l2)}
.dtw-sub{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dtw-color-row{display:flex;align-items:center;gap:10px}
.dtw-color-label{flex:none;width:56px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dtw-swatch{flex:none;width:34px;height:22px;padding:0;border:1px solid var(--dsw-alias-border-l2);
  border-radius:6px;background:transparent;cursor:pointer;appearance:none}
.dtw-swatch::-webkit-color-swatch-wrapper{padding:2px}
.dtw-swatch::-webkit-color-swatch{border:0;border-radius:4px}
.dtw-color-value{flex:1;font-family:var(--tw-font,monospace);font-size:11px;letter-spacing:.02em;
  color:var(--dsw-alias-label-tertiary)}
.dtw-color-value[data-custom="true"]{color:var(--dsw-alias-label-secondary)}
.dtw-reset{flex:none;padding:3px 9px;border:0;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:500;cursor:pointer;
  transition:background-color 140ms ease,color 140ms ease,opacity 140ms ease}
.dtw-reset:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid);color:var(--dsw-alias-label-primary)}
.dtw-reset:disabled{opacity:.4;cursor:default}
`

    // =====================================================================
    // 小工具
    // =====================================================================

    /** 夹在 [min, max] 里：灯芯不能贴到卡片圆角外面去。 */
    const clamp = (value, min, max) => (value < min ? min : value > max ? max : value)

    /** 读本地存的模式；非法值当没存过。 */
    function readMode() {
      try {
        const raw = window.localStorage.getItem(STORAGE_MODE)
        return MODES.includes(raw) ? raw : 'lamp'
      } catch (error) {
        return 'lamp'
      }
    }

    /** 读本地存的音效开关（默认关：第一次装不该先响）。 */
    function readSound() {
      try {
        return window.localStorage.getItem(STORAGE_SOUND) === 'on'
      } catch (error) {
        return false
      }
    }

    function writeStored(key, value) {
      try {
        if (value === '') window.localStorage.removeItem(key)
        else window.localStorage.setItem(key, value)
      } catch (error) {
        /* 隐私模式下写不进去就算了，不打断输入 */
      }
    }

    /** 读一项自定义颜色；没存过、或存的不是 #rrggbb，都当“跟随”。 */
    function readColor(key) {
      try {
        const raw = window.localStorage.getItem(key)
        return HEX.test(raw || '') ? raw.toLowerCase() : ''
      } catch (error) {
        return ''
      }
    }

    /** 把 getComputedStyle 拿到的颜色转成 #rrggbb；转不了就返回 null。 */
    function toHex(value) {
      if (typeof value !== 'string') return null
      const text = value.trim().toLowerCase()
      if (HEX.test(text)) return text
      const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(text)
      if (rgb === null) return null
      return '#' + [1, 2, 3].map((at) => Number(rgb[at]).toString(16).padStart(2, '0')).join('')
    }

    /** 光标所在的正文面；不在输入框里就返回 null。 */
    function composerInputOf(node) {
      if (node === null || node === undefined) return null
      const element = node.nodeType === 1 ? node : node.parentElement
      if (element === null || element === undefined) return null
      const host = element.closest('[data-composer-input]')
      return host instanceof Element ? host : null
    }

    /**
     * 光标（选区起点）的矩形。空的段落里 range 的量出来是 0 宽，
     * 这时借所在块的行高补一个 -- 只用来定位光晕和墨点，不参与排版。
     */
    function caretRect() {
      const selection = document.getSelection()
      if (selection === null || selection.rangeCount === 0) return null
      const range = selection.getRangeAt(0).cloneRange()
      const host = composerInputOf(range.startContainer)
      if (host === null) return null
      let rect = range.getBoundingClientRect()
      if ((rect === null || (rect.width === 0 && rect.height === 0))) {
        const block = range.startContainer.nodeType === 1
          ? range.startContainer
          : range.startContainer.parentElement
        const line = block === null ? null : block.getBoundingClientRect()
        if (line === null) return null
        rect = { left: line.left, top: line.top, width: 0, height: line.height }
      }
      if (!(rect.height > 0)) return null
      return { host, rect }
    }

    // =====================================================================
    // 插件
    // =====================================================================

    /**
     * 浏览器半区入口。
     * @param ctx 带 `slots` 的客户端上下文（见 exports.inject）。
     */
    function apply(ctx) {
      // -------------------------------------------------------------------
      // 状态：一份 snapshot，设置行和提示行都读它
      // -------------------------------------------------------------------

      let snapshot = {
        mode: readMode(),
        sound: readSound(),
        light: readColor(STORAGE_LIGHT),
        surface: readColor(STORAGE_SURFACE),
        ink: readColor(STORAGE_INK),
      }
      const listeners = new Set()
      const store = {
        subscribe(fn) {
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        },
        get() {
          return snapshot
        },
        patch(next) {
          let changed = false
          for (const key of Object.keys(next)) {
            if (snapshot[key] !== next[key]) {
              changed = true
              break
            }
          }
          if (!changed) return
          snapshot = Object.assign({}, snapshot, next)
          for (const fn of [...listeners]) fn()
        },
      }

      /** 皮肤开关：改 <html> 属性与三个自定义属性，CSS 全部挂在它下面。 */
      const paint = (state) => {
        const root = document.documentElement
        // 关灯时把颜色覆盖一起撤掉，保证一个字节都不留在宿主身上
        const drop = () => {
          root.removeAttribute(ATTR)
          root.removeAttribute(ATTR_BG)
          root.removeAttribute(ATTR_INK)
          root.style.removeProperty('--tw-light')
          root.style.removeProperty('--tw-bg')
          root.style.removeProperty('--tw-ink')
        }
        if (state.mode === 'off') {
          drop()
          return
        }
        root.setAttribute(ATTR, state.mode)
        // 光源色：写内联变量，覆盖档位里的默认色（派生色在卡片上算）
        if (state.light === '') root.style.removeProperty('--tw-light')
        else root.style.setProperty('--tw-light', state.light)
        // 背景色 / 字体色：设了才挂属性，没设就完全不碰宿主
        for (const [attr, name, value] of [
          [ATTR_BG, '--tw-bg', state.surface],
          [ATTR_INK, '--tw-ink', state.ink],
        ]) {
          if (value === '') {
            root.removeAttribute(attr)
            root.style.removeProperty(name)
          } else {
            root.setAttribute(attr, '')
            root.style.setProperty(name, value)
          }
        }
      }

      /** 改一项自定义颜色：空串 = 恢复跟随。 */
      const setColor = (key, value) => {
        const clean = HEX.test(value) ? value.toLowerCase() : ''
        if (snapshot[key] === clean) return
        writeStored(STORAGE_COLOR[key], clean)
        store.patch({ [key]: clean })
        paint(snapshot)
      }

      /** 色块里显示什么：设过就显示设的，没设就量一下当前的真实颜色。 */
      const effectiveColor = (kind) => {
        const own = snapshot[kind]
        if (own !== '') return own
        try {
          if (kind === 'light') {
            const value = toHex(window.getComputedStyle(document.documentElement).getPropertyValue('--tw-light'))
            if (value !== null) return value
          } else {
            const selector = kind === 'surface' ? '[data-composer-card]' : '[data-composer-input]'
            const node = document.querySelector(selector)
            if (node !== null) {
              const style = window.getComputedStyle(node)
              const value = toHex(kind === 'surface' ? style.backgroundColor : style.color)
              if (value !== null) return value
            }
          }
        } catch (error) {
          /* 量不到就用兜底色，不影响用 */
        }
        return COLOR_FALLBACK[kind]
      }

      // -------------------------------------------------------------------
      // 语言：只注册中英两份，绑不上就退回内置中文
      // -------------------------------------------------------------------

      const dicts = {
        zh: {
          'row.title': '打字机输入框',
          'row.lamp': '暖黄灯光',
          'row.paper': '柔白灯光',
          'row.off': '关闭',
          'row.soundOn': '音效 开',
          'row.soundOff': '音效 关',
          'row.hint': '输入框底部有一盏小灯：底色还是原来的表面色，只整体压暗一点；灯贴在最底边，光从灯珠往上张开成一把 150° 的三角扇子——顶点在灯珠、越往上越宽、边是软的，扇外还是原色，灯根最亮。整把扇子只会左右移动、跟着光标走，不做上下位移。敲一颗字在光标处闪一下暖光；音效是一声合成的「嗒」（键帽脆响 + 一点低频体积感），打字和光标左右移动都会响，默认关。',
          'row.colors': '颜色',
          'row.colorLight': '光源',
          'row.colorBg': '背景',
          'row.colorInk': '字体',
          'row.follow': '跟随',
          'row.reset': '默认',
        },
        en: {
          'row.title': 'Typewriter composer',
          'row.lamp': 'Warm lamp',
          'row.paper': 'Soft white',
          'row.off': 'Off',
          'row.soundOn': 'Sound on',
          'row.soundOff': 'Sound off',
          'row.hint': 'A small lamp sits along the bottom edge of the composer: the surface keeps its normal colour and is only dimmed a little, while the light fans upward from the lamp into a 150° triangle — apex at the lamp, widening as it rises, with soft edges, the original colour outside the fan, and the brightest spot at the lamp. The whole fan only slides left and right, following the caret, never moving up or down. Each keystroke flashes warm light at the caret; the sound is a synthesised click (key-cap snap plus a little low-end body) that also fires when the caret moves left or right, off by default.',
          'row.colors': 'Colours',
          'row.colorLight': 'Light',
          'row.colorBg': 'Surface',
          'row.colorInk': 'Ink',
          'row.follow': 'Theme',
          'row.reset': 'Default',
        },
      }
      let t = (key) => (dicts.zh[key] || key)
      let locale
      try {
        locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
      } catch (error) {
        locale = undefined
      }
      if (locale !== undefined) {
        ctx.effect(() => {
          const offZh = locale.register(NS, 'zh', dicts.zh)
          const offEn = locale.register(NS, 'en', dicts.en)
          return () => {
            offEn()
            offZh()
          }
        }, 'dsh-typewriter: locale')
        try {
          t = locale.bind(NS)
        } catch (error) {
          /* 绑不上就用内置中文 */
        }
      }

      // -------------------------------------------------------------------
      // 音效：WebAudio 现合成的一声“嗒”，不引资源文件；打字和光标左右移动都会响
      //   上层 1800Hz 带通噪声（键帽撞到底的那一下脆响）
      //   下层 160Hz 正弦（木头/轴体的那点闷响，给它一点体积）
      // 音量：0.11 + 0.05（旧版只有 0.04 的噪声，实际听感偏小）
      // -------------------------------------------------------------------

      let audio = null
      // 光标移动路径用 70ms 节流：方向键连按不会放成一串机关枪。
      // 打字那条路径不吃这个节流（见 onInput），否则快速打字会吞声。
      let lastClackAt = 0
      const tick = () => {
        const now = Date.now()
        if (now - lastClackAt < 70) return
        lastClackAt = now
        clack()
      }
      /** onInput 里置位：这一帧是“输入”引起的移动，别在 syncCaret 里再响一次。 */
      let inputJustFired = false
      function clack() {
        try {
          const Ctx = window.AudioContext || window.webkitAudioContext
          if (Ctx === undefined) return
          audio = audio || new Ctx()
          if (audio.state === 'suspended') audio.resume()
          const now = audio.currentTime

          // 脆响：白噪声 + 带通，指数衰减 50ms
          const length = Math.ceil(audio.sampleRate * 0.05)
          const buffer = audio.createBuffer(1, length, audio.sampleRate)
          const data = buffer.getChannelData(0)
          for (let i = 0; i < length; i += 1) {
            const decay = 1 - i / length
            data[i] = (Math.random() * 2 - 1) * decay * decay
          }
          const source = audio.createBufferSource()
          source.buffer = buffer
          const filter = audio.createBiquadFilter()
          filter.type = 'bandpass'
          filter.frequency.value = 1800
          filter.Q.value = 0.9
          const gain = audio.createGain()
          gain.gain.setValueAtTime(0.11, now)
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05)
          source.connect(filter)
          filter.connect(gain)
          gain.connect(audio.destination)
          source.start(now)
          source.stop(now + 0.055)

          // 闷响：160Hz 正弦 30ms，给那一下一点体积
          const body = audio.createOscillator()
          body.type = 'sine'
          body.frequency.setValueAtTime(160, now)
          body.frequency.exponentialRampToValueAtTime(110, now + 0.03)
          const bodyGain = audio.createGain()
          bodyGain.gain.setValueAtTime(0.05, now)
          bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03)
          body.connect(bodyGain)
          bodyGain.connect(audio.destination)
          body.start(now)
          body.stop(now + 0.035)
        } catch (error) {
          /* 音频不可用就安静，不影响输入 */
        }
      }

      // -------------------------------------------------------------------
      // 落墨层：一个 fixed 容器 + 一个随光标走的光晕
      // -------------------------------------------------------------------

      ctx.effect(() => {
        const layer = document.createElement('div')
        layer.setAttribute(LAYER_TAG, '')
        layer.setAttribute('aria-hidden', 'true')
        const glow = document.createElement('div')
        glow.setAttribute(GLOW_TAG, '')
        layer.appendChild(glow)
        document.body.appendChild(layer)
        return () => { layer.remove() }
      }, 'dsh-typewriter: ink layer')

      /** 这一帧里最后一次算出来的光标信息，供落墨复用。 */
      let lastCaret = null
      /** 上一次的灯位置（百分比）：光标左右挪了才补一声“嗒”。 */
      let lastLx = null
      let caretFrame = 0

      /** 把光标位置同步到「灯芯 + 光标光晕」。 */
      const syncCaret = () => {
        caretFrame = 0
        const glow = document.querySelector('[' + GLOW_TAG + ']')
        if (snapshot.mode === 'off') {
          lastCaret = null
          lastLx = null
          if (glow !== null) glow.removeAttribute('data-visible')
          return
        }
        const info = caretRect()
        lastCaret = info
        if (info === null) {
          if (glow !== null) glow.removeAttribute('data-visible')
          return
        }
        // 灯：横向跟光标（卡片内百分比），纵向固定贴底边 —— 不做上下位移。
        // 注意 --tw-surface 声明在卡片上（见 GLOBAL_CSS 的注释），
        // 否则这里改 --tw-lx 不会影响已经算好的渐变。
        const card = info.host.closest('[data-composer-card]')
        if (card instanceof HTMLElement) {
          const box = card.getBoundingClientRect()
          if (box.width > 0) {
            const x = ((info.rect.left - box.left) / box.width) * 100
            const lx = clamp(x, 3, 97)
            card.style.setProperty('--tw-lx', lx.toFixed(2) + '%')
            // 光标左右挪（←/→、Home/End、点一下重定位）也让灯“挪一格”出声。
            // 门槛 0.8%：小于这个的抖动不响，免得一个字符里响好几次。
            const moved = lastLx === null ? 0 : Math.abs(lx - lastLx)
            lastLx = lx
            if (snapshot.sound && !inputJustFired && moved >= 0.8) tick()
          }
        }
        if (glow !== null) {
          glow.style.transform = 'translate3d(' + Math.round(info.rect.left) + 'px,' + Math.round(info.rect.top) + 'px,0)'
          glow.style.height = Math.round(info.rect.height) + 'px'
          glow.setAttribute('data-visible', '')
        }
      }

      /** 一帧一次，光标连动时不会把 rAF 排成一队。 */
      const scheduleCaret = () => {
        if (caretFrame !== 0) return
        caretFrame = window.requestAnimationFrame(syncCaret)
      }

      /** 敲一颗字，在光标处闪一下暖光（像灯被人碰了一下）。 */
      const blot = () => {
        const info = lastCaret
        if (info === null || snapshot.mode === 'off') return
        const layer = document.querySelector('[' + LAYER_TAG + ']')
        if (layer === null) return
        const dot = document.createElement('span')
        dot.setAttribute(INK_TAG, '')
        dot.style.left = Math.round(info.rect.left) + 'px'
        dot.style.top = Math.round(info.rect.top + info.rect.height * 0.55) + 'px'
        layer.appendChild(dot)
        const drop = () => { dot.remove() }
        dot.addEventListener('animationend', drop, { once: true })
        window.setTimeout(drop, 600)
      }

      ctx.effect(() => {
        const onSelectionChange = () => {
          const selection = document.getSelection()
          if (composerInputOf(selection === null ? null : selection.anchorNode) === null) {
            const glow = document.querySelector('[' + GLOW_TAG + ']')
            if (glow !== null) glow.removeAttribute('data-visible')
            lastCaret = null
            lastLx = null
            return
          }
          scheduleCaret()
        }
        /**
         * 只在「往里加东西」时落墨：删除、粘贴前的那一下不闪。
         * 声音则每次都响一声（打字、删除都算一声“嗒”），且不走节流 ——
         * 快速打字时也要一声不少。
         */
        const onInput = (event) => {
          const target = event.target
          if (!(target instanceof Element) || target.closest('[data-composer-input]') === null) return
          inputJustFired = true
          syncCaret()
          inputJustFired = false
          if (snapshot.sound) clack()
          const type = typeof event.inputType === 'string' ? event.inputType : ''
          if (type.startsWith('delete') || type.startsWith('history')) return
          blot()
        }
        const onFocusIn = (event) => {
          const target = event.target
          if (target instanceof Element && target.closest('[data-composer-input]') !== null) scheduleCaret()
        }
        const onFocusOut = () => {
          const glow = document.querySelector('[' + GLOW_TAG + ']')
          if (glow !== null) glow.removeAttribute('data-visible')
          lastCaret = null
          lastLx = null
        }
        document.addEventListener('selectionchange', onSelectionChange)
        document.addEventListener('input', onInput, true)
        document.addEventListener('focusin', onFocusIn, true)
        document.addEventListener('focusout', onFocusOut, true)
        return () => {
          document.removeEventListener('selectionchange', onSelectionChange)
          document.removeEventListener('input', onInput, true)
          document.removeEventListener('focusin', onFocusIn, true)
          document.removeEventListener('focusout', onFocusOut, true)
          if (caretFrame !== 0) window.cancelAnimationFrame(caretFrame)
          caretFrame = 0
        }
      }, 'dsh-typewriter: caret tracking')

      // -------------------------------------------------------------------
      // 挂皮肤 + 样式表
      // -------------------------------------------------------------------

      ctx.effect(() => {
        paint(snapshot)
        return () => {
          const root = document.documentElement
          root.removeAttribute(ATTR)
          root.removeAttribute(ATTR_BG)
          root.removeAttribute(ATTR_INK)
          root.style.removeProperty('--tw-light')
          root.style.removeProperty('--tw-bg')
          root.style.removeProperty('--tw-ink')
        }
      }, 'dsh-typewriter: initial paint')

      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-typewriter'
        tag.textContent = GLOBAL_CSS
        document.head.appendChild(tag)
        return () => { tag.remove() }
      }, 'dsh-typewriter: stylesheet')

      // -------------------------------------------------------------------
      // 设置行：暖黄 / 柔白 / 关闭 + 音效
      // -------------------------------------------------------------------

      const CUBES = [
        { mode: 'lamp', key: 'row.lamp', tone: 'lamp' },
        { mode: 'paper', key: 'row.paper', tone: 'paper' },
        { mode: 'off', key: 'row.off', tone: 'off' },
      ]

      /** 三项自定义颜色：光源色改的是那团光，背景/字体改的是输入框本体。 */
      const COLORS = [
        { key: 'light', label: 'row.colorLight' },
        { key: 'surface', label: 'row.colorBg' },
        { key: 'ink', label: 'row.colorInk' },
      ]

      const choose = (mode) => {
        writeStored(STORAGE_MODE, mode)
        store.patch({ mode })
        paint(snapshot)
        // 切到「关闭」时把已经亮着的光晕收掉；切皮肤时让灯池按当前光标重算。
        scheduleCaret()
      }

      const toggleSound = () => {
        const next = !snapshot.sound
        writeStored(STORAGE_SOUND, next ? 'on' : 'off')
        store.patch({ sound: next })
        if (next) clack()
      }

      function TypewriterRow() {
        const state = useSyncExternalStore(store.subscribe, store.get)
        return h('div', { className: 'dtw-group' },
          h('style', { key: 'css' }, ROW_CSS),
          h('div', { className: 'dtw-title' }, t('row.title')),
          h('div', { className: 'dtw-row' },
            CUBES.map(({ mode, key, tone }) => h('button', {
              key: mode,
              type: 'button',
              className: 'dtw-cube',
              'data-selected': String(state.mode === mode),
              'aria-pressed': state.mode === mode,
              onClick: () => { choose(mode) },
            },
              h('span', { className: 'dtw-dot', 'data-tone': tone, 'aria-hidden': true }),
              t(key),
            )),
            h('button', {
              key: 'sound',
              type: 'button',
              className: 'dtw-sound',
              'data-on': String(state.sound),
              'aria-pressed': state.sound,
              onClick: toggleSound,
            }, t(state.sound ? 'row.soundOn' : 'row.soundOff')),
          ),
          h('div', { className: 'dtw-hint' }, t('row.hint')),
          h('div', { className: 'dtw-colors' },
            h('div', { className: 'dtw-sub' }, t('row.colors')),
            COLORS.map(({ key, label }) => {
              const custom = state[key] !== ''
              const value = effectiveColor(key)
              return h('div', { key, className: 'dtw-color-row' },
                h('span', { className: 'dtw-color-label' }, t(label)),
                h('input', {
                  type: 'color',
                  className: 'dtw-swatch',
                  'aria-label': t(label),
                  value,
                  onChange: (event) => { setColor(key, event.target.value) },
                }),
                h('span', { className: 'dtw-color-value', 'data-custom': String(custom) },
                  custom ? value.toUpperCase() : t('row.follow')),
                h('button', {
                  type: 'button',
                  className: 'dtw-reset',
                  disabled: !custom,
                  onClick: () => { setColor(key, '') },
                }, t('row.reset')),
              )
            }),
          ),
        )
      }

      ctx.slots.inject('settings.general.item', () => ctx.slots.register({
        name: 'settings.general.item',
        id: 'typewriter',
        order: 14,
      }, TypewriterRow))
    }

    return {
      isPlugin: true,
      inject: ['slots'],
      apply,
    }
  },
})