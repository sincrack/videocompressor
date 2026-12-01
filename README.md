# 🎬 SinCracK Video Compressor

Un compresor de vídeo por lotes (Batch Video Compressor) ultra-rápido, inteligente y profesional, construido sobre **Tauri v2** (Rust + WebView2), **React**, **Vite** y **FFmpeg**.

Diseñado específicamente para automatizar y simplificar el procesamiento de colecciones de series y películas (ideal para organizar contenido descargado de Telegram, trackers, etc.).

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
*   **🏷️ Renombrador Inteligente TMDB (Estilo FileBot)**:
    *   **Modo Series**: detecta temporada/episodio (`1x02`, `S03E06`), consulta TMDB y propone `Nombre de la Serie - SXXEXX - Título del Episodio.mkv`.
    *   **Modo Películas**: `Título (Año).mkv`.
    *   **Previsualización editable**: cada propuesta se puede corregir fila a fila antes de aplicar.
*   **🔍 Filtros Globales y Automatización de Idiomas**: elige tus idiomas preferidos en **Ajustes Avanzados** y la app preseleccionará pistas de audio y subtítulos con `ffprobe` (mostrando también las de idioma desconocido para que decidas).
*   **🖱️ Arrastrar y Soltar (Drag & Drop)**: suelta archivos o carpetas completas en cualquier parte de la ventana.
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
npm run tauri:build
```

Los instaladores salen en `src-tauri/target/release/bundle/`:

*   **Windows**: `nsis/SinCracK Video Compressor_1.1.0_x64-setup.exe` y `msi/*.msi`.
*   **Linux**: `.deb`/`.AppImage` según el entorno.
*   **macOS**: `.app`/`.dmg`.

### 🪟 Compilar para Windows sin entorno de desarrollo

Hay un workflow de GitHub Actions (**Build Windows installer**): se lanza desde la pestaña *Actions* (o al crear un tag `v*`) y devuelve los instaladores como *artefactos* descargables, con FFmpeg ya incrustado.

---

## ⚙️ Configuración Inicial Recomendada

1.  Abre la aplicación.
2.  Haz clic en **Ajustes Avanzados**.
3.  Introduce tu **TMDB API Key** (gratis en [themoviedb.org](https://www.themoviedb.org/)).
4.  Marca los idiomas que deseas conservar por defecto (ej: Español e Inglés).
5.  ¡Arrastra tus vídeos, repasa pistas y a comprimir!

---

## 📝 Licencia

MIT. Siéntete libre de clonarlo, modificarlo y adaptarlo a tus necesidades.

---

*Creado con ❤️ por SinCracK.*
