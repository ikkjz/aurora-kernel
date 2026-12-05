import { defineConfig } from 'vitepress'
import { version, versionDate } from './version.mjs'

const repo = 'https://github.com/ikkjz/aurora-kernel'
const releases = `${repo}/releases`
const issues = `${repo}/issues`

const rawBase = process.env.DOCS_BASE || '/aurora-kernel/'
const withLeadingSlash = rawBase.startsWith('/') ? rawBase : `/${rawBase}`
const base = withLeadingSlash.endsWith('/') ? withLeadingSlash : `${withLeadingSlash}/`

const description =
  'Aurora 是一个面向学习、实验与工程验证的浏览器项目：包含 Windows、macOS、iOS 原生外壳，以及从 HTML 解析、CSS 级联、盒树布局到 Canvas 绘制的自研渲染内核。'

export default defineConfig({
  lang: 'zh-CN',
  title: 'Aurora',
  titleTemplate: ':title · Aurora 浏览器与内核',
  description,
  base,
  appearance: 'dark',
  cleanUrls: false,
  lastUpdated: true,
  srcExclude: ['README.md'],
  head: [
    ['link', { rel: 'icon', type: 'image/png', href: `${base}aurora-logo.png` }],
    ['link', { rel: 'apple-touch-icon', href: `${base}aurora-logo.png` }],
    ['meta', { name: 'theme-color', content: '#060a14' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'Aurora 浏览器与内核' }],
    ['meta', { property: 'og:title', content: 'Aurora · 把浏览器拆开给你看' }],
    ['meta', { property: 'og:description', content: description }],
    [
      'meta',
      {
        property: 'og:image',
        content: 'https://raw.githubusercontent.com/ikkjz/aurora-kernel/main/assets/aurora-logo.png'
      }
    ],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }]
  ],
  markdown: {
    image: {
      lazyLoading: true
    }
  },
  themeConfig: {
    logo: '/aurora-logo.png',
    siteTitle: 'Aurora',
    version,
    versionDate,
    repo,
    releases,
    issues,
    nav: [
      { text: '安装', link: '/guide/install' },
      { text: '配置', link: '/guide/configure' },
      { text: '开发者', link: '/develop/architecture', activeMatch: '^/develop/' },
      { text: '更新日志', link: '/changelog' }
    ],
    sidebar: {
      '/guide/': [
        {
          text: '开始使用',
          items: [
            { text: '安装 Aurora', link: '/guide/install' },
            { text: '配置 Aurora', link: '/guide/configure' },
            { text: '内置页面与自研内核', link: '/guide/internal-pages' }
          ]
        },
        {
          text: '参考',
          items: [
            { text: '更新日志', link: '/changelog' },
            { text: '安全策略', link: `${repo}/blob/main/SECURITY.md` }
          ]
        }
      ],
      '/develop/': [
        {
          text: '开发者文档',
          items: [
            { text: '架构总览', link: '/develop/architecture' },
            { text: '从源码构建', link: '/develop/build' },
            { text: '测试与自检', link: '/develop/testing' },
            { text: '版本与发布', link: '/develop/release' },
            { text: '参与共建', link: '/develop/contributing' }
          ]
        },
        {
          text: '项目资源',
          items: [
            { text: '项目摘要', link: `${repo}/blob/main/PROJECT_SUMMARY.md` },
            { text: 'UI 路线图', link: `${repo}/blob/main/UI-ROADMAP.md` },
            { text: 'M5 验收报告', link: `${repo}/blob/main/M5-REPORT.md` }
          ]
        }
      ]
    },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: {
      pattern: `${repo}/edit/main/docs/:path`,
      text: '在 GitHub 编辑此页'
    },
    lastUpdated: {
      text: '最后更新',
      formatOptions: {
        dateStyle: 'medium'
      }
    },
    outline: {
      level: [2, 3],
      label: '本页目录'
    },
    docFooter: {
      prev: '上一篇',
      next: '下一篇'
    },
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '外观',
    lightModeSwitchLabel: '外观',
    skipToContentLabel: '跳到正文',
    externalLinkIcon: true,
    footer: {
      message: '基于 GPL-3.0 许可证发布 · 自研内核仍在持续补齐 Web 标准',
      copyright: 'Copyright © 2026 Aurora Kernel'
    },
    search: {
      provider: 'local',
      options: {
        translations: {
          button: {
            buttonText: '搜索文档',
            buttonAriaLabel: '搜索文档'
          },
          modal: {
            noResultsText: '没有找到结果',
            resetButtonTitle: '清除查询',
            footer: {
              selectText: '选择',
              navigateText: '切换',
              closeText: '关闭'
            }
          }
        }
      }
    }
  }
})