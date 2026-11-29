//! Memory targets for Sonora's webviews.
//!
//! WebView2 can be told that a page is out of sight, and then trims what that
//! page does not need, as browsers do for background tabs. The hidden YouTube
//! Music page always runs this way, and Sonora's own interface does while the
//! window is minimized. The page keeps running either way.

use tauri::{Runtime, WebviewWindow};

/// How much memory WebView2 should let a page keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryTarget {
    /// Out of sight: trim caches and keep the page lean.
    Low,
    /// On screen.
    Normal,
}

#[cfg(windows)]
pub fn set_memory_target<R: Runtime>(window: &WebviewWindow<R>, target: MemoryTarget) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        ICoreWebView2_19,
    };
    use windows::core::Interface;

    let label = window.label().to_owned();
    let result = window.with_webview(move |platform| unsafe {
        let level = match target {
            MemoryTarget::Low => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            MemoryTarget::Normal => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        let applied = platform
            .controller()
            .CoreWebView2()
            .and_then(|webview| webview.cast::<ICoreWebView2_19>())
            .and_then(|webview| webview.SetMemoryUsageTargetLevel(level));
        // Runtimes older than this setting simply keep their usual memory use.
        if let Err(error) = applied {
            log::warn!("could not set the {label} webview's memory target: {error}");
        }
    });
    if let Err(error) = result {
        log::warn!("could not reach a webview to set its memory target: {error}");
    }
}

#[cfg(not(windows))]
pub fn set_memory_target<R: Runtime>(_window: &WebviewWindow<R>, _target: MemoryTarget) {}
