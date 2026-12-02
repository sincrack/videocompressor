// Genera latest.json para tauri-plugin-updater a partir del instalador NSIS firmado.
// Requiere que `npx tauri build` haya producido el .exe y su .sig (necesita
// TAURI_SIGNING_PRIVATE_KEY en el entorno del build).
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const version = pkg.version
const nsisDir = 'src-tauri/target/release/bundle/nsis'

const exe = readdirSync(nsisDir).find(f => f.endsWith('-setup.exe'))
if (!exe) {
  console.error('make_latest_json: no hay instalador NSIS (-setup.exe)')
  process.exit(1)
}
const sigPath = join(nsisDir, `${exe}.sig`)
// Sin firma (build sin TAURI_SIGNING_PRIVATE_KEY) seguimos emitiendo latest.json
// con signature vacía: la Release no se rompe y la app cae al enlace web.
const signature = existsSync(sigPath) ? readFileSync(sigPath, 'utf8').trim() : ''
if (!signature) {
  console.error('make_latest_json: sin firma .sig — falta createUpdaterArtifacts o TAURI_SIGNING_PRIVATE_KEY en el build')
  process.exit(1)
}
const tag = process.env.RELEASE_TAG || `v${version}`
const owner = process.env.GITHUB_REPOSITORY || 'sincrack/videocompressor'
// GitHub convierte los espacios del nombre de asset en puntos al subirlo.
const assetName = exe.replace(/\s+/g, '.')

const latest = {
  version,
  notes: `Actualización a v${version}`,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      url: `https://github.com/${owner}/releases/download/${tag}/${assetName}`,
      signature,
    },
  },
}

writeFileSync('latest.json', JSON.stringify(latest, null, 2) + '\n')
console.log(`make_latest_json: latest.json listo para v${version} (${exe})`)
