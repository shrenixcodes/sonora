//! One WebView2 engine for both of Sonora's windows.
//!
//! The interface and the hidden YouTube Music page used to run on separate
//! WebView2 profiles, and WebView2 starts a whole engine per profile: a
//! browser, GPU, network, storage and audio process each. Both windows now use
//! the interface's profile with the same options, so they share one engine.
//!
//! The YouTube Music sign-in lived in the old profile. Before any webview
//! starts, it is moved across once: the cookie databases, Google's
//! device-bound session database, and the key in `Local State` that decrypts
//! them. The interface's own data (library, likes, settings) is local storage,
//! which that key does not touch. If the move fails, the page keeps its old
//! profile for this launch and the move is tried again next time.

use std::fs;
use std::io;
use std::path::Path;

/// Browser arguments for every Sonora webview. WebView2 only shares an engine
/// between webviews created with identical options, so the main window in
/// `tauri.conf.json` uses exactly this string (a test checks it). The first
/// part repeats wry's defaults, which our own arguments would otherwise
/// replace. ElasticOverscroll is WebView2's own bounce past the end of a
/// scroll area, which a runtime update turned on; it stacked a second, larger
/// bounce on Sonora's rubberband. Autoplay lets the hidden page start tracks
/// without a click.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,ElasticOverscroll \
     --autoplay-policy=no-user-gesture-required";

/// The YouTube Music page's old profile, under the roaming app data folder.
pub const LEGACY_PROFILE: &str = "ytm-profile";
/// Written to the local app data folder once the sign-in has moved.
const MOVED_MARKER: &str = "ytm-sign-in-moved";
/// SQLite databases that hold the sign-in, under `Default/Network`.
const SIGN_IN_DATABASES: &[&str] = &["Cookies", "Device Bound Sessions"];
const SQLITE_SIDE_FILES: &[&str] = &["-journal", "-wal", "-shm"];

/// Moves the sign-in into the shared profile if that has not happened yet,
/// and removes the old profile once it is no longer needed.
///
/// Returns whether the YouTube Music page should use the shared profile.
pub fn prepare(local_data: &Path, roaming_data: &Path) -> bool {
    let marker = local_data.join(MOVED_MARKER);
    let legacy = roaming_data.join(LEGACY_PROFILE);

    if marker.exists() {
        // Kept for one launch after the move, then deleted (about 170 MB).
        if legacy.exists() {
            match fs::remove_dir_all(&legacy) {
                Ok(()) => log::info!("removed the old YouTube Music profile"),
                Err(error) => {
                    log::warn!("could not remove the old YouTube Music profile yet: {error}")
                }
            }
        }
        return true;
    }

    let legacy_engine = legacy.join("EBWebView");
    if legacy_engine.exists() {
        if let Err(error) = move_sign_in(&legacy_engine, &local_data.join("EBWebView")) {
            log::warn!(
                "could not move the YouTube Music sign-in, keeping its own profile for now: {error}"
            );
            return false;
        }
        log::info!("moved the YouTube Music sign-in into the shared profile");
    }

    match fs::create_dir_all(local_data).and_then(|()| fs::write(&marker, b"")) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("could not record the moved sign-in: {error}");
            false
        }
    }
}

fn move_sign_in(from: &Path, to: &Path) -> io::Result<()> {
    let os_crypt = read_json(&from.join("Local State"))?
        .get("os_crypt")
        .cloned()
        .ok_or_else(|| io::Error::other("the old profile has no cookie key"))?;

    let from_network = from.join("Default").join("Network");
    let to_network = to.join("Default").join("Network");
    fs::create_dir_all(&to_network)?;
    for database in SIGN_IN_DATABASES {
        let source = from_network.join(database);
        if !source.exists() {
            continue;
        }
        // A leftover journal next to a replaced database could be replayed into it.
        for suffix in std::iter::once(&"").chain(SQLITE_SIDE_FILES) {
            remove_if_present(&to_network.join(format!("{database}{suffix}")))?;
        }
        fs::copy(&source, to_network.join(database))?;
        for suffix in SQLITE_SIDE_FILES {
            let side = from_network.join(format!("{database}{suffix}"));
            if side.exists() {
                fs::copy(&side, to_network.join(format!("{database}{suffix}")))?;
            }
        }
    }

    // The copied cookies are encrypted with the old profile's key.
    let state_path = to.join("Local State");
    let mut state = if state_path.exists() {
        read_json(&state_path)?
    } else {
        serde_json::Value::Object(Default::default())
    };
    let Some(fields) = state.as_object_mut() else {
        return Err(io::Error::other(
            "the shared profile's Local State is not an object",
        ));
    };
    fields.insert("os_crypt".to_owned(), os_crypt);
    let staged = to.join("Local State.sonora-tmp");
    fs::write(
        &staged,
        serde_json::to_vec(&state).map_err(io::Error::other)?,
    )?;
    fs::rename(&staged, &state_path)
}

fn read_json(path: &Path) -> io::Result<serde_json::Value> {
    serde_json::from_slice(&fs::read(path)?).map_err(io::Error::other)
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Dirs {
        root: PathBuf,
        local: PathBuf,
        roaming: PathBuf,
    }

    impl Dirs {
        fn new(name: &str) -> Self {
            let root =
                std::env::temp_dir().join(format!("sonora-profile-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let dirs = Dirs {
                local: root.join("local"),
                roaming: root.join("roaming"),
                root,
            };
            fs::create_dir_all(&dirs.local).unwrap();
            fs::create_dir_all(&dirs.roaming).unwrap();
            dirs
        }

        fn legacy(&self) -> PathBuf {
            self.roaming.join(LEGACY_PROFILE).join("EBWebView")
        }

        fn shared(&self) -> PathBuf {
            self.local.join("EBWebView")
        }
    }

    impl Drop for Dirs {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn write(path: &Path, contents: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    fn read(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    #[test]
    fn moves_the_sign_in_and_its_key_into_the_shared_profile() {
        let dirs = Dirs::new("move");
        let legacy = dirs.legacy();
        write(
            &legacy.join("Local State"),
            r#"{"os_crypt":{"encrypted_key":"ytm-key"},"other":1}"#,
        );
        write(&legacy.join("Default/Network/Cookies"), "ytm cookies");
        write(
            &legacy.join("Default/Network/Device Bound Sessions"),
            "ytm sessions",
        );
        let shared = dirs.shared();
        write(
            &shared.join("Local State"),
            r#"{"os_crypt":{"encrypted_key":"ui-key"},"browser":{"x":2}}"#,
        );
        write(&shared.join("Default/Network/Cookies"), "ui cookies");
        write(
            &shared.join("Default/Network/Cookies-journal"),
            "stale journal",
        );
        write(
            &shared.join("Default/Local Storage/leveldb/000003.log"),
            "library",
        );

        assert!(prepare(&dirs.local, &dirs.roaming));

        assert_eq!(read(&shared.join("Default/Network/Cookies")), "ytm cookies");
        assert_eq!(
            read(&shared.join("Default/Network/Device Bound Sessions")),
            "ytm sessions"
        );
        assert!(!shared.join("Default/Network/Cookies-journal").exists());
        let state: serde_json::Value =
            serde_json::from_str(&read(&shared.join("Local State"))).unwrap();
        assert_eq!(state["os_crypt"]["encrypted_key"], "ytm-key");
        assert_eq!(state["browser"]["x"], 2, "the rest of Local State is kept");
        assert_eq!(
            read(&shared.join("Default/Local Storage/leveldb/000003.log")),
            "library"
        );
        // The old profile stays for one more launch, then goes
        assert!(legacy.exists());
        assert!(prepare(&dirs.local, &dirs.roaming));
        assert!(!dirs.roaming.join(LEGACY_PROFILE).exists());
        assert_eq!(read(&shared.join("Default/Network/Cookies")), "ytm cookies");
    }

    #[test]
    fn shares_the_profile_on_a_fresh_install() {
        let dirs = Dirs::new("fresh");
        assert!(prepare(&dirs.local, &dirs.roaming));
        assert!(dirs.local.join(MOVED_MARKER).exists());
    }

    #[test]
    fn keeps_the_old_profile_when_the_sign_in_cannot_be_moved() {
        let dirs = Dirs::new("no-key");
        write(&dirs.legacy().join("Local State"), r#"{"browser":{}}"#);
        write(
            &dirs.legacy().join("Default/Network/Cookies"),
            "ytm cookies",
        );

        assert!(!prepare(&dirs.local, &dirs.roaming));
        assert!(
            !dirs.local.join(MOVED_MARKER).exists(),
            "tried again next launch"
        );
        assert!(dirs.legacy().exists());
    }

    #[test]
    fn main_window_uses_the_same_browser_arguments() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = config["app"]["windows"].as_array().unwrap();
        let main = windows
            .iter()
            .find(|window| window["label"] == "main")
            .unwrap();
        assert_eq!(main["additionalBrowserArgs"], BROWSER_ARGS);
        assert_eq!(
            main["create"], false,
            "created in setup, after the sign-in has moved"
        );
    }
}
