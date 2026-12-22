//! Beluga's name and icon on its sounds in the Windows volume mixer (BLG-1293).
//!
//! WebView2 plays a page's sound from its own process, msedgewebview2.exe. Windows names an audio
//! session after the process that plays it, so a call's voices showed in the volume mixer (and in
//! Settings › Sound › Volume mixer) as "Microsoft Edge WebView2", next to every other app that
//! uses WebView2. A session can carry a name and an icon of its own (IAudioSessionControl::
//! SetDisplayName / SetIconPath), so Beluga gives its WebView2 processes' sessions "Beluga" and
//! the app's icon. Only the processes Beluga started are touched: other apps' WebView2 keep theirs.
//!
//! A session exists only once something plays, so the page asks for this when a call's sound
//! starts (`name_audio_sessions`), and it's tried a few times as the sessions come up.

use crate::update_rules::WinProc;

/// The program WebView2 runs its browser, audio and other processes in.
const WEBVIEW2_EXE: &str = "msedgewebview2.exe";

/// The name the volume mixer shows for Beluga's sounds.
#[cfg_attr(not(windows), allow(dead_code))]
const DISPLAY_NAME: &str = crate::channel::APP_NAME;

/// Beluga's own WebView2 processes: every msedgewebview2.exe under `root`, however deep.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn webview_pids(procs: &[WinProc], root: u32) -> Vec<u32> {
    let mut seen = vec![root];
    let mut under = vec![root];
    let mut found = Vec::new();
    while let Some(parent) = under.pop() {
        for p in procs.iter().filter(|p| p.ppid == parent) {
            if seen.contains(&p.pid) {
                continue;
            }
            seen.push(p.pid);
            under.push(p.pid);
            if p.exe.eq_ignore_ascii_case(WEBVIEW2_EXE) {
                found.push(p.pid);
            }
        }
    }
    found
}

/// Name Beluga's sounds now and a few times more as their sessions come up.
#[tauri::command]
pub fn name_audio_sessions() {
    #[cfg(windows)]
    std::thread::spawn(|| {
        for wait in [300u64, 1_500, 5_000] {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            win::name_sessions();
        }
    });
}

#[cfg(windows)]
mod win {
    use super::{webview_pids, DISPLAY_NAME};
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::Media::Audio::{
        eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    /// Every session of Beluga's WebView2 processes, on every speaker, gets Beluga's name and icon.
    /// Anything that fails is left as it was: the mixer then shows WebView2's name, as before.
    pub fn name_sessions() {
        let Some(procs) = crate::updater::windows_processes() else {
            return;
        };
        let pids = webview_pids(&procs, std::process::id());
        if pids.is_empty() {
            return;
        }
        let icon = std::env::current_exe()
            .ok()
            .map(|exe| HSTRING::from(format!("{},0", exe.display())));
        // SAFETY: COM is started on this thread for this call and ended after; every interface
        // is dropped before CoUninitialize.
        unsafe {
            if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                return;
            }
            let _ = name_on_every_speaker(&pids, icon.as_ref());
            CoUninitialize();
        }
    }

    unsafe fn name_on_every_speaker(
        pids: &[u32],
        icon: Option<&HSTRING>,
    ) -> windows::core::Result<()> {
        let name = HSTRING::from(DISPLAY_NAME);
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let speakers = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        for i in 0..speakers.GetCount()? {
            let Ok(speaker) = speakers.Item(i) else {
                continue;
            };
            let Ok(manager) = speaker.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                continue;
            };
            let Ok(sessions) = manager.GetSessionEnumerator() else {
                continue;
            };
            for j in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(session) = sessions.GetSession(j) else {
                    continue;
                };
                let Ok(control) = session.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                if !control.GetProcessId().is_ok_and(|pid| pids.contains(&pid)) {
                    continue;
                }
                let _ = session.SetDisplayName(PCWSTR(name.as_ptr()), std::ptr::null());
                if let Some(icon) = icon {
                    let _ = session.SetIconPath(PCWSTR(icon.as_ptr()), std::ptr::null());
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::webview_pids;
    use crate::update_rules::WinProc;

    fn p(pid: u32, ppid: u32, exe: &str) -> WinProc {
        WinProc {
            pid,
            ppid,
            exe: exe.to_string(),
        }
    }

    #[test]
    fn finds_only_belugas_own_webview2_processes() {
        let procs = [
            p(10, 1, "Beluga.exe"),
            p(20, 10, "msedgewebview2.exe"),
            p(21, 20, "msedgewebview2.exe"),
            p(22, 20, "MSEDGEWEBVIEW2.EXE"),
            p(30, 10, "node.exe"),
            // Another app's WebView2.
            p(50, 1, "Teams.exe"),
            p(51, 50, "msedgewebview2.exe"),
        ];
        let mut pids = webview_pids(&procs, 10);
        pids.sort();
        assert_eq!(pids, vec![20, 21, 22]);
    }

    #[test]
    fn a_loop_in_the_parent_ids_ends() {
        let procs = [
            p(2, 3, "msedgewebview2.exe"),
            p(3, 2, "msedgewebview2.exe"),
            p(4, 4, "x.exe"),
        ];
        assert_eq!(webview_pids(&procs, 2), vec![3]);
    }
}
