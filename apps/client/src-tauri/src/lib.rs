#[cfg(not(target_os = "android"))]
#[tauri::command]
fn runtime_platform() -> &'static str {
    std::env::consts::OS
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(target_os = "android"))]
    let builder = builder.invoke_handler(tauri::generate_handler![runtime_platform]);
    builder.run(tauri::generate_context!()).expect("failed to run Voice Fleet");
}
