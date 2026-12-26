use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_opener::OpenerExt;

use crate::model::exports_dir;

#[derive(Default)]
pub struct UpdaterState {
    pub downloading: Arc<AtomicBool>,
    pub cancelled: Arc<AtomicBool>,
}

#[derive(Clone, Serialize)]
pub struct DownloadProgress {
    pub percent: i32,
    pub downloaded: u64,
    pub total: u64,
}

#[derive(Clone, Serialize)]
pub struct UpdateInstallOutcome {
    pub status: String,
    pub path: String,
}

/// Detect whether the running binary is installed (NSIS / Program Files / Local Programs)
/// or running as a standalone portable executable.
pub fn detect_install_mode() -> String {
    match std::env::current_exe() {
        Ok(exe) => detect_install_mode_for_exe(&exe).to_string(),
        Err(_) => "portable".to_string(),
    }
}

fn detect_install_mode_for_exe(exe: &Path) -> &'static str {
    if let Some(parent) = exe.parent() {
        if parent.join("uninstall.exe").exists() {
            return "installed";
        }
        let parent_lower = parent.to_string_lossy().to_lowercase();
        if parent_lower.contains("\\program files")
            || parent_lower.contains("\\appdata\\local\\programs\\")
            || parent_lower.ends_with("\\appdata\\local\\programs")
        {
            return "installed";
        }
    }
    "portable"
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i] as u32;
        let b1 = if i + 1 < input.len() { input[i + 1] as u32 } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn encode_powershell_utf16le_base64(script: &str) -> String {
    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    encode_base64(&bytes)
}

/// Remove leftover `.old` executable left from a previous self-update.
pub fn cleanup_old_exe() {
    if let Ok(exe) = std::env::current_exe() {
        let old = append_suffix(&exe, ".old");
        if old.exists() {
            let _ = fs::remove_file(&old);
        }
        let staging = append_suffix(&exe, ".new");
        if staging.exists() {
            let _ = fs::remove_file(&staging);
        }
    }
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn sanitize_filename(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "TheOther-update.exe".to_string()
    } else {
        clean
    }
}

fn verify_binary_magic(path: &Path, lower_name: &str) -> Result<(), String> {
    let mut f = File::open(path).map_err(|e| format!("无法读取已下载文件：{}", e))?;
    let meta = f.metadata().map_err(|e| format!("无法检查文件大小：{}", e))?;
    if meta.len() < 65_536 {
        return Err("下载文件体积异常过小，可能网络被劫持或链接已失效".into());
    }
    let mut hdr = [0u8; 4];
    f.read_exact(&mut hdr)
        .map_err(|e| format!("无法校验文件头：{}", e))?;
    if lower_name.ends_with(".exe") {
        if hdr[0] != b'M' || hdr[1] != b'Z' {
            return Err("下载的文件不是有效的 Windows 可执行程序（PE 校验失败）".into());
        }
    } else if lower_name.ends_with(".msi") {
        if hdr != [0xD0, 0xCF, 0x11, 0xE0] {
            return Err("下载的文件不是有效的 MSI 安装包".into());
        }
    }
    Ok(())
}

pub async fn download_and_install(
    app: AppHandle,
    downloading: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    url: String,
    file_name: String,
) -> Result<UpdateInstallOutcome, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("无效的下载地址".into());
    }
    if downloading
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("已有更新正在下载中".into());
    }
    cancelled.store(false, Ordering::SeqCst);

    let safe_name = sanitize_filename(&file_name);
    let lower_name = safe_name.to_lowercase();
    let app_clone = app.clone();
    let dl_flag = downloading.clone();
    let cancel_flag = cancelled.clone();

    let result = tauri::async_runtime::spawn_blocking(move || -> Result<UpdateInstallOutcome, String> {
        let temp_dir = std::env::temp_dir().join("theother-updates");
        fs::create_dir_all(&temp_dir).map_err(|e| format!("无法创建临时目录：{}", e))?;
        let part_path = temp_dir.join(format!("{}.part", safe_name));
        let final_temp = temp_dir.join(&safe_name);
        let _ = fs::remove_file(&part_path);
        let _ = fs::remove_file(&final_temp);

        let client = reqwest::blocking::Client::builder()
            .user_agent("TheOther-Desktop-Updater")
            .redirect(reqwest::redirect::Policy::limited(10))
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|e| format!("初始化网络客户端失败：{}", e))?;

        let mut resp = client
            .get(&url)
            .send()
            .map_err(|e| format!("连接下载服务器失败：{}", e))?;
        if !resp.status().is_success() {
            return Err(format!("下载服务器返回 HTTP {}", resp.status().as_u16()));
        }

        let total = resp.content_length().unwrap_or(0);
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now();

        let _ = app_clone.emit(
            "updater:progress",
            DownloadProgress {
                percent: 0,
                downloaded: 0,
                total,
            },
        );

        {
            let mut out = File::create(&part_path).map_err(|e| format!("创建临时文件失败：{}", e))?;
            let mut buf = [0u8; 32 * 1024];
            loop {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(out);
                    let _ = fs::remove_file(&part_path);
                    return Err("CANCELLED".into());
                }
                let n = resp
                    .read(&mut buf)
                    .map_err(|e| format!("下载中断：{}", e))?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n])
                    .map_err(|e| format!("写入临时文件失败：{}", e))?;
                downloaded += n as u64;
                if last_emit.elapsed() >= Duration::from_millis(120) {
                    last_emit = Instant::now();
                    let percent = if total > 0 {
                        ((downloaded.saturating_mul(100)) / total).min(99) as i32
                    } else {
                        -1
                    };
                    let _ = app_clone.emit(
                        "updater:progress",
                        DownloadProgress {
                            percent,
                            downloaded,
                            total,
                        },
                    );
                }
            }
            out.flush().map_err(|e| format!("刷新文件失败：{}", e))?;
        }

        if let Err(err) = verify_binary_magic(&part_path, &lower_name) {
            let _ = fs::remove_file(&part_path);
            return Err(err);
        }

        fs::rename(&part_path, &final_temp).map_err(|e| format!("保存临时安装包失败：{}", e))?;

        let _ = app_clone.emit(
            "updater:progress",
            DownloadProgress {
                percent: 100,
                downloaded,
                total: if total > 0 { total } else { downloaded },
            },
        );

        // Installer package (.msi or *-setup.exe): launch installer directly
        if lower_name.ends_with(".msi")
            || lower_name.contains("setup")
            || lower_name.contains("installer")
        {
            let path_str = final_temp.display().to_string();
            app_clone
                .opener()
                .open_path(path_str.clone(), None::<&str>)
                .map_err(|e| format!("无法启动安装程序：{}", e))?;
            return Ok(UpdateInstallOutcome {
                status: "installer_opened".into(),
                path: path_str,
            });
        }

        // Portable standalone Windows .exe: atomic rename + relaunch
        if lower_name.ends_with(".exe") {
            if let Ok(current_exe) = std::env::current_exe() {
                if let Ok(outcome) = apply_portable_exe_swap(&app_clone, &current_exe, &final_temp)
                {
                    return Ok(outcome);
                }
            }
        }

        // Fallback (e.g. non-writable Program Files directory): save to exports folder and open it
        let dest_dir = exports_dir();
        let _ = fs::create_dir_all(&dest_dir);
        let fallback_dest = dest_dir.join(&safe_name);
        let _ = fs::remove_file(&fallback_dest);
        fs::copy(&final_temp, &fallback_dest)
            .map_err(|e| format!("无法保存更新文件到导出目录：{}", e))?;
        let _ = fs::remove_file(&final_temp);
        let _ = app_clone
            .opener()
            .open_path(dest_dir.display().to_string(), None::<&str>);
        Ok(UpdateInstallOutcome {
            status: "saved_to_folder".into(),
            path: fallback_dest.display().to_string(),
        })
    })
    .await
    .map_err(|e| format!("下载线程异常：{}", e))?;

    dl_flag.store(false, Ordering::SeqCst);
    result
}

#[cfg(target_os = "windows")]
fn apply_portable_exe_swap(
    app: &AppHandle,
    current_exe: &Path,
    downloaded_exe: &Path,
) -> Result<UpdateInstallOutcome, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let new_exe = append_suffix(current_exe, ".new");
    let old_exe = append_suffix(current_exe, ".old");
    let _ = fs::remove_file(&new_exe);
    let _ = fs::remove_file(&old_exe);

    fs::copy(downloaded_exe, &new_exe).map_err(|e| format!("复制新程序失败：{}", e))?;
    let _ = fs::remove_file(downloaded_exe);

    fs::rename(current_exe, &old_exe).map_err(|e| {
        let _ = fs::remove_file(&new_exe);
        format!("重命名旧程序失败：{}", e)
    })?;

    if let Err(e) = fs::rename(&new_exe, current_exe) {
        let _ = fs::rename(&old_exe, current_exe);
        return Err(format!("写入新程序失败：{}", e));
    }

    // Launch new exe after ~900ms via UTF-16LE Base64 PowerShell -EncodedCommand so paths
    // containing &, %, ^, spaces, quotes, or Unicode characters are handled safely.
    let exe_str = current_exe.display().to_string();
    let escaped_path = exe_str.replace('\'', "''");
    let ps_script = format!(
        "Start-Sleep -Milliseconds 900; Start-Process -FilePath '{}'",
        escaped_path
    );
    let encoded_cmd = encode_powershell_utf16le_base64(&ps_script);
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-EncodedCommand",
            &encoded_cmd,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();

    let app_exit = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(280));
        app_exit.exit(0);
    });

    Ok(UpdateInstallOutcome {
        status: "restarting".into(),
        path: exe_str,
    })
}

#[cfg(not(target_os = "windows"))]
fn apply_portable_exe_swap(
    _app: &AppHandle,
    _current_exe: &Path,
    _downloaded_exe: &Path,
) -> Result<UpdateInstallOutcome, String> {
    Err("非 Windows 平台不支持 exe 替换".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_and_powershell_utf16le_encoding() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        // "hi" in UTF-16LE is [0x68, 0x00, 0x69, 0x00] -> "aABpAA=="
        assert_eq!(encode_powershell_utf16le_base64("hi"), "aABpAA==");
    }

    #[test]
    fn install_mode_detection_rules() {
        assert_eq!(
            detect_install_mode_for_exe(Path::new(r"C:\Program Files\The Other\The Other.exe")),
            "installed"
        );
        assert_eq!(
            detect_install_mode_for_exe(Path::new(
                r"C:\Users\alice\AppData\Local\Programs\The Other\The Other.exe"
            )),
            "installed"
        );
        assert_eq!(
            detect_install_mode_for_exe(Path::new(r"D:\PortableApps\TheOther\theother.exe")),
            "portable"
        );
    }
}
