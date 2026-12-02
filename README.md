# 🎬 SinCracK Video Compressor

Un compresor de vídeo por lotes (Batch Video Compressor) ultra-rápido, inteligente y profesional, construido sobre **Tauri v2** (Rust + WebView2), **React**, **Vite** y **FFmpeg**.

Diseñado específicamente para automatizar y simplificar el procesamiento de colecciones de series y películas (ideal para organizar contenido descargado de Telegram, trackers, etc.).

---

## 📥 Descarga (Windows)

Lo más rápido: baja el instalador **`.exe` (NSIS)** desde la página de **[Releases](https://github.com/sincrack/videocompressor/releases)** — descarga pública, sin sesión, con FFmpeg ya incrustado.

La app se **autodactiliza**: si hay una versión nueva, muestra un aviso «vX.Y disponible» junto al título; al aceptar, descarga, instala y relanza sola (sin abrir el navegador). También puedes forzar la comprobación en **Ajustes Avanzados → Versión y actualizaciones → Comprobar ahora**.

> Las actualizaciones van firmadas (minisign) y se publican automáticamente al crear un tag `v*` vía GitHub Actions. El instalador también existe en `.msi` para entornos corporativos.

---

## ✨ Características Principales

*   **⚡ Codificación por Hardware Inteligente (GPU)**: Autodetecta tu tarjeta gráfica al iniciar la app para configurar el mejor codificador disponible:
    *   **NVIDIA NVENC** (`hevc_nvenc`) - Optimizado para series RTX/GTX.
    *   **Intel QuickSync (QSV)** (`hevc_qsv`) - Para gráficas integradas Intel.
    *   **AMD AMF** (`hevc_amf`) - Para tarjetas Radeon.
    *   **Apple VideoToolbox** (`hevc_videotoolbox`) - Aceleración nativa para Mac (Apple Silicon).
    *   **CPU H.265 (libx265)** - Alternativa de software de alta calidad.
    *   **Reintentos inteligentes**: si un codificado falla, reintenta convirtiendo los subtítulos a ASS (PGS/WebVTT/DVB no se multiplexan en MKV) y, en último término, con `libx265` por CPU. Cada reintento queda anotado en el visor de Logs.
*   **🛑 Ciclo de Cola Explícito**: Cada archivo pasa por `ANALIZANDO → REVISAR → EN COLA → CODIFICANDO`. Puedes repasar pistas y nombre, y confirmar con **«Añadir a la cola»** (o «Encolar todos»). Si añades archivos con la cola en marcha, entran solos: no hay que volver a darle al play.
*   **📈 Progreso Fiable con ETA**: barra de porcentaje, tiempo codificado, fps y **tiempo restante por archivo** (calculado con la velocidad real de FFmpeg), más una ETA agregada de la cola en la cabecera («quedan ~X (+N en cola)»).
*   **🏷️ Renombrador Inteligente TMDB (Estilo FileBot)**:
    *   **Modo Series**: detecta temporada/episodio (`1x02`, `S03E06`), consulta TMDB y propone `Nombre de la Serie - SXXEXX - Título del Episodio.mkv`.
    *   **Modo Películas**: `Título (Año).mkv`.
    *   **Previsualización editable**: cada propuesta se puede corregir fila a fila antes de aplicar; los archivos que arrastres con el modal abierto se añaden a la lista y se bautizan solos.
    *   **Renombrar sin comprimir**: **«Aplicar y renombrar en disco»** cambia los ficheros en su carpeta directamente (el renombrador funciona como herramienta autónoma). «Solo nombre de salida» deja el original intacto y prepara el nombre del futuro comprimido.
*   **🔍 Filtros Globales y Automatización de Idiomas**: elige tus idiomas preferidos en **Ajustes Avanzados** y la app preseleccionará pistas de audio y subtítulos con `ffprobe` (mostrando también las de idioma desconocido para que decidas).
    *   Entiende etiquetas abreviadas (`es`, `en`) además de ISO-639-2 (`spa`, `eng`).
    *   Cuando un idioma se repite (p. ej. castellano y latino, ambos `spa` en Matroska) lo marca con un aviso **×N** y preselecciona la última pista, la convención habitual de los rippers. El paso REVISAR manda.
*   **🛡️ Respeto por tus ficheros**: si el destino ya existe (incluido el caso destino == origen al recomprimir con el mismo nombre), la app añade el sufijo **«(2)»** en vez de machacar o quejarse. Al cancelar o agotar los reintentos, borra el parcial. Y si detecta un archivo ya comprimido por esta app, te lo advierte antes de volver a codificarlo.
*   **🖱️ Arrastrar y Soltar (Drag & Drop)**: suelta archivos o carpetas completas en cualquier parte de la ventana (también con el renombrador abierto).
*   **🔋 Gestión de Energía**: apaga o suspende el equipo al terminar la cola (con cuenta atrás cancelable, que se aborta sola si entra trabajo nuevo).
*   **🗑️ Borrado Seguro**: mueve el original a la papelera al terminar con éxito.
*   **📊 Contadores de Ahorro**: espacio ahorrado en la sesión y total histórico.

---

## 🛠️ Requisitos de Desarrollo

*   [Node.js](https://nodejs.org/) 18+ y [Rust](https://rustup.rs/) (stable).
*   En Linux, las dependencias habituales de Tauri v2 (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, etc.).
*   En Windows, WebView2 (ya viene con Windows 10/11).

---

## 🚀 Instalación y Desarrollo Local

```bash
git clone https://github.com/sincrack/videocompressor.git
cd videocompressor
npm install
npm run fetch:ffmpeg   # descarga FFmpeg/FFprobe (BtbN) para tu SO a src-tauri/binaries/
npm run tauri:dev      # desarrollo con recarga
```

---

## 📦 Compilación para Distribución

```bash
npm run fetch:ffmpeg
npm run tauri:build    # para firmar las actualizaciones: exporta TAURI_SIGNING_PRIVATE_KEY
```

Los instaladores salen en `src-tauri/target/release/bundle/`:

*   **Windows** ✅ (plataforma principal, probada de punta a punta): `nsis/*.exe` (NSIS) y `msi/*.msi`. GitHub Actions publica la Release automáticamente con cada tag `v*`.
*   **Linux** 🧪 (compila y el código está preparado, pero sin instaladores publicados ni pruebas end-to-end): `.deb`/`.AppImage` si lo construyes tú.
*   **macOS** ✅ (Apple Silicon, construida y probada): `.app` (~103 MB) y `.dmg` (~43 MB), con el artefacto del updater (`app.tar.gz` + firma) generado. El FFmpeg se obtiene de [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) (BtbN ya no compila para Apple). Desde v1.2.8 el `.dmg` se publica en la Release por CI y `latest.json` incluye `darwin-aarch64`: **en Mac también hay auto-update**. Para construir con artefactos de updater firmados exporta `TAURI_SIGNING_PRIVATE_KEY` (sin ella el build termina con un aviso de firma tras generar los bundles).

### 🏭 Compilación en la nube (sin entorno de desarrollo)

El workflow de GitHub Actions (**Build installers (Windows + macOS)**) se lanza desde la pestaña *Actions* o, automáticamente, al crear un tag `v*`: compila en paralelo en runner de Windows y de macOS y publica una única **Release** con NSIS, MSI, DMG, el `app.tar.gz` del updater de Mac y el manifiesto `latest.json` (firmas minisign de ambas plataformas) que alimenta al actualizador; lo genera `scripts/make_latest_json.mjs`.

> Nota: para que las Release sean actualizables, `tauri.conf.json` lleva `bundle.createUpdaterArtifacts: true` y el build necesita el secret `TAURI_SIGNING_PRIVATE_KEY` (clave minisign cuya pareja pública está embebida en `plugins.updater.pubkey`).

---

## ⚙️ Configuración Inicial Recomendada

1.  Abre la aplicación (la versión instalada se ve en la cabecera, p. ej. «v1.2.7 · al día»).
2.  Haz clic en **Ajustes Avanzados**.
3.  Introduce tu **TMDB API Key** (gratis en [themoviedb.org](https://www.themoviedb.org/)).
4.  Marca los idiomas que deseas conservar por defecto (ej: Español e Inglés).
5.  ¡Arrastra tus vídeos, repasa pistas y a comprimir!

---

## 📝 Licencia

MIT. Siéntete libre de clonarlo, modificarlo y adaptarlo a tus necesidades.

---

*Creado con ❤️ por SinCracK.*
