use std::path::Path;
use std::sync::Mutex;
use base64::prelude::*;
use tauri::{Manager, State};

#[cfg(target_os = "windows")]
#[link(name = "dwmapi")]
unsafe extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: *mut core::ffi::c_void,
        dwattribute: u32,
        pvattribute: *const core::ffi::c_void,
        cbattribute: u32,
    ) -> i32;
}

#[cfg(target_os = "windows")]
fn apply_windows_titlebar_style(window: &tauri::WebviewWindow) {
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;
    // Royal Blue #2563EB -> COLORREF (0x00BBGGRR) = 0x00EB6325
    let caption_color: u32 = 0x00EB6325;
    // Pure White #FFFFFF -> COLORREF (0x00BBGGRR) = 0x00FFFFFF
    let text_color: u32 = 0x00FFFFFF;

    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_CAPTION_COLOR,
                &caption_color as *const u32 as *const core::ffi::c_void,
                core::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_TEXT_COLOR,
                &text_color as *const u32 as *const core::ffi::c_void,
                core::mem::size_of::<u32>() as u32,
            );
        }
    }
}

struct OpenedFileState(Mutex<Option<String>>);

#[tauri::command]
fn get_opened_file(state: State<'_, OpenedFileState>) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

#[tauri::command]
fn list_folder_images(file_path: String) -> Result<Vec<String>, String> {
    let path = Path::new(&file_path);
    let parent = if path.is_dir() {
        path
    } else {
        path.parent().ok_or("No parent directory")?
    };

    let entries = std::fs::read_dir(parent).map_err(|e| e.to_string())?;
    let mut images: Vec<String> = Vec::new();
    let valid_exts = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                if valid_exts.contains(&ext.to_lowercase().as_str()) {
                    if let Some(s) = p.to_str() {
                        images.push(s.to_string());
                    }
                }
            }
        }
    }
    images.sort_by_key(|a| a.to_lowercase());
    Ok(images)
}

// Base64 문자열을 받아 로컬 디스크에 바이너리로 저장
#[tauri::command]
fn save_file_base64(file_path: String, base64_data: String) -> Result<(), String> {
    let bytes = BASE64_STANDARD.decode(&base64_data).map_err(|e| format!("Base64 디코딩 실패: {}", e))?;
    std::fs::write(&file_path, bytes).map_err(|e| format!("디스크 쓰기 실패: {}", e))?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_file = std::env::args().nth(1).and_then(|arg| {
        let path = Path::new(&arg);
        if !path.is_file() {
            return None;
        }
        let resolved = if path.is_relative() {
            std::env::current_dir()
                .ok()
                .map(|cwd| cwd.join(path))
                .and_then(|abs| abs.to_str().map(|s| s.to_string()))
        } else {
            None
        };
        Some(resolved.unwrap_or(arg))
    });

    tauri::Builder::default()
        .manage(OpenedFileState(Mutex::new(initial_file)))
        .setup(|app| {
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                apply_windows_titlebar_style(&window);
            }
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            list_folder_images,
            save_file_base64,
            get_opened_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}