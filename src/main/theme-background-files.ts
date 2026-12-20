import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isThemeBackgroundFileName, MAX_THEME_BACKGROUND_BYTES, THEME_BACKGROUND_MIME, THEME_BACKGROUND_SCHEME } from '../shared/mac-appearance'

function imageExtension(data: Buffer): keyof typeof THEME_BACKGROUND_MIME | null {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg'
  const type = data.toString('ascii', 0, 12)
  if (type.startsWith('RIFF') && type.slice(8) === 'WEBP') return 'webp'
  if (type.startsWith('GIF87a') || type.startsWith('GIF89a')) return 'gif'
  if (type.startsWith('BM') && data.length >= 14) return 'bmp'
  if (data.length >= 16 && type.slice(4, 8) === 'ftyp') {
    const end = Math.min(data.readUInt32BE(0), data.length, 128)
    for (let index = 8; index + 4 <= end; index += 4) {
      const brand = data.toString('ascii', index, index + 4)
      if (index !== 12 && (brand === 'avif' || brand === 'avis')) return 'avif'
    }
  }
  return null
}

/** Keep the source image bytes intact and publish the address only once the file is complete. */
export function writeThemeBackgroundFile(directory: string, bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_THEME_BACKGROUND_BYTES) throw new Error('请选择 25 MB 以内的图片。')
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const extension = imageExtension(data)
  if (!extension) throw new Error('无法读取背景图片，请选择 PNG、JPEG、WebP、GIF、AVIF 或 BMP 文件。')
  const fileName = createHash('sha256').update(data).digest('hex') + '.' + extension
  mkdirSync(directory, { recursive: true })
  const destination = join(directory, fileName)
  if (existsSync(destination)) return fileName
  const temporary = join(directory, '.incoming-' + randomUUID())
  try {
    writeFileSync(temporary, data, { flag: 'wx' })
    renameSync(temporary, destination)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
  return fileName
}

export function migrateThemeBackgroundData(directory: string, value: string): string {
  const prefix = 'data:image/jpeg;base64,'
  if (value.length > 2 * 1024 * 1024 || !value.startsWith(prefix) ||
      !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value.slice(prefix.length))) throw new Error('无法读取旧版主题背景。')
  return writeThemeBackgroundFile(directory, Buffer.from(value.slice(prefix.length), 'base64'))
}

/** Expose managed raster images only, without granting the renderer access to local file paths. */
export async function serveThemeBackground(directory: string, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const fileName = url.pathname.slice(1)
  if (request.method === 'GET' && url.protocol === THEME_BACKGROUND_SCHEME + ':' && url.host === 'images' &&
      !url.username && !url.password && !url.search && !url.hash && isThemeBackgroundFileName(fileName)) {
    const file = join(directory, fileName)
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.size > MAX_THEME_BACKGROUND_BYTES) return new Response(null, { status: 404 })
      const ext = fileName.slice(fileName.lastIndexOf('.') + 1) as keyof typeof THEME_BACKGROUND_MIME
      return new Response(new Uint8Array(await readFile(file)), { headers: {
        'Content-Type': THEME_BACKGROUND_MIME[ext], 'Cache-Control': 'private, max-age=3600, immutable', 'X-Content-Type-Options': 'nosniff'
      } })
    } catch { /* A deleted file is unavailable. */ }
  }
  return new Response(null, { status: 404 })
}
