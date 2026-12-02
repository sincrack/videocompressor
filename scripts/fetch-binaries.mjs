import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// Descarga FFmpeg + FFprobe para el SO actual dentro de src-tauri/binaries/<os>/.
// Windows/Linux: construcciones BtbN (GPL, con NVENC/QSV/AMF).
// macOS: BtbN ya no compila para Apple — usamos los binarios estáticos de
// eugeneware/ffmpeg-static (incluye ffprobe), arm64.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const binariesDir = path.join(root, 'src-tauri', 'binaries')

const OS_KEYS = { win32: 'windows', darwin: 'macos', linux: 'linux' }
const BTBN = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/'
const ARTIFACTS = {
  windows: { file: 'ffmpeg-master-latest-win64-gpl.zip', inner: 'ffmpeg-master-latest-win64-gpl/bin/' },
  linux: { file: 'ffmpeg-master-latest-linux64-gpl.tar.xz', inner: 'ffmpeg-master-latest-linux64-gpl/bin/' },
  macos: {
    raw: true,
    base: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/',
    files: { ffmpeg: 'ffmpeg-darwin-arm64', ffprobe: 'ffprobe-darwin-arm64' },
  },
}

const osKey = OS_KEYS[process.platform] || 'linux'
// Permitir overrides explícitos: FF_TARGET=windows npm run fetch:ffmpeg
const target = process.env.FF_TARGET || osKey
if (!ARTIFACTS[target]) {
  console.error(`SO desconocido: ${target}. Usa FF_TARGET=windows|linux|macos`)
  process.exit(1)
}

const dest = path.join(binariesDir, target)
const exe = target === 'windows' ? '.exe' : ''

// Las tres carpetas deben existir (el bundle referencia sus globs)
for (const k of Object.keys(ARTIFACTS)) {
  fs.mkdirSync(path.join(binariesDir, k), { recursive: true })
}
// .gitkeep para que git/los globs no se quejen de carpetas vacías
for (const k of Object.keys(ARTIFACTS)) {
  const dir = path.join(binariesDir, k)
  if (fs.readdirSync(dir).length === 0) {
    fs.writeFileSync(path.join(dir, '.gitkeep'), '')
  }
}

const tmp = path.join(binariesDir, '.tmp')
fs.rmSync(tmp, { recursive: true, force: true })
fs.mkdirSync(tmp, { recursive: true })

const download = async (url, to) => {
  console.log(`Descargando ${url} ...`)
  const res = await fetch(url)
  if (!res.ok || !res.body) {
    console.error(`Descarga fallida: HTTP ${res.status}`)
    process.exit(1)
  }
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(to))
  return fs.statSync(to).size
}

if (ARTIFACTS[target].raw) {
  // Binarios sueltos (macOS): uno por herramienta, sin archivo que extraer.
  for (const [tool, file] of Object.entries(ARTIFACTS[target].files)) {
    const dst = path.join(dest, tool + exe)
    const size = await download(ARTIFACTS[target].base + file, dst)
    fs.chmodSync(dst, 0o755)
    console.log(`  ${tool}: ${(size / 1024 / 1024).toFixed(1)} MB → src-tauri/binaries/${target}/`)
  }
  // El Gatekeeper de Apple marca los binarios descargados; quita el atributo
  // quarantine si la herramienta está disponible (no falla en otros SO).
  try { execFileSync('xattr', ['-d', 'com.apple.quarantine', dest], { stdio: 'ignore' }) } catch {}
} else {
  const { file, inner } = ARTIFACTS[target]
  const archive = path.join(tmp, file)
  await download(BTBN + file, archive)
  console.log(`  tamaño: ${(fs.statSync(archive).size / 1024 / 1024).toFixed(1)} MB`)

  // tar.exe de Windows 10+ (bsdtar) maneja zip; GNU tar maneja tar.xz
  console.log('Extrayendo...')
  execFileSync('tar', ['-xf', archive, '-C', tmp], { stdio: 'inherit' })

  for (const tool of ['ffmpeg', 'ffprobe']) {
    const src = path.join(tmp, inner + tool + exe)
    if (!fs.existsSync(src)) {
      console.error(`No se encontró ${inner}${tool}${exe} en el archivo`)
      process.exit(1)
    }
    const dst = path.join(dest, tool + exe)
    fs.copyFileSync(src, dst)
    if (target !== 'windows') fs.chmodSync(dst, 0o755)
    console.log(`  ${tool}: ${(fs.statSync(dst).size / 1024 / 1024).toFixed(1)} MB → src-tauri/binaries/${target}/`)
  }
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log('FFmpeg listo.')
