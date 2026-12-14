// User-run offline tests: node --test tests/windows-updater.test.mjs
// Exercises Windows elevation detection, installer args, spawn failure guards and pending attempt checks.
import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { join } from 'node:path'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const updaterScript = new Script(ts.transpileModule(
  readSource('../src/main/updater.ts'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText)
const macSelector = {}
new Script(ts.transpileModule(
  readSource('../src/shared/macos-release.ts'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText).runInNewContext({ exports: macSelector })

function readSource(relativePath) {
  return fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8')
}

function loadUpdater({ currentVersion = '0.1.271' } = {}) {
  const api = {}
  const statuses = []
  let persisted = ''
  const electron = {
    app: { isPackaged: true, getVersion: () => currentVersion, quit() {} },
    autoUpdater: { emit() {} },
    session: { fromPartition: () => ({ fetch: async () => { throw new Error('unexpected network') } }) },
    shell: { openExternal: async () => {} }
  }
  updaterScript.runInNewContext({
    exports: api,
    process: {
      platform: 'win32',
      pid: process.pid,
      env: {},
      execPath: 'C:\\Program Files\\Web2Term\\Web2Term.exe',
      resourcesPath: 'C:\\Program Files\\Web2Term\\resources'
    },
    AbortSignal,
    Buffer,
    console: { warn() {}, error() {}, info() {} },
    setImmediate,
    setInterval,
    require: name => ({
      electron,
      'electron-updater': { autoUpdater: {} },
      '../shared/macos-release': macSelector,
      'node:child_process': childProcess,
      'node:crypto': crypto,
      'node:fs': fs,
      'node:path': path
    })[name]
  })
  api.setUpdaterBroadcast(status => statuses.push({ ...status }))
  api.setPendingUpdateAttemptStore({
    read: () => persisted || undefined,
    write: value => { persisted = value }
  })
  return { api, statuses, getPersisted: () => persisted, setPersisted: value => { persisted = value } }
}

const flushImmediate = () => new Promise(resolve => setImmediate(resolve))

test('appGuidFromId matches electron-builder UUIDv5', () => {
  const { api } = loadUpdater()
  assert.equal(api.appGuidFromId(), '2b970f4a-e831-50ea-8643-640030f32420')
})

test('parseRegistryInstallLocation and normalizeWindowsPath handle quoted and slash paths', () => {
  const { api } = loadUpdater()
  const out = '\r\nHKEY_LOCAL_MACHINE\\Software\\2b970f4a-e831-50ea-8643-640030f32420\r\n    InstallLocation    REG_SZ    C:\\Program Files\\Web2Term\\\r\n'
  assert.equal(api.parseRegistryInstallLocation(out), 'C:\\Program Files\\Web2Term\\')
  assert.equal(api.normalizeWindowsPath('"C:/Program Files/Web2Term/"'), 'c:\\program files\\web2term')
  assert.equal(api.normalizeWindowsPath('C:\\'), 'c:\\')
})

test('isDirectoryWritable creates and cleans up its temporary probe file', () => {
  const { api } = loadUpdater()
  const dir = mkdtempSync(join(tmpdir(), 'w2t-updater-probe-'))
  try {
    assert.equal(api.isDirectoryWritable(dir), true)
    assert.deepEqual(readdirSync(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('inspectWindowsInstallTarget classifies per-user, per-machine and unwritable custom installs', async () => {
  const { api } = loadUpdater()
  const perUser = await api.inspectWindowsInstallTarget(
    'C:\\Users\\alice\\AppData\\Local\\Programs\\Web2Term\\Web2Term.exe',
    {
      checkWritable: () => true,
      queryLocation: async hive => hive === 'HKCU' ? 'C:\\Users\\alice\\AppData\\Local\\Programs\\Web2Term' : null
    }
  )
  assert.deepEqual(structuredClone(perUser), {
    installDir: 'C:\\Users\\alice\\AppData\\Local\\Programs\\Web2Term',
    writable: true,
    isPerMachine: false,
    hasRegistryMatch: true,
    needsElevation: false
  })

  const perMachine = await api.inspectWindowsInstallTarget(
    'C:\\Program Files\\Web2Term\\Web2Term.exe',
    {
      checkWritable: () => false,
      queryLocation: async hive => hive === 'HKLM' ? 'C:\\Program Files\\Web2Term\\' : null
    }
  )
  assert.equal(perMachine.isPerMachine, true)
  assert.equal(perMachine.hasRegistryMatch, true)
  assert.equal(perMachine.needsElevation, true)

  const perMachineWritable = await api.inspectWindowsInstallTarget(
    'D:\\Web2Term\\Web2Term.exe',
    {
      checkWritable: () => true,
      queryLocation: async hive => hive === 'HKLM' ? 'D:\\Web2Term' : null
    }
  )
  assert.equal(perMachineWritable.isPerMachine, true)
  assert.equal(perMachineWritable.needsElevation, true)

  const customUnwritable = await api.inspectWindowsInstallTarget(
    'D:\\Locked\\Web2Term\\Web2Term.exe',
    {
      checkWritable: () => false,
      queryLocation: async () => null
    }
  )
  assert.equal(customUnwritable.isPerMachine, false)
  assert.equal(customUnwritable.hasRegistryMatch, false)
  assert.equal(customUnwritable.needsElevation, true)
})

test('buildWindowsInstallerArgs adds /allusers only for per-machine and omits /D= when registry matches', () => {
  const { api } = loadUpdater()
  assert.deepEqual(structuredClone(api.buildWindowsInstallerArgs({
    installDir: 'C:\\Program Files\\Web2Term',
    isPerMachine: true,
    hasRegistryMatch: true
  })), ['--updated', '/allusers'])
  assert.deepEqual(structuredClone(api.buildWindowsInstallerArgs({
    installDir: 'C:\\Users\\alice\\AppData\\Local\\Programs\\Web2Term',
    isPerMachine: false,
    hasRegistryMatch: true
  })), ['--updated'])
  assert.deepEqual(structuredClone(api.buildWindowsInstallerArgs({
    installDir: 'D:\\Locked\\Web2Term',
    isPerMachine: false,
    hasRegistryMatch: false
  })), ['--updated', '/D=D:\\Locked\\Web2Term'])
})

test('runWindowsInstaller uses elevate.exe for per-machine installs and quits only after spawn confirms', async () => {
  const { api, getPersisted } = loadUpdater()
  const events = []
  const result = await api.runWindowsInstaller('C:\\cache\\Web2Term-Setup-0.1.272.exe', '0.1.272', {
    fileExists: () => true,
    inspectTarget: async () => ({
      installDir: 'C:\\Program Files\\Web2Term',
      writable: false,
      isPerMachine: true,
      hasRegistryMatch: true,
      needsElevation: true
    }),
    spawnCommand: async (command, args) => {
      events.push(['spawn', command, args])
    },
    emitBeforeQuitForUpdate: () => events.push(['before-quit-for-update']),
    quitApp: () => events.push(['quit']),
    resourcesPath: 'C:\\Program Files\\Web2Term\\resources',
    currentVersion: '0.1.271'
  })
  assert.equal(result.ok, true)
  const attempt = JSON.parse(getPersisted())
  assert.equal(attempt.previousVersion, '0.1.271')
  assert.equal(attempt.targetVersion, '0.1.272')
  assert.equal(attempt.elevated, true)
  assert.equal(attempt.isPerMachine, true)
  await flushImmediate()
  assert.deepEqual(structuredClone(events), [
    ['spawn', 'C:\\Program Files\\Web2Term\\resources\\elevate.exe', ['C:\\cache\\Web2Term-Setup-0.1.272.exe', '--updated', '/allusers']],
    ['before-quit-for-update'],
    ['quit']
  ])
})

test('runWindowsInstaller retries with elevate.exe on EACCES before quitting', async () => {
  const { api, getPersisted } = loadUpdater()
  const calls = []
  let quitCount = 0
  const result = await api.runWindowsInstaller('C:\\cache\\Web2Term-Setup-0.1.272.exe', '0.1.272', {
    fileExists: () => true,
    inspectTarget: async () => ({
      installDir: 'D:\\Web2Term',
      writable: true,
      isPerMachine: false,
      hasRegistryMatch: true,
      needsElevation: false
    }),
    spawnCommand: async (command, args) => {
      calls.push([command, args])
      if (calls.length === 1) {
        const error = new Error('permission denied')
        error.code = 'EACCES'
        throw error
      }
    },
    emitBeforeQuitForUpdate: () => {},
    quitApp: () => { quitCount += 1 },
    resourcesPath: 'D:\\Web2Term\\resources',
    currentVersion: '0.1.271'
  })
  assert.equal(result.ok, true)
  assert.equal(JSON.parse(getPersisted()).elevated, true)
  assert.deepEqual(structuredClone(calls), [
    ['C:\\cache\\Web2Term-Setup-0.1.272.exe', ['--updated']],
    ['D:\\Web2Term\\resources\\elevate.exe', ['C:\\cache\\Web2Term-Setup-0.1.272.exe', '--updated']]
  ])
  await flushImmediate()
  assert.equal(quitCount, 1)
})

test('runWindowsInstaller reports error and never quits when elevate.exe is missing or spawn fails', async () => {
  const { api, statuses, getPersisted } = loadUpdater()
  let quitCount = 0
  const result = await api.runWindowsInstaller('C:\\cache\\Web2Term-Setup-0.1.272.exe', '0.1.272', {
    fileExists: filePath => !filePath.endsWith('elevate.exe'),
    inspectTarget: async () => ({
      installDir: 'C:\\Program Files\\Web2Term',
      writable: false,
      isPerMachine: true,
      hasRegistryMatch: true,
      needsElevation: true
    }),
    spawnCommand: async () => { throw new Error('should not spawn') },
    emitBeforeQuitForUpdate: () => {},
    quitApp: () => { quitCount += 1 },
    resourcesPath: 'C:\\Program Files\\Web2Term\\resources',
    currentVersion: '0.1.271'
  })
  assert.equal(result.ok, false)
  assert.equal(getPersisted(), '')
  assert.equal(statuses.at(-1).phase, 'error')
  assert.match(statuses.at(-1).message, /管理员/)
  await flushImmediate()
  assert.equal(quitCount, 0)
})

test('verifyPendingUpdateAttempt surfaces unchanged versions once and clears succeeded upgrades', () => {
  const failed = loadUpdater({ currentVersion: '0.1.271' })
  failed.setPersisted(JSON.stringify({
    previousVersion: '0.1.271',
    targetVersion: '0.1.272',
    installerPath: 'C:\\cache\\Web2Term-Setup-0.1.272.exe',
    elevated: true,
    isPerMachine: true,
    attemptedAt: Date.now()
  }))
  const attempt = failed.api.verifyPendingUpdateAttempt('0.1.271')
  assert.equal(attempt.targetVersion, '0.1.272')
  assert.equal(failed.getPersisted(), '')
  assert.equal(failed.statuses.at(-1).phase, 'error')
  assert.match(failed.statuses.at(-1).message, /0\.1\.272/)
  assert.match(failed.statuses.at(-1).message, /0\.1\.271/)
  assert.equal(failed.api.verifyPendingUpdateAttempt('0.1.271'), null)

  const upgraded = loadUpdater({ currentVersion: '0.1.272' })
  upgraded.setPersisted(JSON.stringify({
    previousVersion: '0.1.271',
    targetVersion: '0.1.272',
    installerPath: 'C:\\cache\\Web2Term-Setup-0.1.272.exe',
    elevated: true,
    isPerMachine: true,
    attemptedAt: Date.now()
  }))
  assert.equal(upgraded.api.verifyPendingUpdateAttempt('0.1.272'), null)
  assert.equal(upgraded.getPersisted(), '')
  assert.deepEqual(upgraded.statuses, [])

  const corrupt = loadUpdater({ currentVersion: '0.1.271' })
  corrupt.setPersisted('{bad json')
  assert.equal(corrupt.api.verifyPendingUpdateAttempt('0.1.271'), null)
  assert.equal(corrupt.getPersisted(), '')
})
