# Changelog

All notable changes to Sonora are documented in this file.

---

## [Unreleased]

### Lighter on your PC
- Sonora stops drawing while it is minimized. Windows never told it that it was out of sight, so the moving background and the lyrics kept going at the screen's full rate.
- Instrumental breaks in the lyrics take about half the processor time they did, and next to none while the song is paused. The three dots looked small, but kept redrawing the whole window.
- Long titles scroll for about a third less processor time on fast screens (120 Hz and up).
- "Up next" is only built while it is open, which skips rebuilding hundreds of hidden rows at every song change in a long playlist.

---

## [0.13.5] – 2027-01-02

### Taskbar
- Hover over Sonora on the taskbar to like the song, go back, play or pause, skip, and change repeat, right under the preview. It works while Sonora is minimized too, and the heart, play, and repeat buttons show how things stand.
- The preview no longer has a thin line across it when the taskbar is set to hide itself.

---

## [0.12.38] – 2027-01-01

### Discord
- With two accounts signed in to Discord, the song now shows on both. It used to go to only one of them, often not the one you were looking at, so it seemed that nothing was shared.
- After switching accounts in Discord the song comes back by itself. Discord ends the connection then, but Sonora did not notice and kept sending songs nobody received until it was restarted.

### Maintenance
- The bundled ad filter lists are refreshed to 1 Jan 2027.

---

## [0.12.37] – 2026-12-31

### Ad filtering
- Sonora now learns from Brave's filter list, which it downloads once a day, which parts of YouTube Music's player data are ads. If YouTube renames them, ads are kept out from the next start after the list has changed, without waiting for an update to Sonora.
- Ads written into YouTube Music's page itself are removed too.

### Discord
- The card shows a play or pause badge on the artwork. Sonora asked Discord for pictures that were never uploaded there, and Discord left them out without a word. Songs without artwork show the Sonora icon.
- Songs, artists and albums with a name of one character, such as "7", show that name instead of "Sonora Track".
- With repeat one on, the progress bar starts over together with the song. It could stay at the end for a while.

### Search
- Paste a YouTube or YouTube Music link to a song or video into the search bar and Sonora shows exactly that one. Links from the Share button and to Shorts work too. YouTube Music only plays music, so other videos, such as vlogs and live streams, show up but say they cannot be played.

### Maintenance
- The bundled ad filter lists are refreshed to 31 Dec 2026.

---

## [0.11.29] – 2026-12-17

### Playback
- YouTube Music can no longer put a song of its own on over Sonora's. When its list of suggestions had run out, its pick came late: your next song was cut off after two or three seconds and the one after it came on. With Premium it even lined its pick up right behind your song. Its picks are now stopped before they reach the player, not just muted.
- Songs are no longer skipped when the PC is busy as one ends, nor when you pick a song in the very moment another one ends.
- YouTube Music reloads its hidden page by itself now and then while you are signed in. The song now plays on from the same spot at your volume, and a paused song stays paused. The music also stopped for good after some of those reloads (4 of 14 in a test); it now comes back every time. It used to start over at full volume, even from pause. The same goes for signing in or out, and Pause pressed while the page is reloading is no longer lost.
- Signing in no longer starts a song by itself when one had been played before.
- On a very slow connection, or while the PC is offline, Sonora waits with the song you picked instead of skipping through the queue, also when Play is pressed right after Sonora opens.
- Sonora no longer uses more and more of the processor the longer it plays. Each time YouTube Music swapped its hidden player at a song change, the old player's sound engine was left running: 45 of them after a night, about 7% of a core even while paused. Only the current one runs now.
- A song that cannot be played no longer ends the music. Sonora says so and plays the next one after about three seconds, where it used to wait 15 seconds and stop for good. After three in a row it stops and offers to try again.
- When the connection drops, the player says "Waiting for the internet…" and plays on from the same spot by itself once it is back. Longer drops used to leave the song stuck, and short ones could lower its quality for the rest of the session.
- The song Sonora opens with has its lyrics and colors right away, instead of "No lyrics available" until Play was pressed. Moving its progress bar before playing works too: the song starts from there.
- Pressing Play or Shuffle on a long playlist right after opening it plays the whole playlist. Only the songs loaded by then were queued before, about 100. With shuffle, the rest is mixed in as it loads.

### Audio output
- Earbuds or headphones picked in Sonora are no longer forgotten when they disconnect. The music keeps playing on the default device and returns to them as soon as they are back, also when they were off as Sonora started.
- Picking an output device moves only Sonora's sound. Sonora used a Windows setting that covers every app built on WebView2, so the sound of those apps could move along with it.

### Lyrics
- The lyrics page has a new look. The artwork and the lyrics each get half the window, both are larger, the line being sung is solid white, and the other lines are smaller and softer but still easy to read. The scroll bar is hidden. First and last lines can now sit in the middle too.
- With lyrics off, the cover in the middle is 10% larger. Beside the lyrics it is 5% smaller.
- The artwork's colors no longer shine through as a thin line around the edge of the page in the floating window.
- Fullscreen lyrics open and close in one step. From the floating window the page used to appear shifted and cut off first, the background went black for a moment, and on the way back the maximized window showed for half a second. The background no longer goes black when maximizing or restoring either.
- "Sync to lyrics" is now a small round sync button on the right, clear of the words. While you scroll, every line is equally readable.
- Opening the page mid-song goes straight to the current line instead of showing the start of the lyrics until the next line.
- The last song's lyrics no longer stay up, moving along with the new song, until the new ones arrive. They are taken down at once, and "Loading lyrics…" shows if the new ones take a moment.
- Lyrics are for the song that plays. When there was no exact entry, Sonora took the first search result, which could be another song or a live version with other timing. It now checks the title, the artist and the length, and shows only the words when just another version has lyrics. Videos such as "Artist - Song (Lyrics)" now find theirs as well: out of 64 songs without an exact entry, 36 have lyrics now and 4 had them before.
- A song whose lyrics were looked up before its length was known gets timed lyrics once it plays, and titles like "Song - Live" are searched for with their artist.
- With lyrics off, the cover stays clear of the quality text in the corner when the window is narrow or Up next is open.

### Library
- The Playlists, Albums and Artists tabs show your whole YouTube Music library. Only the first page was loaded before, about 25 of each. The rest now appears as it arrives.
- Songs cleared from Up next no longer come back while the playlist they came from is still loading, and a slow playlist no longer takes over from something you picked after it.
- A song unliked while Liked Music is still loading stays unliked.
- With shuffle on, songs added with Play Next stay together at the front while the rest of a long list arrives.

### Memory
- The hidden YouTube Music page opens on a plain page instead of YouTube Music's own Home, which built 17,000 to 38,000 elements and their artwork that nobody ever saw. With a song playing that process went from 150–270 MB to about 115 MB.
- Rows you cannot see in long lists and in Up next are no longer laid out. A Liked Music list of 3,000 songs takes 144 MB where it took 308 MB, and an open Up next with 500 songs about 30 MB less. Up next is also no longer rebuilt two or three times at every song change.
- The ad filter keeps only the rules Sonora uses (about 1.5 MB less), and closing the sign-in window with X puts the hidden page back on its low memory setting.

### Discord
- A paused song no longer stays on your Discord profile for hours. After 70 seconds paused the activity is removed, and it comes back as soon as you press play. While it is hidden Sonora stops checking in with Discord altogether.
- After a song change the card could show only a running clock, without the progress bar, for up to a minute. Discord quietly ignores updates sent too close together, so Sonora now sends a song change as a single update and confirms it once more shortly after.
- Discord is no longer told that the music paused each time the next song loads, which could leave the card on a running clock without its progress bar. A new song also starts at 0:00 there instead of briefly showing the last one's time.

---

## [0.10.5] – 2026-12-13

### Performance
- Sonora's window no longer grows in memory the longer it stays open. Every visit to Home, Explore or a page with rows of cards kept a hidden copy of the old page alive (about 2,000 elements each time), so a long session could reach 500 MB. Old pages are now freed as soon as you leave them.

---

## [0.10.4] – 2026-12-10

### Playback
- With shuffle on or a mixed queue, a moment of YouTube Music's own next song could still be heard between tracks. The bridge now listens to YouTube Music's player once it has started, so it silences that song as soon as the player switches.
- When a song ended on its own, YouTube Music turned the sound back on for its own next song, and about 0.3 s of it was heard before Sonora's song started, with shuffle on or off. The page can no longer unmute a song Sonora did not choose.

### Discord
- Friends' activity cards show the song title instead of "Sonora", the way they do for Spotify.
- Rich presence uses Sonora's own Discord application, so it can carry the Sonora icon.

---

## [0.9.41] – 2026-12-07

### Interface
- Restored whole-capsule elastic scroll bounce for both the central stage and the "Up next" panel within the window gap (`9px` floating, `6px` maximized), moving the floating stage backdrop and blurred artwork in lockstep while keeping scrolled rows and cards clipped strictly inside their rounded glass borders.
- Refined rubberband spring speed and damping so elasticity adapts dynamically to capsule size (snappier on compact panels like "Up next", smoother on full-screen stages), remaining scroll room and boundary approach, progressive scrolling cadence, touchpad inertia tails, and scroll release.
- Turned off WebView2's built-in `ElasticOverscroll` so a second browser bounce no longer stacks on top of Sonora's rubberband.
- Starting a song radio no longer shows a text popup ("Starting song radio...", "Radio ready: 25 songs queued") in the corner; the songs simply appear in Up next. Screen readers still announce it.
- Rows of cards (Home, Explore, artist pages, search) stretch only when you scroll past either end, instead of drifting and springing back after every wheel notch, which felt slow and laggy.
- The "Up next" panel keeps its rows up to date while closed again, so opening it no longer stalls its slide-in animation while it rebuilds them.

### Maintenance
- The bundled ad filter lists are refreshed to 7 Dec 2026.

---

## [0.9.15] – 2026-12-07

### Playback and interface
- Starting a song radio from the song that is already playing keeps it playing instead of restarting it from the beginning, and a late update about a song you just skipped can no longer bring back its details.
- Dialogs (such as new playlist and confirmations) are centered in the window, in both full and floating mode.
- Scrolling a horizontal row of cards (Home, Explore, artist pages, search) with the mouse wheel now has the same soft, springy stop at each end as the rest of the app.
- The About window's description is shorter: "An immersive, fluid YouTube Music client".

### Performance
- While a song plays, the player bar, the Now Playing quality label and the Settings audio row no longer rebuild their icons, text and tooltips on every once-a-second report from YouTube Music when nothing they show has changed. Each of those rewrites restyled and repainted the transparent window, and in floating mode also re-measured every click-through region.
- A closed "Up next" panel no longer rebuilds its rows (up to 500, each with artwork) on every song change; it catches up when it opens.
- Long song lists (Liked Music, playlists, albums, search) open faster: each icon on a row (play, heart, radio) is read once and copied, instead of being read again for every row.
- Unliking a song on the Liked Music page removes just that row and renumbers the rest, instead of rebuilding the whole list.
- With a chosen audio output device, the check every 20 seconds that keeps Sonora's sound on that device now runs on its own thread instead of the one that drives the interface, so it can no longer cause a hitch.
- Switching between Library tabs reuses what was loaded in the last two minutes instead of downloading Liked Music, history, playlists, albums and artists again; liking or unliking a song refreshes Liked Music, and the title bar's refresh button or switching accounts reloads everything.
- Artwork on album, playlist and artist cards is downloaded at the size it is shown instead of at full player size.

### Maintenance
- The bundled ad filter lists are refreshed to 7 Dec 2026.

---

## [0.9.14] – 2026-11-30

### Playback and interface
- Between two songs you no longer hear a moment of a different song first. YouTube Music's own autoplay and crossfade stay silent until Sonora has picked the next song, whether a song ends by itself or is skipped, and pressing play never resumes a song Sonora did not choose.
- The seek bar is locked while an ad plays, starts empty for a song whose length is not known yet instead of keeping the last song's spot, and no longer jumps that song back to its start from the mouse wheel or arrow keys. A drag cut short by the window losing focus no longer leaves the bar frozen.
- The play button's tooltip now says Play or Pause, matching what it does.
- The Discord card no longer shows "Sonora" a second time under the artist for songs without an album.
- Minimizing or restoring the window with a popup or menu open (such as About Sonora) no longer leaves it floating alone over the desktop or on top of the restore animation; it hides with the window and comes back with it.

### Documentation and maintenance
- `AGENTS.md` lists the playback rules that have broken before and the tests that guard them, for contributors and AI coding tools; `CLAUDE.md` points to it, and the pull request template asks playback changes to confirm both and describe how the gap between songs was checked.
- The bundled ad filter lists are refreshed to 30 Nov 2026.

---

## [0.9.5] – 2026-11-30

### Playback and interface
- Restoring Sonora after Show Desktop or a taskbar minimize brings the floating window back right away, at its usual size and place, instead of showing nothing for several seconds and then reappearing shrunk in the top-left corner.

---

## [0.9.4] – 2026-11-30

### Playback and interface
- Bringing Sonora back from the taskbar no longer moves the floating window to the top-left corner at a new size; only a real snap (Win+Left, Win+Right, Snap Layouts) places it.
- Updates no longer install by themselves at launch, which closed Sonora mid-song: a notice offers "Update now" or "Later", and says so if an install you started fails. **Settings → About Sonora → Install Updates Automatically** (off by default) brings back installing at launch.
- Long intros in synced lyrics show filling dots until the first line, like other instrumental breaks.
- Liked Music and long playlists load past the old limit of about 2,000 songs. If YouTube Music stops answering partway, the songs that arrived are kept and the Library says some are missing; hearts keep the likes they already knew, and a partly loaded playlist is fetched again next time.
- A "You're offline" note shows while there is no network, then "You're back online" for a few seconds, and pages that failed to load meanwhile reload by themselves.
- Settings shows the real WebView2 and Tauri versions in place of the "Production Ready" and "Lightweight" tags.

### Performance
- Now Playing hands its WebGL context back when it closes instead of leaving one behind on every visit, and its background recovers by itself after a GPU reset (sleep, driver update) instead of staying black.
- Dragging the volume slider saves the setting once, when the drag ends, instead of on every movement.
- Sonora uses much less memory: the hidden YouTube Music page runs on WebView2's low memory target (measured at launch, Sonora's total went from about 1,160 MB to about 670 MB), and the interface does the same while the window is minimized (about 50 MB more). Both go back to normal when shown.
- The minimize and restore animation frees its graphics memory a few seconds after it plays (about 20 MB) and is prepared again while the window is minimized, so it still starts smoothly. YouTube Music's service worker, which caches the web app for offline use and serves notifications Sonora never shows, no longer runs in the hidden page (one process and 15–25 MB fewer).
- The interface and the hidden YouTube Music page now share one WebView2 engine instead of starting one each: Sonora runs as 9 processes instead of 15 and commits about 150 MB less memory. The YouTube Music sign-in moves across by itself on the first launch, and the old profile folder (about 170 MB on disk) is removed on the next. Signing out now clears only YouTube Music's cookies and site data, never Sonora's library or settings.
- Song rows, the queue and quick-pick tiles load cover art sized for them (120–168 px) instead of the 544 px copy the player uses, so long playlists download and decode far less image data.
- Release builds no longer embed the 1.2 MB JavaScript source map in the executable, and the Discord presence thread sleeps while nothing is playing instead of waking every 15 seconds.

### Documentation and maintenance
- Added `pnpm filters:refresh`, which updates the bundled ad filter lists and their `NOTICE.txt` commits; the bundled lists are refreshed to 29 Nov 2026.
- A daily GitHub check (`pnpm test:live`) runs Sonora's catalog code on live YouTube Music data and opens an issue when it stops working; in the app, a Home, Explore or artist page YouTube Music sends in an unreadable shape now says so instead of showing up empty.
- Releases are built on GitHub: pushing a `v<version>` tag runs every check, builds the installer, and attaches it to a draft release with the version's changelog notes. CI actions are pinned to exact commits, and CI now runs `cargo clippy`.

---

## [0.8.26] – 2026-11-29

### Playback and interface
- Pressing Next at the end of the queue with Autoplay off now shows an "End of queue" hint above the player instead of doing nothing.
- The Now Playing quality label is plain text; clicking it steps through Saver, Balanced, High, and Lossless.
- A failed play, pause, seek, or volume command is logged instead of replacing the player with "YouTube Music did not respond"; only a failed track load shows that error.
- A song that fails to load shows a "Try again" link in the player that loads it again; pressing Play retries it too instead of resuming whatever the page last had.
- The floating window can be dragged to another monitor, and Win+Left, Win+Right, and Snap Layouts place it instead of being undone.
- Maximize and restore carry the real interface to its new size, with song rows, tables, and tiles travelling into place instead of the window going blank mid-animation.
- Opening Sonora again from Windows search, the Start menu, a shortcut, or the taskbar brings the open window forward instead of starting a second copy.
- Dragging the seek bar past either end keeps the handle inside the track, and a bar clicked with the mouse no longer shows the keyboard focus ring.
- Songs YouTube Music autoplays join the queue after the song they followed, so Previous goes back to that song and a restart reopens on the song that was actually playing.
- A song only counts as loaded once YouTube Music reports its video ID, so another version with the same title, or a stale report about the previous song, no longer passes for it.
- A like that cannot be saved leaves the heart unchanged instead of showing a like that is gone after a restart.
- Queues longer than 500 songs are saved as the 500 around the current song, keeping their play order, so they reopen where you were instead of at the first song.
- Songs no longer play silently after a song ends: any play, skip, seek or autoplay hand-over restores sound, and an ad ending no longer mutes the song after it.
- Songs liked on YouTube Music show a filled heart everywhere, not just on the Library page: the player bar, search, artist and playlist pages included.
- A like or unlike YouTube Music turns down is undone in Sonora too, with a "Couldn't reach YouTube Music" notice above the heart, so the two never disagree.
- A failed or slow lyrics lookup is tried again on the next play instead of hiding the song's lyrics until restart.
- Synced lyric lines with a single fractional digit, like `[01:02.5]`, are no longer dropped.
- Instrumental breaks in synced lyrics show three dots that fill one after another until the next line, instead of a static note.
- A lyrics timing nudge (`−0.5` / `+0.5` s) sits beside the Now Playing quality label for lyrics that run early or late, and is remembered per song.

### Security
- The updater only installs `.exe` assets from Sonora's own GitHub releases, checks every download redirect against GitHub's release storage hosts, and refuses to run an installer whose SHA-256 does not match the digest GitHub lists for it. Releases without a digest open the release page instead.

### Performance
- The hidden YouTube Music player keeps only the smallest video stream, and High or Lossless no longer ask it for HD video.
- The compiled ad filter is cached on disk, so launches skip re-parsing the 2.5 MB of filter lists.
- The Now Playing shader freezes once its colors settle while music is paused, and the progress ticker stops while the window is hidden.
- The queue is saved at most once a second (and when the app closes) instead of on every skip.
- Cached playlists and artist pages are capped, and machines rendering without a GPU use solid panel tints instead of blur.
- The floating-mode cursor sampler reads the pointer directly, skips work when it has not moved, and slows down far from any panel.

### Documentation and maintenance
- Added `pnpm version:bump <version>` and a test that fails when the version manifests disagree.

---

## [0.7.53] – 2026-11-27

Playlist management, responsive layout and audio reliability; the full notes are on the [v0.7.53 release](https://github.com/shrenixcodes/sonora/releases/tag/v0.7.53).

### Documentation and maintenance
- Added desktop app captures in `docs/images/` (launch splash GIF, taskbar restore GIF, floating `Fluid` hero GIF, 5 Now Playing shader screenshots, and matched Charcoal Dark / Bone Light Search views) and wired them into `README.md`.
- Expanded `README.md` with Tech Stack, IPC architecture overview, full keyboard shortcuts table, exact `sonora-theme.json` schema, audio quality/DSP/per-app routing details, and visual mode / theme comparisons (fixing the inaccurate Settings intensity-slider reference).
- Expanded `DESIGN.md` with complete Dark (`Charcoal`) and Light (`Bone`) token palettes, WCAG AA `4.5:1` adaptive artwork accents, full typography scale, motion curves, glass blur tiers, and icon stroke conventions.
- Added `docs/architecture.md`, `docs/audio-and-configuration.md`, `docs/design/shaders.md`, machine-readable `docs/design/palette.json`, importable mood preset JSONs (`docs/design/presets/`), `.env.example`, `.github/ISSUE_TEMPLATE/config.yml`, `.github/CODEOWNERS`, and `package.json` repository metadata.
- Added the MIT `LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue/PR templates, and Windows CI checks (`ci.yml`).

---

## [0.7.20] – 2026-11-26

### ✨ New Features

#### Lossless Audio Quality, DSP Mastering & Telemetry
- **Audio Quality & DSP Settings**: Added `Saver`, `Balanced`, `High`, and `Lossless` quality tiers alongside `Pure (Unaltered)`, `Studio Clarity`, `Warm & Smooth`, `Deep Bass`, and `Vocal Focus` EQ/mastering profiles, volume normalization toggle, and live stream codec/bitrate/sample-rate telemetry (`ytm_bridge.js`, `audio-quality.ts`, `settings.ts`, `now-playing.ts`).
- **Seamless stream fallback**: Automatically falls back cleanly to the highest available YouTube Music audio stream when native lossless streams stall or are unavailable.

#### Per-App Windows Audio Output Switcher
- **Sonora-only endpoint routing**: Added a CoreAudio / `AudioPolicyConfig` per-app audio output selector to the player bar (`audio_devices.rs`, `audio-devices.ts`, `player.ts`) with 24 wired, wireless, and Bluetooth hardware icons (`icons/index.ts`), switching only Sonora's process tree (`\\?\SWD#MMDEVAPI#...`) without altering Windows' default playback device.

#### GitHub Update Checker & Launch Auto-Updater
- **In-app releases integration**: Added GitHub Releases update checking (`check_for_updates` / `install_update` in `updater.rs` & `updater.ts`), startup auto-update notification toast, and live update status controls in the About Sonora dialog.

### 🛠 Fixes & Improvements
- **Spotify-style Lyrics icon**: Updated the player bar Lyrics button from a voice-chat condenser mic to a tilted handheld stage microphone and removed the redundant maximize button.
- **About modal & floating backdrop**: Removed the redundant `Done` button in favor of top-right `X` / click-outside dismissal, balanced footer action button widths, formatted Platform (`Windows (x64)`), updated Author to a clickable `shrenixcodes` link to `https://github.com/shrenixcodes/sonora`, and eliminated dark rectangular dialog backdrop artifacts over floating desktop gaps.
- **Playback, Navigation & Styled Modals**: Randomized view Shuffle track selection (`playShuffled`), persisted shuffle/repeat/volume across startup without accidental mute lockups, synced unlikes with YouTube Music, routed Artist/Album context links directly without starting playback, scoped theme JSON export/import cleanly, added live version + `Ctrl + K` shortcut documentation in Settings, and replaced native `prompt`/`confirm`/`alert` popups with styled `<dialog>` modals.
- **Resource & Animation Optimization**: Throttled per-app audio process-tree scans (20s cooldown) and window-focus device refreshes (15s cooldown), stopped static `minimal`/`cinematic` WebGL shaders once converged, removed redundant `backdrop-filter` passes on grid panels, fast-pathed `<video>` polling in `ytm_bridge.js`, bounded LRU caches (`BoundedCache`) and cached liked-track lookups, switched `GooRenderer` to low-power WebGL2 with pre-warmed shaders and fewer per-frame allocations, and added a 210ms GPU-composited morph transition across maximize/restore switches.

### 📦 Build & Installer
- Version bumped to `0.7.20` across all manifests (`package.json`, `Cargo.toml`, `Cargo.lock`, `tauri.conf.json`).
- Windows NSIS installer executable (`Sonora_0.7.20_x64-setup.exe`).

---

## [0.6.8] – 2026-11-26

### 🛠 Fixes & Improvements

#### Playable YouTube Video Music Search & Filter Fixes
- **Unified song & music-video search**: Searching in Sonora now automatically surfaces music uploaded as YouTube videos (such as official audio uploads and video-only releases) alongside official YouTube Music Art Tracks when the `Songs` filter misses or lacks strong matches, playing them as audio-only tracks without switching to a video player.
- **Fixed search category parameter forwarding (`ytm.rs` & `ytm_bridge.js`)**: `YtmRequest::Search` now accepts, validates, and forwards `params` across the Tauri bridge instead of silently dropping category filters and forcing `SONGS_ONLY`.
- **Fixed `Albums` filter parameter**: Updated `SEARCH_FILTER_PARAMS.albums` to `EgWKAQIYAWoKEAkQBRAKEAMQBA%3D%3D` so album searches return YouTube Music's Albums shelf instead of unfiltered results.
- **Unfiltered search, user-channel & Top Result parsing**: Updated `parseSearchSongs`, `parseListItem`, `parseCardItem`, `parseWatchPlaylist`, and `parseArtistPage` to parse `musicCardShelfRenderer` Top Result cards and `itemSectionRenderer` rows, recognize `MUSIC_PAGE_TYPE_USER_CHANNEL` creators, skip leading category badges and non-music podcast episodes, and prefer `longSubscriberCountText` on channel artist pages.

### 📦 Build & Installer
- Version bumped to `0.6.8` across all manifests (`package.json`, `Cargo.toml`, `tauri.conf.json`).
- Windows NSIS installer executable (`Sonora_0.6.8_x64-setup.exe`).

---

## [0.6.1] – 2026-11-24

### ✨ New Features

#### Artist Pages & Clickable Artist / Album Navigation
- **Dedicated Artist view (`/artist`)**: Displays artist artwork, subscribers, description, Play/Shuffle actions, top songs with Show All, and release shelves, resolving both browse IDs and artist-name fallbacks.
- **Direct artist & album links across the UI**: Clicking an artist name in the bottom player bar, Now Playing (including fullscreen/immersive mode, exiting fullscreen smoothly), Quick picks tiles, song cards, track rows, or queue rows opens the artist page; clicking an album name opens its album track list view without disrupting track playback semantics.

#### Collection & Playlist Track Lists
- **Dedicated playlist & album views**: Clicking a playlist, album, or mix card across Home shelves and Library opens a dedicated collection view (`/playlist`) listing its tracks with Play All, Shuffle, progressive loading, clickable artist headers on albums, and track action menus.
- **Direct corner play buttons**: Clicking the hover/focus play button on a collection card starts playback immediately without opening the detail view.

#### Lyrics: Off Mode
- **Fourth lyrics display mode**: Added `"off"` alongside `"sm"`, `"md"`, and `"lg"` in Settings and the Now Playing `Aa` cycler, hiding the lyrics pane while centering and enlarging the album artwork stage.

### 🛠 Fixes & Improvements
- **Smooth animations & low-end UI responsiveness**: Eliminated redundant panel `backdrop-filter` passes, lowered blur radii with dedicated composited layers for ambient art, optimized `GooRenderer` shaders/metaballs/DPR and player restore reveals to use GPU `transform`/`opacity` instead of per-frame `clipPath`, replaced forced layout reflows in sidebar/refresh animations with Web Animations API resets, capped `AmbientVisualRenderer` backing size, promoted GPU CSS properties (`@property`) for rubberband scrolling, and isolated list card/row layout containment.
- **Fullscreen Now Playing layout**: Fixed immersive bounds clipping, active lyric right-edge scrollbar collision, centered album art and track details when lyrics are off, glass backdrop token styling, and dynamic ambient shader canvas resizing on fullscreen transitions.
- **Continuous rubberband scrolling & floating stage sync**: Extended elastic pull to mid-scroll wheel gestures, isolated queue rubberband transforms to `.queue-panel`, and synchronized `#app` floating backdrop offsets with `.main` so content no longer spills over a stationary background box.
- **Sidebar tap jiggle**: Added a lightweight single-tap rubberband jiggle animation when clicking left sidebar navigation or brand controls.

### 📦 Build & Installer
- Version bumped to `0.6.1` across all manifests (`package.json`, `Cargo.toml`, `tauri.conf.json`).
- Windows NSIS installer executable (`Sonora_0.6.1_x64-setup.exe`).

---

## [0.6.0] – 2026-11-24

### ✨ New Features

#### YouTube Music Ad Filtering
- **Integrated ad filtering**: Built-in native ad filtering using Brave adblock rules and player response inspection. Filtering can miss ads and is not guaranteed to preserve playback for every upstream change.
- Seamlessly integrated with floating window and desktop playback controls.

#### Song Radio & Continuous Queue Recommendations
- **Automated song radio**: Automatically starts radio recommendations when playing songs from search results or track action menus.
- **Infinite queue replenishment**: Dynamically fetches and queues new recommendations as the playback queue runs low.

#### Song Context Menus & Local Playlists
- **Song actions menu**: Right-click or menu button opens rich context actions (Queue Next, Queue Later, Add to Playlist, Search Artist, Search Album).
- **Local playlist management**: Add tracks to local playlists directly with duplicate detection and an intuitive playlist picker.

#### Account Synchronization
- **Bidirectional account sync**: Synchronizes track likes, unlikes, and listening history between Sonora and YouTube Music accounts.

#### Search Category Chips & Shelves
- **YouTube Music filter chips**: Filter search results by category (Songs, Albums, Artists, Featured Playlists, Community Playlists).
- **Rich collection shelves**: Interactive shelf rendering for multi-item music collections.

#### Authentic Branding & Visual Experience
- **Authentic Sonora Insignia**: Custom musical 'S' vector branding across all application sizes, titlebar, and Windows shell icons.
- **Fluid launch & restore animations**: Cube transformation splash screen with ripple reveal and liquid symbiote restore animations with taskbar origin awareness.
- **Tactile UI gestures**: Rubberband elastic overscroll on containers and overdrag physics on player sliders.
- **About Sonora Dialog**: Centered brand header with a dismissible about popup showing runtime metadata and quick actions.

### 🛠 Fixes & Improvements
- **Reliable queue reordering**: Restricted queue dragging strictly to grip handles to eliminate accidental track skips while clicking items.
- **Floating stage refinements**: Smoother floating panel movement, resize constraints, and overscroll fixes.
- **Volume slider constraint**: Fixed volume slider thumb clamping within exact boundary limits during drag gestures.

### 📦 Build & Installer
- Version bumped to `0.6.0` across all manifests (`package.json`, `Cargo.toml`, `tauri.conf.json`).
- Windows NSIS installer executable (`Sonora_0.6.0_x64-setup.exe`).

---

## [0.5.1] – 2026-11-24

### 🛠 Fixes & Sync Improvements

#### YouTube Music & Interface Synchronization
- **Fixed playback state desync**: Resolved an issue where Sonora's player bar would appear stuck at `0:00` with the play button showing paused/error while music was actively playing in the background.
- **Robust track load confirmation**: The player engine now confirms active playback via matching video ID, title metadata, or active progress reports, preventing false timeout failures from freezing the playback controls.
- **Dynamic `<video>` re-attachment**: The bridge script now continuously checks for video element recreation or SPA replacements so playback events and time updates never detach.
- **Fallback video ID detection**: Multiple fallback strategies (including `lastLoadedVideoId`, `getVideoUrl`, player bar DOM hrefs, and URL queries) ensure reports always correlate with the active track.

#### Discord Rich Presence
- **Dynamic duration synchronization**: Discord presence updates immediately when track duration is resolved, ensuring full progress bars display accurately in Discord profiles and server member lists.

### 📦 Build & Installer
- Version bumped to `0.5.1` across all manifests.
- Attached Windows NSIS installer executable (`Sonora_0.5.1_x64-setup.exe`) to GitHub release assets.

---

## [0.5.0] – 2026-11-24

### ✨ New Features

#### Discord Rich Presence
- **Full Discord integration** — Sonora now displays your currently playing track in Discord as a *Listening to Sonora* activity.
- Shows track name, artist, and album artwork directly on your Discord profile card.
- The activity card links to the latest Sonora GitHub release so your friends can download it.
- Presence text and artwork are automatically trimmed to Discord's character and URL limits so updates are never silently rejected.
- **Auto-reconnect** — Sonora detects when Discord starts or restarts and re-establishes the IPC connection and re-sends the current presence without requiring you to restart the app.
- Discord presence commands are routed through the correct window capability so presence updates always reach Discord.

#### Media Key & System Control Fixes
- **Hardware media keys and Windows system controls now skip tracks correctly** — Next / Previous on your keyboard, Windows lock screen overlay, or Bluetooth headset all advance Sonora's own queue instead of triggering a raw page-level seek.
- Applies to all skip sources: `MediaNextTrack`, `MediaPreviousTrack`, and the SMTC (System Media Transport Controls) buttons on Windows 10/11.

#### Drag-and-Drop Improvements
- **Queue reordering** — drag tracks up or down inside the queue panel to reorder them on the fly.
- Native file-drop interception is disabled so drag gestures inside Sonora no longer open file-picker overlays.

#### Queue Panel UI
- The queue panel is now a **curved floating pane** that sits cleanly above the player dock.
- A dedicated close button in the panel header lets you dismiss it without hunting for a toggle.

### 🛠 Fixes & Polish

- Responsive **multi-row grid layout** for music shelves in windowed mode; shelves scroll horizontally with the mouse wheel.
- Titlebar restore icon and playback control button states now correctly reflect the current window/playback state.
- Fullscreen and minimize icons swap correctly when entering and leaving the lyrics view.
- Repeat-one and restore icons added to the SVG icon registry so they render at all sizes.
- Lyrics typography scaling is configurable, and a 5-second auto-scroll lock indicator appears when you manually scroll the lyrics view.

### 🧪 Tests

- 28 Rust unit tests — all pass.
- 116 frontend unit tests (Vitest + JSDOM) — all pass.
- TypeScript strict-mode type check — clean.

### 📦 Build

- Version bumped from `0.4.2` → `0.5.0` in `tauri.conf.json`, `Cargo.toml`, and `package.json`.
- Target: Windows 10 / 11 x64 NSIS installer (`Sonora_0.5.0_x64-setup.exe`).

---

## [0.4.2] – 2026-11-xx

Initial public release. See [GitHub releases](https://github.com/shrenixcodes/sonora/releases/tag/v0.4.2) for details.

---

## [0.2.0] – Earlier

Initial prototype. Shipped core playback, WebGL ambient shaders, and the Appearance Studio.
