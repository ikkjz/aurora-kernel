import { readFileSync } from 'node:fs'

const changelogUrl = new URL('../../changelog/changelog.md', import.meta.url)

let version = 'dev'
let versionDate = ''

try {
  const changelog = readFileSync(changelogUrl, 'utf8')
  const match = changelog.match(/^##\s*\[([^\]]+)\]\s*-\s*(\d{4}-\d{2}-\d{2})/m)
  if (match) {
    version = match[1]
    versionDate = match[2]
  }
} catch (error) {
  console.warn(`[aurora-docs] 无法读取 changelog：${error.message}`)
}

export { version, versionDate }