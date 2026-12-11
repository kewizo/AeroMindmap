#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// 用法：npm run bump -- 1.0.11
// 唯一版本源为 package.json 的 version，本脚本把它同步到其余所有出现版本的位置并校验。

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = {
  pkg: path.join(root, 'package.json'),
  lock: path.join(root, 'package-lock.json'),
  workflow: path.join(root, '.github/workflows/android.yml'),
  gradle: path.join(root, 'android/app/build.gradle'),
  readme: path.join(root, 'README.md'),
}

const next = String(process.argv[2] || '').trim()
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(next)) {
  console.error('用法：npm run bump -- <版本号>，例如 npm run bump -- 1.0.11')
  process.exit(1)
}

const read = (file) => readFileSync(file, 'utf8')
const writeIfChanged = (file, content) => {
  if (read(file) !== content) writeFileSync(file, content)
}

// package.json：版本唯一来源
const pkg = JSON.parse(read(files.pkg))
const prev = pkg.version
pkg.version = next
writeIfChanged(files.pkg, `${JSON.stringify(pkg, null, 2)}\n`)

// package-lock.json：根版本 + packages[""] 版本
const lock = JSON.parse(read(files.lock))
lock.version = next
if (!lock.packages || !lock.packages['']) {
  console.error('package-lock.json 缺少 packages[""] 根条目，无法同步版本')
  process.exit(1)
}
lock.packages[''].version = next
writeIfChanged(files.lock, `${JSON.stringify(lock, null, 2)}\n`)

// GitHub Actions：APP_VERSION
const workflow = read(files.workflow)
if (!/APP_VERSION:\s*'[^']*'/.test(workflow)) {
  console.error('.github/workflows/android.yml 中未找到 APP_VERSION')
  process.exit(1)
}
writeIfChanged(
  files.workflow,
  workflow.replace(/(APP_VERSION:\s*')[^']*(')/g, `$1${next}$2`)
)

// Android Gradle：版本回退值
const gradle = read(files.gradle)
const gradlePattern = /(System\.getenv\("AEROMINDMAP_VERSION_NAME"\)\s*\?:\s*")[^"]*(")/
const gradleUpdated = gradle.replace(gradlePattern, `$1${next}$2`)
if (!gradlePattern.test(gradle) || gradleUpdated === gradle && !gradle.includes(next)) {
  console.error('android/app/build.gradle 中未找到版本回退值')
  process.exit(1)
}
writeIfChanged(files.gradle, gradleUpdated)

// README：只更新版本说明所在行，避免误改正文里其它数字
const readme = read(files.readme)
const readmeUpdated = readme
  .split('\n')
  .map((line) => {
    if (!/versionName|APP_VERSION/.test(line) || !line.includes(prev)) return line
    return line.split(prev).join(next)
  })
  .join('\n')
writeIfChanged(files.readme, readmeUpdated)

// 校验：重新读盘，逐项对比
const readPkg = JSON.parse(read(files.pkg))
const readLock = JSON.parse(read(files.lock))
const readWorkflow = read(files.workflow)
const readGradle = read(files.gradle)
const readReadme = read(files.readme)

const workflowMatch = readWorkflow.match(/APP_VERSION:\s*'([^']*)'/)
const gradleMatch = readGradle.match(
  /System\.getenv\("AEROMINDMAP_VERSION_NAME"\)\s*\?:\s*"([^"]*)"/
)
const readmeVersions = readReadme
  .split('\n')
  .filter((line) => /versionName|APP_VERSION/.test(line))
  .flatMap((line) => [...line.matchAll(/`(\d+\.\d+\.\d+)`/g)].map((match) => match[1]))

const entries = [
  ['package.json', readPkg.version],
  ['package-lock.json version', readLock.version],
  ['package-lock.json packages[""]', readLock.packages?.['']?.version],
  ['.github/workflows/android.yml APP_VERSION', workflowMatch?.[1]],
  ['android/app/build.gradle 回退值', gradleMatch?.[1]],
  ...(readmeVersions.length
    ? readmeVersions.map((value, index) => [`README.md 版本说明 #${index + 1}`, value])
    : [['README.md 版本说明', undefined]]),
]

console.log(`版本同步目标：${next}（原 ${prev}）`)
let failed = false
for (const [name, value] of entries) {
  const ok = value === next
  if (!ok) failed = true
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}: ${value ?? '(未找到)'}`)
}

if (failed) {
  console.error('版本不一致：请检查上述 FAIL 项')
  process.exit(1)
}
console.log('全部位置版本一致。')
