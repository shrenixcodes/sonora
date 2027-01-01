# Sonora Architecture & IPC Overview

Sonora pairs a lightweight vanilla TypeScript + WebGL frontend (`main` window) with a Rust/Tauri 2 backend and a hidden `music.youtube.com` WebView2 window (`ytm`).

## High-Level Process & Window Flow

```mermaid
flowchart LR
  UI["Main Window (TypeScript + WebGL)\nsrc/main.ts"] <-->|Tauri Commands & Events| Core["Tauri Rust Backend\nsrc-tauri/src/lib.rs"]
  Core <-->|ytm_control / ytm_request / ytm://state| YTM["Hidden YTM WebView2\nmusic.youtube.com + ytm_bridge.js"]
  YTM -->|WebResourceRequested + JSON inspection| Adblock["adblock-rust + ytm_ad_filter.js\nsrc-tauri/src/adblock.rs"]
  Core -->|CoreAudio| Audio["Windows Audio Output Devices\nsrc-tauri/src/audio_devices.rs"]
  Core -->|IPC| Discord["Discord Rich Presence\nsrc-tauri/src/discord.rs"]
  Core -->|HTTPS| Updater["GitHub Releases Updater\nsrc-tauri/src/updater.rs"]
  UI -->|HTTPS| LRCLIB["LRCLIB Synced Lyrics\nsrc/lib/lyrics/providers.ts"]
```

## Two-Window Security Model

* **`main` window ([default.json](../src-tauri/capabilities/default.json)):** Runs the bundled frontend with CSP restricting external connections to `'self'`, Tauri IPC (`ipc:` / `http://ipc.localhost`), and `https://lrclib.net`. Artwork images load from Google/YouTube CDN origins (`lh3.googleusercontent.com`, `yt3.googleusercontent.com`, `yt3.ggpht.com`, `*.ytimg.com`).
* **`ytm` window ([ytm-bridge.json](../src-tauri/capabilities/ytm-bridge.json)):** Loads `https://music.youtube.com/` in a hidden window on the same WebView2 engine and profile as `main`, so the two share one set of browser processes ([shared_profile.rs](../src-tauri/src/shared_profile.rs)). The two pages are different origins in separate renderer processes, so neither can read the other's cookies or storage, and `main`'s content security policy blocks requests to Google. Signing out deletes the cookies and YouTube Music's site storage only, never the interface's data. Its capability grants **only** `allow-ytm-report` and `allow-ytm-response` on `https://music.youtube.com/*`. Closing the sign-in window hides it rather than terminating playback; exiting `main` closes the application ([lib.rs](../src-tauri/src/lib.rs)).
* **Output device access ([page_output.rs](../src-tauri/src/page_output.rs)):** Once you pick an output device, and until Sonora closes, both pages get the browser's `speaker-selection` permission, so they can see the names of your output devices. The microphone and camera stay blocked.

## Native Tauri Commands & Subsystems

| Module | Commands / Responsibilities |
| --- | --- |
| [commands.rs](../src-tauri/src/commands.rs) | `get_app_info`, `get_platform_info` — returns compiled crate version and host OS/architecture |
| [ytm.rs](../src-tauri/src/ytm.rs) | `ytm_control`, `ytm_request`, `ytm_report`, `ytm_response`, `ytm_set_signin_visible`, `ytm_sign_out` — bridges playback controls, audio config, account status, and catalog queries (`ytm://state`, `ytm://response`) |
| [adblock.rs](../src-tauri/src/adblock.rs) | Intercepts WebView2 network requests on Windows using `adblock-rust` (`0.13.6`) with bundled EasyList & Brave filter lists (refreshed at most once every 24h over HTTPS, with the compiled engine cached on disk so launches skip re-parsing) alongside `ytm_ad_filter.js`, which takes the ads out of player responses. The names of those ad fields are built in and added to from Brave's own YouTube Music rule (`listed_ad_fields`); only names are read from the list, never code |
| [audio_devices.rs](../src-tauri/src/audio_devices.rs) | `get_audio_output_devices`, `set_audio_output_device` — enumerates Windows Core Audio endpoints and remembers which one Sonora plays on, also while it is switched off |
| [page_output.rs](../src-tauri/src/page_output.rs) | Has the YouTube Music page play on that device itself (`output` in `ytm_bridge.js`), so no other app's sound moves. If WebView2 refuses, `audio_devices.rs` falls back to Windows' per-app setting (`AudioPolicyConfig`), which all WebView2 apps share |
| [window_mode.rs](../src-tauri/src/window_mode.rs) | `set_floating_regions`, `present_main_window`, `follow_cursor_to_monitor`, `settle_restored_window` — samples the cursor in floating layout (`50ms` near a panel, up to `250ms` far from one, `500ms` idle) so transparent gaps pass clicks to the desktop; moves the window to another monitor when the frame is dropped there and turns Windows snaps into frame placements; emits `sonora://will-minimize`, `sonora://minimize`, and `sonora://restore` |
| [taskbar.rs](../src-tauri/src/taskbar.rs) | `set_taskbar_buttons` — shows Like, Previous, Play/Pause, Next, and Repeat under the taskbar preview (`ITaskbarList3`) and emits `sonora://taskbar-button` when one is pressed, which [taskbar.ts](../src/lib/taskbar.ts) passes to the playback engine and likes. Icons are drawn in `taskbar_icons.rs` for the window's scaling and the taskbar's light or dark theme |
| [discord.rs](../src-tauri/src/discord.rs) | `discord_set_activity`, `discord_clear_activity` — background worker maintaining Discord IPC (track title, play/pause badges, and Sonora icon fallback) on every signed-in Discord account, with `15s` reconnect, `60s` keepalive refresh, and `70s` paused timeout |
| [updater.rs](../src-tauri/src/updater.rs) | `check_for_updates`, `install_update` — checks GitHub Releases API, downloads the Windows NSIS installer from Sonora's own release to `%TEMP%\sonora-updates`, checks its SHA-256 against the release asset digest, launches it, and exits |

## Frontend Layout & Routing

* **Views (`src/views/`):** Hash router ([router.ts](../src/lib/router.ts)) dispatches `/`, `/explore`, `/search`, `/liked`, `/playlists`, `/albums`, `/artists`, `/history`, `/playlist`, `/artist`, `/settings`, and `/now-playing`.
* **Persistent Shell (`src/components/`):** Titlebar (drag handle, history nav, refresh, `Ctrl+K` search, window controls), collapsible Sidebar / floating icon rail, Up Next queue panel (grip-handle reorderable), and bottom Player bar (playback controls, elastic seek slider, volume, queue/lyrics toggles, per-app output device menu).
* **Floating vs. Full Window Mode ([window-mode.ts](../src/lib/window-mode.ts)):** When unmaximized, `html[data-window="floating"]` switches the shell to detached rounded islands (`--stage-radius: 26px`) and reports interactive `HitRect` boxes via `set_floating_regions`. Browser-only preview (`pnpm dev`) supports `?window=floating`.
