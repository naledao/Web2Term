import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import ts from 'typescript'

export const terminalTranscriptModule = {}
const source = readFileSync(new URL('../../src/main/terminal-transcript-buffer.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
})
new Script(outputText).runInNewContext({ exports: terminalTranscriptModule, Buffer })
