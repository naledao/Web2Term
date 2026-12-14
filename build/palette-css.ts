import { relative, sep } from 'node:path'
import type { Plugin } from 'postcss'

const literal = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab)\(|(?<![\w-])(?:white|black)(?![\w-])/i

/** Report the originating file and declaration in both Vite development and builds. */
export function paletteCss(renderer: string): Plugin {
  return {
    postcssPlugin: 'workbench-palette',
    Declaration(decl, { result }) {
      const file = decl.source?.input.file
      if (!file || !literal.test(decl.value)) return
      const name = relative(renderer, file.split('?')[0]).split(sep).join('/')
      if (name.startsWith('../') || !name.endsWith('.css')) return
      if (name === 'assets/mac-palette.css' || name === 'components/ComputerUseOverlay.css') return
      const selector = decl.parent?.type === 'rule' ? decl.parent.selector : ''
      // Document fallback before the workspace mounts.
      if (name === 'assets/main.css' && selector === ':root') return
      // Shadows and masks encode opacity. The HTML preview's white paper belongs
      // to the embedded document and must not recolor transparent user content.
      if (/^(?:box-shadow|text-shadow|(?:-webkit-)?mask(?:-.*)?)$/.test(decl.prop) ||
          (name === 'components/FocusFilePreview.css' && selector === '.focus-file-preview__frame')) return
      if (decl.prop === 'content' || !literal.test(decl.value.replace(/url\([^)]*\)/g, ''))) return
      decl.warn(result, name + ' 中的 ' + decl.prop + ' 使用了固定色值，请改用共享主题变量。')
    }
  }
}
