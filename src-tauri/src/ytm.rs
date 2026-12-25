//! YouTube Music bridge.
//!
//! Sonora plays music through the official music.youtube.com web app running
//! in a hidden webview on the interface's WebView2 engine. The page reports playback
//! state through a single command (`ytm_report`), and the main window controls
//! playback through a fixed set of validated commands (`ytm_control`).

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, Url, Webview, WebviewUrl, WebviewWindowBuilder};

use crate::shared_profile::{BROWSER_ARGS, LEGACY_PROFILE};
use crate::webview_memory::{MemoryTarget, set_memory_target};

pub const YTM_LABEL: &str = "ytm";
const YTM_HOME: &str = "https://music.youtube.com/";
/// Where the hidden page starts: a plain list of moods and genres. YouTube
/// Music's own Home builds tens of thousands of elements and their artwork that
/// nobody sees, and keeps them while songs play (measured: 60 MB). Sonora gets
/// its own Home from the catalog. The bridge knows this page too.
const START_PAGE: &str = "https://music.youtube.com/moods_and_genres";
/// Home asked for again this soon after it was swapped for the start page means
/// YouTube Music sent the page back there, so it is let through.
const HOME_SWAP_PAUSE: Duration = Duration::from_secs(20);
const STATE_EVENT: &str = "ytm://state";
const RESPONSE_EVENT: &str = "ytm://response";
const MAX_QUERY_CHARS: usize = 200;
const MAX_PLAYLIST_ID_CHARS: usize = 100;
const MAX_CONTINUATION_CHARS: usize = 4096;
/// Catalog replies are JSON from YouTube Music's own API; a home feed is well under this.
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const BRIDGE_SCRIPT: &str = include_str!("ytm_bridge.js");
#[cfg(windows)]
const AD_FILTER_SCRIPT: &str = include_str!("ytm_ad_filter.js");

#[cfg(windows)]
#[path = "adblock.rs"]
mod adblock;

/// Audio stream quality preference configured by Sonora.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AudioQualityMode {
    Saver,
    Balanced,
    High,
    Lossless,
}

/// Tonal enhancement preset applied by the Web Audio mastering chain.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AudioEnhancementProfile {
    Off,
    Clarity,
    Warm,
    Bass,
    Vocal,
}

/// Audio settings forwarded to the YouTube Music webview bridge.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YtmAudioConfig {
    pub quality: AudioQualityMode,
    pub profile: AudioEnhancementProfile,
    pub normalize_volume: bool,
}

/// Negotiated audio format and DSP telemetry reported by the bridge.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YtmAudioInfo {
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub bitrate_kbps: Option<u32>,
    #[serde(default)]
    pub sample_rate: Option<u32>,
    #[serde(default)]
    pub channels: Option<u8>,
    #[serde(default)]
    pub quality_tier: Option<String>,
    #[serde(default)]
    pub loudness_db: Option<f64>,
    #[serde(default)]
    pub dsp_active: bool,
    #[serde(default)]
    pub dsp_sample_rate: Option<u32>,
    #[serde(default)]
    pub normalized_gain_db: Option<f64>,
    #[serde(default)]
    pub effective_quality: Option<AudioQualityMode>,
    #[serde(default)]
    pub fallback_used: bool,
    #[serde(default)]
    pub fallback_reason: Option<String>,
}

/// Playback snapshot reported by the bridge script.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YtmState {
    pub reason: String,
    pub video_id: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub artwork_url: Option<String>,
    pub paused: bool,
    pub current_time: f64,
    pub duration: f64,
    pub volume: f64,
    pub muted: bool,
    /// True while YouTube plays an ad; metadata then describes the ad, not a track.
    pub ad: bool,
    /// The song Sonora last asked this page for, until it has ended.
    #[serde(default)]
    pub asked: Option<String>,
    /// YouTube Music's own signed-in flag for this page.
    #[serde(default)]
    pub signed_in: bool,
    /// Negotiated audio stream and DSP telemetry.
    #[serde(default)]
    pub audio_info: Option<YtmAudioInfo>,
}

/// Last signed-in flag seen, to notice the moment a sign-in completes.
#[derive(Default)]
pub struct AccountState(AtomicBool);

/// True when a report shows a sign-in that has just completed.
fn sign_in_completed(was_signed_in: bool, state: &YtmState) -> bool {
    !was_signed_in && state.signed_in
}

/// Commands the main window may send to the YouTube Music page.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "action", content = "value", rename_all = "camelCase")]
pub enum YtmCommand {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Seek(f64),
    Volume(f64),
    Load(String),
    /// Loads a song to start `at` seconds in.
    LoadAt {
        id: String,
        at: f64,
    },
    /// Lets the page's current song be heard: Sonora accepted it (see the
    /// "Only Sonora decides" invariant in ytm_bridge.js).
    Adopt(String),
    AudioConfig(YtmAudioConfig),
}

/// Creates the hidden YouTube Music window. With `shared_profile` it runs on
/// the interface's WebView2 engine (see shared_profile.rs); otherwise on its
/// old profile of its own.
pub fn create_window<R: Runtime>(app: &AppHandle<R>, shared_profile: bool) -> tauri::Result<()> {
    let start: Url = START_PAGE.parse().expect("START_PAGE is a valid URL");
    let swapper = app.clone();
    let last_swap = Mutex::new(None);
    let signing_in = AtomicBool::new(false);

    let builder = WebviewWindowBuilder::new(app, YTM_LABEL, WebviewUrl::External(start.clone()));
    let builder = if shared_profile {
        builder
    } else {
        builder.data_directory(app.path().app_data_dir()?.join(LEGACY_PROFILE))
    };
    #[cfg(windows)]
    let builder = builder.initialization_script(AD_FILTER_SCRIPT);
    let window = builder
        .title("Sign in to YouTube Music")
        .inner_size(1000.0, 720.0)
        .center()
        .visible(false)
        .skip_taskbar(true)
        .additional_browser_args(BROWSER_ARGS)
        .initialization_script(BRIDGE_SCRIPT)
        .on_navigation(move |url| {
            let allowed = is_allowed_navigation(url);
            let from_sign_in = signing_in.swap(is_sign_in_step(url), Ordering::SeqCst);
            if !allowed {
                log::warn!("blocked navigation in YouTube Music window: {url}");
            } else if opens_start_page(url, from_sign_in, &last_swap, Instant::now()) {
                log::info!("opening the start page instead of {}", url.path());
                let app = swapper.clone();
                let start = start.clone();
                // Once this navigation has been turned down, not from within it.
                tauri::async_runtime::spawn(async move {
                    if let Some(window) = app.get_webview_window(YTM_LABEL)
                        && let Err(error) = window.navigate(start)
                    {
                        log::warn!("could not open the start page: {error}");
                    }
                });
                return false;
            }
            allowed
        })
        .build()?;

    #[cfg(windows)]
    adblock::attach(&window)?;
    // Never on screen while it plays, so it runs lean; see webview_memory.rs.
    set_memory_target(&window, MemoryTarget::Low);

    Ok(())
}

/// Whether to open the start page in place of `url`.
///
/// That goes for YouTube Music's Home, where signing out and the bridge's way
/// out of a reload lead, and for the song Google hands back after signing in: it
/// is the one this page was first opened on, and would start by itself even if
/// Sonora has moved on or is paused. Sonora asks for its own song once the page
/// is ready. A song Sonora opens from a sign-in page always has a start time.
fn opens_start_page(
    url: &Url,
    from_sign_in: bool,
    last_swap: &Mutex<Option<Instant>>,
    now: Instant,
) -> bool {
    if url.host_str() != Some("music.youtube.com") {
        return false;
    }
    let returned_to_song =
        from_sign_in && url.path() == "/watch" && !url.query_pairs().any(|(key, _)| key == "t");
    if url.path() != "/" && !returned_to_song {
        return false;
    }
    let Ok(mut last) = last_swap.lock() else {
        return false;
    };
    if last.is_some_and(|at| now.duration_since(at) < HOME_SWAP_PAUSE) {
        return false;
    }
    *last = Some(now);
    true
}

/// Keeps the hidden window on YouTube and Google sign-in pages.
fn is_allowed_navigation(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let is_youtube = host == "youtube.com" || host.ends_with(".youtube.com");
    is_youtube || is_google_host(host)
}

/// `google.com` or one of Google's country domains (`google.co.in`, `google.de`,
/// `google.com.br`, ...), with any subdomain. Sign-in hops through the user's
/// country domain to set cookies there; blocking it leaves buttons on Google's
/// pages doing nothing.
fn is_google_host(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    let Some(at) = labels.iter().rposition(|label| *label == "google") else {
        return false;
    };
    let is_country =
        |label: &str| label.len() == 2 && label.chars().all(|c| c.is_ascii_lowercase());
    match &labels[at + 1..] {
        ["com"] => true,
        [country] => is_country(country),
        ["co" | "com", country] => is_country(country),
        _ => false,
    }
}

/// A page on the way through signing in, up to the one it returns to.
fn is_sign_in_step(url: &Url) -> bool {
    is_sign_in_page(url) || url.path().starts_with("/signin")
}

/// Any allowed page other than YouTube Music itself is part of signing in.
fn is_sign_in_page(url: &Url) -> bool {
    url.host_str() != Some("music.youtube.com")
}

fn is_valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Builds the script evaluated in the YouTube Music page for a command.
fn command_script(command: &YtmCommand) -> Option<String> {
    // The id is written into the script as a string, so it is checked here.
    // A page that has not injected the bridge yet still has to navigate.
    if let YtmCommand::Load(id) = command {
        if !is_valid_video_id(id) {
            return None;
        }
        return Some(format!(
            "window.__sonoraBridge ? window.__sonoraBridge.exec(\"load\", \"{id}\") \n             : location.assign(\"/watch?v={id}\");"
        ));
    }
    if let YtmCommand::LoadAt { id, at } = command {
        if !is_valid_video_id(id) || !at.is_finite() || *at < 0.0 {
            return None;
        }
        let seconds = at.floor();
        return Some(format!(
            "window.__sonoraBridge ? window.__sonoraBridge.exec(\"load\", \"{id}\", {at}) : location.assign(\"/watch?v={id}&t={seconds}\");"
        ));
    }
    if let YtmCommand::Adopt(id) = command {
        if !is_valid_video_id(id) {
            return None;
        }
        return Some(format!(
            "window.__sonoraBridge && window.__sonoraBridge.exec(\"adopt\", \"{id}\");"
        ));
    }
    if let YtmCommand::AudioConfig(config) = command {
        let payload = serde_json::to_string(config).ok()?;
        return Some(format!(
            "window.__sonoraBridge && window.__sonoraBridge.exec(\"audioConfig\", {payload});"
        ));
    }
    let (action, value) = match command {
        YtmCommand::Play => ("play", None),
        YtmCommand::Pause => ("pause", None),
        YtmCommand::Toggle => ("toggle", None),
        YtmCommand::Next => ("next", None),
        YtmCommand::Previous => ("previous", None),
        YtmCommand::Seek(seconds) if seconds.is_finite() && *seconds >= 0.0 => {
            ("seek", Some(*seconds))
        }
        YtmCommand::Volume(level) if level.is_finite() => ("volume", Some(level.clamp(0.0, 1.0))),
        _ => return None,
    };
    let value = value.map_or_else(|| "null".to_string(), |v| v.to_string());
    Some(format!(
        "window.__sonoraBridge && window.__sonoraBridge.exec(\"{action}\", {value});"
    ))
}

#[tauri::command]
pub fn ytm_report<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    state: YtmState,
    account: tauri::State<'_, AccountState>,
    audio_output: tauri::State<'_, crate::audio_devices::AudioOutputState>,
) -> Result<(), String> {
    if webview.label() != YTM_LABEL {
        return Err("playback state can only come from the YouTube Music window".into());
    }
    log::debug!("ytm state: {state:?}");

    // A page that has just loaded plays on the default device until told otherwise.
    if matches!(state.reason.as_str(), "ready" | "account") && audio_output.has_choice() {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || crate::audio_devices::resend_choice(&app));
    }

    // This command runs on the main thread, which also drives the interface.
    // The occasional routing re-check snapshots every process and calls into
    // Windows' audio policy, so it runs on its own short-lived thread.
    if !state.paused && audio_output.routes_through_windows() && audio_output.claim_tree_scan() {
        let app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("sonora-audio-route".into())
            .spawn(move || {
                app.state::<crate::audio_devices::AudioOutputState>()
                    .route_process_tree();
            });
        if let Err(error) = spawned {
            log::warn!("could not start the audio routing check: {error}");
        }
    }

    let was_signed_in = account.0.swap(state.signed_in, Ordering::SeqCst);
    if sign_in_completed(was_signed_in, &state) {
        // The user just finished signing in; put the window away again.
        log::info!("signed in to YouTube Music");
        let _ = ytm_set_signin_visible(app.clone(), false);
    }
    app.emit_to("main", STATE_EVENT, state)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ytm_control<R: Runtime>(app: AppHandle<R>, command: YtmCommand) -> Result<(), String> {
    let window = app
        .get_webview_window(YTM_LABEL)
        .ok_or("YouTube Music window is not available")?;

    if let YtmCommand::Load(id) | YtmCommand::LoadAt { id, .. } = &command {
        if !is_valid_video_id(id) {
            return Err(format!("invalid video id: {id}"));
        }
        // Loading would throw away a sign-in in progress.
        if window.is_visible().unwrap_or(false) && window.url().is_ok_and(|u| is_sign_in_page(&u)) {
            return Err("finish signing in to YouTube Music first".into());
        }
        // The running page can swap the track itself. Only a page that is not
        // on YouTube Music yet, such as one left on a sign-in hop, has to
        // navigate, and reloading the whole app is what that costs.
        if window.url().is_ok_and(|u| is_sign_in_page(&u)) {
            let start = match &command {
                YtmCommand::LoadAt { at, .. } if at.is_finite() => at.max(0.0).floor(),
                _ => 0.0,
            };
            let url = Url::parse(&format!("{YTM_HOME}watch?v={id}&t={start}"))
                .map_err(|e| e.to_string())?;
            return window.navigate(url).map_err(|e| e.to_string());
        }
    }

    let script = command_script(&command).ok_or("invalid command value")?;
    window.eval(&script).map_err(|e| e.to_string())
}

/// Shows the YouTube Music window so the user can sign in, or hides it again.
#[tauri::command]
pub fn ytm_set_signin_visible<R: Runtime>(app: AppHandle<R>, visible: bool) -> Result<(), String> {
    let window = app
        .get_webview_window(YTM_LABEL)
        .ok_or("YouTube Music window is not available")?;
    // A taskbar entry while open, so the sign-in window can't get lost behind others.
    let result = if visible {
        window
            .set_skip_taskbar(false)
            .and_then(|_| window.show())
            .and_then(|_| window.set_focus())
    } else {
        window.hide().and_then(|_| window.set_skip_taskbar(true))
    };
    // Full memory while the page is on screen, lean again once it is hidden.
    set_memory_target(
        &window,
        if visible {
            MemoryTarget::Normal
        } else {
            MemoryTarget::Low
        },
    );
    result.map_err(|e| e.to_string())
}

/// Clears YouTube Music's (or Google's) own site storage in the page, then
/// loads YouTube Music again. Unanswered deletes finish once the page unloads.
const SIGN_OUT_SCRIPT: &str = r#"(async () => {
  try {
    localStorage.clear();
    sessionStorage.clear();
    const databases = (await indexedDB.databases?.()) ?? [];
    await Promise.all(databases.map((db) => new Promise((done) => {
      const request = indexedDB.deleteDatabase(db.name);
      request.onsuccess = request.onerror = request.onblocked = done;
    })));
  } catch {}
  location.replace("https://music.youtube.com/");
})();"#;

/// Signs out of YouTube Music. The page shares its browser profile with
/// Sonora's interface, so wiping the profile would erase the library, likes
/// and settings too. Instead this deletes every cookie (that is the sign-in;
/// the interface keeps nothing in cookies) and YouTube Music's own storage.
#[tauri::command]
pub fn ytm_sign_out<R: Runtime>(
    app: AppHandle<R>,
    account: tauri::State<'_, AccountState>,
) -> Result<(), String> {
    let window = app
        .get_webview_window(YTM_LABEL)
        .ok_or("YouTube Music window is not available")?;
    delete_all_cookies(&window)?;
    account.0.store(false, Ordering::SeqCst);
    // Runs after the cookies are gone: both go through the same webview queue
    if window.eval(SIGN_OUT_SCRIPT).is_err() {
        let start: Url = START_PAGE.parse().expect("START_PAGE is a valid URL");
        window.navigate(start).map_err(|e| e.to_string())?;
    }
    log::info!("signed out of YouTube Music");
    Ok(())
}

#[cfg(windows)]
fn delete_all_cookies<R: Runtime>(window: &tauri::WebviewWindow<R>) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
    use windows::core::Interface;

    window
        .with_webview(|platform| unsafe {
            let deleted = platform
                .controller()
                .CoreWebView2()
                .and_then(|webview| webview.cast::<ICoreWebView2_2>())
                .and_then(|webview| webview.CookieManager())
                .and_then(|cookies| cookies.DeleteAllCookies());
            if let Err(error) = deleted {
                log::error!("could not delete YouTube Music's cookies: {error}");
            }
        })
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn delete_all_cookies<R: Runtime>(_window: &tauri::WebviewWindow<R>) -> Result<(), String> {
    Err("signing out is only supported on Windows".into())
}

/// Track rating actions accepted by YouTube Music's like endpoint.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum TrackRating {
    #[serde(rename = "LIKE")]
    Like,
    #[serde(rename = "INDIFFERENT")]
    Indifferent,
}

/// Catalog requests the main window may ask the YouTube Music page to make.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum YtmRequest {
    Home {
        /// A mood or genre chip from the top of Home.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        params: Option<String>,
    },
    Search {
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        params: Option<String>,
    },
    LikedSongs,
    History,
    Rate {
        #[serde(rename = "videoId")]
        video_id: String,
        rating: TrackRating,
    },
    LibraryPlaylists,
    LibraryAlbums,
    LibraryArtists,
    AccountInfo,
    Explore,
    Playlist {
        id: String,
    },
    Artist {
        id: String,
    },
    WatchPlaylist {
        id: String,
    },
    /// Title, artist and artwork of one song or video.
    Video {
        #[serde(rename = "videoId")]
        video_id: String,
    },
    /// Next page of a list the page already returned.
    Continuation {
        token: String,
    },
}

/// Playlist ids and continuation tokens are URL-safe text; anything else is rejected.
fn is_token_text(value: &str, max: usize, extra: &[char]) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || extra.contains(&c))
}

impl YtmRequest {
    fn validate(&self) -> Result<(), String> {
        match self {
            YtmRequest::Home { params: None }
            | YtmRequest::LikedSongs
            | YtmRequest::History
            | YtmRequest::LibraryPlaylists
            | YtmRequest::LibraryAlbums
            | YtmRequest::LibraryArtists
            | YtmRequest::AccountInfo
            | YtmRequest::Explore => Ok(()),
            YtmRequest::Rate { video_id, .. } | YtmRequest::Video { video_id } => {
                if is_valid_video_id(video_id) {
                    Ok(())
                } else {
                    Err("invalid video id".into())
                }
            }
            YtmRequest::Home {
                params: Some(params),
            } => {
                if is_token_text(params, MAX_CONTINUATION_CHARS, &['%', '=']) {
                    Ok(())
                } else {
                    Err("invalid home filter".into())
                }
            }
            YtmRequest::Playlist { id }
            | YtmRequest::Artist { id }
            | YtmRequest::WatchPlaylist { id } => {
                if is_token_text(id, MAX_PLAYLIST_ID_CHARS, &[]) {
                    Ok(())
                } else {
                    Err("invalid browse id".into())
                }
            }
            YtmRequest::Continuation { token } => {
                if is_token_text(token, MAX_CONTINUATION_CHARS, &['%', '=']) {
                    Ok(())
                } else {
                    Err("invalid continuation token".into())
                }
            }
            YtmRequest::Search { query, params } => {
                let len = query.trim().chars().count();
                if len == 0 || len > MAX_QUERY_CHARS {
                    return Err(format!(
                        "search query must be 1 to {MAX_QUERY_CHARS} characters"
                    ));
                }
                if let Some(params) = params
                    && !is_token_text(params, MAX_CONTINUATION_CHARS, &['%', '='])
                {
                    return Err("invalid search filter".into());
                }
                Ok(())
            }
        }
    }
}

/// Builds the script that asks the page to run a catalog request.
fn request_script(id: u32, request: &YtmRequest) -> Result<String, String> {
    // JSON is a valid JavaScript literal, so user text cannot break out of the call.
    let payload = serde_json::to_string(request).map_err(|e| e.to_string())?;
    // While the page is still loading the bridge is missing; say so at once
    // instead of letting the request wait for its timeout.
    Ok(format!(
        "if (window.__sonoraBridge) {{ window.__sonoraBridge.request({id}, {payload}); }}          else if (window.__TAURI_INTERNALS__) {{ window.__TAURI_INTERNALS__.invoke(\"ytm_response\",          {{ id: {id}, ok: false, body: \"not-ready\" }}).catch(() => {{}}); }}"
    ))
}

#[derive(Debug, Clone, Serialize)]
struct YtmResponse {
    id: u32,
    ok: bool,
    body: String,
}

#[tauri::command]
pub fn ytm_request<R: Runtime>(
    app: AppHandle<R>,
    id: u32,
    request: YtmRequest,
) -> Result<(), String> {
    request.validate()?;
    log::debug!("catalog request {id}: {request:?}");
    let window = app
        .get_webview_window(YTM_LABEL)
        .ok_or("YouTube Music window is not available")?;
    window.eval(&request_script(id, &request)?).map_err(|e| {
        log::warn!("catalog request {id} could not reach the page: {e}");
        e.to_string()
    })
}

#[tauri::command]
pub fn ytm_response<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    id: u32,
    ok: bool,
    body: String,
) -> Result<(), String> {
    if webview.label() != YTM_LABEL {
        return Err("catalog responses can only come from the YouTube Music window".into());
    }
    let response = if body.len() > MAX_RESPONSE_BYTES {
        log::warn!(
            "dropped oversized catalog response {id} ({} bytes)",
            body.len()
        );
        YtmResponse {
            id,
            ok: false,
            body: "response too large".into(),
        }
    } else {
        YtmResponse { id, ok, body }
    };
    log::debug!(
        "catalog response {id}: ok={} ({} bytes)",
        response.ok,
        response.body.len()
    );
    app.emit_to("main", RESPONSE_EVENT, response)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        s.parse().unwrap()
    }

    #[test]
    fn allows_google_country_domains_used_during_sign_in() {
        assert!(is_allowed_navigation(&url(
            "https://accounts.google.co.in/accounts/SetSID"
        )));
        assert!(is_allowed_navigation(&url("https://www.google.de/")));
        assert!(is_allowed_navigation(&url(
            "https://accounts.google.com.br/"
        )));
        assert!(is_allowed_navigation(&url("https://google.co.uk/")));
    }

    #[test]
    fn rejects_look_alike_google_domains() {
        assert!(!is_allowed_navigation(&url("https://google.evil.com/")));
        assert!(!is_allowed_navigation(&url("https://notgoogle.co.in/")));
        assert!(!is_allowed_navigation(&url(
            "https://google.co.in.evil.net/"
        )));
        assert!(!is_allowed_navigation(&url("https://google.com.evil.net/")));
        assert!(!is_allowed_navigation(&url("https://google.xyz.in/")));
        assert!(!is_allowed_navigation(&url(
            "http://accounts.google.co.in/"
        )));
    }

    #[test]
    fn opens_the_light_start_page_in_place_of_home() {
        let last = Mutex::new(None);
        let now = Instant::now();
        for other in [
            START_PAGE,
            "https://music.youtube.com/watch?v=abc",
            "https://www.youtube.com/",
            "https://accounts.google.com/",
        ] {
            assert!(!opens_start_page(&url(other), false, &last, now), "{other}");
        }
        assert!(opens_start_page(&url(YTM_HOME), false, &last, now));
        // Sent straight back to Home: let it through rather than go round in circles.
        let soon = now + Duration::from_secs(2);
        assert!(!opens_start_page(&url(YTM_HOME), false, &last, soon));
        let later = now + HOME_SWAP_PAUSE;
        assert!(opens_start_page(&url(YTM_HOME), false, &last, later));
    }

    #[test]
    fn signing_in_does_not_come_back_to_a_song() {
        let last = Mutex::new(None);
        let now = Instant::now();
        for step in [
            "https://accounts.google.com/signin",
            "https://www.youtube.com/signin?next=x",
            "https://music.youtube.com/signin?next=%2Fwatch%3Fv%3Dabc",
        ] {
            assert!(is_sign_in_step(&url(step)), "{step}");
        }
        assert!(!is_sign_in_step(&url(START_PAGE)));

        let song = url("https://music.youtube.com/watch?v=abc");
        assert!(!opens_start_page(&song, false, &last, now));
        // Sonora's own way out of a sign-in page.
        let asked = url("https://music.youtube.com/watch?v=abc&t=0");
        assert!(!opens_start_page(&asked, true, &last, now));
        assert!(opens_start_page(&song, true, &last, now));
    }

    #[test]
    fn the_start_page_is_allowed_and_known_to_the_bridge() {
        let start = url(START_PAGE);
        assert!(is_allowed_navigation(&start));
        assert!(BRIDGE_SCRIPT.contains(&format!("START_PATH = \"{}\"", start.path())));
    }

    #[test]
    fn allows_youtube_and_google_sign_in() {
        assert!(is_allowed_navigation(&url(
            "https://music.youtube.com/watch?v=abc"
        )));
        assert!(is_allowed_navigation(&url(
            "https://accounts.google.com/signin"
        )));
        assert!(is_allowed_navigation(&url("https://consent.youtube.com/")));
    }

    #[test]
    fn blocks_other_hosts_and_plain_http() {
        assert!(!is_allowed_navigation(&url("http://music.youtube.com/")));
        assert!(!is_allowed_navigation(&url("https://example.com/")));
        assert!(!is_allowed_navigation(&url(
            "https://youtube.com.evil.net/"
        )));
        assert!(!is_allowed_navigation(&url("https://notyoutube.com/")));
    }

    #[test]
    fn validates_video_ids() {
        assert!(is_valid_video_id("dQw4w9WgXcQ"));
        assert!(is_valid_video_id("a-b_c-d_e-f"));
        assert!(!is_valid_video_id("short"));
        assert!(!is_valid_video_id("dQw4w9WgXc\""));
        assert!(!is_valid_video_id("dQw4w9WgXcQQ"));
    }

    #[test]
    fn builds_scripts_only_for_valid_values() {
        assert_eq!(
            command_script(&YtmCommand::Seek(30.5)).unwrap(),
            "window.__sonoraBridge && window.__sonoraBridge.exec(\"seek\", 30.5);"
        );
        assert!(
            command_script(&YtmCommand::Volume(3.0))
                .unwrap()
                .contains("\"volume\", 1)")
        );
        assert!(command_script(&YtmCommand::Seek(-1.0)).is_none());
        assert!(command_script(&YtmCommand::Seek(f64::NAN)).is_none());

        let load = command_script(&YtmCommand::Load("dQw4w9WgXcQ".into())).unwrap();
        assert!(load.contains("exec(\"load\", \"dQw4w9WgXcQ\")"));
        assert!(load.contains("/watch?v=dQw4w9WgXcQ"));
        // An id that could break out of the string never reaches the page.
        assert!(command_script(&YtmCommand::Load("a\");alert(1)//".into())).is_none());
        assert!(command_script(&YtmCommand::Load("short".into())).is_none());

        let load_at = |id: &str, at: f64| command_script(&YtmCommand::LoadAt { id: id.into(), at });
        let script = load_at("dQw4w9WgXcQ", 90.5).unwrap();
        assert!(script.contains("exec(\"load\", \"dQw4w9WgXcQ\", 90.5)"));
        assert!(script.contains("/watch?v=dQw4w9WgXcQ&t=90\""));
        assert!(load_at("a\");alert(1)//", 1.0).is_none());
        assert!(load_at("dQw4w9WgXcQ", -1.0).is_none());
        assert!(load_at("dQw4w9WgXcQ", f64::NAN).is_none());

        let adopt = command_script(&YtmCommand::Adopt("dQw4w9WgXcQ".into())).unwrap();
        assert!(adopt.contains("exec(\"adopt\", \"dQw4w9WgXcQ\")"));
        assert!(command_script(&YtmCommand::Adopt("a\");alert(1)//".into())).is_none());
    }

    #[test]
    fn treats_google_and_youtube_pages_as_sign_in() {
        let url = |s: &str| Url::parse(s).unwrap();
        assert!(is_sign_in_page(&url(
            "https://accounts.google.com/v3/signin"
        )));
        assert!(is_sign_in_page(&url("https://www.youtube.com/signin")));
        assert!(!is_sign_in_page(&url(
            "https://music.youtube.com/watch?v=abc"
        )));
    }

    #[test]
    fn notices_only_the_moment_sign_in_completes() {
        let state = |signed_in| YtmState {
            reason: "ready".into(),
            video_id: None,
            title: None,
            artist: None,
            album: None,
            artwork_url: None,
            paused: true,
            current_time: 0.0,
            duration: 0.0,
            volume: 1.0,
            muted: false,
            ad: false,
            asked: None,
            signed_in,
            audio_info: None,
        };
        assert!(sign_in_completed(false, &state(true)));
        assert!(!sign_in_completed(true, &state(true)));
        assert!(!sign_in_completed(false, &state(false)));
        assert!(!sign_in_completed(true, &state(false)));
    }

    #[test]
    fn older_reports_without_the_flag_count_as_signed_out() {
        let parsed: YtmState = serde_json::from_str(
            r#"{"reason":"ready","videoId":null,"title":null,"artist":null,"album":null,
                "artworkUrl":null,"paused":true,"currentTime":0,"duration":0,"volume":1,
                "muted":false,"ad":false}"#,
        )
        .unwrap();
        assert!(!parsed.signed_in);
        assert!(parsed.audio_info.is_none());
    }

    /// The engine tells late reports from answers by this; see `wasSentTooEarly` in engine.ts.
    #[test]
    fn passes_on_which_song_sonora_asked_for() {
        let report = |asked: &str| {
            let json = format!(
                r#"{{"reason":"track","videoId":"dQw4w9WgXcQ","title":null,"artist":null,
                    "album":null,"artworkUrl":null,"paused":true,"currentTime":0,"duration":0,
                    "volume":1,"muted":false,"ad":false,"asked":{asked}}}"#
            );
            let state: YtmState = serde_json::from_str(&json).unwrap();
            serde_json::to_value(state).unwrap()["asked"].clone()
        };
        assert_eq!(report("\"nextSonora1\""), "nextSonora1");
        assert!(report("null").is_null());
    }

    #[test]
    fn parses_audio_config_commands_and_telemetry() {
        let cmd: YtmCommand = serde_json::from_str(
            r#"{"action":"audioConfig","value":{"quality":"lossless","profile":"clarity","normalizeVolume":true}}"#,
        )
        .unwrap();
        assert_eq!(
            cmd,
            YtmCommand::AudioConfig(YtmAudioConfig {
                quality: AudioQualityMode::Lossless,
                profile: AudioEnhancementProfile::Clarity,
                normalize_volume: true,
            })
        );
        let script = command_script(&cmd).unwrap();
        assert!(script.contains(r#"exec("audioConfig", "#));
        assert!(script.contains(r#""quality":"lossless""#));
        assert!(script.contains(r#""profile":"clarity""#));
        assert!(script.contains(r#""normalizeVolume":true"#));

        assert!(
            serde_json::from_str::<YtmCommand>(
                r#"{"action":"audioConfig","value":{"quality":"invalid","profile":"clarity","normalizeVolume":true}}"#
            )
            .is_err()
        );

        let state: YtmState = serde_json::from_str(
            r#"{"reason":"audio","videoId":"dQw4w9WgXcQ","title":null,"artist":null,"album":null,
                "artworkUrl":null,"paused":false,"currentTime":1,"duration":200,"volume":0.8,
                "muted":false,"ad":false,"audioInfo":{"codec":"Opus","bitrateKbps":160,"sampleRate":48000,"dspActive":true,"normalizedGainDb":-2.5,"effectiveQuality":"high","fallbackUsed":true,"fallbackReason":"Lossless stream unavailable"}}"#,
        )
        .unwrap();
        let info = state.audio_info.unwrap();
        assert_eq!(info.codec.as_deref(), Some("Opus"));
        assert_eq!(info.bitrate_kbps, Some(160));
        assert_eq!(info.sample_rate, Some(48000));
        assert!(info.dsp_active);
        assert_eq!(info.effective_quality, Some(AudioQualityMode::High));
        assert!(info.fallback_used);
    }

    #[test]
    fn validates_catalog_requests() {
        assert!(YtmRequest::Home { params: None }.validate().is_ok());
        assert!(
            YtmRequest::Home {
                params: Some("ggMPOg1uX1%3D".into())
            }
            .validate()
            .is_ok()
        );
        assert!(
            YtmRequest::Home {
                params: Some("<x>".into())
            }
            .validate()
            .is_err()
        );
        assert!(
            YtmRequest::WatchPlaylist {
                id: "RDTMAK5uy_abc".into()
            }
            .validate()
            .is_ok()
        );
        assert!(
            YtmRequest::Search {
                query: "lofi".into(),
                params: None,
            }
            .validate()
            .is_ok()
        );
        assert!(
            YtmRequest::Search {
                query: "lofi".into(),
                params: Some("EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D".into()),
            }
            .validate()
            .is_ok()
        );
        assert!(
            YtmRequest::Search {
                query: "lofi".into(),
                params: Some("<bad>".into()),
            }
            .validate()
            .is_err()
        );
        assert!(
            YtmRequest::Search {
                query: "   ".into(),
                params: None,
            }
            .validate()
            .is_err()
        );
        assert!(
            YtmRequest::Search {
                query: "x".repeat(201),
                params: None,
            }
            .validate()
            .is_err()
        );
        assert!(YtmRequest::LikedSongs.validate().is_ok());
        assert!(
            YtmRequest::Playlist {
                id: "PLabc_-1".into()
            }
            .validate()
            .is_ok()
        );
        assert!(
            YtmRequest::Artist {
                id: "UC_x5XG1OV2P6uZZ5FSM9Ttw".into()
            }
            .validate()
            .is_ok()
        );
        assert!(YtmRequest::Artist { id: String::new() }.validate().is_err());
        assert!(
            YtmRequest::Playlist {
                id: "PL\"; x".into()
            }
            .validate()
            .is_err()
        );
        assert!(
            YtmRequest::Playlist { id: String::new() }
                .validate()
                .is_err()
        );
        assert!(
            YtmRequest::Continuation {
                token: "4qmFsgK%3D".into()
            }
            .validate()
            .is_ok()
        );
        assert!(
            YtmRequest::Continuation {
                token: "a b".into()
            }
            .validate()
            .is_err()
        );
        let parsed: YtmRequest = serde_json::from_str(r#"{"kind":"likedSongs"}"#).unwrap();
        assert_eq!(parsed, YtmRequest::LikedSongs);

        let history: YtmRequest = serde_json::from_str(r#"{"kind":"history"}"#).unwrap();
        assert_eq!(history, YtmRequest::History);
        assert!(history.validate().is_ok());

        let like: YtmRequest =
            serde_json::from_str(r#"{"kind":"rate","videoId":"dQw4w9WgXcQ","rating":"LIKE"}"#)
                .unwrap();
        assert_eq!(
            like,
            YtmRequest::Rate {
                video_id: "dQw4w9WgXcQ".into(),
                rating: TrackRating::Like,
            }
        );
        assert!(like.validate().is_ok());

        let unlike: YtmRequest = serde_json::from_str(
            r#"{"kind":"rate","videoId":"dQw4w9WgXcQ","rating":"INDIFFERENT"}"#,
        )
        .unwrap();
        assert_eq!(
            unlike,
            YtmRequest::Rate {
                video_id: "dQw4w9WgXcQ".into(),
                rating: TrackRating::Indifferent,
            }
        );
        assert!(unlike.validate().is_ok());

        assert!(
            YtmRequest::Rate {
                video_id: "bad".into(),
                rating: TrackRating::Like,
            }
            .validate()
            .is_err()
        );
        assert!(
            serde_json::from_str::<YtmRequest>(
                r#"{"kind":"rate","videoId":"dQw4w9WgXcQ","rating":"DISLIKE"}"#
            )
            .is_err()
        );
    }

    #[test]
    fn embeds_requests_as_json_so_text_cannot_escape() {
        let rate_script = request_script(
            6,
            &YtmRequest::Rate {
                video_id: "dQw4w9WgXcQ".into(),
                rating: TrackRating::Like,
            },
        )
        .unwrap();
        assert!(rate_script.contains(
            r#"window.__sonoraBridge.request(6, {"kind":"rate","videoId":"dQw4w9WgXcQ","rating":"LIKE"});"#
        ));

        let video = |id: &str| YtmRequest::Video {
            video_id: id.into(),
        };
        assert!(video("dQw4w9WgXcQ").validate().is_ok());
        assert!(video("dQw4w9WgXc\"").validate().is_err());
        let video_script = request_script(8, &video("dQw4w9WgXcQ")).unwrap();
        assert!(video_script.contains(
            r#"window.__sonoraBridge.request(8, {"kind":"video","videoId":"dQw4w9WgXcQ"});"#
        ));

        let history_script = request_script(5, &YtmRequest::History).unwrap();
        assert!(
            history_script.contains(r#"window.__sonoraBridge.request(5, {"kind":"history"});"#)
        );
        let script = request_script(
            7,
            &YtmRequest::Search {
                query: "a\"); alert(1); (\"".into(),
                params: None,
            },
        )
        .unwrap();
        assert!(script.contains(
            r#"window.__sonoraBridge.request(7, {"kind":"search","query":"a\"); alert(1); (\""});"#
        ));
        let filtered = request_script(
            8,
            &YtmRequest::Search {
                query: "fitrat".into(),
                params: Some("EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D".into()),
            },
        )
        .unwrap();
        assert!(filtered.contains(
            r#"window.__sonoraBridge.request(8, {"kind":"search","query":"fitrat","params":"EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D"});"#
        ));
        assert!(script.contains(r#"{ id: 7, ok: false, body: "not-ready" }"#));
        let parsed: YtmRequest = serde_json::from_str(r#"{"kind":"home"}"#).unwrap();
        assert_eq!(parsed, YtmRequest::Home { params: None });
        assert!(serde_json::from_str::<YtmRequest>(r#"{"kind":"deleteAccount"}"#).is_err());
    }

    #[test]
    fn parses_commands_from_the_frontend() {
        let seek: YtmCommand = serde_json::from_str(r#"{"action":"seek","value":12}"#).unwrap();
        assert_eq!(seek, YtmCommand::Seek(12.0));
        let next: YtmCommand = serde_json::from_str(r#"{"action":"next"}"#).unwrap();
        assert_eq!(next, YtmCommand::Next);
        let load_at: YtmCommand =
            serde_json::from_str(r#"{"action":"loadAt","value":{"id":"dQw4w9WgXcQ","at":90.5}}"#)
                .unwrap();
        assert_eq!(
            load_at,
            YtmCommand::LoadAt {
                id: "dQw4w9WgXcQ".into(),
                at: 90.5
            }
        );
        assert!(serde_json::from_str::<YtmCommand>(r#"{"action":"runScript"}"#).is_err());
    }
}
