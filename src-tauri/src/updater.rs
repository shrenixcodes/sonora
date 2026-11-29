//! GitHub Releases update checker and Windows installer launcher.
//!
//! Queries GitHub's latest release endpoint for the configured repository,
//! compares semantic versions against the compiled package version, downloads
//! the Windows NSIS installer attached to Sonora's own release, checks it
//! against the SHA-256 digest GitHub publishes for that asset, and launches it
//! before exiting the running instance.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const RELEASES_API_URL: &str = "https://api.github.com/repos/shrenixcodes/sonora/releases/latest";
const LATEST_RELEASE_PAGE: &str = concat!(env!("CARGO_PKG_REPOSITORY"), "/releases/latest");
const USER_AGENT: &str = concat!("Sonora/", env!("CARGO_PKG_VERSION"));
const MAX_API_BYTES: u64 = 1024 * 1024;
const MAX_INSTALLER_BYTES: u64 = 256 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const RELEASES_PATH: &str = "/shrenixcodes/sonora/releases";
const INSTALLER_PATH_PREFIX: &str = "/shrenixcodes/sonora/releases/download/";
/// Hosts GitHub hands release asset downloads off to.
const RELEASE_ASSET_HOSTS: [&str; 2] = [
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

type HttpResponse = ureq::http::Response<ureq::Body>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_name: Option<String>,
    pub release_notes: Option<String>,
    pub release_url: String,
    pub installer_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size_bytes: Option<u64>,
    pub published_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
    /// GitHub's checksum of the uploaded file, as `sha256:<hex>`.
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    html_url: String,
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, PartialEq, Eq)]
struct Semver {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Option<String>,
}

fn parse_semver(raw: &str) -> Option<Semver> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    if trimmed.is_empty() {
        return None;
    }
    let (core, prerelease) = match trimmed.split_once('-') {
        Some((left, right)) => {
            let clean_pre = right.split('+').next().unwrap_or(right).trim();
            (
                left,
                if clean_pre.is_empty() {
                    None
                } else {
                    Some(clean_pre.to_string())
                },
            )
        }
        None => (trimmed.split('+').next().unwrap_or(trimmed), None),
    };

    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }

    Some(Semver {
        major,
        minor,
        patch,
        prerelease,
    })
}

/// Returns true when `latest` represents a strictly newer version than `current`.
pub fn is_newer_version(current: &str, latest: &str) -> bool {
    let (Some(curr), Some(next)) = (parse_semver(current), parse_semver(latest)) else {
        return false;
    };

    if (next.major, next.minor, next.patch) != (curr.major, curr.minor, curr.patch) {
        return (next.major, next.minor, next.patch) > (curr.major, curr.minor, curr.patch);
    }

    // Stable release beats same X.Y.Z prerelease; prerelease does not beat stable.
    match (&curr.prerelease, &next.prerelease) {
        (Some(_), None) => true,
        (Some(a), Some(b)) => b > a,
        _ => false,
    }
}

/// Parses an HTTPS URL without credentials or a custom port.
fn parse_plain_https(url: &str) -> Option<tauri::Url> {
    let parsed = tauri::Url::parse(url).ok()?;
    let plain = parsed.scheme() == "https"
        && parsed.port().is_none()
        && parsed.username().is_empty()
        && parsed.password().is_none();
    plain.then_some(parsed)
}

fn is_sonora_installer_url(url: &tauri::Url) -> bool {
    if url.host_str() != Some("github.com") || url.query().is_some() {
        return false;
    }
    let Some(rest) = url.path().strip_prefix(INSTALLER_PATH_PREFIX) else {
        return false;
    };
    let mut segments = rest.split('/');
    match (segments.next(), segments.next(), segments.next()) {
        (Some(tag), Some(file), None) => {
            !tag.is_empty() && file.to_ascii_lowercase().ends_with(".exe")
        }
        _ => false,
    }
}

/// True for Sonora's own release pages on github.com.
pub fn is_trusted_release_page_url(url: &str) -> bool {
    parse_plain_https(url).is_some_and(|parsed| {
        let path = parsed.path();
        parsed.host_str() == Some("github.com")
            && (path == RELEASES_PATH
                || path
                    .strip_prefix(RELEASES_PATH)
                    .is_some_and(|rest| rest.starts_with('/')))
    })
}

/// True only for `.exe` assets attached to a Sonora release.
pub fn is_trusted_installer_url(url: &str) -> bool {
    parse_plain_https(url).is_some_and(|parsed| is_sonora_installer_url(&parsed))
}

/// Installer downloads may only hop to GitHub's release asset storage.
fn is_trusted_download_redirect(url: &tauri::Url) -> bool {
    parse_plain_https(url.as_str()).is_some_and(|parsed| {
        parsed
            .host_str()
            .is_some_and(|host| RELEASE_ASSET_HOSTS.contains(&host))
            || is_sonora_installer_url(&parsed)
    })
}

fn is_trusted_api_redirect(url: &tauri::Url) -> bool {
    parse_plain_https(url.as_str())
        .is_some_and(|parsed| parsed.host_str() == Some("api.github.com"))
}

/// Returns the lowercase hex SHA-256 from a GitHub asset digest.
fn parse_sha256_digest(raw: &str) -> Option<String> {
    let hex = raw.trim().strip_prefix("sha256:")?;
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| hex.to_ascii_lowercase())
}

fn asset_sha256(asset: &GitHubAsset) -> Option<String> {
    asset.digest.as_deref().and_then(parse_sha256_digest)
}

fn select_windows_installer(assets: &[GitHubAsset]) -> Option<&GitHubAsset> {
    let mut exe_assets = assets
        .iter()
        .filter(|asset| {
            let lower = asset.name.to_ascii_lowercase();
            lower.ends_with(".exe")
                && is_trusted_installer_url(&asset.browser_download_url)
                && asset_sha256(asset).is_some()
        })
        .collect::<Vec<_>>();

    exe_assets.sort_by_key(|asset| {
        let lower = asset.name.to_ascii_lowercase();
        let arch_match = lower.contains("x64") || lower.contains("x86_64");
        let setup_match = lower.contains("setup") || lower.contains("nsis");
        (!setup_match, !arch_match)
    });

    exe_assets.into_iter().next()
}

fn parse_release(json_body: &str) -> Result<GitHubRelease, String> {
    serde_json::from_str(json_body).map_err(|e| format!("Invalid release metadata: {e}"))
}

fn clean_tag(tag: &str) -> String {
    tag.trim().trim_start_matches(['v', 'V']).to_string()
}

pub fn parse_release_payload(
    current_version: &str,
    json_body: &str,
) -> Result<ReleaseCheckResult, String> {
    let release = parse_release(json_body)?;

    let latest_clean = clean_tag(&release.tag_name);
    let update_available =
        !release.draft && !release.prerelease && is_newer_version(current_version, &latest_clean);

    let asset = select_windows_installer(&release.assets);
    let release_url = if is_trusted_release_page_url(&release.html_url) {
        release.html_url
    } else {
        LATEST_RELEASE_PAGE.to_string()
    };

    Ok(ReleaseCheckResult {
        current_version: current_version.to_string(),
        latest_version: if latest_clean.is_empty() {
            current_version.to_string()
        } else {
            latest_clean
        },
        update_available,
        release_name: release.name.filter(|s| !s.trim().is_empty()),
        release_notes: release
            .body
            .map(|b| b.trim().to_string())
            .filter(|s| !s.is_empty()),
        release_url,
        installer_url: asset.map(|a| a.browser_download_url.clone()),
        asset_name: asset.map(|a| a.name.clone()),
        asset_size_bytes: asset.and_then(|a| a.size),
        published_at: release.published_at,
    })
}

#[derive(Debug, PartialEq, Eq)]
struct VerifiedInstaller {
    url: String,
    sha256: String,
    version: String,
}

/// Matches an install request against freshly fetched release metadata, so
/// only the installer GitHub currently lists, with its digest, is downloaded.
fn verified_installer(
    current_version: &str,
    json_body: &str,
    requested_url: &str,
    requested_version: &str,
) -> Result<VerifiedInstaller, String> {
    let release = parse_release(json_body)?;
    let version = clean_tag(&release.tag_name);
    if release.draft || release.prerelease || !is_newer_version(current_version, &version) {
        return Err("This update is no longer available. Check for updates again.".to_string());
    }
    if parse_semver(requested_version) != parse_semver(&version) {
        return Err("A newer release was published. Check for updates again.".to_string());
    }
    let no_installer = || "This release has no verifiable Windows installer.".to_string();
    let asset = select_windows_installer(&release.assets).ok_or_else(no_installer)?;
    if asset.browser_download_url != requested_url {
        return Err("The release installer changed. Check for updates again.".to_string());
    }
    let sha256 = asset_sha256(asset).ok_or_else(no_installer)?;
    Ok(VerifiedInstaller {
        url: asset.browser_download_url.clone(),
        sha256,
        version,
    })
}

fn build_http_agent(timeout: Duration) -> ureq::Agent {
    // Redirects are followed by hand so every hop can be checked.
    let config = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(timeout))
        .build();
    ureq::Agent::new_with_config(config)
}

/// GETs `url`, following redirects only to locations `allow_redirect` accepts.
fn get_with_checked_redirects(
    agent: &ureq::Agent,
    url: &str,
    accept: &str,
    allow_redirect: fn(&tauri::Url) -> bool,
) -> Result<HttpResponse, String> {
    let mut current = tauri::Url::parse(url).map_err(|e| format!("Invalid URL: {e}"))?;
    for _ in 0..=MAX_REDIRECTS {
        let response = agent
            .get(current.as_str())
            .header("User-Agent", USER_AGENT)
            .header("Accept", accept)
            .call()
            .map_err(|e| e.to_string())?;
        if !response.status().is_redirection() {
            return Ok(response);
        }
        let location = response
            .headers()
            .get("location")
            .and_then(|value| value.to_str().ok())
            .ok_or("Redirect had no location")?;
        let next = current
            .join(location)
            .map_err(|e| format!("Invalid redirect location: {e}"))?;
        if !allow_redirect(&next) {
            return Err(format!(
                "Refusing redirect to untrusted host {}",
                next.host_str().unwrap_or("(none)")
            ));
        }
        current = next;
    }
    Err("Too many redirects".to_string())
}

/// Returns the latest release JSON, or `None` when the repository has no release.
fn fetch_latest_release_body() -> Result<Option<String>, String> {
    let agent = build_http_agent(Duration::from_secs(12));
    let mut response = get_with_checked_redirects(
        &agent,
        RELEASES_API_URL,
        "application/vnd.github+json",
        is_trusted_api_redirect,
    )
    .map_err(|e| format!("Could not check GitHub for updates: {e}"))?;
    let status = response.status();
    if status.as_u16() == 404 {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(format!(
            "Could not check GitHub for updates: HTTP {}",
            status.as_u16()
        ));
    }
    response
        .body_mut()
        .with_config()
        .limit(MAX_API_BYTES)
        .read_to_string()
        .map(Some)
        .map_err(|e| format!("Could not read update metadata: {e}"))
}

fn fetch_latest_release_blocking() -> Result<ReleaseCheckResult, String> {
    match fetch_latest_release_body()? {
        Some(body) => parse_release_payload(CURRENT_VERSION, &body),
        None => Ok(ReleaseCheckResult {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: CURRENT_VERSION.to_string(),
            update_available: false,
            release_name: None,
            release_notes: None,
            release_url: LATEST_RELEASE_PAGE.to_string(),
            installer_url: None,
            asset_name: None,
            asset_size_bytes: None,
            published_at: None,
        }),
    }
}

fn sanitize_version_for_filename(version: &str) -> String {
    let clean: String = version
        .trim()
        .trim_start_matches(['v', 'V'])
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
        "latest".to_string()
    } else {
        clean
    }
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn download_installer_blocking(installer_url: &str, version: &str) -> Result<PathBuf, String> {
    let body = fetch_latest_release_body()?.ok_or("Sonora has no published release to install.")?;
    let installer = verified_installer(CURRENT_VERSION, &body, installer_url, version)?;

    let safe_version = sanitize_version_for_filename(&installer.version);
    let target_dir = std::env::temp_dir().join("sonora-updates");
    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Could not prepare temporary update directory: {e}"))?;

    let final_path = target_dir.join(format!("Sonora-{safe_version}-setup.exe"));
    let part_path = target_dir.join(format!("Sonora-{safe_version}-setup.exe.part"));
    let _ = fs::remove_file(&part_path);

    let agent = build_http_agent(Duration::from_secs(120));
    let mut response = get_with_checked_redirects(
        &agent,
        &installer.url,
        "application/octet-stream",
        is_trusted_download_redirect,
    )
    .map_err(|e| format!("Failed downloading update installer: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Failed downloading update installer: HTTP {}",
            response.status().as_u16()
        ));
    }

    let mut file = File::create(&part_path)
        .map_err(|e| format!("Failed creating temporary installer file: {e}"))?;

    let mut limited = response
        .body_mut()
        .as_reader()
        .take(MAX_INSTALLER_BYTES + 1);
    let mut buffer = [0u8; 64 * 1024];
    let mut total_bytes: u64 = 0;
    let mut hasher = Sha256::new();

    loop {
        let n = limited.read(&mut buffer).map_err(|e| {
            let _ = fs::remove_file(&part_path);
            format!("Failed while reading installer download: {e}")
        })?;
        if n == 0 {
            break;
        }
        total_bytes += n as u64;
        if total_bytes > MAX_INSTALLER_BYTES {
            let _ = fs::remove_file(&part_path);
            return Err("Update installer exceeds the maximum expected file size.".to_string());
        }
        hasher.update(&buffer[..n]);
        file.write_all(&buffer[..n]).map_err(|e| {
            let _ = fs::remove_file(&part_path);
            format!("Failed writing installer file: {e}")
        })?;
    }

    if total_bytes == 0 {
        let _ = fs::remove_file(&part_path);
        return Err("Downloaded installer file was empty.".to_string());
    }

    file.flush()
        .map_err(|e| format!("Failed flushing downloaded installer: {e}"))?;
    drop(file);

    if to_hex(&hasher.finalize()) != installer.sha256 {
        let _ = fs::remove_file(&part_path);
        return Err(
            "The downloaded installer does not match the release checksum, so it was not run."
                .to_string(),
        );
    }

    fs::rename(&part_path, &final_path).map_err(|e| {
        let _ = fs::remove_file(&part_path);
        format!("Could not finalize downloaded installer: {e}")
    })?;

    Ok(final_path)
}

#[tauri::command]
pub async fn check_for_updates() -> Result<ReleaseCheckResult, String> {
    tauri::async_runtime::spawn_blocking(fetch_latest_release_blocking)
        .await
        .map_err(|e| format!("Update check task failed: {e}"))?
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    installer_url: String,
    version: String,
) -> Result<(), String> {
    let url = installer_url.clone();
    let ver = version.clone();
    let path =
        tauri::async_runtime::spawn_blocking(move || download_installer_blocking(&url, &ver))
            .await
            .map_err(|e| format!("Update download task failed: {e}"))??;

    #[cfg(windows)]
    {
        std::process::Command::new(&path)
            .spawn()
            .map_err(|e| format!("Could not launch downloaded installer: {e}"))?;
        app.exit(0);
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (app, path);
        Err("In-app installer execution is supported on Windows builds only.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_v_prefix_and_prereleases() {
        assert!(is_newer_version("0.6.8", "v0.6.9"));
        assert!(is_newer_version("0.6.8", "0.7.0"));
        assert!(is_newer_version("0.6.8", "1.0.0"));
        assert!(is_newer_version("0.6.8-beta.1", "0.6.8"));
        assert!(!is_newer_version("0.6.8", "v0.6.8"));
        assert!(!is_newer_version("0.6.8", "0.6.7"));
        assert!(!is_newer_version("0.6.8", "0.6.8-rc.1"));
        assert!(!is_newer_version("0.6.8", "invalid"));
    }

    const DIGEST: &str = "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    const INSTALLER: &str = "https://github.com/shrenixcodes/sonora/releases/download/v0.7.0/Sonora_0.7.0_x64-setup.exe";

    fn url(raw: &str) -> tauri::Url {
        tauri::Url::parse(raw).unwrap()
    }

    fn release_json(installer_url: &str, digest: Option<&str>) -> String {
        let digest = digest.map_or("null".to_string(), |d| format!("\"{d}\""));
        format!(
            r#"{{
                "tag_name": "v0.7.0",
                "html_url": "https://github.com/shrenixcodes/sonora/releases/tag/v0.7.0",
                "assets": [{{
                    "name": "Sonora_0.7.0_x64-setup.exe",
                    "browser_download_url": "{installer_url}",
                    "digest": {digest}
                }}]
            }}"#
        )
    }

    #[test]
    fn release_page_urls_must_belong_to_sonora() {
        assert!(is_trusted_release_page_url(
            "https://github.com/shrenixcodes/sonora/releases/latest"
        ));
        assert!(is_trusted_release_page_url(
            "https://github.com/shrenixcodes/sonora/releases"
        ));
        assert!(!is_trusted_release_page_url(
            "http://github.com/shrenixcodes/sonora/releases/latest"
        ));
        assert!(!is_trusted_release_page_url(
            "https://github.com/someone-else/sonora/releases/latest"
        ));
        assert!(!is_trusted_release_page_url(
            "https://github.com/shrenixcodes/sonora/releasesx"
        ));
        assert!(!is_trusted_release_page_url(
            "https://evil.example.com/shrenixcodes/sonora/releases"
        ));
        assert!(!is_trusted_release_page_url(
            "file:///C:/Windows/System32/calc.exe"
        ));
    }

    #[test]
    fn installer_urls_must_be_sonora_release_assets() {
        assert!(is_trusted_installer_url(INSTALLER));
        // Any other repository on GitHub, or any other GitHub content host.
        assert!(!is_trusted_installer_url(
            "https://github.com/someone-else/sonora/releases/download/v0.7.0/Sonora_0.7.0_x64-setup.exe"
        ));
        assert!(!is_trusted_installer_url(
            "https://raw.githubusercontent.com/shrenixcodes/sonora/main/Sonora-setup.exe"
        ));
        assert!(!is_trusted_installer_url(
            "https://objects.githubusercontent.com/github-production-release-asset/Sonora-setup.exe"
        ));
        assert!(!is_trusted_installer_url(
            "https://github.com/shrenixcodes/sonora/releases/download/v0.7.0/../../../../x/y/releases/download/v1/a.exe"
        ));
        assert!(!is_trusted_installer_url(
            "https://github.com/shrenixcodes/sonora/releases/download/v0.7.0/Sonora.msi"
        ));
        assert!(!is_trusted_installer_url(
            "https://github.com:8443/shrenixcodes/sonora/releases/download/v0.7.0/a.exe"
        ));
        assert!(!is_trusted_installer_url(
            "https://user@github.com/shrenixcodes/sonora/releases/download/v0.7.0/a.exe"
        ));
        assert!(!is_trusted_installer_url(
            "http://github.com/shrenixcodes/sonora/releases/download/v0.7.0/a.exe"
        ));
    }

    #[test]
    fn download_redirects_only_reach_github_release_storage() {
        assert!(is_trusted_download_redirect(&url(
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=x"
        )));
        assert!(is_trusted_download_redirect(&url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/1"
        )));
        assert!(is_trusted_download_redirect(&url(INSTALLER)));
        assert!(!is_trusted_download_redirect(&url(
            "https://raw.githubusercontent.com/someone/repo/main/payload.exe"
        )));
        assert!(!is_trusted_download_redirect(&url(
            "https://github.com/someone-else/repo/releases/download/v1/payload.exe"
        )));
        assert!(!is_trusted_download_redirect(&url(
            "https://evil.example.com/payload.exe"
        )));
        assert!(!is_trusted_download_redirect(&url(
            "http://objects.githubusercontent.com/github-production-release-asset/1"
        )));

        assert!(is_trusted_api_redirect(&url(
            "https://api.github.com/repositories/1/releases/latest"
        )));
        assert!(!is_trusted_api_redirect(&url(
            "https://evil.example.com/releases/latest"
        )));
    }

    #[test]
    fn sha256_digests_are_parsed_strictly() {
        assert_eq!(
            parse_sha256_digest(&DIGEST.to_ascii_uppercase().replace("SHA256", "sha256")),
            Some(DIGEST.trim_start_matches("sha256:").to_string())
        );
        assert_eq!(parse_sha256_digest("sha256:abc"), None);
        assert_eq!(
            parse_sha256_digest("md5:9f86d081884c7d659a2feaa0c55ad015"),
            None
        );
        assert_eq!(parse_sha256_digest(&DIGEST.replace('a', "z")), None);
        assert_eq!(
            to_hex(&Sha256::digest(b"test")),
            DIGEST.trim_start_matches("sha256:")
        );
    }

    #[test]
    fn installers_without_a_digest_are_not_offered() {
        let parsed = parse_release_payload("0.6.8", &release_json(INSTALLER, None)).unwrap();
        assert!(parsed.update_available);
        assert_eq!(parsed.installer_url, None);

        let foreign = "https://github.com/someone-else/sonora/releases/download/v0.7.0/Sonora_0.7.0_x64-setup.exe";
        let parsed = parse_release_payload("0.6.8", &release_json(foreign, Some(DIGEST))).unwrap();
        assert_eq!(parsed.installer_url, None);
    }

    #[test]
    fn install_requests_must_match_the_current_release() {
        let json = release_json(INSTALLER, Some(DIGEST));
        assert_eq!(
            verified_installer("0.6.8", &json, INSTALLER, "0.7.0"),
            Ok(VerifiedInstaller {
                url: INSTALLER.to_string(),
                sha256: DIGEST.trim_start_matches("sha256:").to_string(),
                version: "0.7.0".to_string(),
            })
        );
        assert!(
            verified_installer(
                "0.6.8",
                &json,
                "https://github.com/someone-else/x/releases/download/v0.7.0/a.exe",
                "0.7.0"
            )
            .is_err()
        );
        assert!(verified_installer("0.6.8", &json, INSTALLER, "0.6.9").is_err());
        assert!(verified_installer("0.7.0", &json, INSTALLER, "0.7.0").is_err());
        let unverifiable = release_json(INSTALLER, None);
        assert!(verified_installer("0.6.8", &unverifiable, INSTALLER, "0.7.0").is_err());
    }

    #[test]
    fn parses_github_release_and_prefers_x64_nsis_setup_installer() {
        let json = r#"{
            "tag_name": "v0.7.0",
            "name": "Sonora v0.7.0",
            "body": "Faster audio switching and stability improvements.",
            "html_url": "https://github.com/shrenixcodes/sonora/releases/tag/v0.7.0",
            "published_at": "2026-11-26T10:00:00Z",
            "draft": false,
            "prerelease": false,
            "assets": [
                {
                    "name": "Sonora_0.7.0.msi",
                    "browser_download_url": "https://github.com/shrenixcodes/sonora/releases/download/v0.7.0/Sonora_0.7.0.msi",
                    "size": 12000000
                },
                {
                    "name": "Sonora_0.7.0_x64-setup.exe",
                    "browser_download_url": "https://github.com/shrenixcodes/sonora/releases/download/v0.7.0/Sonora_0.7.0_x64-setup.exe",
                    "size": 10485760,
                    "digest": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
                }
            ]
        }"#;

        let parsed = parse_release_payload("0.6.8", json).expect("valid release JSON");
        assert!(parsed.update_available);
        assert_eq!(parsed.current_version, "0.6.8");
        assert_eq!(parsed.latest_version, "0.7.0");
        assert_eq!(
            parsed.asset_name.as_deref(),
            Some("Sonora_0.7.0_x64-setup.exe")
        );
        assert_eq!(
            parsed.installer_url.as_deref(),
            Some(
                "https://github.com/shrenixcodes/sonora/releases/download/v0.7.0/Sonora_0.7.0_x64-setup.exe"
            )
        );
    }

    #[test]
    fn skips_prereleases_for_stable_auto_updates() {
        let json = r#"{
            "tag_name": "v0.7.0-rc.1",
            "html_url": "https://github.com/shrenixcodes/sonora/releases/tag/v0.7.0-rc.1",
            "prerelease": true,
            "assets": []
        }"#;

        let parsed = parse_release_payload("0.6.8", json).expect("valid prerelease JSON");
        assert!(!parsed.update_available);
    }
}
