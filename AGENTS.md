# Notes for AI coding agents and contributors

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and checks. The rules below protect behavior that has broken before. Each one is covered by tests. If a change makes one of those tests fail, the change is wrong: do not edit, skip, or loosen the test to get it passing.

## Playback invariants

1. **Only the song Sonora chose is ever heard.** The hidden YouTube Music page runs its own autoplay and crossfade, and both start songs Sonora did not pick. `src-tauri/src/ytm_bridge.js` keeps those silent ("Only Sonora decides what is heard") until Sonora loads its own song or adopts the page's song (`adopt`). When this broke, users heard a second of a random song between tracks (reported twice).
   - Set `video.muted` only inside `enforceSilence()`. Sonora mutes by sending volume 0, never through `muted`.
   - Every command that picks a song (`load`, `next`, `previous`, `adopt`) must update the allowed song in the bridge.
   - When the engine accepts a song the page started (`adoptTrack` in `src/lib/playback/engine.ts`), it must send `adopt`.
   - Tests: `tests/ytm-bridge.test.ts` ("only the song Sonora chose is ever heard") and `tests/engine.test.ts` ("tells the page it may play a song it adopts").
2. **Sonora's queue decides what plays next, not YouTube Music.** A song the page starts on its own is replaced with Sonora's next queued song. It is adopted only when the queue is empty and autoplay is on. Tests: `tests/engine.test.ts`.

## Before you open a pull request

Run every check in CONTRIBUTING.md. `pnpm test` and `cargo test` must pass without changing existing assertions. If you change playback, say in the pull request how you listened for the gap between two songs (one ending naturally, one skipped).
