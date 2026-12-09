import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { editWindowsDevelopmentExecutable } from './windows-executable-resources.mjs'

if (process.platform === 'win32') {
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const output = join(root, 'out', 'portable-launcher', 'Web2Term.exe')
  mkdirSync(dirname(output), { recursive: true })
  execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w -H=windowsgui', '-o', output, '.'], {
    cwd: join(root, 'native', 'portable-launcher'), stdio: 'inherit', windowsHide: true,
    env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0', GOTOOLCHAIN: 'local', GOPROXY: 'off', GOWORK: 'off' }
  })
  writeFileSync(output, editWindowsDevelopmentExecutable(readFileSync(output), readFileSync(join(root, 'build', 'icon.ico')), 'Web2Term Portable', 'Web2Term.exe'))
}
