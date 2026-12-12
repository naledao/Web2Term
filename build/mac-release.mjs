import { createPublicKey, verify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

// Offline Sparkle feed generation only. Publishing belongs to the workflow on main.
const { SPARKLE_PUBLIC_KEY, VERSION, MAC_BUILD, MAC_BUILD_DATE } = process.env
if (process.argv[2] !== 'appcast') throw new Error('Expected appcast <DMG signature>')
if (!/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(VERSION) ||
    !/^[1-9]\d*$/.test(MAC_BUILD) || !Number.isSafeInteger(Number(MAC_BUILD)) ||
    !Number.isFinite(Date.parse(MAC_BUILD_DATE))) {
  throw new Error('Expected Mac VERSION, MAC_BUILD and MAC_BUILD_DATE')
}
const dmg = `Web2Term-Setup-${VERSION}-${MAC_BUILD}.dmg`
const download = `https://github.com/naledao/Web2Term/releases/download/mac-v${VERSION}`

function makeAppcast(signature) {
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(SPARKLE_PUBLIC_KEY, 'base64').toString('base64url') }, format: 'jwk' })
  const bytes = readFileSync(`release/${dmg}`)
  if (!verify(null, bytes, key, Buffer.from(signature, 'base64'))) throw new Error('DMG signature does not match the embedded public key')
  writeFileSync('release/appcast.xml', `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Web2Term macOS</title>
    <item>
      <title>Web2Term ${VERSION} (${MAC_BUILD})</title>
      <pubDate>${new Date(MAC_BUILD_DATE).toUTCString()}</pubDate>
      <sparkle:version>${MAC_BUILD}</sparkle:version>
      <sparkle:shortVersionString>${VERSION}</sparkle:shortVersionString>
      <enclosure url="${download}/${dmg}" length="${bytes.length}" type="application/octet-stream" sparkle:edSignature="${signature}" />
    </item>
  </channel>
</rss>
`)
}

makeAppcast(process.argv[3])
