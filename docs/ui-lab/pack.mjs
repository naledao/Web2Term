// Regenerate the offline review copy from the editable files; no app build required.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const local = name => new URL(name, import.meta.url);
const text = name => readFileSync(local(name), 'utf8');
const logos = Object.fromEntries(['ChatGPT', 'Claude', 'DeepSeek', 'Gemini'].map(name => [
  name, 'data:image/svg+xml;base64,' + readFileSync(local(`../../src/renderer/src/assets/${name}.svg`)).toString('base64')
]));
const page = text('index.html');
const js = [...page.matchAll(/<script src="([\w.-]+)"><\/script>/g)].map(([,file])=>text(file)).join('\n');
const script = `const assets=${JSON.stringify(logos)};\n` + js.replace('../../src/renderer/src/assets/${name}.svg','${assets[name]}');
const hash = createHash('sha256').update(script).digest('base64');
const output = page
  .replace(/<link rel="stylesheet" href="([\w.-]+)">/g,(_,file)=>`<style>${text(file)}</style>`)
  .replace(/<script src=[\s\S]*<\/script>/,()=>`<script>${script}</script>`)
  .replace("script-src 'self'",`script-src 'sha256-${hash}'`)
  .replace('</body>',`<!--\n${text('LICENSE-lucide.txt')}\n-->\n</body>`);
writeFileSync(local('Web2Term.html'),output);
