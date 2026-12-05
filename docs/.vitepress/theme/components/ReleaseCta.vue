<script setup>
import { computed } from 'vue'
import { useData, withBase } from 'vitepress'

const { theme } = useData()

const version = computed(() => theme.value.version || 'dev')
const versionDate = computed(() => theme.value.versionDate || '')
const releases = computed(() => theme.value.releases || 'https://github.com/ikkjz/aurora-kernel/releases')
const prerelease = computed(() => version.value.includes('-'))
</script>

<template>
  <section class="release-card">
    <span class="release-orb release-orb--one" aria-hidden="true"></span>
    <span class="release-orb release-orb--two" aria-hidden="true"></span>

    <div class="release-copy">
      <span class="release-kicker">
        {{ prerelease ? 'PRE-RELEASE' : 'LATEST RELEASE' }}
        <template v-if="versionDate"> · {{ versionDate }}</template>
      </span>
      <h2>从安装包开始，或者直接读源码</h2>
      <p>
        Windows 安装包、macOS DMG 与 iOS 未签名 IPA 都由 GitHub Actions 构建。想先理解它如何工作，
        可以从渲染流水线、架构和测试文档开始。
      </p>
      <div class="release-actions">
        <a class="release-btn release-btn--primary" :href="releases" target="_blank" rel="noreferrer">
          打开 GitHub Releases <span aria-hidden="true">↗</span>
        </a>
        <a class="release-btn" :href="withBase('/guide/install')">
          阅读安装指南 <span aria-hidden="true">→</span>
        </a>
      </div>
    </div>

    <div class="release-assets">
      <span class="release-assets-label">当前版本</span>
      <strong>v{{ version }}</strong>
      <code>Aurora-Setup-{{ version }}-x64.exe</code>
      <code>Aurora-macos.dmg</code>
      <code>Aurora-iOS-unsigned.ipa</code>
      <small v-if="prerelease">预发布版本：版本号包含 “-”，GitHub Release 会标记为 Pre-release。</small>
      <small v-else>版本号与 Release 正文以仓库 changelog 为准。</small>
    </div>
  </section>
</template>

<style scoped>
.release-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(260px, 0.8fr);
  gap: 34px;
  align-items: center;
  overflow: hidden;
  padding: 38px;
  border: 1px solid var(--aurora-border-strong);
  border-radius: 30px;
  background:
    linear-gradient(135deg, var(--aurora-fill-strong), transparent 52%),
    var(--aurora-glass-strong);
  box-shadow: var(--aurora-shadow-strong);
  backdrop-filter: blur(22px) saturate(160%);
}

.release-orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(4px);
  pointer-events: none;
}

.release-orb--one {
  top: -110px;
  right: 28%;
  width: 260px;
  height: 260px;
  background: radial-gradient(circle, rgba(104, 140, 255, 0.28), transparent 68%);
}

.release-orb--two {
  right: -90px;
  bottom: -120px;
  width: 300px;
  height: 300px;
  background: radial-gradient(circle, rgba(78, 214, 200, 0.2), transparent 68%);
}

.release-copy {
  position: relative;
  z-index: 1;
}

.release-kicker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--vp-c-brand-1);
  font-family: var(--aurora-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
}

.release-copy h2 {
  margin: 14px 0 12px;
  font-size: clamp(26px, 4vw, 38px);
  line-height: 1.2;
  letter-spacing: -0.03em;
}

.release-copy p {
  max-width: 580px;
  margin: 0;
  color: var(--vp-c-text-2);
  line-height: 1.8;
}

.release-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 24px;
}

.release-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 11px 18px;
  border: 1px solid var(--aurora-border-strong);
  border-radius: 12px;
  background: var(--aurora-surface);
  color: var(--vp-c-text-1);
  font-size: 13px;
  font-weight: 650;
  text-decoration: none;
  transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
}

.release-btn:hover {
  transform: translateY(-1px);
  border-color: var(--vp-c-brand-1);
}

.release-btn--primary {
  border-color: transparent;
  background: var(--aurora-gradient);
  color: #fff;
  box-shadow: 0 12px 30px rgba(70, 110, 240, 0.28);
}

.release-btn--primary:hover {
  box-shadow: 0 16px 38px rgba(70, 110, 240, 0.38);
}

.release-assets {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 22px;
  border: 1px solid var(--aurora-border);
  border-radius: 20px;
  background: var(--aurora-surface);
}

.release-assets-label {
  color: var(--vp-c-text-3);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.release-assets strong {
  margin-bottom: 4px;
  font-size: 34px;
  line-height: 1;
  letter-spacing: -0.04em;
  background: var(--aurora-gradient-text);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.release-assets code {
  overflow: hidden;
  padding: 7px 10px;
  border: 1px solid var(--aurora-border);
  border-radius: 8px;
  background: var(--aurora-code-bg);
  color: var(--vp-c-text-2);
  font-family: var(--aurora-mono);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.release-assets small {
  margin-top: 4px;
  color: var(--vp-c-text-3);
  font-size: 10.5px;
  line-height: 1.6;
}

@media (max-width: 780px) {
  .release-card {
    grid-template-columns: 1fr;
    gap: 24px;
    padding: 26px;
  }
}
</style>