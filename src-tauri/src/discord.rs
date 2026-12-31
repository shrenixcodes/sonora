use discord_rich_presence::{DiscordIpc, activity, error::Error};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::borrow::Cow;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Sonora's own Discord application, which carries its name and icon.
pub const DEFAULT_DISCORD_CLIENT_ID: &str = "1580371651663630429";

/// Used as the activity name when a track has no usable title. Otherwise the
/// title is the name, so friends' activity cards show the song, as they do
/// for Spotify, instead of the app name.
const ACTIVITY_NAME: &str = "Sonora";

/// Where the presence card sends people; GitHub redirects it to the newest release.
const LATEST_RELEASE_URL: &str = concat!(env!("CARGO_PKG_REPOSITORY"), "/releases/latest");

/// Pictures for the card, taken from the repository. The Discord application
/// has no art assets, and Discord leaves out a picture it does not know
/// without reporting an error.
const PLAYING_BADGE_URL: &str =
    "https://raw.githubusercontent.com/shrenixcodes/sonora/main/docs/images/discord-playing.png";
const PAUSED_BADGE_URL: &str =
    "https://raw.githubusercontent.com/shrenixcodes/sonora/main/docs/images/discord-paused.png";
/// Shown for a song without artwork of its own.
const ICON_URL: &str =
    "https://raw.githubusercontent.com/shrenixcodes/sonora/main/src-tauri/icons/128x128@2x.png";

/// How often to look for Discord again while it is not running yet, or has
/// gone away. People open Sonora and Discord in either order.
const RETRY_INTERVAL: Duration = Duration::from_secs(15);

/// How often the activity is sent again while connected. Writing is the only
/// way to notice that Discord restarted and dropped the old connection, and a
/// song can play for minutes without anything else changing.
const REFRESH_INTERVAL: Duration = Duration::from_secs(60);

/// How often to look whether Discord has closed a connection while a song shows.
const CHECK_INTERVAL: Duration = Duration::from_secs(5);

/// How long a change waits before it is sent. Sonora reports a song change as
/// a few updates within a second (the song, then its length once the player
/// knows it); waiting lets them reach Discord as one.
const SETTLE_DELAY: Duration = Duration::from_millis(500);

/// Discord accepts every update but quietly ignores some that come too soon
/// after the last one, which left the card without its progress bar until the
/// next refresh. An update sent this soon after the previous one is sent
/// again once this much time has passed.
const CONFIRM_DELAY: Duration = Duration::from_secs(20);

/// Decides when the presence goes out to Discord next.
#[derive(Debug, Default)]
struct SendSchedule {
    /// When the presence last reached Discord.
    last_sent: Option<Instant>,
    /// When to send next; None until something needs sending.
    next: Option<Instant>,
}

impl SendSchedule {
    /// The presence changed: send it once the burst has settled.
    fn on_change(&mut self, now: Instant) {
        self.next = Some(now + SETTLE_DELAY);
    }

    /// The presence reached Discord. A send that followed the previous one
    /// closely is repeated, in case Discord ignored it; otherwise the next
    /// send is the regular refresh.
    fn on_sent(&mut self, now: Instant) {
        let close_to_previous = self
            .last_sent
            .is_some_and(|prev| now.saturating_duration_since(prev) < CONFIRM_DELAY);
        self.last_sent = Some(now);
        self.next = Some(
            now + if close_to_previous {
                CONFIRM_DELAY
            } else {
                REFRESH_INTERVAL
            },
        );
    }

    /// Discord could not be reached; look for it again later.
    fn on_failed(&mut self, now: Instant) {
        self.next = Some(now + RETRY_INTERVAL);
    }

    fn is_due(&self, now: Instant) -> bool {
        self.next.is_some_and(|next| now >= next)
    }

    fn time_left(&self, now: Instant) -> Duration {
        self.next
            .map_or(RETRY_INTERVAL, |next| next.saturating_duration_since(now))
    }
}

/// How long a paused song stays on the Discord profile. Without a limit a song
/// left paused overnight showed as listened to for hours; after this the
/// activity is removed, and it comes back as soon as playback resumes.
const PAUSED_TIMEOUT: Duration = Duration::from_secs(70);

/// Tracks how long playback has been paused, so a paused presence can be
/// taken off Discord after [`PAUSED_TIMEOUT`].
#[derive(Debug, Default)]
struct PauseClock {
    /// When playback paused; None while playing or with nothing to show.
    since: Option<Instant>,
    /// True once the paused presence has been removed from Discord.
    hidden: bool,
}

impl PauseClock {
    /// Records a new activity. Further paused updates (another song picked,
    /// a seek) keep the time the pause began, so only playing resets it.
    fn on_activity(&mut self, is_playing: bool, now: Instant) {
        if is_playing {
            *self = Self::default();
        } else if self.since.is_none() {
            self.since = Some(now);
        }
    }

    fn reset(&mut self) {
        *self = Self::default();
    }

    /// True when the paused presence is due to be removed and still shows.
    fn is_due(&self, now: Instant) -> bool {
        !self.hidden
            && self
                .since
                .is_some_and(|since| now.saturating_duration_since(since) >= PAUSED_TIMEOUT)
    }

    /// How long until the paused presence is due, if it still shows.
    fn time_left(&self, now: Instant) -> Option<Duration> {
        if self.hidden {
            return None;
        }
        self.since
            .map(|since| PAUSED_TIMEOUT.saturating_sub(now.saturating_duration_since(since)))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordActivityPayload {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub artwork_url: Option<String>,
    pub duration_seconds: Option<u64>,
    pub elapsed_seconds: Option<u64>,
    pub is_playing: bool,
    pub client_id: Option<String>,
}

pub enum DiscordCommand {
    SetActivity(DiscordActivityPayload),
    ClearActivity,
}

pub struct DiscordRpcState {
    sender: Sender<DiscordCommand>,
}

impl DiscordRpcState {
    pub fn new() -> Self {
        let (sender, receiver) = channel::<DiscordCommand>();
        thread::Builder::new()
            .name("discord-rpc".into())
            .spawn(move || {
                run_discord_worker(receiver);
            })
            .expect("failed to spawn discord-rpc thread");

        Self { sender }
    }

    pub fn set_activity(&self, payload: DiscordActivityPayload) {
        let _ = self.sender.send(DiscordCommand::SetActivity(payload));
    }

    pub fn clear_activity(&self) {
        let _ = self.sender.send(DiscordCommand::ClearActivity);
    }
}

#[tauri::command]
pub fn discord_set_activity(
    state: tauri::State<'_, DiscordRpcState>,
    payload: DiscordActivityPayload,
) {
    state.set_activity(payload);
}

#[tauri::command]
pub fn discord_clear_activity(state: tauri::State<'_, DiscordRpcState>) {
    state.clear_activity();
}

impl Default for DiscordRpcState {
    fn default() -> Self {
        Self::new()
    }
}

/// Discord rejects the whole activity when any text is longer than this.
const MAX_TEXT_CHARS: usize = 128;

/// Discord rejects the whole activity when an image URL is longer than this.
const MAX_IMAGE_URL_LEN: usize = 256;

/// Fits text to Discord's 2–128 character rule: too short falls back, too
/// long is cut with an ellipsis. Discord counts UTF-16 units, as JavaScript
/// does, so an emoji takes two.
fn sanitize_text<'a>(s: &'a str, fallback: &'a str) -> Cow<'a, str> {
    let trimmed = s.trim();
    if trimmed.chars().count() < 2 {
        return Cow::Borrowed(fallback);
    }
    if trimmed.encode_utf16().count() <= MAX_TEXT_CHARS {
        return Cow::Borrowed(trimmed);
    }
    let mut cut = String::new();
    let mut used = 0;
    for c in trimmed.chars() {
        // Leave one unit for the ellipsis.
        if used + c.len_utf16() > MAX_TEXT_CHARS - 1 {
            break;
        }
        used += c.len_utf16();
        cut.push(c);
    }
    cut.push('…');
    Cow::Owned(cut)
}

/// Song details for the card. Discord rejects the whole activity over a text of
/// one character, so a song called "7" gets an invisible second one.
fn song_text<'a>(s: &'a str, fallback: &'a str) -> Cow<'a, str> {
    let trimmed = s.trim();
    if trimmed.chars().count() == 1 {
        return Cow::Owned(format!("{trimmed}\u{200b}"));
    }
    sanitize_text(trimmed, fallback)
}

/// Artwork Discord will accept; anything else is left off so the rest of the
/// activity still shows.
fn usable_artwork(url: &str) -> Option<&str> {
    let url = url.trim();
    let is_web = url.starts_with("https://") || url.starts_with("http://");
    (is_web && url.len() <= MAX_IMAGE_URL_LEN).then_some(url)
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

/// What Sonora wants Discord to show. Progress is pinned to wall-clock times
/// when the update arrives, so sending it again later stays accurate.
struct Presence {
    payload: DiscordActivityPayload,
    start: Option<i64>,
    end: Option<i64>,
}

impl Presence {
    fn new(payload: DiscordActivityPayload, now: i64) -> Self {
        let (start, end) = if payload.is_playing {
            let elapsed = payload.elapsed_seconds.unwrap_or(0) as i64;
            let start = now.saturating_sub(elapsed);
            let end = payload
                .duration_seconds
                .map(|d| d as i64)
                .filter(|&d| d > elapsed)
                .map(|d| start + d);
            (Some(start), end)
        } else {
            (None, None)
        };
        Self {
            payload,
            start,
            end,
        }
    }

    fn client_id(&self) -> &str {
        self.payload
            .client_id
            .as_deref()
            .unwrap_or(DEFAULT_DISCORD_CLIENT_ID)
    }

    fn activity(&self) -> activity::Activity<'_> {
        let payload = &self.payload;

        let mut assets = activity::Assets::new().large_url(LATEST_RELEASE_URL);
        // Discord shows the image text as the card's third line, under the
        // artist. Without an album it is left off rather than repeating the
        // title the card already has as its name.
        let album = song_text(payload.album.as_deref().unwrap_or(""), "");
        if !album.is_empty() {
            assets = assets.large_text(album);
        }
        let artwork = payload.artwork_url.as_deref().and_then(usable_artwork);
        assets = assets.large_image(artwork.unwrap_or(ICON_URL));
        assets = if payload.is_playing {
            assets.small_image(PLAYING_BADGE_URL).small_text("Playing")
        } else {
            assets.small_image(PAUSED_BADGE_URL).small_text("Paused")
        };

        let mut act = activity::Activity::new()
            .name(song_text(&payload.title, ACTIVITY_NAME))
            .activity_type(activity::ActivityType::Listening)
            .status_display_type(activity::StatusDisplayType::Details)
            .details(song_text(&payload.title, "Sonora Track"))
            .state(song_text(&payload.artist, "YouTube Music"))
            .assets(assets)
            .buttons(vec![activity::Button::new(
                "Get Sonora",
                LATEST_RELEASE_URL,
            )]);

        if let Some(start) = self.start {
            let mut timestamps = activity::Timestamps::new().start(start);
            if let Some(end) = self.end {
                timestamps = timestamps.end(end);
            }
            act = act.timestamps(timestamps);
        }
        act
    }
}

/// Where Discord listens; a number follows.
const PIPE_PREFIX: &str = r"\\.\pipe\discord-ipc-";

/// How many numbers Discord tries when it opens a pipe.
const PIPE_COUNT: usize = 10;

/// The message kind with which either side ends a connection.
const OP_CLOSE: u32 = 2;

/// How long a pipe may take to answer. One that never does must not hold up the
/// others, nor the worker for good.
const REPLY_TIMEOUT: Duration = Duration::from_secs(3);

/// One pipe to Discord. The crate's own client always takes the first pipe it
/// finds, and Discord opens one for each account that is signed in.
struct PipeClient {
    client_id: String,
    path: String,
    pipe: Option<File>,
}

impl PipeClient {
    /// Connects and returns the id of the account behind the pipe.
    fn open(&mut self) -> Result<Option<String>, Error> {
        self.connect_ipc()?;
        self.send(json!({ "v": 1, "client_id": self.client_id }), 0)?;
        let (_, reply) = self.recv()?;
        if reply["evt"] != "READY" {
            return Err(Error::IPCConnectionFailed);
        }
        Ok(reply["data"]["user"]["id"].as_str().map(str::to_string))
    }

    /// Reads what Discord has sent since the last look, and is false once it has
    /// closed the connection. Switching accounts in Discord does that, but
    /// leaves the pipe open: writing to it still works and reaches nobody.
    fn is_alive(&mut self) -> bool {
        loop {
            match self.pipe.as_ref().map(has_data) {
                Some(Ok(true)) => {}
                Some(Ok(false)) => return true,
                Some(Err(_)) | None => return false,
            }
            match self.recv() {
                Ok((OP_CLOSE, _)) | Err(_) => return false,
                Ok((_, reply)) if reply["evt"] == "ERROR" => {
                    log::debug!("Discord rejected an update: {}", reply["data"]["message"]);
                }
                Ok(_) => {}
            }
        }
    }
}

impl DiscordIpc for PipeClient {
    fn get_client_id(&self) -> &str {
        &self.client_id
    }

    fn connect_ipc(&mut self) -> Result<(), Error> {
        let pipe = OpenOptions::new().read(true).write(true).open(&self.path);
        self.pipe = Some(pipe.map_err(|_| Error::IPCConnectionFailed)?);
        Ok(())
    }

    fn write(&mut self, data: &[u8]) -> Result<(), Error> {
        let pipe = self.pipe.as_mut().ok_or(Error::NotConnected)?;
        pipe.write_all(data).map_err(Error::WriteError)
    }

    fn read(&mut self, buffer: &mut [u8]) -> Result<(), Error> {
        let pipe = self.pipe.as_mut().ok_or(Error::NotConnected)?;
        let deadline = Instant::now() + REPLY_TIMEOUT;
        let mut filled = 0;
        while filled < buffer.len() {
            if !has_data(pipe).map_err(Error::ReadError)? {
                if Instant::now() >= deadline {
                    return Err(Error::ReadError(io::ErrorKind::TimedOut.into()));
                }
                thread::sleep(Duration::from_millis(10));
                continue;
            }
            match pipe.read(&mut buffer[filled..]) {
                Ok(0) => return Err(Error::ReadError(io::ErrorKind::UnexpectedEof.into())),
                Ok(n) => filled += n,
                Err(e) => return Err(Error::ReadError(e)),
            }
        }
        Ok(())
    }

    fn close(&mut self) -> Result<(), Error> {
        let said_goodbye = self.send(json!({}), OP_CLOSE as u8);
        self.pipe = None;
        said_goodbye
    }
}

/// Whether reading from the pipe would return at once.
#[cfg(windows)]
fn has_data(pipe: &File) -> io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE, System::Pipes::PeekNamedPipe};

    let mut available = 0;
    // SAFETY: the handle stays open for as long as `pipe` is borrowed.
    unsafe {
        PeekNamedPipe(
            HANDLE(pipe.as_raw_handle()),
            None,
            0,
            None,
            Some(&mut available),
            None,
        )
    }?;
    Ok(available > 0)
}

#[cfg(not(windows))]
fn has_data(_pipe: &File) -> io::Result<bool> {
    Ok(true)
}

struct Connection {
    ipc: PipeClient,
    user_id: Option<String>,
}

/// Every Discord account the presence goes to. With two accounts signed in,
/// Discord has a pipe for each, and the first can belong to the one the user is
/// not looking at.
struct Connections {
    pipe_prefix: String,
    open: Vec<Connection>,
}

impl Connections {
    fn new(pipe_prefix: &str) -> Self {
        Self {
            pipe_prefix: pipe_prefix.to_string(),
            open: Vec::new(),
        }
    }

    /// Sends the presence to every account, and is true if it reached one.
    /// Connections that died are dropped first, so they are made again along with
    /// any new ones.
    fn deliver(&mut self, presence: &Presence) -> bool {
        if self
            .open
            .iter()
            .any(|c| c.ipc.client_id != presence.client_id())
        {
            self.disconnect();
        }
        self.drop_closed();
        self.open.retain_mut(|c| send_presence(c, presence));
        for number in 0..PIPE_COUNT {
            if let Some(mut connection) = self.connect(number, presence.client_id())
                && send_presence(&mut connection, presence)
            {
                self.open.push(connection);
            }
        }
        !self.open.is_empty()
    }

    /// Lets go of the connections Discord has closed; true if there were any.
    fn drop_closed(&mut self) -> bool {
        let before = self.open.len();
        self.open.retain_mut(|c| c.ipc.is_alive());
        self.open.len() < before
    }

    /// Connects to a pipe, unless that is done already or another pipe leads to
    /// the same account, which would then show the song twice.
    fn connect(&self, number: usize, client_id: &str) -> Option<Connection> {
        let path = format!("{}{number}", self.pipe_prefix);
        if self.open.iter().any(|c| c.ipc.path == path) {
            return None;
        }
        let mut ipc = PipeClient {
            client_id: client_id.to_string(),
            path,
            pipe: None,
        };
        let user_id = match ipc.open() {
            Ok(user_id) => user_id,
            Err(e) => {
                log::debug!("Discord pipe {number} not usable: {e:?}");
                return None;
            }
        };
        if user_id.is_some() && self.open.iter().any(|c| c.user_id == user_id) {
            let _ = ipc.close();
            return None;
        }
        Some(Connection { ipc, user_id })
    }

    /// Removes the activity from every account. A failed write means the
    /// connection is dead, so it is dropped and made again on the next delivery.
    fn clear(&mut self) {
        self.open.retain_mut(|c| match c.ipc.clear_activity() {
            Ok(()) => true,
            Err(e) => {
                log::debug!("Discord clear_activity failed: {e:?}");
                false
            }
        });
    }

    fn disconnect(&mut self) {
        for mut old in self.open.drain(..) {
            let _ = old.ipc.close();
        }
    }
}

fn send_presence(connection: &mut Connection, presence: &Presence) -> bool {
    match connection.ipc.set_activity(presence.activity()) {
        Ok(()) => true,
        Err(e) => {
            log::debug!("Discord set_activity failed: {e:?}; reconnecting");
            false
        }
    }
}

fn run_discord_worker(receiver: Receiver<DiscordCommand>) {
    let mut connections = Connections::new(PIPE_PREFIX);
    let mut presence: Option<Presence> = None;
    let mut schedule = SendSchedule::default();
    let mut paused = PauseClock::default();

    loop {
        // With nothing to show there is nothing to retry or refresh, so the
        // thread sleeps until the next command instead of waking every 15 s.
        // That includes a paused song already taken off Discord.
        let command = if presence.is_some() && !paused.hidden {
            let now = Instant::now();
            let wait = paused
                .time_left(now)
                .map_or(schedule.time_left(now), |left| {
                    left.min(schedule.time_left(now))
                });
            let wait = if connections.open.is_empty() {
                wait
            } else {
                wait.min(CHECK_INTERVAL)
            };
            receiver.recv_timeout(wait)
        } else {
            receiver.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        match command {
            Ok(DiscordCommand::SetActivity(payload)) => {
                let now = Instant::now();
                paused.on_activity(payload.is_playing, now);
                presence = Some(Presence::new(payload, unix_now()));
                schedule.on_change(now);
            }
            Ok(DiscordCommand::ClearActivity) => {
                presence = None;
                paused.reset();
                connections.clear();
                continue;
            }
            Err(RecvTimeoutError::Timeout) => {
                // Another account was picked in Discord, or it restarted.
                if connections.drop_closed() {
                    schedule.on_change(Instant::now());
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }

        let Some(current) = presence.as_ref() else {
            continue;
        };
        if paused.hidden {
            continue;
        }
        if paused.is_due(Instant::now()) {
            paused.hidden = true;
            connections.clear();
            continue;
        }
        if !schedule.is_due(Instant::now()) {
            continue;
        }
        if connections.deliver(current) {
            schedule.on_sent(Instant::now());
        } else {
            schedule.on_failed(Instant::now());
        }
    }

    connections.disconnect();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(is_playing: bool) -> DiscordActivityPayload {
        DiscordActivityPayload {
            title: "Test Track".into(),
            artist: "Test Artist".into(),
            album: Some("Test Album".into()),
            artwork_url: Some("https://example.com/art.jpg".into()),
            duration_seconds: Some(180),
            elapsed_seconds: Some(45),
            is_playing,
            client_id: None,
        }
    }

    #[test]
    fn test_sanitize_text() {
        assert_eq!(sanitize_text("   ", "Fallback"), "Fallback");
        assert_eq!(sanitize_text("A", "Fallback"), "Fallback");
        assert_eq!(sanitize_text("Starboy", "Fallback"), "Starboy");
        assert_eq!(sanitize_text(" 4U ", "Fallback"), "4U");
    }

    #[test]
    fn long_text_is_cut_to_discord_limit() {
        let long = "é".repeat(200);
        let text = sanitize_text(&long, "Fallback");
        assert_eq!(text.encode_utf16().count(), MAX_TEXT_CHARS);
        assert!(text.ends_with('…'));

        // Emoji take two UTF-16 units each and are never split.
        let emoji = "🎵".repeat(100);
        let text = sanitize_text(&emoji, "Fallback");
        assert!(text.encode_utf16().count() <= MAX_TEXT_CHARS);
        assert_eq!(text.chars().filter(|&c| c == '🎵').count(), 63);

        let exact = "a".repeat(MAX_TEXT_CHARS);
        assert_eq!(sanitize_text(&exact, "Fallback"), exact.as_str());
    }

    #[test]
    fn one_character_song_details_are_kept() {
        let mut p = payload(true);
        p.title = "7".into();
        p.artist = " U ".into();
        p.album = Some("恋".into());
        let json =
            serde_json::to_value(Presence::new(p, 1_000).activity()).expect("serialization failed");
        assert_eq!(json["name"], "7\u{200b}");
        assert_eq!(json["details"], "7\u{200b}");
        assert_eq!(json["state"], "U\u{200b}");
        assert_eq!(json["assets"]["large_text"], "恋\u{200b}");
    }

    /// Discord drops a picture it does not know, so each must be a web address
    /// of a file that is really in the repository.
    #[test]
    fn card_pictures_are_files_in_the_repository() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        for url in [PLAYING_BADGE_URL, PAUSED_BADGE_URL, ICON_URL] {
            let path = url
                .strip_prefix("https://raw.githubusercontent.com/shrenixcodes/sonora/main/")
                .expect("picture outside the repository");
            assert!(root.join(path).is_file(), "{path} is missing");
            assert_eq!(usable_artwork(url), Some(url));
        }

        let mut p = payload(false);
        p.artwork_url = None;
        let json =
            serde_json::to_value(Presence::new(p, 1_000).activity()).expect("serialization failed");
        assert_eq!(json["assets"]["small_image"], PAUSED_BADGE_URL);
        assert_eq!(json["assets"]["large_image"], ICON_URL);
        let json = serde_json::to_value(Presence::new(payload(true), 1_000).activity())
            .expect("serialization failed");
        assert_eq!(json["assets"]["small_image"], PLAYING_BADGE_URL);
        assert_eq!(json["assets"]["large_image"], "https://example.com/art.jpg");
    }

    #[test]
    fn artwork_must_be_a_short_web_url() {
        assert_eq!(
            usable_artwork(" https://lh3.googleusercontent.com/abc=w544-h544 "),
            Some("https://lh3.googleusercontent.com/abc=w544-h544")
        );
        assert_eq!(usable_artwork(""), None);
        assert_eq!(usable_artwork("/artwork-placeholder.svg"), None);
        let long = format!("https://example.com/{}", "a".repeat(MAX_IMAGE_URL_LEN));
        assert_eq!(usable_artwork(&long), None);
    }

    #[test]
    fn test_discord_payload_serialization() {
        let json = serde_json::to_string(&payload(true)).expect("serialization failed");
        assert!(json.contains("Test Track"));
        assert!(json.contains("Test Artist"));
        assert!(json.contains("isPlaying"));
    }

    #[test]
    fn playing_presence_pins_progress_to_wall_clock() {
        let presence = Presence::new(payload(true), 1_000);
        assert_eq!(presence.start, Some(955));
        assert_eq!(presence.end, Some(1_135));
    }

    #[test]
    fn paused_presence_has_no_progress() {
        let presence = Presence::new(payload(false), 1_000);
        assert_eq!(presence.start, None);
        assert_eq!(presence.end, None);
    }

    #[test]
    fn presence_has_no_end_once_elapsed_passes_duration() {
        let mut p = payload(true);
        p.duration_seconds = Some(30);
        assert_eq!(Presence::new(p, 1_000).end, None);
    }

    #[test]
    fn activity_is_branded_and_links_to_latest_release() {
        assert_eq!(
            LATEST_RELEASE_URL,
            "https://github.com/shrenixcodes/sonora/releases/latest"
        );
        let presence = Presence::new(payload(true), 1_000);
        let json = serde_json::to_value(presence.activity()).expect("serialization failed");
        assert_eq!(json["name"], "Test Track");
        assert_eq!(json["assets"]["large_url"], LATEST_RELEASE_URL);
        assert_eq!(json["buttons"][0]["label"], "Get Sonora");
        assert_eq!(json["buttons"][0]["url"], LATEST_RELEASE_URL);
    }

    #[test]
    fn activity_name_falls_back_to_sonora_without_a_title() {
        let mut p = payload(true);
        p.title = " ".into();
        let json =
            serde_json::to_value(Presence::new(p, 1_000).activity()).expect("serialization failed");
        assert_eq!(json["name"], "Sonora");
    }

    #[test]
    fn album_line_is_left_off_without_an_album() {
        let json = serde_json::to_value(Presence::new(payload(true), 1_000).activity())
            .expect("serialization failed");
        assert_eq!(json["assets"]["large_text"], "Test Album");

        for album in [None, Some(String::new()), Some(" ".into())] {
            let mut p = payload(true);
            p.album = album;
            let json = serde_json::to_value(Presence::new(p, 1_000).activity())
                .expect("serialization failed");
            assert!(json["assets"].get("large_text").is_none_or(|v| v.is_null()));
            assert_eq!(json["assets"]["large_url"], LATEST_RELEASE_URL);
        }
    }

    #[test]
    fn a_burst_of_changes_is_sent_once_it_settles() {
        let start = Instant::now();
        let mut schedule = SendSchedule::default();
        schedule.on_change(start);
        schedule.on_change(start + Duration::from_millis(300));
        assert!(!schedule.is_due(start + Duration::from_millis(700)));
        assert!(schedule.is_due(start + Duration::from_millis(800)));
    }

    #[test]
    fn a_send_soon_after_the_last_is_confirmed_later() {
        let start = Instant::now();
        let mut schedule = SendSchedule::default();
        schedule.on_sent(start);
        // A lone send just waits for the regular refresh.
        assert_eq!(schedule.time_left(start), REFRESH_INTERVAL);

        // The song's length arrives right after; Discord may ignore that send.
        let second = start + Duration::from_secs(2);
        schedule.on_change(second);
        schedule.on_sent(second + SETTLE_DELAY);
        assert_eq!(schedule.time_left(second + SETTLE_DELAY), CONFIRM_DELAY);

        // The confirmation itself is far enough apart to end the chain.
        let confirm = second + SETTLE_DELAY + CONFIRM_DELAY;
        assert!(schedule.is_due(confirm));
        schedule.on_sent(confirm);
        assert_eq!(schedule.time_left(confirm), REFRESH_INTERVAL);
    }

    #[test]
    fn unreachable_discord_is_retried() {
        let start = Instant::now();
        let mut schedule = SendSchedule::default();
        schedule.on_failed(start);
        assert_eq!(schedule.time_left(start), RETRY_INTERVAL);
    }

    #[test]
    fn paused_presence_is_removed_after_the_timeout() {
        let start = Instant::now();
        let mut clock = PauseClock::default();
        clock.on_activity(false, start);
        assert!(!clock.is_due(start + PAUSED_TIMEOUT - Duration::from_secs(1)));
        assert_eq!(
            clock.time_left(start + Duration::from_secs(60)),
            Some(PAUSED_TIMEOUT - Duration::from_secs(60))
        );
        assert!(clock.is_due(start + PAUSED_TIMEOUT));

        clock.hidden = true;
        assert!(!clock.is_due(start + PAUSED_TIMEOUT * 2));
        assert_eq!(clock.time_left(start + PAUSED_TIMEOUT), None);
    }

    #[test]
    fn playing_never_times_out() {
        let start = Instant::now();
        let mut clock = PauseClock::default();
        clock.on_activity(true, start);
        assert!(!clock.is_due(start + PAUSED_TIMEOUT * 10));
        assert_eq!(clock.time_left(start), None);
    }

    #[test]
    fn more_paused_updates_keep_the_pause_start() {
        let start = Instant::now();
        let mut clock = PauseClock::default();
        clock.on_activity(false, start);
        // Picking another song or seeking while paused does not extend it.
        clock.on_activity(false, start + Duration::from_secs(200));
        assert!(clock.is_due(start + PAUSED_TIMEOUT));
    }

    #[test]
    fn resuming_shows_the_presence_again_and_restarts_the_timer() {
        let start = Instant::now();
        let mut clock = PauseClock::default();
        clock.on_activity(false, start);
        clock.hidden = true;

        let resumed = start + PAUSED_TIMEOUT * 5;
        clock.on_activity(true, resumed);
        assert!(!clock.hidden);
        assert!(!clock.is_due(resumed + PAUSED_TIMEOUT));

        let paused_again = resumed + Duration::from_secs(30);
        clock.on_activity(false, paused_again);
        assert!(!clock.is_due(paused_again + PAUSED_TIMEOUT - Duration::from_secs(1)));
        assert!(clock.is_due(paused_again + PAUSED_TIMEOUT));
    }

    #[test]
    fn presence_uses_default_client_id() {
        assert_eq!(
            Presence::new(payload(true), 0).client_id(),
            DEFAULT_DISCORD_CLIENT_ID
        );
    }
}

/// The connections against pipes that answer the way Discord does.
#[cfg(all(test, windows))]
mod pipe_tests {
    use super::*;
    use serde_json::Value;
    use std::os::windows::io::FromRawHandle;
    use windows::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
    use windows::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_TYPE_BYTE};
    use windows::core::HSTRING;

    fn prefix(test: &str) -> String {
        format!(r"\\.\pipe\sonora-test-{}-{test}-", std::process::id())
    }

    fn presence() -> Presence {
        let payload = DiscordActivityPayload {
            title: "Test Track".into(),
            artist: "Test Artist".into(),
            album: None,
            artwork_url: None,
            duration_seconds: Some(180),
            elapsed_seconds: Some(0),
            is_playing: true,
            client_id: None,
        };
        Presence::new(payload, 1_000)
    }

    fn receive(pipe: &mut File) -> io::Result<Value> {
        let mut header = [0; 8];
        pipe.read_exact(&mut header)?;
        let length = u32::from_le_bytes(header[4..].try_into().unwrap());
        let mut data = vec![0; length as usize];
        pipe.read_exact(&mut data)?;
        Ok(serde_json::from_slice(&data).unwrap())
    }

    /// Opens a pipe for an account and passes on what it is told after the
    /// handshake. It ends once `commands` have come in, as when Discord quits.
    /// Without an account it never answers.
    fn discord(path: String, account: Option<&'static str>, commands: usize) -> Receiver<Value> {
        discord_until(path, account, commands, false)
    }

    /// The same, but with `only_closes` it says goodbye at the end and leaves the
    /// pipe open, as when another account is picked in Discord.
    fn discord_until(
        path: String,
        account: Option<&'static str>,
        commands: usize,
        only_closes: bool,
    ) -> Receiver<Value> {
        // SAFETY: the pipe is created here and owned by the file alone.
        let mut pipe = unsafe {
            let handle = CreateNamedPipeW(
                &HSTRING::from(path),
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_BYTE,
                1,
                4096,
                4096,
                0,
                None,
            );
            assert!(!handle.is_invalid());
            File::from_raw_handle(handle.0)
        };
        let (told, hears) = channel();
        thread::spawn(move || {
            use std::os::windows::io::AsRawHandle;
            // SAFETY: the handle is open; an error only means the client was faster.
            let _ = unsafe {
                ConnectNamedPipe(
                    windows::Win32::Foundation::HANDLE(pipe.as_raw_handle()),
                    None,
                )
            };
            receive(&mut pipe).unwrap();
            let Some(id) = account else {
                let _ = receive(&mut pipe);
                return;
            };
            let ready = json!({ "evt": "READY", "data": { "user": { "id": id } } });
            pipe.write_all(&message(1, &ready)).unwrap();
            for _ in 0..commands {
                let Ok(command) = receive(&mut pipe) else {
                    return;
                };
                let _ = told.send(command);
                let _ = pipe.write_all(&message(1, &json!({ "cmd": "SET_ACTIVITY" })));
            }
            if only_closes {
                pipe.write_all(&message(OP_CLOSE, &json!({ "code": 1000 })))
                    .unwrap();
                while let Ok(command) = receive(&mut pipe) {
                    let _ = told.send(command);
                }
            }
            // The pipe goes first, so a closed channel means it is really gone.
            drop(pipe);
            drop(told);
        });
        hears
    }

    fn message(op: u32, content: &Value) -> Vec<u8> {
        let content = content.to_string();
        let mut bytes = op.to_le_bytes().to_vec();
        bytes.extend((content.len() as u32).to_le_bytes());
        bytes.extend(content.as_bytes());
        bytes
    }

    fn title(told: &Receiver<Value>) -> Option<String> {
        let command = told.recv_timeout(Duration::from_secs(5)).ok()?;
        let name = &command["args"]["activity"]["name"];
        Some(name.as_str().unwrap_or("cleared").to_string())
    }

    #[test]
    fn every_signed_in_account_shows_the_song() {
        let prefix = prefix("accounts");
        let first = discord(format!("{prefix}3"), Some("1"), 9);
        let second = discord(format!("{prefix}4"), Some("2"), 9);
        let mut connections = Connections::new(&prefix);
        assert!(connections.deliver(&presence()));
        assert_eq!(title(&first).as_deref(), Some("Test Track"));
        assert_eq!(title(&second).as_deref(), Some("Test Track"));

        connections.clear();
        assert_eq!(title(&first).as_deref(), Some("cleared"));
        assert_eq!(title(&second).as_deref(), Some("cleared"));
    }

    #[test]
    fn an_account_with_two_pipes_shows_the_song_once() {
        let prefix = prefix("same");
        let first = discord(format!("{prefix}0"), Some("1"), 9);
        let _second = discord(format!("{prefix}1"), Some("1"), 9);
        let mut connections = Connections::new(&prefix);
        assert!(connections.deliver(&presence()));
        assert_eq!(connections.open.len(), 1);
        assert_eq!(title(&first).as_deref(), Some("Test Track"));
    }

    #[test]
    fn an_account_that_signs_in_later_gets_the_song_too() {
        let prefix = prefix("later");
        let _first = discord(format!("{prefix}0"), Some("1"), 9);
        let mut connections = Connections::new(&prefix);
        assert!(connections.deliver(&presence()));
        let second = discord(format!("{prefix}1"), Some("2"), 9);
        assert!(connections.deliver(&presence()));
        assert_eq!(title(&second).as_deref(), Some("Test Track"));
    }

    #[test]
    fn a_pipe_that_never_answers_does_not_hold_up_the_others() {
        let prefix = prefix("mute");
        let _mute = discord(format!("{prefix}0"), None, 0);
        let second = discord(format!("{prefix}1"), Some("2"), 9);
        let mut connections = Connections::new(&prefix);
        assert!(connections.deliver(&presence()));
        assert_eq!(title(&second).as_deref(), Some("Test Track"));
    }

    #[test]
    fn a_connection_discord_closed_is_made_again_though_its_pipe_stays_open() {
        let prefix = prefix("switch");
        let old = discord_until(format!("{prefix}3"), Some("1"), 1, true);
        let mut connections = Connections::new(&prefix);
        assert!(connections.deliver(&presence()));
        assert!(title(&old).is_some());
        let deadline = Instant::now() + Duration::from_secs(5);
        while !connections.drop_closed() {
            assert!(Instant::now() < deadline, "the goodbye went unnoticed");
            thread::sleep(Duration::from_millis(10));
        }

        let new = discord(format!("{prefix}0"), Some("1"), 9);
        assert!(connections.deliver(&presence()));
        assert_eq!(title(&new).as_deref(), Some("Test Track"));
        assert!(old.try_recv().is_err());
    }

    #[test]
    fn answers_are_read_so_they_never_pile_up() {
        let prefix = prefix("answers");
        let told = discord(format!("{prefix}0"), Some("1"), 999);
        let mut connections = Connections::new(&prefix);
        for _ in 0..500 {
            assert!(connections.deliver(&presence()));
            assert!(title(&told).is_some());
        }
        assert_eq!(connections.open.len(), 1);
    }

    #[test]
    fn a_restarted_discord_gets_the_song_again() {
        let prefix = prefix("restart");
        let old = discord(format!("{prefix}0"), Some("1"), 1);
        let mut connections = Connections::new(&prefix);
        assert!(connections.deliver(&presence()));
        assert!(title(&old).is_some());
        // The channel closes with the pipe: Discord has quit.
        assert!(old.recv().is_err());

        assert!(!connections.deliver(&presence()));
        let new = discord(format!("{prefix}0"), Some("1"), 9);
        assert!(connections.deliver(&presence()));
        assert_eq!(title(&new).as_deref(), Some("Test Track"));
    }
}
