import { randomBytes } from 'node:crypto'

export function buildMultipartBody(
  files: Array<{ name: string; mimeType: string; data: Uint8Array }>
): { contentType: string; body: Buffer } {
  const boundary = `----Web2TermUpload${randomBytes(12).toString('hex')}`
  const parts: Buffer[] = []
  for (const file of files) {
    const safeName = file.name.replace(/[\r\n]/g, '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const safeMime = file.mimeType.replace(/[\r\n]/g, '') || 'application/octet-stream'
    parts.push(
      Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="files"; filename="${safeName}"\r\n` +
        `Content-Type: ${safeMime}\r\n\r\n`,
        'utf8'
      )
    )
    parts.push(Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength))
    parts.push(Buffer.from('\r\n', 'utf8'))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(parts)
  }
}
