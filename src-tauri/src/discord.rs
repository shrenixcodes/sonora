use discord_rich_presence::{DiscordIpc, DiscordIpcClient, activity};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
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

struct Connection {
    ipc: DiscordIpcClient,
    client_id: String,
}

fn connect(client_id: &str) -> Option<Connection> {
    let mut ipc = DiscordIpcClient::new(client_id);
    match ipc.connect() {
        Ok(()) => Some(Connection {
            ipc,
            client_id: client_id.to_string(),
        }),
        Err(e) => {
            log::debug!("Discord IPC connection failed: {:?}", e);
            None
        }
    }
}

fn disconnect(connection: &mut Option<Connection>) {
    if let Some(mut old) = connection.take() {
        let _ = old.ipc.close();
    }
}

/// Sends the presence, connecting first if needed. A dead connection (Discord
/// restarted since the last write) is replaced once before giving up until
/// the next retry.
fn deliver(connection: &mut Option<Connection>, presence: &Presence) -> bool {
    for _ in 0..2 {
        if connection
            .as_ref()
            .is_some_and(|c| c.client_id != presence.client_id())
        {
            disconnect(connection);
        }
        if connection.is_none() {
            *connection = connect(presence.client_id());
        }
        let Some(conn) = connection.as_mut() else {
            return false;
        };
        match conn.ipc.set_activity(presence.activity()) {
            Ok(()) => return true,
            Err(e) => {
                log::debug!("Discord set_activity failed: {:?}; reconnecting", e);
                disconnect(connection);
            }
        }
    }
    false
}

/// Removes the activity from Discord. A failed write means the connection is
/// dead, so it is dropped and made again on the next delivery.
fn clear(connection: &mut Option<Connection>) {
    if let Some(conn) = connection.as_mut()
        && let Err(e) = conn.ipc.clear_activity()
    {
        log::debug!("Discord clear_activity failed: {:?}", e);
        disconnect(connection);
    }
}

fn run_discord_worker(receiver: Receiver<DiscordCommand>) {
    let mut connection: Option<Connection> = None;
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
                clear(&mut connection);
                continue;
            }
            Err(RecvTimeoutError::Timeout) => {}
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
            clear(&mut connection);
            continue;
        }
        if !schedule.is_due(Instant::now()) {
            continue;
        }
        if deliver(&mut connection, current) {
            schedule.on_sent(Instant::now());
        } else {
            schedule.on_failed(Instant::now());
        }
    }

    disconnect(&mut connection);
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
