use std::path::Path;
use base64::prelude::*;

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
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![list_folder_images, save_file_base64])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}