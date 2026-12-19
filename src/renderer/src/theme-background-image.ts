import { isThemeBackgroundDataUrl } from '@shared/appearance'

export function encodeThemeBackground(image: HTMLImageElement): string {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) throw new Error('图片还未加载完成。')
  const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法读取这张图片。')
  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.9, 0.72]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality)
      if (isThemeBackgroundDataUrl(dataUrl)) return dataUrl
    }
  } catch {
    throw new Error('无法读取这张图片，可以在外观设置里选择本地图片。')
  }
  throw new Error('图片压缩后仍然过大，请选择较小的图片。')
}

export async function readThemeBackgroundFile(file: File): Promise<string> {
  if (file.size > 25 * 1024 * 1024) throw new Error('请选择 25 MB 以内的图片。')
  if (!/^image\/(?:png|jpeg|webp|gif|avif|bmp)$/.test(file.type)) throw new Error('请选择 PNG、JPEG、WebP、GIF、AVIF 或 BMP 图片。')
  const source = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = source
    await image.decode().catch(() => { throw new Error('无法打开选中的图片。') })
    return encodeThemeBackground(image)
  } finally {
    URL.revokeObjectURL(source)
  }
}
