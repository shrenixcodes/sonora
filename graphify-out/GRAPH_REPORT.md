# Graph Report - sonora  (2026-11-30)

## Corpus Check
- 192 files · ~151,452 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 2251 nodes · 5406 edges · 114 communities (82 shown, 32 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 169 edges (avg confidence: 0.85)
- Token cost: 286,459 input · 0 output

## Community Hubs (Navigation)
- Audio Device Controller
- YTM Catalog & Parsing
- Window Morph Geometry
- Playback Engine & Queue
- Goo Metaball Renderer
- Ambient Visual Renderer
- Synced Lyrics
- Accent & Ambience Theming
- Theme Manager
- Bounded Cache & Color Extract
- Discord RPC Service
- Player Bar & Slider
- Likes Service
- Updater Service
- Track Model & Audio Settings
- Audio Device Icons
- About & Updater UI
- Router & Playlist Picker
- Symbiote Launch Animation
- Settings View
- Window Mode & Titlebar
- Shelf Cards
- Splash Screen
- Storage Service
- Connection Status
- Slider Control
- Symbiote Edge Directions
- Rubberband Physics
- Library & Connection Views
- Ambient Renderer Tests
- Node Scripts & Bridge Tests
- Symbiote Liquid Tests
- Song Radio
- Queue Panel & Context Menus
- Modal Dialogs
- Search & Test Harness
- Now Playing View
- Symbiote Tendril Effects
- Easing Curves
- Device Menu Rendering
- Search Results View
- Event Emitter
- Liquid Color Math
- Process Handle Guard
- Shared WebView Profile
- Rust Discord IPC
- YTM Window Scripts
- YTM Requests & Ratings
- Rust Updater Verification
- YTM Command Validation
- Audio Device Types
- Monitor Placement
- Tauri App State
- Floating Hit Regions
- Per-App Audio Routing
- Audio Enhancement Profiles
- WebView Memory Target
- Audio Output Snapshot
- ESLint Config
- Repository Field
- pnpm Workspace
- esbuild Dep
- Win32 Window Mode FFI
- Cargo Crate
- Release Workflow
- Win32 COM Audio Imports
- Palette Color Tokens
- YTM Live Test Workflow
- Ad Block Engine
- CI Workflow
- TypeScript Config
- Window Restore & Focus
- Package Metadata
- Bug Report Template
- Dev Dependencies
- Dark Theme Tokens
- npm Scripts
- Feature Request Template
- Palette Backgrounds
- Font Size Tokens
- Vite Build Config
- ESLint Dependency
- Radius Tokens
- Win32 Message Hooks
- Device Property Store
- Window CSS Conversion
- Ambience Durations
- Line Height Tokens
- Issue Template Config
- Floating Window Docs
- Architecture & Audio Docs
- Design References
- Playback Invariant Rules
- Changelog Early Releases
- Project Docs & WebView2
- Design Guide Concepts
- Ad Filtering & Release Notes
- Mood Board

## God Nodes (most connected - your core abstractions)
1. `el()` - 124 edges
2. `Track` - 94 edges
3. `vitest` - 61 edges
4. `icon()` - 60 edges
5. `PlaybackEngine` - 59 edges
6. `Catalog` - 48 edges
7. `Router` - 38 edges
8. `renderNowPlaying()` - 36 edges
9. `AmbientVisualRenderer` - 33 edges
10. `init()` - 32 edges

## Surprising Connections (you probably didn't know these)
- `normalizedSvg()` --calls--> `icon()`  [EXTRACTED]
  tests/audio-devices.test.ts → src/icons/index.ts
- `renderer()` --calls--> `AmbientVisualRenderer`  [EXTRACTED]
  tests/ambient-renderer.test.ts → src/lib/visuals/ambient-renderer.ts
- `engineWithBridge()` --calls--> `PlaybackEngine`  [EXTRACTED]
  tests/queue-end-hint.test.ts → src/lib/playback/engine.ts
- `failingOnce()` --calls--> `PlaybackEngine`  [EXTRACTED]
  tests/retry-failed-track.test.ts → src/lib/playback/engine.ts
- `setup()` --calls--> `AmbientArtwork`  [EXTRACTED]
  tests/ambience.test.ts → src/lib/ambience.ts

## Import Cycles
- 1-file cycle: `src-tauri/src/window_mode.rs -> src-tauri/src/window_mode.rs`

## Hyperedges (group relationships)
- **Eight selectable accent colors** — docs_design_palette_dusty_purple, docs_design_palette_bottle_green, docs_design_palette_electric_blue, docs_design_palette_muted_gold, docs_design_palette_coral, docs_design_palette_rose_pink, docs_design_palette_emerald, docs_design_palette_teal [EXTRACTED 1.00]
- **Playback invariant enforcement (silence unchosen songs)** — agents_only_sonora_chosen_song_heard, agents_enforcesilence, agents_allowed_song, agents_adopt_command, agents_sonora_queue_decides_next [EXTRACTED 1.00]
- **Release process flow** — contributing_release_process, contributing_filters_refresh, contributing_version_bump, changelog_changelog, changelog_github_release_workflow [EXTRACTED 1.00]
- **Sonora three-part process topology (main UI, Rust core, hidden YTM WebView)** — docs_architecture_main_window, docs_architecture_tauri_rust_backend, docs_architecture_hidden_ytm_webview, docs_architecture_two_window_security_model [EXTRACTED 1.00]
- **Theme and accent color system** — design_charcoal_theme, design_bone_theme, design_readableaccent, design_applyartworkaccent, design_now_playing_theater_stage [INFERRED 0.85]
- **Artwork-driven visuals pipeline (palette extraction feeding ambient shaders and symbiote metaballs)** — docs_design_shaders_artwork_color_extraction, docs_design_shaders_ambient_visual_renderer, docs_design_shaders_goo_renderer, docs_design_shaders_palette_interpolation [INFERRED 0.85]
- **Theme configuration surface (sonora-theme.json, mood recipes, visualizer modes)** — docs_audio_and_configuration_sonora_theme_json, docs_design_readme_mood_recipes, docs_design_shaders_visualizer_modes, docs_design_shaders_shared_uniforms [INFERRED 0.85]

## Communities (114 total, 32 thin omitted)

### Community 22 - "YTM Catalog & Parsing"
Cohesion: 0.05
Nodes (77): Catalog, AccountStatus, SearchResults, FilterOption, Fetcher, SearchFilter, CatalogRequest, CatalogResponse (+69 more)

### Community 9 - "Window Morph Geometry"
Cohesion: 0.06
Nodes (46): SurfaceMorph, Morph, LayoutSnapshot, Box, Corners, MorphLooks, MorphPartId, Point (+38 more)

### Community 0 - "Playback Engine & Queue"
Cohesion: 0.06
Nodes (8): PlaybackEngine, PlayQueue, PlaybackBridge, YtmState, ArtworkPalette, engineWithBridge(), failingOnce(), reopen()

### Community 46 - "Goo Metaball Renderer"
Cohesion: 0.16
Nodes (5): GooRenderer, GooBlob, compile(), hexToVec(), liquidRenderer()

### Community 12 - "Synced Lyrics"
Cohesion: 0.18
Nodes (7): LyricsController, LyricsData, LyricsLine, createPauseDots(), isPauseLine(), pauseProgress(), withIntroBreak()

### Community 15 - "Accent & Ambience Theming"
Cohesion: 0.11
Nodes (28): AmbientArtwork, Rgb, ImageLoader, Theme, applyAccent(), contrastRatio(), isValidHexAccent(), luminance() (+20 more)

### Community 42 - "Bounded Cache & Color Extract"
Cohesion: 0.11
Nodes (14): BoundedCache, LyricsService, createTimeoutSignal(), parseLrclibEntry(), parseLrc(), extractPalette(), getHsl(), getSamplingContext() (+6 more)

### Community 63 - "Discord RPC Service"
Cohesion: 0.33
Nodes (4): DiscordRpcService, DiscordActivityPayload, presenceDuration(), presenceElapsed()

### Community 10 - "Player Bar & Slider"
Cohesion: 0.15
Nodes (8): PlayerBar, Slider, onActivateKey(), openNowPlaying(), onMotionOrSettingChange(), syncDeviceButton(), syncMarquee(), formatDeviceKind()

### Community 2 - "Track Model & Audio Settings"
Cohesion: 0.05
Nodes (55): UserSettings, AudioStreamInfo, AudioEnhancementOption, AudioQualityOption, StorageEvents, PlaybackEvents, YtmAudioConfig, PlaybackState (+47 more)

### Community 40 - "Audio Device Icons"
Cohesion: 0.09
Nodes (27): AudioOutputEvents, AudioOutputDevice, NavItem, AudioDeviceIconType, AudioTransportIconType, IconName, AudioDeviceType, AudioOutputSnapshot (+19 more)

### Community 27 - "About & Updater UI"
Cohesion: 0.12
Nodes (26): UpdaterEvents, UpdaterSnapshot, UpdateToastOptions, AppInfo, PlatformInfo, ReleaseCheckResult, UpdateStatus, formatPlatformDisplay() (+18 more)

### Community 30 - "Router & Playlist Picker"
Cohesion: 0.09
Nodes (12): Route, NavigationListener, RouteHandler, Router, createSidebar(), triggerJiggle(), readHistoryIndex(), handleRoute() (+4 more)

### Community 18 - "Symbiote Launch Animation"
Cohesion: 0.07
Nodes (34): RestoreOptions, FlightLeg, Scene, ActiveRun, Blob, Bounds, Curve, Direction (+26 more)

### Community 17 - "Settings View"
Cohesion: 0.11
Nodes (35): ThemeSettings, formatVersionSummary(), getAppRuntimeInfo(), audioEnhancementOption(), showLaunchSplash(), createAboutUpdatesRow(), createAccentPalette(), createAccountRow() (+27 more)

### Community 24 - "Window Mode & Titlebar"
Cohesion: 0.05
Nodes (68): QueuePanelState, WindowHandle, RenderTier, Frame, HitRect, Placement, ResizeEdge, Size (+60 more)

### Community 26 - "Shelf Cards"
Cohesion: 0.11
Nodes (28): CatalogError, MoodCategory, cardShell(), createCard(), createCollectionCard(), playCollection(), createSongCard(), enableHorizontalScroll() (+20 more)

### Community 28 - "Splash Screen"
Cohesion: 0.13
Nodes (26): SplashOptions, shouldReduceMotion(), prepareLaunchSplash(), resetLaunchSplashFlag(), cancelLiquidRelease(), onBack(), onHidden(), pickMode() (+18 more)

### Community 34 - "Storage Service"
Cohesion: 0.13
Nodes (3): StorageService, capSavedQueue(), isValidTrack()

### Community 37 - "Connection Status"
Cohesion: 0.20
Nodes (7): ConnectionStatus, mountConnectionNotice(), clearHideTimer(), show(), retryFailedLoads(), fakeWindow(), BACK_ONLINE_MS

### Community 38 - "Slider Control"
Cohesion: 0.23
Nodes (7): SliderOptions, attachSlider(), nudge(), ratioAt(), show(), clamp(), setup()

### Community 39 - "Symbiote Edge Directions"
Cohesion: 0.12
Nodes (15): LiquidColors, Rect, ScreenGeometry, distanceFromEdge(), inwardVector(), nearestDirection(), oppositeDirection(), planReveal() (+7 more)

### Community 43 - "Rubberband Physics"
Cohesion: 0.18
Nodes (11): RubberbandInstance, RubberbandOptions, attachRubberband(), applyOffset(), handleWheel(), notify(), rebound(), calculateRubberbandOffset() (+3 more)

### Community 5 - "Library & Connection Views"
Cohesion: 0.11
Nodes (33): EventEmitter, Listener, LikeChange, Listen, LoadProfile, showSignInConfirmation(), openCollection(), catalogAvailable() (+25 more)

### Community 57 - "Ambient Renderer Tests"
Cohesion: 0.22
Nodes (4): PaletteColors, clonePaletteColors(), renderer(), PALETTE_KEYS

### Community 6 - "Node Scripts & Bridge Tests"
Cohesion: 0.06
Nodes (32): Bridge, BridgeWindow, FakeAudioContext, Handler, isValidVersion(), main(), setVersion(), download() (+24 more)

### Community 65 - "Song Radio"
Cohesion: 0.43
Nodes (4): RadioResult, continueRadio(), startSongRadio(), uniqueRecommendations()

### Community 7 - "Queue Panel & Context Menus"
Cohesion: 0.08
Nodes (62): SongContextMenuOptions, AlbumNavTarget, ArtistNavTarget, CollectionTarget, ArtistTarget, showPromptDialog(), showPlaylistPicker(), createGroup() (+54 more)

### Community 76 - "Modal Dialogs"
Cohesion: 0.43
Nodes (7): ConfirmDialogOptions, NoticeDialogOptions, PromptDialogOptions, closeDialogElement(), openDialog(), showConfirmDialog(), showNoticeDialog()

### Community 8 - "Search & Test Harness"
Cohesion: 0.13
Nodes (6): SearchQuery, SearchQueryEvents, searchQuery, song, song, vitest

### Community 23 - "Now Playing View"
Cohesion: 0.17
Nodes (16): renderNowPlaying(), applyImmersiveUi(), applyLyricsOffset(), applyLyricsSize(), destroy(), formatLyricsLabel(), formatOffset(), loadLyricsOffset() (+8 more)

### Community 31 - "Symbiote Tendril Effects"
Cohesion: 0.19
Nodes (22): addFlood(), addTendrils(), animate(), buildLaunch(), buildRestore(), clamp(), collectPieces(), curve() (+14 more)

### Community 64 - "Easing Curves"
Cohesion: 0.29
Nodes (12): bezier(), clamp01(), easeInCubic(), easeInOutCubic(), easeLunge(), easeOutBack(), easeOutCubic(), lerp() (+4 more)

### Community 66 - "Device Menu Rendering"
Cohesion: 0.53
Nodes (5): dismiss(), onKeyDown(), outside(), renderItems(), transportBadgeText()

### Community 73 - "Search Results View"
Cohesion: 0.80
Nodes (5): renderSearch(), markPlaying(), runQuery(), search(), showState()

### Community 90 - "Liquid Color Math"
Cohesion: 0.38
Nodes (6): hslToRgb(), liquidColors(), deepen(), parseColor(), rgbToHsl(), toHex()

### Community 20 - "Shared WebView Profile"
Cohesion: 0.09
Nodes (20): Dirs, APP_COMMANDS, embed_windows_manifest_for_gnu(), is_windows_gnu(), main(), run(), BROWSER_ARGS, keeps_the_old_profile_when_the_sign_in_cannot_be_moved() (+12 more)

### Community 3 - "Rust Discord IPC"
Cohesion: 0.06
Nodes (38): AppInfo, PlatformInfo, Connection, DiscordActivityPayload, DiscordCommand, DiscordRpcState, Presence, get_app_info() (+30 more)

### Community 33 - "YTM Window Scripts"
Cohesion: 0.09
Nodes (25): YtmAudioInfo, YtmResponse, YtmState, AD_FILTER_SCRIPT, allows_google_country_domains_used_during_sign_in(), allows_youtube_and_google_sign_in(), blocks_other_hosts_and_plain_http(), BRIDGE_SCRIPT (+17 more)

### Community 35 - "YTM Requests & Ratings"
Cohesion: 0.09
Nodes (22): TrackRating, YtmRequest, embeds_requests_as_json_so_text_cannot_escape(), is_token_text(), request_script(), Indifferent, Like, ytm_request() (+14 more)

### Community 4 - "Rust Updater Verification"
Cohesion: 0.06
Nodes (53): GitHubAsset, GitHubRelease, HttpResponse, ReleaseCheckResult, Semver, VerifiedInstaller, asset_sha256(), build_http_agent() (+45 more)

### Community 41 - "YTM Command Validation"
Cohesion: 0.15
Nodes (17): YtmCommand, builds_scripts_only_for_valid_values(), command_script(), is_valid_video_id(), parses_audio_config_commands_and_telemetry(), validates_video_ids(), ytm_control(), Adopt (+9 more)

### Community 48 - "Audio Device Types"
Cohesion: 0.13
Nodes (16): AudioDeviceType, AudioTransport, Dac, Earbuds, Generic, Handset, Headphones, Headset (+8 more)

### Community 50 - "Monitor Placement"
Cohesion: 0.22
Nodes (11): Geometry, Placement, centered_in(), centers_restored_windows_in_the_work_area(), follow_cursor_to_monitor(), looks_snapped(), placement_in(), places_rectangles_in_the_work_area_in_css_pixels() (+3 more)

### Community 51 - "Tauri App State"
Cohesion: 0.26
Nodes (6): AccountState, delete_all_cookies(), ytm_report(), ytm_response(), ytm_set_signin_visible(), ytm_sign_out()

### Community 54 - "Floating Hit Regions"
Cohesion: 0.21
Nodes (9): FloatingRegions, HitRect, detects_points_inside_panels_only(), distance_to_nearest(), hits_any(), measures_distance_to_the_nearest_panel(), parses_regions_from_the_frontend(), rect() (+1 more)

### Community 59 - "Per-App Audio Routing"
Cohesion: 0.19
Nodes (9): ComGuard, PolicyFactoryPtr, acquire_audio_policy_factory(), apply_endpoint(), apply_endpoint_to_pids(), can_route_per_app(), sonora_process_tree_pids(), to_winrt_render_device_id() (+1 more)

### Community 67 - "Audio Enhancement Profiles"
Cohesion: 0.17
Nodes (12): AudioEnhancementProfile, AudioQualityMode, YtmAudioConfig, Bass, Clarity, Off, Vocal, Warm (+4 more)

### Community 75 - "WebView Memory Target"
Cohesion: 0.32
Nodes (4): MemoryTarget, Low, Normal, set_memory_target()

### Community 78 - "Audio Output Snapshot"
Cohesion: 0.36
Nodes (7): AudioOutputDevice, AudioOutputSnapshot, AudioOutputState, build_snapshot(), falls_back_to_system_default_when_saved_device_is_disconnected(), get_audio_output_devices(), set_audio_output_device()

### Community 104 - "Repository Field"
Cohesion: 0.67
Nodes (3): repository, type, url

### Community 11 - "Win32 Window Mode FFI"
Cohesion: 0.05
Nodes (24): checks_window_boundaries(), CURSOR_SPEED, EMIT, ENTRANCE_DURATION, ENTRANCE_FRAME, GEOMETRY_REFRESH, IDLE_INTERVAL, is_inside_window() (+16 more)

### Community 14 - "Release Workflow"
Cohesion: 0.05
Nodes (40): defaults, name, runs-on, steps, concurrency, cancel-in-progress, group, run (+32 more)

### Community 16 - "Win32 COM Audio Imports"
Cohesion: 0.06
Nodes (6): DEVINTERFACE_AUDIO_RENDER_GUID, IID_AUDIO_POLICY_21H2, IID_AUDIO_POLICY_RS4, read_device_id(), SET_PERSISTED_ENDPOINT_SLOT, TREE_RESCAN_INTERVAL

### Community 19 - "Palette Color Tokens"
Cohesion: 0.14
Nodes (28): accent, accentHover, accentSecondary, active, ambience1, ambience2, ambience3, ambienceStrength (+20 more)

### Community 21 - "YTM Live Test Workflow"
Cohesion: 0.06
Nodes (32): GH_REPO, GH_TOKEN, RUN_URL, jobs, live, report, name, runs-on (+24 more)

### Community 25 - "Ad Block Engine"
Cohesion: 0.11
Nodes (20): accepts_only_recognized_nonempty_filter_lists(), attach(), build_engine(), ENGINE_CACHE_TAG, engine_files(), engine_path(), filters_ad_requests_without_filtering_music_or_sign_in(), fingerprint() (+12 more)

### Community 32 - "CI Workflow"
Cohesion: 0.09
Nodes (22): jobs, windows, name, on, pull_request, push, workflow_dispatch, permissions (+14 more)

### Community 36 - "TypeScript Config"
Cohesion: 0.09
Nodes (22): compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames, isolatedModules, lib, module (+14 more)

### Community 44 - "Window Restore & Focus"
Cohesion: 0.31
Nodes (11): run(), at_restore_size(), bring_to_front(), cursor_position(), entrance_path(), install_window_state_handler(), present_main_window(), read_geometry() (+3 more)

### Community 45 - "Package Metadata"
Cohesion: 0.12
Nodes (16): author, bugs, url, dependencies, @tauri-apps/api@^2.12.5, description, homepage, keywords (+8 more)

### Community 55 - "Bug Report Template"
Cohesion: 0.15
Nodes (12): description, label, placeholder, body, attributes, id, type, validations (+4 more)

### Community 56 - "Dev Dependencies"
Cohesion: 0.17
Nodes (12): devDependencies, @babel/core@^7.29.13, @babel/plugin-syntax-typescript@^7.29.7, jsdom@^31.0.1, @tauri-apps/cli@^2.12.6, typescript@^7.0.2, vitest@^5.1.1, @babel/core (+4 more)

### Community 58 - "Dark Theme Tokens"
Cohesion: 0.29
Nodes (7): colorScheme, name, colorScheme, name, themes, dark, light

### Community 62 - "npm Scripts"
Cohesion: 0.17
Nodes (12): scripts, build, check, dev, filters:refresh, lint, preview, tauri:build (+4 more)

### Community 68 - "Feature Request Template"
Cohesion: 0.18
Nodes (10): label, body, attributes, id, type, validations, description, name (+2 more)

### Community 71 - "Palette Backgrounds"
Cohesion: 0.12
Nodes (18): accents, direction, name, $schema, source, Bone #F0EBDD (light theme background), Bottle Green #315E48, Charcoal #17151C (dark theme background) (+10 more)

### Community 72 - "Font Size Tokens"
Cohesion: 0.20
Nodes (10): 2xl, 3xl, 4xl, base, lg, md, sm, xl (+2 more)

### Community 79 - "Radius Tokens"
Cohesion: 0.25
Nodes (8): radiiPx, 2xl, floatingStage, full, lg, md, sm, xl

### Community 80 - "Win32 Message Hooks"
Cohesion: 0.32
Nodes (4): disable_native_transitions(), emit(), on_message(), on_window_state()

### Community 81 - "Device Property Store"
Cohesion: 0.32
Nodes (6): list_render_devices(), PKEY_DEVICE_DESC, PKEY_DEVICE_ENUMERATOR_NAME, PKEY_DEVICE_INTERFACE_FRIENDLY_NAME, read_prop_string(), read_prop_u32()

### Community 85 - "Ambience Durations"
Cohesion: 0.15
Nodes (13): ambience, fast, normal, slow, slower, windowMorph, inOut, morph (+5 more)

### Community 86 - "Line Height Tokens"
Cohesion: 0.17
Nodes (12): normal, relaxed, tight, typography, lineHeights, mono, sans, weights (+4 more)

### Community 93 - "Issue Template Config"
Cohesion: 0.33
Nodes (5): blank_issues_enabled, contact_links, about, name, url

### Community 13 - "Architecture & Audio Docs"
Cohesion: 0.10
Nodes (22): #app root mount element, index.html app entry document, Adblock subsystem (adblock-rust + ytm_ad_filter.js), Per-app audio routing subsystem (audio_devices.rs), Discord Rich Presence (discord.rs), GitHub Releases Updater (updater.rs), Hash router & views, Hidden YTM WebView2 window (music.youtube.com + ytm_bridge.js) (+14 more)

### Community 29 - "Design References"
Cohesion: 0.18
Nodes (15): Global stylesheet bundle (tokens, player, floating, symbiote, etc.), sonora-theme.json theme schema, Capture set procedure (5 visualizer modes, dark/light pair, muted clip), Mood Recipes (Sunset Tape, Midnight Vinyl, Bone Editorial), Palette exports (palette.svg, palette.json), WCAG AA 4.5:1 accent contrast adjustment, AmbientVisualRenderer (WebGL1 full-screen quad), Artwork color extraction (extractPalette / ArtworkPalette) (+7 more)

### Community 49 - "Playback Invariant Rules"
Cohesion: 0.17
Nodes (13): Playback PR Checklist (listen to gap between songs), adopt command / adoptTrack in engine.ts, Bridge allowed song (updated by load/next/previous/adopt), enforceSilence() (sole place video.muted is set), YTM-autoplayed songs join the queue after the song they followed, Fix: songs no longer play silently after a song ends, Updater SHA-256 and GitHub host verification, Track load confirmed by YouTube Music video ID (+5 more)

### Community 52 - "Changelog Early Releases"
Cohesion: 0.15
Nodes (13): Discord Rich Presence, Media keys / SMTC advance Sonora's own queue, Per-App Windows Audio Output Switcher (AudioPolicyConfig), Per-App Windows Audio Output, Sonora Changelog, Release 0.2.0 (initial prototype), Release 0.4.2 (initial public release), Release 0.5.0 (2026-11-24) (+5 more)

### Community 53 - "Project Docs & WebView2"
Cohesion: 0.22
Nodes (15): Shared WebView2 engine for UI and hidden YTM page, Hidden YouTube Music web app window, Keyboard shortcuts, Local storage keys (sonora:settings, sonora:queue, ...), Audio Quality & DSP tiers (Saver/Balanced/High/Lossless), Synchronized Lyrics via LRCLIB, Tech stack (Tauri 2, Rust, vanilla TS, Vite, Vitest, WebGL), WebView2 profile holding YouTube Music sign-in (+7 more)

### Community 61 - "Design Guide Concepts"
Cohesion: 0.13
Nodes (17): applyArtworkAccent() artwork-driven accent override, Bone (Light) theme tokens, Charcoal (Dark) theme tokens, Glass material tiers, Iconography conventions (inline SVG, currentColor), Inter Variable typography, Liquid Symbiote launch & restore animation (GooRenderer), Now Playing theater stage (always dark) (+9 more)

### Community 70 - "Ad Filtering & Release Notes"
Cohesion: 0.17
Nodes (13): YouTube Music ad filtering (Brave adblock rules), Releases built on GitHub from v<version> tags, WebView2 low memory target for hidden YTM page, Song Radio & infinite queue replenishment, Update notice (Update now / Later) instead of auto-install, pnpm filters:refresh, Release process, pnpm test:live (live YTM catalog check) (+5 more)

### Community 96 - "Mood Board"
Cohesion: 0.70
Nodes (5): Bone Editorial, Charcoal Base Theme Palette, Midnight Vinyl, Sunset Tape, Sonora Muted Editorial Mood Board

## Knowledge Gaps
- **480 isolated node(s):** `AudioOutputEvents`, `UpdaterEvents`, `Route`, `RestoreOptions`, `FlightLeg` (+475 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 753 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **32 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `PlaybackEngine` connect `Playback Engine & Queue` to `Track Model & Audio Settings`, `Synced Lyrics`, `Library & Connection Views`?**
  _High betweenness centrality (0.001) - this node is a cross-community bridge._
- **What connects `AudioOutputEvents`, `UpdaterEvents`, `Route` to the rest of the system?**
  _480 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `YTM Catalog & Parsing` be split into smaller, more focused modules?**
  _Cohesion score 0.05028011204481793 - nodes in this community are weakly interconnected._
- **Why does `StorageService` connect `Storage Service` to `Track Model & Audio Settings`, `Library & Connection Views`?**
  _High betweenness centrality (0.000) - this node is a cross-community bridge._
- **Should `Window Morph Geometry` be split into smaller, more focused modules?**
  _Cohesion score 0.05541346973572037 - nodes in this community are weakly interconnected._
- **Why does `PlayQueue` connect `Playback Engine & Queue` to `Track Model & Audio Settings`?**
  _High betweenness centrality (0.000) - this node is a cross-community bridge._
- **Should `Playback Engine & Queue` be split into smaller, more focused modules?**
  _Cohesion score 0.05809802012333658 - nodes in this community are weakly interconnected._