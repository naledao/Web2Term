import { execFileSync } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { extractFile } from '@electron/asar'
import { Arch, build, Platform } from 'electron-builder'

if (process.platform !== 'win32') throw new Error('Build the portable ZIP on Windows.')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
if (!/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)) throw new Error('Invalid Windows portable version.')
const release = resolve('release')
mkdirSync(release, { recursive: true })
const stage = mkdtempSync(join(realpathSync.native(release), '.portable-build-'))
const packaged = join(stage, 'win-unpacked')
const root = join(stage, 'Web2Term')
const apps = join(root, 'App')
const runtime = join(apps, version)
const asset = join(release, `Web2Term-Portable-win-x64-${version}.zip`)
const temporary = join(stage, 'Web2Term.zip')

function installedWindowsRuntime() {
  const require = createRequire(import.meta.url)
  const metadata = require('electron/package.json')
  const dist = join(dirname(require.resolve('electron/package.json')), 'dist')
  if (!existsSync(join(dist, 'version')) ||
      readFileSync(join(dist, 'version'), 'utf8').trim() !== metadata.version ||
      !existsSync(join(dist, 'electron.exe'))) return undefined
  const executable = openSync(join(dist, 'electron.exe'), 'r')
  try {
    const dos = Buffer.alloc(64)
    if (readSync(executable, dos, 0, dos.length, 0) !== dos.length || dos.toString('ascii', 0, 2) !== 'MZ') return undefined
    const header = Buffer.alloc(6)
    if (readSync(executable, header, 0, header.length, dos.readUInt32LE(60)) !== header.length ||
        header.readUInt32LE(0) !== 0x4550 || header.readUInt16LE(4) !== 0x8664) return undefined
    return dist
  } finally { closeSync(executable) }
}

try {
  const electronDist = installedWindowsRuntime()
  await build({
    targets: Platform.WINDOWS.createTarget('dir', Arch.x64),
    config: { directories: { output: stage }, extraMetadata: { web2termDistribution: 'portable', web2termPortableLayout: 1 }, ...(electronDist ? { electronDist } : {}) },
    publish: 'never'
  })
  mkdirSync(apps, { recursive: true })
  renameSync(packaged, runtime)
  if (existsSync(join(runtime, 'Data')) || existsSync(join(runtime, 'Projects'))) throw new Error('Portable package contains workspace data.')
  if (!existsSync(join(runtime, 'Web2Term.exe'))) throw new Error('Portable package is missing the desktop runtime.')
  const metadata = JSON.parse(extractFile(join(runtime, 'resources', 'app.asar'), 'package.json').toString('utf8'))
  if (metadata.web2termDistribution !== 'portable' || metadata.web2termPortableLayout !== 1 || metadata.version !== version) {
    throw new Error('Portable package metadata does not match the build.')
  }
  copyFileSync(join('out', 'portable-launcher', 'Web2Term.exe'), join(root, 'Web2Term.exe'))
  writeFileSync(join(apps, 'current.json'), JSON.stringify({ format: 1, version }) + '\n')
  execFileSync('tar.exe', ['-a', '-c', '-f', temporary, '-C', stage, 'Web2Term'], { stdio: 'inherit' })
  const listing = execFileSync('tar.exe', ['-tf', temporary], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const archived = new Set(listing.trimEnd().split(/\r?\n/).filter(path => !path.endsWith('/')))
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
  const expected = files.filter(file => file.isFile()).map(file => join(file.parentPath, file.name)
    .slice(stage.length + 1).replaceAll('\\', '/'))
  if (archived.size !== expected.length || expected.some(path => !archived.has(path))) {
    throw new Error('Portable ZIP entries do not match the unpacked application.')
  }
  renameSync(temporary, asset)
  copyFileSync(asset, join(release, 'Web2Term-Portable-win-x64.zip'))
} finally {
  if (dirname(realpathSync.native(stage)) === realpathSync.native(release)) rmSync(stage, { recursive: true })
}
