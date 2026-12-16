# Notes for AI coding agents and contributors

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and checks. The rules below protect behavior that has broken before. Each one is covered by tests. If a change makes one of those tests fail, the change is wrong: do not edit, skip, or loosen the test to get it passing.

## Playback invariants

1. **Only the song Sonora chose is ever heard.** The hidden YouTube Music page runs its own autoplay and crossfade, and both start songs Sonora did not pick. `src-tauri/src/ytm_bridge.js` keeps those silent ("Only Sonora decides what is heard") until Sonora loads its own song or adopts the page's song (`adopt`). When this broke, users heard a second of a random song between tracks (reported twice).
   - Set `video.muted` only inside `enforceSilence()`. Sonora mutes by sending volume 0, never through `muted`.
   - The page starts its own song in three ways, and each is guarded: on the same `<video>` (media events), in a brand-new `<video>` it calls `play()` on before inserting it (the `play()` hook and `strayMedia`), and inside the same stream with no media event at all (the player's `onVideoDataChange`/`onStateChange`). Timers in the hidden page are throttled to about a second, so never rely on one to catch a song change.
   - Silence is the second line of defense. YouTube Music's app must not get to load a song of its own at all: a late pick pushes Sonora's song out of the player, and muting cannot bring it back. Its picks go through the player's `loadVideoByPlayerVars`, where the bridge holds them back (`isOwnPick`) until Sonora sends `next`. It is also told that the player cannot join songs (`supportsGaplessAudio`), or with Premium it lines its pick up behind Sonora's song. The app copies these functions as soon as the player has them, so both must be in place before that.
   - Every command that picks a song (`load`, `next`, `previous`, `adopt`) must update the allowed song in the bridge.
   - When the engine accepts a song the page started (`adoptTrack` in `src/lib/playback/engine.ts`), it must send `adopt`.
   - A page that has loaded again plays nothing by itself, and starts at the volume Sonora last set. YouTube Music reloads its page on its own at times; Sonora puts the song back (`setUpFreshPage`).
   - Tests: `tests/ytm-bridge.test.ts` ("only the song Sonora chose is ever heard"), `tests/ytm-bridge-own-song.test.ts`, `tests/engine-fresh-page.test.ts` and `tests/engine.test.ts` ("tells the page it may play a song it adopts").
2. **Sonora's queue decides what plays next, not YouTube Music.** A song the page starts on its own is replaced with Sonora's next queued song. It is adopted only when the queue is empty and autoplay is on. Tests: `tests/engine.test.ts`.
   - Reports from the page arrive late on a busy PC. Each says which song Sonora last asked for (`asked`), and one from before the latest `load` is never an answer to it (`wasSentTooEarly`). Tests: `tests/playback-late-answer.test.ts`, which join the real engine and the real bridge.

## Before you open a pull request

Run every check in CONTRIBUTING.md. `pnpm test` and `cargo test` must pass without changing existing assertions. The bridge tests run against a simulated page, and twice a fix that passed them still leaked in the app, so if you change playback, say in the pull request how you listened for the gap between two songs in the built app (one ending naturally, one skipped), several times each.
