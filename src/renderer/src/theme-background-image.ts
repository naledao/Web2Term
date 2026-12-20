import { MAX_THEME_BACKGROUND_BYTES } from '@shared/mac-appearance'

export async function copyThemeBackgroundImage(image: HTMLImageElement): Promise<Uint8Array> {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) throw new Error('图片还未加载完成。')
  const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法读取这张图片。')
  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const copy = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (copy && copy.size <= MAX_THEME_BACKGROUND_BYTES) return new Uint8Array(await copy.arrayBuffer())
  } catch {
    throw new Error('无法读取这张图片，可以在外观设置里选择本地图片。')
  }
  throw new Error('无法保存这张图片，可以在外观设置里选择本地图片。')
}

export async function readThemeBackgroundFile(file: File): Promise<Uint8Array> {
  if (file.size > MAX_THEME_BACKGROUND_BYTES) throw new Error('请选择 25 MB 以内的图片。')
  if (file.type && !/^image\/(?:png|jpeg|webp|gif|avif|bmp|x-ms-bmp)$/.test(file.type)) throw new Error('请选择 PNG、JPEG、WebP、GIF、AVIF 或 BMP 图片。')
  const source = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = source
    await image.decode().catch(() => { throw new Error('无法打开选中的图片。') })
    return new Uint8Array(await file.arrayBuffer())
  } finally {
    URL.revokeObjectURL(source)
  }
}
