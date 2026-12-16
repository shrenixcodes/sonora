//! Plays the YouTube Music page on the output device picked in Sonora.
//!
//! Windows can steer an app's sound to another device too, but it keeps that
//! choice per program file, and every app built on WebView2 plays through the
//! same `msedgewebview2.exe`: picking headphones in Sonora moved their sound as
//! well. The page picks its own device instead (`output` in ytm_bridge.js).
//!
//! A page only sees the output devices, and only hears about new ones, with the
//! browser's "speaker-selection" permission. No prompt or WebView2 setting
//! exists for it, so it is granted through DevTools: once a device is picked,
//! until Sonora closes, and for output devices only. The microphone and camera
//! stay off limits.

use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

use crate::ytm::YTM_LABEL;

const YTM_ORIGIN: &str = "https://music.youtube.com";
/// The page answers within a few milliseconds unless it is busy.
const REPLY_TIMEOUT: Duration = Duration::from_secs(5);

/// What the page did with a choice of device.
#[derive(Debug, PartialEq, Eq)]
pub enum PageOutput {
    /// It plays there, or will as soon as the device is connected.
    Set,
    /// Not yet: the page is busy, or YouTube Music has not loaded. It is told
    /// again once it has (see `ytm_report`).
    Pending,
}

/// Has the page play on the device Windows calls `device_name`, or on the
/// default one for `None`. Waits for the page, so never call it on the main
/// thread, which the page's answer comes through.
pub fn play_on<R: Runtime>(
    app: &AppHandle<R>,
    device_name: Option<&str>,
) -> Result<PageOutput, String> {
    let page = app
        .get_webview_window(YTM_LABEL)
        .ok_or("YouTube Music window is not available")?;

    if device_name.is_some() {
        allow_output_devices(&page, YTM_ORIGIN)?;
        // The interface updates its device list as devices come and go.
        if let Some(url) = app.get_webview_window("main").and_then(|w| w.url().ok())
            && let Err(error) = allow_output_devices(&page, &url.origin().ascii_serialization())
        {
            log::warn!("the interface will not notice new audio devices by itself: {error}");
        }
    }

    let reply = devtools(
        &page,
        "Runtime.evaluate",
        &json!({
            "expression": output_script(device_name),
            "awaitPromise": true,
            "returnByValue": true,
        }),
    )?;
    reply.map_or(Ok(PageOutput::Pending), |reply| read_reply(&reply))
}

fn allow_output_devices<R: Runtime>(page: &WebviewWindow<R>, origin: &str) -> Result<(), String> {
    let permission = json!({
        "permission": { "name": "speaker-selection" },
        "setting": "granted",
        "origin": origin,
    });
    devtools(page, "Browser.setPermission", &permission).map(|_| ())
}

/// The name is written into the script as JSON, so it cannot end the string.
fn output_script(device_name: Option<&str>) -> String {
    format!(
        "window.__sonoraBridge ? window.__sonoraBridge.output({}) : \"not-loaded\"",
        json!(device_name)
    )
}

fn read_reply(reply: &str) -> Result<PageOutput, String> {
    let reply: Value = serde_json::from_str(reply).map_err(|e| e.to_string())?;
    if let Some(problem) = reply.get("exceptionDetails") {
        let detail = problem["exception"]["description"]
            .as_str()
            .or(problem["text"].as_str());
        return Err(detail.unwrap_or("the page failed").to_string());
    }
    match reply["result"]["value"].as_str() {
        Some("playing" | "waiting" | "default") => Ok(PageOutput::Set),
        Some("not-loaded") => Ok(PageOutput::Pending),
        other => Err(format!(
            "the page cannot pick a device ({})",
            other.unwrap_or("no answer")
        )),
    }
}

/// Calls a DevTools method on the page and waits for its reply, as JSON. A
/// busy page has none in time; it still does what was asked once it gets to it.
#[cfg(windows)]
fn devtools<R: Runtime>(
    page: &WebviewWindow<R>,
    method: &str,
    params: &Value,
) -> Result<Option<String>, String> {
    use std::sync::mpsc;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    let name = HSTRING::from(method);
    let params = HSTRING::from(params.to_string());
    let (answer, answered) = mpsc::channel();
    page.with_webview(move |platform| unsafe {
        let refused = answer.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |result: windows::core::Result<()>, reply: String| {
                let _ = answer.send(result.map(|()| Some(reply)).map_err(|e| e.to_string()));
                Ok(())
            },
        ));
        let asked = platform
            .controller()
            .CoreWebView2()
            .and_then(|webview| webview.CallDevToolsProtocolMethod(&name, &params, &handler));
        if let Err(error) = asked {
            let _ = refused.send(Err(error.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    match answered.recv_timeout(REPLY_TIMEOUT) {
        Ok(reply) => reply,
        Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(format!("no reply to {method}")),
    }
}

#[cfg(not(windows))]
fn devtools<R: Runtime>(
    _page: &WebviewWindow<R>,
    _method: &str,
    _params: &Value,
) -> Result<Option<String>, String> {
    Err("picking an output device is only supported on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_device_name_into_the_script_as_a_string_only() {
        assert_eq!(
            output_script(Some("Speaker (Realtek(R) Audio)")),
            r#"window.__sonoraBridge ? window.__sonoraBridge.output("Speaker (Realtek(R) Audio)") : "not-loaded""#
        );
        let script = output_script(Some("Buds\"); alert(1); (\"\\"));
        assert!(
            script.contains(r#"output("Buds\"); alert(1); (\"\\")"#),
            "{script}"
        );
        assert!(output_script(None).contains(".output(null)"));
    }

    #[test]
    fn tells_a_page_that_switched_from_one_that_cannot_or_is_not_there_yet() {
        let value = |v: &str| format!(r#"{{"result":{{"type":"string","value":"{v}"}}}}"#);
        for done in ["playing", "waiting", "default"] {
            assert_eq!(read_reply(&value(done)), Ok(PageOutput::Set));
        }
        assert_eq!(read_reply(&value("not-loaded")), Ok(PageOutput::Pending));
        // The browser keeps the devices to itself: Windows' own setting has to do it.
        assert!(read_reply(&value("hidden")).is_err());
        assert!(read_reply(r#"{"result":{"type":"undefined"}}"#).is_err());

        let failed = r#"{"result":{"type":"object"},"exceptionDetails":{"text":"Uncaught (in promise)","exception":{"description":"NotFoundError: the device is not found"}}}"#;
        assert_eq!(
            read_reply(failed),
            Err("NotFoundError: the device is not found".into())
        );
    }
}
