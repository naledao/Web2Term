import paletteCss from '../assets/mac-palette.css?inline'
import { MAC_PALETTES, paletteTheme, type MacPalette } from '@shared/mac-appearance'

const ALLOWED = new Set('html body main article section header footer aside figure figcaption div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd strong b em i u s del ins small sub sup mark kbd samp var abbr time address details summary blockquote pre code br hr table thead tbody tfoot tr th td caption a img'.split(' '))

/** Parse in a template's inert document; nothing is inserted into the app DOM. */
export function releaseNotesDocument(html: string, palette: MacPalette): string {
  if (!MAC_PALETTES.includes(palette)) throw new Error('无效的更新说明配色。')
  const theme = paletteTheme(palette)
  const template = document.createElement('template')
  template.innerHTML = html
  for (const element of template.content.querySelectorAll('*')) {
    if (!ALLOWED.has(element.localName)) { element.remove(); continue }
    const image = element.localName === 'img' ? element.getAttribute('src') : null
    for (const attribute of [...element.attributes]) {
      const name = attribute.name
      if (name === 'title' || name === 'alt') continue
      if ((name === 'colspan' || name === 'rowspan') && /^(?:[1-9]|1[0-9]|20)$/.test(attribute.value)) continue
      element.removeAttribute(name)
    }
    // No remote images, navigations, styles, scripts, forms, or nested frames.
    if (image && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(image)) element.setAttribute('src', image)
  }
  const body = template.innerHTML
  return `<!doctype html><html lang="zh-CN" class="workspace" data-theme="${theme}" data-palette="${palette}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="color-scheme" content="${theme}"><style>
    ${paletteCss}
    *{box-sizing:border-box}
    html{color-scheme:${theme};background:var(--bg);scrollbar-color:var(--text-muted) var(--bg)}
    body{margin:0;padding:20px 24px;color:var(--text);font:14px/1.8 system-ui,-apple-system,sans-serif;overflow-wrap:anywhere}
    h1,h2,h3,h4{line-height:1.45;margin:1.2em 0 .6em}body>:first-child{margin-top:0}
    p,ul,ol,pre,blockquote{margin:.7em 0}li+li{margin-top:.25em}
    pre,code{font-family:ui-monospace,Menlo,monospace;background:var(--bg-elevated);border-radius:5px}
    code{padding:2px 5px}pre{padding:12px;overflow:auto;white-space:pre-wrap}pre code{padding:0}
    blockquote{margin-left:0;padding-left:14px;border-left:3px solid var(--accent)}
    table{border-collapse:collapse;max-width:100%}td,th{border:1px solid var(--border);padding:7px 10px}
    img{max-width:100%;height:auto}a{color:var(--accent)}hr{border:0;border-top:1px solid var(--border)}
  </style></head><body>${body || '<p>此版本暂未提供正文。</p>'}</body></html>`
}
