import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import ts from 'typescript'

function load(path, dependencies = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  const exports = {}
  new Script(outputText).runInNewContext({ exports, Buffer, require(name) {
    if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected dependency: ${name}`)
    return dependencies[name]
  } })
  return exports
}

export const terminalLimitsModule = load('../../src/shared/terminal-limits.ts')
export const terminalTranscriptModule = load('../../src/main/terminal-transcript-buffer.ts', {
  '../shared/terminal-limits': terminalLimitsModule
})
