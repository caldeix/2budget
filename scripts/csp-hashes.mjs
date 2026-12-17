/**
 * @file scripts/csp-hashes.mjs
 * @description Tras `next build` (3.22.0): pone en la política de contenido (CSP) de cada página el hash
 *              de cada script en línea que lleva (los de Next y el del tema). Con hashes, el navegador
 *              solo ejecuta esos scripts en línea y no otros: un script inyectado no correría. Se deja
 *              'unsafe-inline' para navegadores muy antiguos; los que entienden hashes lo ignoran.
 *
 *              Uso: `node scripts/csp-hashes.mjs [carpeta]` (por defecto, `out`).
 */

import { createHash } from "node:crypto"
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = process.argv[2] ?? "out"
const CSP_META = /(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g

function* htmlFiles(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* htmlFiles(path)
    else if (name.endsWith(".html")) yield path
  }
}

/** El atributo `content` lleva las comillas simples tal cual o escapadas como `&#x27;`. */
const decode = (value) => value.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
const encode = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")

let pages = 0
for (const file of htmlFiles(root)) {
  const html = readFileSync(file, "utf8")
  const meta = html.match(CSP_META)
  if (!meta) continue
  const hashes = new Set()
  for (const [, body] of html.matchAll(INLINE_SCRIPT)) {
    if (body.length > 0) hashes.add(`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`)
  }
  const policy = decode(meta[2]).replace(
    /script-src ([^;]*)/,
    (directive, sources) => `script-src ${sources} ${[...hashes].join(" ")}`,
  )
  writeFileSync(file, html.replace(CSP_META, (_, start, _content, end) => `${start}${encode(policy)}${end}`))
  pages += 1
}
if (pages === 0) {
  console.error("csp-hashes: no se ha encontrado ninguna página con CSP en", root)
  process.exit(1)
}
console.log(`csp-hashes: ${pages} página(s) con los hashes de sus scripts en línea`)
