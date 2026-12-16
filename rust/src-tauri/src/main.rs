#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
};
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Engine(Child);

impl Drop for Engine {
    fn drop(&mut self) {
        self.0.stdin.take();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if matches!(self.0.try_wait(), Ok(None)) {
                let _ = Command::new("taskkill.exe")
                    .args(["/T", "/F", "/PID", &self.0.id().to_string()])
                    .creation_flags(0x08000000)
                    .output();
            }
        }
        #[cfg(target_os = "macos")]
        unsafe {
            // The child owns a separate process group, including FFmpeg and Python.
            libc::kill(-(self.0.id() as i32), libc::SIGKILL);
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(target_os = "macos")]
fn vault_key() -> Result<String> {
    use security_framework::passwords::{get_generic_password, set_generic_password};
    let service = "com.majidux.videoeditor.rust";
    let key = match get_generic_password(service, "vault") {
        Ok(key) => key,
        Err(e) if e.code() == -25300 => {
            let mut key = vec![0u8; 32];
            getrandom::fill(&mut key).map_err(|_| "Cannot create vault key")?;
            set_generic_password(service, "vault", &key)?;
            key
        }
        Err(e) => return Err(e.into()),
    };
    Ok(key.iter().map(|b| format!("{b:02x}")).collect())
}

fn start(engine_dir: &Path, data: &Path, exports: &Path) -> Result<(Engine, Url)> {
    let exe = std::env::current_exe()?;
    let bin = exe.parent().ok_or("Missing application directory")?;
    let binary = |name: &str| bin.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    let mut cmd = Command::new(binary("node"));
    cmd.arg(engine_dir.join("app.mjs"))
        .arg("--desktop")
        .current_dir(engine_dir)
        .env_remove("NODE_OPTIONS")
        .env("VIDEO_EDITOR_DATA", data)
        .env("VIDEO_EDITOR_EXPORTS", exports)
        .env("FFMPEG_PATH", binary("ffmpeg"))
        .env("FFPROBE_PATH", binary("ffprobe"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    if std::env::var_os("VIDEO_EDITOR_TOOLS").is_none() {
        cmd.env("VIDEO_EDITOR_TOOLS", data.join("tools"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0).env("EDITOR_VAULT_KEY", vault_key()?);
    }
    let mut engine = Engine(cmd.spawn()?);
    engine.0.stdin.as_mut().unwrap().write_all(b"start\n")?;
    let mut lines = BufReader::new(engine.0.stdout.take().unwrap()).lines();
    let url = Url::parse(&lines.next().ok_or("Editor service failed to start")??)?;
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none() {
        return Err("Invalid local editor address".into());
    }
    std::thread::spawn(move || {
        for line in lines.map_while(std::result::Result::ok) {
            if let Some(address) = line.strip_prefix("browser ") {
                if let Ok(target) = Url::parse(address) {
                    if target.scheme() == "https" && matches!(target.host_str(),
                        Some("auth.openai.com" | "accounts.google.com" | "console.cloud.google.com" | "studio.youtube.com")) {
                        let _ = open::that(target.as_str());
                    }
                }
            }
        }
    });
    Ok((engine, url))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            let paths = app.path();
            let (engine, url) = start(
                &paths.resource_dir()?.join("engine"),
                &paths.app_local_data_dir()?,
                &paths.video_dir()?.join("AI Video Editor").join("Exports"),
            )?;
            app.manage(Mutex::new(Some(engine)));
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.clone()))
                .title("AI Video Editor")
                .inner_size(1370.0, 900.0)
                .min_inner_size(720.0, 540.0)
                .disable_drag_drop_handler()
                .on_navigation(move |next| next == &url)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Could not start the editor")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(engine) = app.try_state::<Mutex<Option<Engine>>>() {
                    engine.lock().unwrap().take();
                }
            }
        });
}
