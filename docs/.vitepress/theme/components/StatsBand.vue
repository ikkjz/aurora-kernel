<script setup>
import { withBase } from 'vitepress'

const stats = [
  {
    value: '3',
    label: '平台外壳',
    note: 'Windows · macOS · iOS'
  },
  {
    value: '6',
    label: '外观主题',
    note: '含两套液态玻璃与极光'
  },
  {
    value: '7',
    label: '默认存活页面',
    note: '50 标签压力测试中 43 个休眠'
  },
  {
    value: '43/63',
    label: 'WPT 静态用例',
    note: '2026-12-04 · macOS 自检'
  }
]
</script>

<template>
  <div class="stats-band">
    <div v-for="stat in stats" :key="stat.label" class="stats-item">
      <strong>{{ stat.value }}</strong>
      <span class="stats-label">{{ stat.label }}</span>
      <small>{{ stat.note }}</small>
    </div>
    <p class="stats-note">
      数据来自 macOS M5 自检与固定用例集，不等同于正式性能或兼容性认证。
      <a :href="withBase('/develop/testing')">查看测试口径 →</a>
    </p>
  </div>
</template>

<style scoped>
.stats-band {
  position: relative;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 1px;
  overflow: hidden;
  border: 1px solid var(--aurora-border);
  border-radius: 24px;
  background: var(--aurora-line);
  box-shadow: var(--aurora-shadow);
}

.stats-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 132px;
  padding: 24px 22px 20px;
  background: var(--aurora-glass);
  backdrop-filter: blur(18px);
}

.stats-item strong {
  font-size: clamp(30px, 4vw, 42px);
  font-weight: 750;
  line-height: 1;
  letter-spacing: -0.04em;
  background: var(--aurora-gradient-text);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.stats-label {
  margin-top: 6px;
  color: var(--vp-c-text-1);
  font-size: 14px;
  font-weight: 650;
}

.stats-item small {
  color: var(--vp-c-text-3);
  font-size: 11px;
  line-height: 1.5;
}

.stats-note {
  grid-column: 1 / -1;
  margin: 0;
  padding: 12px 20px;
  background: var(--aurora-glass);
  color: var(--vp-c-text-3);
  font-size: 11px;
  text-align: center;
}

.stats-note a {
  color: var(--vp-c-brand-1);
  font-weight: 600;
  text-decoration: none;
}

.stats-note a:hover {
  text-decoration: underline;
}

@media (max-width: 760px) {
  .stats-band {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .stats-item {
    min-height: 112px;
    padding: 18px;
  }
}
</style>