// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ffmpeg;

use tauri::{AppHandle, Manager};

/// Directorio de SO para los binarios empaquetados (resources/bin/<os>/).
pub fn os_dir() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

/// Localiza ffmpeg/ffprobe: recurso empaquetado, ruta de desarrollo o PATH.
pub fn resolve_bin(app: &AppHandle, name: &str) -> String {
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    let candidates = [
        format!("bin/{}/{}", os_dir(), exe),
        format!("{}/{}", os_dir(), exe),
    ];
    for candidate in &candidates {
        if let Ok(p) = app.path().resolve(candidate, tauri::path::BaseDirectory::Resource) {
            if p.exists() {
                return p.to_string_lossy().into_owned();
            }
        }
    }

    // En `tauri dev` el cwd es src-tauri/
    let dev = std::path::Path::new("binaries").join(os_dir()).join(&exe);
    if dev.exists() {
        return dev.to_string_lossy().into_owned();
    }

    // Último recurso: PATH del sistema
    exe
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(ffmpeg::JobState::default())
        .invoke_handler(tauri::generate_handler![
            ffmpeg::get_media_info,
            ffmpeg::start_encoding,
            ffmpeg::cancel_encoding,
            scan_paths,
            trash_file,
            rename_file,
            shutdown_system,
            suspend_system,
            detect_gpu
        ])
        .run(tauri::generate_context!())
        .expect("error while running SinCracK Video Compressor");
}

const VIDEO_EXTENSIONS: [&str; 7] = [".mkv", ".mp4", ".avi", ".mov", ".webm", ".m4v", ".ts"];

fn walk_videos(target: &std::path::Path, out: &mut Vec<String>) {
    let Ok(meta) = std::fs::metadata(target) else {
        return;
    };
    if meta.is_file() {
        if let Some(ext) = target.extension().and_then(|e| e.to_str()) {
            let dotted = format!(".{}", ext.to_lowercase());
            if VIDEO_EXTENSIONS.contains(&dotted.as_str()) {
                out.push(target.to_string_lossy().into_owned());
            }
        }
    } else if meta.is_dir() {
        let Ok(entries) = std::fs::read_dir(target) else {
            return;
        };
        let mut children: Vec<_> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
        children.sort();
        for child in children {
            walk_videos(&child, out);
        }
    }
}

#[tauri::command]
fn scan_paths(paths: Vec<String>) -> Vec<String> {
    let mut result = Vec::new();
    for p in paths {
        walk_videos(std::path::Path::new(&p), &mut result);
    }
    result
}

#[tauri::command]
fn trash_file(path: String) -> Result<(), String> {
    trash::delete(&path).map_err(|e| format!("No se pudo mover a la papelera: {e}"))
}

/// Renombra el archivo original en su propia carpeta (sin comprimir).
/// El destino se calcula en el frente (misma carpeta + outputName).
#[tauri::command]
fn rename_file(path: String, new_name: String) -> Result<String, String> {
    let old = std::path::Path::new(&path);
    let parent = old
        .parent()
        .ok_or_else(|| "Ruta sin carpeta contenedora".to_string())?;
    let target = parent.join(&new_name);
    if target == old {
        return Ok(path);
    }
    if target.exists() {
        return Err(format!("Ya existe un archivo llamado «{new_name}» en esa carpeta"));
    }
    std::fs::rename(old, &target).map_err(|e| format!("No se pudo renombrar: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
async fn shutdown_system() {
    #[cfg(windows)]
    let status = tokio::process::Command::new("shutdown")
        .args(["/s", "/f", "/t", "0"])
        .status()
        .await;
    #[cfg(target_os = "macos")]
    let status = tokio::process::Command::new("osascript")
        .args(["-e", "tell application \"System Events\" to shut down"])
        .status()
        .await;
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let status = tokio::process::Command::new("shutdown")
        .args(["-h", "now"])
        .status()
        .await;
    let _ = status;
}

#[tauri::command]
async fn suspend_system() {
    #[cfg(windows)]
    let status = tokio::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)",
        ])
        .status()
        .await;
    #[cfg(target_os = "macos")]
    let status = tokio::process::Command::new("pmset")
        .args(["sleepnow"])
        .status()
        .await;
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let status = tokio::process::Command::new("systemctl")
        .args(["suspend"])
        .status()
        .await;
    let _ = status;
}

#[tauri::command]
async fn detect_gpu() -> String {
    #[cfg(windows)]
    {
        let mut cmd = tokio::process::Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name",
        ]);
        ffmpeg::no_window(&mut cmd);
        if let Ok(out) = cmd.output().await {
            let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
            if text.contains("nvidia") {
                return "hevc_nvenc".into();
            }
            if text.contains("intel") {
                return "hevc_qsv".into();
            }
            if text.contains("amd") || text.contains("radeon") {
                return "hevc_amf".into();
            }
        }
        return "libx265".into();
    }
    #[cfg(target_os = "macos")]
    {
        "hevc_videotoolbox".into()
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        "libx265".into()
    }
}
