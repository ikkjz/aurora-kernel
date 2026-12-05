<script setup>
import { withBase } from 'vitepress'

const platforms = [
  {
    key: 'windows',
    name: 'Windows',
    meta: 'Windows 10 / 11 · x64',
    stack: 'WPF + WebView2',
    tag: 'EXE 安装包',
    points: [
      'Inno Setup 按用户安装，默认无需管理员权限',
      '需要 Microsoft Edge WebView2 Runtime',
      '开始菜单项与可选桌面快捷方式'
    ],
    link: '/guide/install#windows'
  },
  {
    key: 'macos',
    name: 'macOS',
    meta: 'macOS 11+',
    stack: 'AppKit + WKWebView',
    tag: 'DMG',
    points: [
      'DMG 安装包；ad-hoc 签名，未做公证',
      '多标签 LRU 休眠，默认保留 7 个存活页面',
      '可用 Zig 或 emsdk 构建 WASM 内核'
    ],
    link: '/guide/install#macos'
  },
  {
    key: 'ios',
    name: 'iOS',
    meta: 'iOS 14+',
    stack: 'UIKit + WKWebView',
    tag: '未签名 IPA',
    points: [
      '提供未签名 IPA，侧载前需要自行重签',
      '主要用于外壳与内核链路验证',
      '没有桌面版等价的多标签休眠策略'
    ],
    link: '/guide/install#ios'
  }
]
</script>

<template>
  <div class="platform-grid">
    <article v-for="platform in platforms" :key="platform.key" class="platform-card">
      <div class="platform-head">
        <span class="platform-icon" aria-hidden="true">
          <svg v-if="platform.key === 'windows'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
            <rect x="3.5" y="3.5" width="7.2" height="7.2" rx="1.2" />
            <rect x="13.3" y="3.5" width="7.2" height="7.2" rx="1.2" />
            <rect x="3.5" y="13.3" width="7.2" height="7.2" rx="1.2" />
            <rect x="13.3" y="13.3" width="7.2" height="7.2" rx="1.2" />
          </svg>
          <svg v-else-if="platform.key === 'macos'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
            <rect x="3" y="4.5" width="18" height="12.5" rx="2.2" />
            <path d="M8 20h8M12 17v3" stroke-linecap="round" />
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
            <rect x="7" y="2.8" width="10" height="18.4" rx="2.4" />
            <path d="M10.4 5.1h3.2" stroke-linecap="round" />
            <circle cx="12" cy="18.1" r="0.8" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <span class="platform-tag">{{ platform.tag }}</span>
      </div>

      <h3>{{ platform.name }}</h3>
      <p class="platform-meta">{{ platform.meta }} · {{ platform.stack }}</p>

      <ul class="platform-points">
        <li v-for="point in platform.points" :key="point">{{ point }}</li>
      </ul>

      <a class="platform-link" :href="withBase(platform.link)">
        查看安装步骤 <span aria-hidden="true">→</span>
      </a>
    </article>
  </div>
</template>

<style scoped>
.platform-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.platform-card {
  display: flex;
  flex-direction: column;
  padding: 24px;
  border: 1px solid var(--aurora-border);
  border-radius: 24px;
  background: var(--aurora-glass);
  box-shadow: var(--aurora-shadow);
  backdrop-filter: blur(18px) saturate(150%);
  transition: transform 0.24s ease, border-color 0.24s ease, box-shadow 0.24s ease;
}

.platform-card:hover {
  transform: translateY(-4px);
  border-color: var(--aurora-border-strong);
  box-shadow: var(--aurora-shadow-strong);
}

.platform-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.platform-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: var(--aurora-gradient);
  color: #fff;
  box-shadow: 0 10px 26px rgba(70, 110, 240, 0.28);
}

.platform-icon svg {
  width: 24px;
  height: 24px;
}

.platform-tag {
  padding: 4px 9px;
  border: 1px solid var(--aurora-border);
  border-radius: 999px;
  background: var(--aurora-surface);
  color: var(--vp-c-text-3);
  font-size: 10px;
  font-weight: 650;
}

.platform-card h3 {
  margin: 20px 0 6px;
  font-size: 22px;
  letter-spacing: -0.02em;
}

.platform-meta {
  margin: 0;
  color: var(--vp-c-text-3);
  font-family: var(--aurora-mono);
  font-size: 11px;
  line-height: 1.6;
}

.platform-points {
  display: grid;
  gap: 9px;
  margin: 18px 0 22px;
  padding: 0;
  list-style: none;
}

.platform-points li {
  position: relative;
  padding-left: 16px;
  color: var(--vp-c-text-2);
  font-size: 13px;
  line-height: 1.65;
}

.platform-points li::before {
  content: '';
  position: absolute;
  top: 0.62em;
  left: 0;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--vp-c-brand-1);
  box-shadow: 0 0 0 3px var(--aurora-glow);
}

.platform-link {
  margin-top: auto;
  color: var(--vp-c-brand-1);
  font-size: 13px;
  font-weight: 650;
  text-decoration: none;
}

.platform-link:hover {
  text-decoration: underline;
}

@media (max-width: 900px) {
  .platform-grid {
    grid-template-columns: 1fr;
  }
}
</style>