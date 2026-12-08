import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PortableImportReport } from '../shared/portable-workspace'

export const IMPORT_STAGE = '.portable-import'
export const IMPORT_READY = 'ready.json'
export const IMPORT_RESULT = 'import-result.json'
const STAGE_MARKER = '.owner'
const STAGE_FORMAT = 'web2term-portable-import-v1\n'

function checkedImportStage(data: string): string | null {
  const stage = join(data, IMPORT_STAGE)
  const stat = lstatSync(stage, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isDirectory()) throw new Error('导入临时目录无效。')
  const real = realpathSync.native(stage)
  if (dirname(real) !== realpathSync.native(data)) {
    throw new Error('导入临时目录指向工作区外，请检查 Data 目录。')
  }
  const marker = join(stage, STAGE_MARKER)
  const markerStat = lstatSync(marker, { throwIfNoEntry: false })
  if (markerStat?.isDirectory() && readdirSync(marker).length === 0) return stage
  const legacyMarker = markerStat?.isFile() && markerStat.size <= STAGE_FORMAT.length ? readFileSync(marker, 'utf8') : null
  if (legacyMarker === STAGE_FORMAT) return stage
  const entries = readdirSync(stage)
  const interruptedLegacyMarker = entries.length === 1 && entries[0] === STAGE_MARKER &&
    legacyMarker !== null && STAGE_FORMAT.startsWith(legacyMarker)
  if (entries.length === 0 || interruptedLegacyMarker) {
    if (interruptedLegacyMarker) rmSync(marker)
    rmdirSync(stage)
    return null
  }
  throw new Error(`无法确认导入临时目录的归属，已保留目录。\n${stage}`)
}

export function discardImportStage(data: string): void {
  const stage = checkedImportStage(data)
  if (!stage) return
  // Keep ownership readable until every staged file has been removed.
  const root = realpathSync.native(stage)
  for (const name of readdirSync(stage)) {
    if (name === STAGE_MARKER) continue
    const path = join(stage, name)
    if (!lstatSync(path).isDirectory()) {
      rmSync(path)
      continue
    }
    const directory = realpathSync.native(path)
    if (dirname(directory) !== root) throw new Error(`导入临时目录的子目录指向外部位置，已保留目录。\n${path}`)
    rmSync(directory, { recursive: true })
  }
  const marker = join(stage, STAGE_MARKER)
  if (lstatSync(marker).isDirectory()) rmdirSync(marker)
  else rmSync(marker)
  rmdirSync(stage)
}

export function createImportStage(data: string): string {
  discardImportStage(data)
  const stage = join(data, IMPORT_STAGE)
  mkdirSync(stage)
  mkdirSync(join(stage, STAGE_MARKER))
  return stage
}

export function commitPortableImport(data: string): void {
  const stage = checkedImportStage(data)
  if (!stage) return
  const staged = join(stage, 'workspace')
  const ready = join(stage, IMPORT_READY)
  const previous = join(stage, 'previous')
  const workspace = join(data, 'workspace')
  const result = join(data, IMPORT_RESULT)
  const manifest = lstatSync(ready, { throwIfNoEntry: false })
  if (!manifest) {
    if (lstatSync(previous, { throwIfNoEntry: false }) && !lstatSync(workspace, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`缺少已提交的工作区目录，已保留导入前的数据。\n${previous}`)
    }
    discardImportStage(data)
    return
  }
  if (!manifest.isFile()) throw new Error('导入校验记录无效。')
  if (lstatSync(result, { throwIfNoEntry: false })) throw new Error('此便携目录已经导入过工作区。')
  const report = JSON.parse(readFileSync(ready, 'utf8')) as PortableImportReport
  if (report.format !== 1) throw new Error('导入格式不受支持。')
  const stagedStat = lstatSync(staged, { throwIfNoEntry: false })
  const previousStat = lstatSync(previous, { throwIfNoEntry: false })
  const workspaceStat = lstatSync(workspace, { throwIfNoEntry: false })
  if ([stagedStat, previousStat, workspaceStat].some(item => item && !item.isDirectory())) throw new Error('导入目录无效。')
  if (stagedStat) {
    if (previousStat && workspaceStat) throw new Error('检测到已有工作区；请保留两份目录并检查导入状态。')
    if (workspaceStat) renameSync(workspace, previous)
    try { renameSync(staged, workspace) }
    catch (error) {
      if (previousStat || workspaceStat) renameSync(previous, workspace)
      throw error
    }
  } else if (!workspaceStat || !previousStat) {
    throw new Error('缺少导入数据，请从完整备份恢复工作区。')
  }
  // Publish the validated manifest by move. This does not rewrite it on a disk
  // that may already be full after the import.
  renameSync(ready, result)
  try { discardImportStage(data) }
  catch { console.warn('[portable] could not remove the completed import stage') }
}
