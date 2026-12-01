use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::resolve_bin;

/// Oculta la consola de los hijos en Windows.
/// tokio::process::Command expone creation_flags como método propio en Windows
/// (no es el CommandExt de std, que solo lo implementa para std::process::Command).
#[cfg(windows)]
pub fn no_window(cmd: &mut tokio::process::Command) {
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
}

#[cfg(not(windows))]
pub fn no_window(_cmd: &mut tokio::process::Command) {}

// ---------- ffprobe ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrackInfo {
    pub index: u32,
    #[serde(rename = "type")]
    pub track_type: String,
    pub codec: String,
    pub language: Option<String>,
    pub title: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub file_path: String,
    pub show: Option<String>,
    pub season: Option<String>,
    pub episode: Option<String>,
    pub title: Option<String>,
    pub tracks: Vec<TrackInfo>,
    pub size_bytes: u64,
    pub duration: f64,
}

#[derive(Deserialize, Default)]
struct Probe {
    #[serde(default)]
    streams: Vec<ProbeStream>,
    format: Option<ProbeFormat>,
}

#[derive(Deserialize)]
struct ProbeStream {
    index: u32,
    codec_type: String,
    #[serde(default)]
    codec_name: String,
    #[serde(default)]
    tags: HashMap<String, String>,
}

#[derive(Deserialize, Default)]
struct ProbeFormat {
    #[serde(default)]
    tags: HashMap<String, String>,
    #[serde(default)]
    duration: Option<String>,
}

#[tauri::command]
pub async fn get_media_info(app: AppHandle, path: String) -> Result<ProbeResult, String> {
    let ffprobe = resolve_bin(&app, "ffprobe");
    let mut cmd = tokio::process::Command::new(&ffprobe);
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "stream=index,codec_type,codec_name:stream_tags=language,title:format=duration:format_tags=show,season_number,episode_id,title",
        "-of",
        "json",
        &path,
    ])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    no_window(&mut cmd);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("No se pudo ejecutar ffprobe ({ffprobe}): {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("ffprobe falló: {err}"));
    }

    let probe: Probe = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("No se pudo interpretar la salida de ffprobe: {e}"))?;

    let format_tags = probe.format.as_ref().map(|f| f.tags.clone()).unwrap_or_default();
    let duration = probe
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .and_then(|d| d.parse::<f64>().ok())
        .filter(|d| *d > 0.0)
        .unwrap_or(0.0);
    let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);

    let tracks = probe
        .streams
        .into_iter()
        .map(|s| TrackInfo {
            index: s.index,
            track_type: s.codec_type,
            codec: s.codec_name,
            language: s.tags.get("language").cloned().filter(|l| !l.is_empty()),
            title: s.tags.get("title").cloned().filter(|t| !t.is_empty()),
        })
        .collect();

    let first = |key: &str| format_tags.get(key).cloned().filter(|v| !v.is_empty());

    Ok(ProbeResult {
        file_path: path,
        show: first("show"),
        season: first("season_number"),
        episode: first("episode_id"),
        title: first("title"),
        tracks,
        size_bytes,
        duration,
    })
}

// ---------- codificación ----------

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EncodeOptions {
    pub job_id: String,
    #[serde(default)]
    pub total_duration: f64,
    pub input_path: String,
    pub output_path: String,
    pub hardware_profile: String,
    pub global_quality: String,
    pub selected_audio_indices: Vec<u32>,
    pub selected_subtitle_indices: Vec<u32>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EncodeResult {
    pub success: bool,
    pub compressed_size: Option<u64>,
    pub error: Option<String>,
    /// Ruta real de salida (puede diferir de la pedida si existía ya → « (2)»).
    pub output_path: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    percent: u32,
    time_str: String,
    fps: f64,
    eta_str: String,
    eta_secs: f64,
}

/// Si el destino ya existe, busca «stem (2).ext», «stem (3).ext»…
fn unique_output(path: &str) -> String {
    if std::fs::metadata(path).is_err() {
        return path.to_string();
    }
    let p = std::path::Path::new(path);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "output".to_string());
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let parent = p.parent().map(|x| x.to_path_buf()).unwrap_or_default();
    for n in 2..=99 {
        let cand = parent.join(format!("{stem} ({n}){ext}"));
        if std::fs::metadata(&cand).is_err() {
            return cand.to_string_lossy().to_string();
        }
    }
    path.to_string()
}

/// Segundos → "M:SS" (o "H:MM:SS" si pasa de la hora).
fn format_hms(secs: f64) -> String {
    let s = secs.max(0.0) as u64;
    let (h, m, ss) = (s / 3600, (s % 3600) / 60, s % 60);
    if h > 0 {
        format!("{h}:{m:02}:{ss:02}")
    } else {
        format!("{m}:{ss:02}")
    }
}

#[derive(Default)]
pub struct JobState {
    pids: Mutex<HashMap<String, u32>>,
    cancelled: Mutex<HashSet<String>>,
}

/// Comparación de rutas de fichero tolerante a separadores y (en Windows)
/// a mayúsculas: FFmpeg no escribe en el propio origen y aborta si destino
/// y origen son el mismo archivo, así que lo detectamos antes de lanzarlo.
fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| -> String {
        let cleaned = p.replace('\\', "/");
        let path = std::path::Path::new(&cleaned);
        let (parent, name) = match (path.parent(), path.file_name()) {
            (Some(par), Some(nm)) => (
                std::fs::canonicalize(par)
                    .map(|c| c.to_string_lossy().to_string())
                    .unwrap_or_else(|_| par.to_string_lossy().to_string()),
                nm.to_string_lossy().to_string(),
            ),
            _ => (String::new(), cleaned.clone()),
        };
        let joined = format!("{parent}/{name}").to_lowercase();
        // canonicos ya en minúsculas → solo normaliza dobles barras residuales
        joined.replace("//", "/")
    };
    norm(a) == norm(b)
}

fn build_args(opts: &EncodeOptions, video_codec: &str, sub_codec: &str, output_path: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["-y".into(), "-i".into(), opts.input_path.clone()];

    args.push("-map".into());
    args.push("0:v:0".into());
    for idx in &opts.selected_audio_indices {
        args.push("-map".into());
        args.push(format!("0:{idx}"));
    }
    for idx in &opts.selected_subtitle_indices {
        args.push("-map".into());
        args.push(format!("0:{idx}"));
    }

    args.push("-c:v".into());
    args.push(video_codec.into());

    match video_codec {
        "hevc_videotoolbox" => {
            // VideoToolbox no entiende -preset; usa su propia escala q:v
            args.push("-q:v".into());
            args.push("50".into());
        }
        "hevc_amf" => {
            // AMF no tiene preset "medium"; usa -quality y un modo de control de tasa
            args.push("-quality".into());
            args.push("balanced".into());
            args.push("-rc".into());
            args.push("cqp".into());
            args.push("-qp_i".into());
            args.push(opts.global_quality.clone());
            args.push("-qp_p".into());
            args.push(opts.global_quality.clone());
        }
        "hevc_nvenc" => {
            args.push("-preset".into());
            args.push("medium".into());
            // -cq solo surte efecto con un modo de control de tasa explícito; -b:v 0 deja el tamaño en manos de la calidad
            args.push("-rc".into());
            args.push("vbr".into());
            args.push("-cq".into());
            args.push(opts.global_quality.clone());
            args.push("-b:v".into());
            args.push("0".into());
        }
        "hevc_qsv" => {
            args.push("-preset".into());
            args.push("medium".into());
            args.push("-global_quality".into());
            args.push(opts.global_quality.clone());
        }
        _ => {
            // libx265 (CPU)
            args.push("-preset".into());
            args.push("medium".into());
            args.push("-crf".into());
            args.push(opts.global_quality.clone());
        }
    }

    if !opts.selected_audio_indices.is_empty() {
        args.push("-c:a".into());
        args.push("copy".into());
    }

    if !opts.selected_subtitle_indices.is_empty() {
        args.push("-c:s".into());
        args.push(sub_codec.into());
    }

    // -progress debe ir antes del fichero de salida para aplicarse a él.
    // pipe:2 → el progreso viaja por stderr, el canal que se comprueba que
    // fluye en vivo bajo Windows (stdout podía quedarse retenido en el pipe).
    args.push("-progress".into());
    args.push("pipe:2".into());
    args.push("-nostats".into());

    args.push(output_path.to_string());
    args
}

fn parse_hms_at(s: &str, start: usize) -> Option<f64> {
    let rest = s.get(start..)?.trim_start();
    let token: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == ':')
        .collect();
    let parts: Vec<&str> = token.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h: f64 = parts[0].parse().ok()?;
    let m: f64 = parts[1].parse().ok()?;
    let sec: f64 = parts[2].parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + sec)
}

fn parse_float_at(s: &str, start: usize) -> f64 {
    let Some(rest) = s.get(start..) else {
        return 0.0;
    };
    let rest = rest.trim_start();
    let token: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    token.parse().unwrap_or(0.0)
}

#[tauri::command]
pub async fn start_encoding(
    app: AppHandle,
    state: tauri::State<'_, JobState>,
    opts: EncodeOptions,
) -> Result<EncodeResult, String> {
    let ffmpeg = resolve_bin(&app, "ffmpeg");
    let wants_subs = !opts.selected_subtitle_indices.is_empty();
    let base = if opts.hardware_profile.is_empty() {
        "libx265".to_string()
    } else {
        opts.hardware_profile.clone()
    };

    // Escalera de degradación: codificador pedido + copy de subtítulos →
    // conversión a ASS (PGS/WebVTT/DVB no se multiplexan en MKV) → libx265 por CPU.
    let mut attempts: Vec<(String, &str)> = vec![(base.clone(), "copy")];
    if wants_subs {
        attempts.push((base.clone(), "ass"));
    }
    if base != "libx265" {
        attempts.push((
            "libx265".to_string(),
            if wants_subs { "ass" } else { "copy" },
        ));
    }

    let jid = opts.job_id.clone();
    let mut last_error = String::from("FFmpeg falló".to_string());

    if same_path(&opts.input_path, &opts.output_path) {
        return Ok(EncodeResult {
            success: false,
            compressed_size: None,
            error: Some(
                "El destino es el mismo fichero de origen (FFmpeg no edita en sitio). \
                 Renombre el archivo en la tarjeta o elija una carpeta de salida distinta."
                    .to_string(),
            ),
            output_path: String::new(),
        });
    }

    // Un destino ya existente no se machaca: se busca «nombre (2).mkv».
    // Se calcula una sola vez: los reintentos de la escalera sí pisan su
    // propio parcial, para eso va -y.
    let final_output = unique_output(&opts.output_path);

    for (i, (codec, subc)) in attempts.clone().into_iter().enumerate() {
        let args = build_args(&opts, &codec, subc, &final_output);
        let mut cmd = tokio::process::Command::new(&ffmpeg);
        cmd.args(&args)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped());
        no_window(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                return Ok(EncodeResult {
                    success: false,
                    compressed_size: None,
                    error: Some(format!("No se pudo iniciar FFmpeg ({ffmpeg}): {e}")),
                    output_path: String::new(),
                })
            }
        };

        if let Some(pid) = child.id() {
            state.pids.lock().unwrap().insert(jid.clone(), pid);
        }

        let stderr = child.stderr.take();

        let duration = Arc::new(Mutex::new(if opts.total_duration > 0.0 {
            opts.total_duration
        } else {
            1.0
        }));
        let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));

        // stderr → eventos de log + duración + progreso (-progress pipe:2)
        if let Some(stderr) = stderr {
            let app2 = app.clone();
            let jid2 = jid.clone();
            let dur2 = duration.clone();
            let tail2 = stderr_tail.clone();
            tauri::async_runtime::spawn(async move {
                let mut fps = 0.0f64;
                let mut speed = 0.0f64;
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if let Some(pos) = line.find("Duration:") {
                        if let Some(secs) = parse_hms_at(&line, pos + 9) {
                            *dur2.lock().unwrap() = secs.max(1.0);
                        }
                    }
                    if let Some(pos) = line.find("fps=") {
                        fps = parse_float_at(&line, pos + 4);
                    }
                    if let Some(pos) = line.find("speed=") {
                        speed = parse_float_at(&line, pos + 6);
                    }
                    if let Some(pos) = line.find("out_time=") {
                        if let Some(secs) = parse_hms_at(&line, pos + 9) {
                            let dur = *dur2.lock().unwrap();
                            let percent = ((secs / dur) * 100.0).clamp(0.0, 100.0).round() as u32;
                            let time_str: String = line[pos + 9..].chars().take(8).collect();
                            let eta_secs = if speed > 0.01 && dur > secs {
                                (dur - secs) / speed
                            } else {
                                0.0
                            };
                            let eta_str = if eta_secs > 0.0 {
                                format_hms(eta_secs)
                            } else {
                                String::new()
                            };
                            let _ = app2.emit(
                                &format!("encoding-progress-{jid2}"),
                                ProgressPayload {
                                    percent,
                                    time_str,
                                    fps,
                                    eta_str,
                                    eta_secs,
                                },
                            );
                        }
                    }
                    // Ruido conocido de muxing MKV: no merece evento de log ni
                    // desplazar del tail el mensaje de error real.
                    if line.contains("Starting new cluster due to") {
                        continue;
                    }
                    {
                        let mut tail = tail2.lock().unwrap();
                        if tail.len() >= 60 {
                            tail.pop_front();
                        }
                        tail.push_back(line.clone());
                    }
                    let _ = app2.emit(&format!("encoding-log-{jid2}"), &line);
                }
            });
        }

        let status = child.wait().await;
        state.pids.lock().unwrap().remove(&jid);
        let was_cancelled = state.cancelled.lock().unwrap().remove(&jid);

        if let Ok(s) = &status {
            if s.success() {
                let size = std::fs::metadata(&final_output).map(|m| m.len()).ok();
                return Ok(EncodeResult {
                    success: true,
                    compressed_size: size,
                    error: None,
                    output_path: final_output.clone(),
                });
            }
        }

        if was_cancelled {
            // El parcial de un cancelado no se queda pudriendo la carpeta:
            // final_output no existía antes de este trabajo (unique_output).
            let _ = std::fs::remove_file(&final_output);
            return Ok(EncodeResult {
                success: false,
                compressed_size: None,
                error: Some("Cancelado por el usuario".to_string()),
                output_path: String::new(),
            });
        }

        let code = status.as_ref().ok().and_then(|s| s.code());
        let tail: String = stderr_tail
            .lock()
            .unwrap()
            .iter()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        last_error = format!("FFmpeg falló (código {code:?}):\n{tail}");

        if let Some((next_codec, next_subc)) = attempts.get(i + 1) {
            let _ = app.emit(
                &format!("encoding-log-{jid}"),
                format!("⚠️ FFmpeg falló con {codec} (subtítulos: {subc}). Reintentando con {next_codec} (subtítulos: {next_subc})..."),
            );
        }
    }

    // La escalera se agotó: ni rastro del parcial.
    let _ = std::fs::remove_file(&final_output);
    Ok(EncodeResult {
        success: false,
        compressed_size: None,
        error: Some(last_error),
        output_path: String::new(),
    })
}

#[tauri::command]
pub async fn cancel_encoding(state: tauri::State<'_, JobState>, job_id: String) -> Result<bool, String> {
    let pid = state.pids.lock().unwrap().get(&job_id).copied();
    let Some(pid) = pid else {
        return Ok(false);
    };
    state.cancelled.lock().unwrap().insert(job_id);

    #[cfg(windows)]
    {
        let mut cmd = tokio::process::Command::new("taskkill");
        cmd.args(["/F", "/PID", &pid.to_string()]);
        no_window(&mut cmd);
        let _ = cmd.output().await;
    }
    #[cfg(not(windows))]
    {
        let _ = tokio::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .output()
            .await;
    }
    Ok(true)
}
