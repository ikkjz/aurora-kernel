<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'

const stages = [
  {
    key: 'html',
    label: 'HTML',
    title: '解析 HTML，建立 DOM',
    file: 'js/html-parser.js',
    summary: '把 HTML 源码拆成标签、属性与文本节点，构建 Aurora 自己的文档树。',
    points: [
      '词法分析与栈式 DOM 构建，处理基础容错、实体解码与序列化',
      '保留文本、注释与属性节点，供后续选择器与样式计算使用',
      '页面脚本在沙箱中执行后，DOM 快照会重新序列化并再次进入流水线'
    ],
    wasm: ''
  },
  {
    key: 'css',
    label: 'CSS',
    title: '解析规则，匹配选择器',
    file: 'js/css-parser.js · js/selectors.js',
    summary: '把样式表拆成规则与声明，并按选择器把规则映射到文档节点。',
    points: [
      '支持媒体查询、外链样式、@font-face、简写与常见 CSS 单位',
      '选择器覆盖组合器、属性、结构伪类与 :not() / :is() / :has()',
      '规则索引按标签、类与 ID 建表，避免每次匹配都全量扫描'
    ],
    wasm: 'CSS 解析 / 媒体查询 / 选择器'
  },
  {
    key: 'cascade',
    label: 'Cascade',
    title: '级联、继承与计算样式',
    file: 'js/style.js',
    summary: '按来源、特异性与书写顺序解决冲突，再把相对值算成可布局的计算值。',
    points: [
      '处理 !important、内联样式、继承、CSS 变量与简写展开',
      '支持 calc() / min() / max() / clamp() 等数学函数',
      '生成每个盒子的计算样式，供布局阶段读取'
    ],
    wasm: '部分样式级联'
  },
  {
    key: 'layout',
    label: 'Layout',
    title: '构建盒树，计算几何',
    file: 'js/layout.js',
    summary: '把带样式的节点变成盒树，并计算每个盒子的位置、尺寸与换行。',
    points: [
      '块级、行内、行内块、浮动、清除与绝对/固定定位',
      'Flex、Grid、表格、滚动容器与文本换行、对齐、省略号',
      '输出可命中测试的盒树，供交互、滚动与开发者面板使用'
    ],
    wasm: '块 / Flex / 行内 / 表格布局'
  },
  {
    key: 'paint',
    label: 'Paint',
    title: '生成 Display List，绘制到 Canvas',
    file: 'js/paint.js',
    summary: '把盒树转换成绘制指令，在 Canvas 2D 上完成背景、文本、图片与效果。',
    points: [
      '背景、边框、渐变、阴影、圆角、裁剪与内联 SVG',
      '文本、图片、表单控件、滚动条与检查高亮',
      '可执行 WASM 侧生成的 Display List，并支持分带渐进绘制'
    ],
    wasm: 'Display List'
  }
]

const active = ref(0)
const paused = ref(false)
const pinned = ref(false)
const activeStage = computed(() => stages[active.value])

let timer = null

function stopTimer() {
  if (timer) {
    window.clearInterval(timer)
    timer = null
  }
}

function startTimer() {
  if (typeof window === 'undefined') return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  stopTimer()
  timer = window.setInterval(() => {
    if (!paused.value) active.value = (active.value + 1) % stages.length
  }, 3600)
}

function select(index) {
  active.value = index
  pinned.value = true
  paused.value = true
  stopTimer()
}

function pause() {
  paused.value = true
}

function resume() {
  paused.value = pinned.value
}

function onKeydown(event) {
  const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown'
  const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp'
  if (!forward && !backward) return

  event.preventDefault()
  const next = (active.value + (forward ? 1 : -1) + stages.length) % stages.length
  active.value = next
  pinned.value = true
  paused.value = true
  stopTimer()

  const tabs = event.currentTarget.querySelectorAll('[role="tab"]')
  tabs[next]?.focus()
}

onMounted(startTimer)
onUnmounted(stopTimer)
</script>

<template>
  <div
    class="pipeline-shell"
    @mouseenter="pause"
    @mouseleave="resume"
    @focusin="pause"
    @focusout="resume"
  >
    <div class="pipeline-tabs" role="tablist" aria-label="渲染流水线阶段" @keydown="onKeydown">
      <span class="pipeline-line" aria-hidden="true"></span>
      <button
        v-for="(stage, index) in stages"
        :id="`pipeline-tab-${stage.key}`"
        :key="stage.key"
        class="pipeline-tab"
        :class="{ 'is-active': index === active }"
        type="button"
        role="tab"
        :aria-selected="index === active"
        :aria-controls="`pipeline-panel-${stage.key}`"
        :tabindex="index === active ? 0 : -1"
        @click="select(index)"
      >
        <span class="pipeline-step">{{ String(index + 1).padStart(2, '0') }}</span>
        <span class="pipeline-tab-copy">
          <span class="pipeline-tab-label">{{ stage.label }}</span>
          <span class="pipeline-tab-file">{{ stage.file }}</span>
        </span>
      </button>
      <p class="pipeline-autoplay">
        <span class="pipeline-dot" aria-hidden="true"></span>
        {{ pinned ? '点击阶段查看细节' : '自动演示中，悬停暂停' }}
      </p>
    </div>

    <Transition name="pipeline-fade" mode="out-in">
      <article
        :id="`pipeline-panel-${activeStage.key}`"
        :key="activeStage.key"
        class="pipeline-detail"
        role="tabpanel"
        :aria-labelledby="`pipeline-tab-${activeStage.key}`"
        tabindex="0"
      >
        <div class="pipeline-meta">
          <span>STEP {{ String(active + 1).padStart(2, '0') }} / {{ String(stages.length).padStart(2, '0') }}</span>
          <code>{{ activeStage.file }}</code>
        </div>
        <h3>{{ activeStage.title }}</h3>
        <p class="pipeline-summary">{{ activeStage.summary }}</p>
        <ul class="pipeline-points">
          <li v-for="point in activeStage.points" :key="point">{{ point }}</li>
        </ul>
        <div class="pipeline-tags">
          <span v-if="activeStage.wasm" class="pipeline-tag pipeline-tag--wasm">WASM · {{ activeStage.wasm }}</span>
          <span class="pipeline-tag">JavaScript 基线</span>
          <span class="pipeline-tag">可测量</span>
        </div>
      </article>
    </Transition>
  </div>
</template>

<style scoped>
.pipeline-shell {
  display: grid;
  grid-template-columns: minmax(0, 0.92fr) minmax(0, 1.08fr);
  gap: 18px;
  align-items: stretch;
}

.pipeline-tabs {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 18px;
  border: 1px solid var(--aurora-border);
  border-radius: 24px;
  background: var(--aurora-glass);
  box-shadow: var(--aurora-shadow);
  backdrop-filter: blur(18px) saturate(150%);
}

.pipeline-line {
  position: absolute;
  top: 48px;
  bottom: 76px;
  left: 43px;
  width: 1px;
  background: linear-gradient(180deg, transparent, var(--aurora-line-strong) 12%, var(--aurora-line-strong) 88%, transparent);
}

.pipeline-tab {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 12px 14px;
  border: 1px solid transparent;
  border-radius: 16px;
  background: transparent;
  color: var(--vp-c-text-2);
  text-align: left;
  cursor: pointer;
  transition: background 0.22s ease, border-color 0.22s ease, transform 0.22s ease;
}

.pipeline-tab:hover {
  background: var(--aurora-fill);
  border-color: var(--aurora-border);
}

.pipeline-tab.is-active {
  background: var(--aurora-fill-strong);
  border-color: var(--aurora-border-strong);
  color: var(--vp-c-text-1);
  box-shadow: inset 0 1px 0 var(--aurora-edge), 0 10px 28px rgba(40, 80, 180, 0.12);
  transform: translateX(2px);
}

.pipeline-step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 30px;
  height: 30px;
  border: 1px solid var(--aurora-border);
  border-radius: 50%;
  background: var(--aurora-surface);
  color: var(--vp-c-text-3);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.pipeline-tab.is-active .pipeline-step {
  border-color: transparent;
  background: var(--aurora-gradient);
  color: #fff;
  box-shadow: 0 0 0 4px var(--aurora-glow), 0 6px 18px rgba(80, 120, 255, 0.32);
}

.pipeline-tab-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.pipeline-tab-label {
  font-size: 15px;
  font-weight: 650;
  color: inherit;
}

.pipeline-tab-file {
  overflow: hidden;
  font-family: var(--aurora-mono);
  font-size: 11px;
  color: var(--vp-c-text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pipeline-autoplay {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 4px 0;
  color: var(--vp-c-text-3);
  font-size: 12px;
}

.pipeline-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #4ed6c8;
  box-shadow: 0 0 0 4px rgba(78, 214, 200, 0.14);
  animation: pipeline-pulse 1.8s ease-in-out infinite;
}

.pipeline-detail {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 420px;
  padding: 30px;
  overflow: hidden;
  border: 1px solid var(--aurora-border-strong);
  border-radius: 26px;
  background:
    radial-gradient(90% 70% at 100% 0%, var(--aurora-glow-strong), transparent 62%),
    var(--aurora-glass-strong);
  box-shadow: var(--aurora-shadow-strong);
  backdrop-filter: blur(22px) saturate(160%);
}

.pipeline-detail::after {
  content: '';
  position: absolute;
  right: -60px;
  bottom: -80px;
  width: 240px;
  height: 240px;
  border-radius: 50%;
  background: radial-gradient(circle, var(--aurora-glow-strong), transparent 68%);
  pointer-events: none;
}

.pipeline-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--vp-c-text-3);
  font-family: var(--aurora-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.pipeline-meta code {
  max-width: 62%;
  overflow: hidden;
  padding: 5px 9px;
  border: 1px solid var(--aurora-border);
  border-radius: 999px;
  background: var(--aurora-surface);
  color: var(--vp-c-text-2);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pipeline-detail h3 {
  margin: 26px 0 12px;
  font-size: clamp(24px, 3vw, 32px);
  line-height: 1.25;
  letter-spacing: -0.02em;
}

.pipeline-summary {
  margin: 0;
  color: var(--vp-c-text-2);
  line-height: 1.8;
}

.pipeline-points {
  display: grid;
  gap: 12px;
  margin: 24px 0 0;
  padding: 0;
  list-style: none;
}

.pipeline-points li {
  position: relative;
  padding-left: 20px;
  color: var(--vp-c-text-2);
  font-size: 14px;
  line-height: 1.7;
}

.pipeline-points li::before {
  content: '';
  position: absolute;
  top: 0.65em;
  left: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--aurora-gradient);
  box-shadow: 0 0 0 4px var(--aurora-glow);
}

.pipeline-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: auto;
  padding-top: 26px;
}

.pipeline-tag {
  display: inline-flex;
  align-items: center;
  padding: 5px 10px;
  border: 1px solid var(--aurora-border);
  border-radius: 999px;
  background: var(--aurora-surface);
  color: var(--vp-c-text-2);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.pipeline-tag--wasm {
  border-color: transparent;
  background: var(--aurora-gradient-soft);
  color: var(--vp-c-brand-1);
}

.pipeline-fade-enter-active,
.pipeline-fade-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.pipeline-fade-enter-from,
.pipeline-fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

@keyframes pipeline-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.55; transform: scale(0.82); }
}

@media (max-width: 860px) {
  .pipeline-shell {
    grid-template-columns: 1fr;
  }

  .pipeline-tabs {
    flex-direction: row;
    overflow-x: auto;
    padding: 12px;
    scrollbar-width: thin;
  }

  .pipeline-line {
    display: none;
  }

  .pipeline-tab {
    flex: none;
    width: auto;
    min-width: 150px;
    padding: 10px 12px;
  }

  .pipeline-tab.is-active {
    transform: none;
  }

  .pipeline-autoplay {
    display: none;
  }

  .pipeline-detail {
    min-height: 0;
    padding: 24px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pipeline-dot {
    animation: none;
  }

  .pipeline-fade-enter-active,
  .pipeline-fade-leave-active,
  .pipeline-tab {
    transition: none;
  }
}
</style>