// Genera latest.json para tauri-plugin-updater a partir de los artefactos de
// bundle de Windows (NSIS .exe + .sig) y macOS (.app.tar.gz + .sig).
// Requiere builds firmados: TAURI_SIGNING_PRIVATE_KEY durante `tauri build`.
// En el job de release los artefactos llegan mezclados bajo BUNDLE_DIR.
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const version = pkg.version
const dir = process.env.BUNDLE_DIR || 'src-tauri/target/release/bundle'
const out = process.env.OUT || 'latest.json'

// Lista recursiva: tolera tanto el árbol de bundle de Tauri como el directorio
// aplanado que produce download-artifact con merge-multiple.
const walk = (d) => {
  const acc = []
  for (const e of readdirSync(d)) {
    const p = join(d, e)
    if (statSync(p).isDirectory()) acc.push(...walk(p))
    else acc.push(p)
  }
  return acc
}

if (!existsSync(dir)) {
  console.error(`make_latest_json: no existe ${dir}`)
  process.exit(1)
}
const files = walk(dir)

const find = (pred) => files.find(pred)
const readSig = (f) => {
  const sig = files.find(x => x === `${f}.sig`)
  return sig ? readFileSync(sig, 'utf8').trim() : ''
}
// GitHub convierte los espacios del nombre de asset en puntos al subirlo.
const assetUrl = (f) =>
  `https://github.com/${owner}/releases/download/${tag}/${f.split('/').pop().replace(/\s+/g, '.')}`

const tag = process.env.RELEASE_TAG || `v${version}`
const owner = process.env.GITHUB_REPOSITORY || 'sincrack/videocompressor'

const platforms = {}

// Windows: el artefacto del updater es el propio NSIS con su .sig
const exe = find(f => f.endsWith('-setup.exe'))
const winSig = exe ? readSig(exe) : ''
if (!exe || !winSig) {
  console.error('make_latest_json: falta el NSIS firmado (-setup.exe + .sig) — revisa createUpdaterArtifacts y TAURI_SIGNING_PRIVATE_KEY')
  process.exit(1)
}
platforms['windows-x86_64'] = { url: assetUrl(exe), signature: winSig }

// macOS: .app.tar.gz + .sig (opcional: si no hay job de mac, se omite)
const tarGz = find(f => f.endsWith('.app.tar.gz'))
const macSig = tarGz ? readSig(tarGz) : ''
if (tarGz && macSig) {
  platforms['darwin-aarch64'] = { url: assetUrl(tarGz), signature: macSig }
} else if (tarGz) {
  console.warn('make_latest_json: .app.tar.gz sin firma — macOS se queda sin auto-update en esta release')
} else {
  console.warn('make_latest_json: sin artefacto macOS — latest.json solo cubre Windows')
}

const latest = {
  version,
  notes: `Actualización a v${version}`,
  pub_date: new Date().toISOString(),
  platforms,
}

writeFileSync(out, JSON.stringify(latest, null, 2) + '\n')
console.log(`make_latest_json: latest.json listo para v${version} (${Object.keys(platforms).join(', ')})`)
