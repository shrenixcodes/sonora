# Contributing to Sonora

Thanks for helping maintain Sonora. For a substantial change, start a [GitHub issue](https://github.com/shrenixcodes/sonora/issues) describing the problem and proposed behavior so the approach can be discussed before implementation.

## Setup

Sonora targets Windows 10/11 x64. Install Node.js `20.19.0+` (20.x) or `22.12.0+`, `pnpm` `12.21.0`, stable Rust with the Windows MSVC toolchain, Visual Studio C++ Build Tools, and the WebView2 runtime. Then:

```powershell
git clone https://github.com/shrenixcodes/sonora.git
cd sonora
pnpm install --frozen-lockfile
pnpm tauri:dev
```

`pnpm dev` starts the frontend alone (`http://localhost:1430`, with `?window=floating` to preview floating mode). Its browser preview cannot run the desktop YouTube Music bridge or native Windows features. No `.env` file is needed for ordinary development; optional `TAURI_DEV_HOST` and `RUST_LOG` variables are documented in [.env.example](.env.example).

Before making architectural or audio changes, review [the architecture overview](docs/architecture.md) and [the audio & configuration guide](docs/audio-and-configuration.md).

## Changes and Checks

Keep changes focused and preserve existing behavior. Include tests for meaningful new behavior or regressions. [AGENTS.md](AGENTS.md) lists playback rules that have broken before and the tests that guard them. Those tests must keep passing unchanged, whether you write the code yourself or with an AI tool. Never commit credentials, WebView profiles, personal account data, generated installers, or dependency directories.

```powershell
pnpm lint
pnpm check
pnpm test
pnpm build
cd src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cd ..
pnpm tauri:build
```

To change the app version, run `pnpm version:bump <major.minor.patch>`; it updates `package.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock`, and the frontend fallback together.

`pnpm test:live` checks Sonora's catalog code against live YouTube Music data (it needs the network and runs daily on GitHub); run it after changing `src/lib/ytm/`.

Describe the problem, the final behavior, and the checks you ran in your pull request. If a check cannot run in your environment, explain why. For UI changes, include a genuine capture from the Windows app with account details and personal listening data removed (see [the capture guide](docs/design/captures.md)).

## Releases

1. Run `pnpm filters:refresh` to update the ad filter lists bundled in `src-tauri/filters/` and the commits named in their `NOTICE.txt`. Sonora downloads fresh lists by itself once a day; the bundled copies are what it uses on first launch and whenever that download fails.
2. Run `pnpm version:bump <version>` and move the `[Unreleased]` notes in `CHANGELOG.md` under a dated `## [<version>]` heading.
3. Merge to `main`, then tag it: `git tag v<version>` and `git push origin v<version>`.
4. The [release workflow](.github/workflows/release.yml) checks that the tag matches the app version, runs every check, builds the installer on GitHub, and attaches it to a draft release with that version's changelog notes. Edit the notes if you like and publish the draft; the in-app updater only sees published releases.

## Design

Read [DESIGN.md](DESIGN.md) and [the design references](docs/design/README.md) before changing visual language, motion, controls, icons, or visualizers. Use the existing semantic tokens in [tokens.css](src/styles/tokens.css) and icon registry in [src/icons/index.ts](src/icons/index.ts); verify dark and light themes, keyboard navigation, reduced motion, reduced transparency, and the floating window layout where relevant.

## Community and Security

Follow the [code of conduct](CODE_OF_CONDUCT.md). For potential security issues, follow [SECURITY.md](SECURITY.md) rather than publishing exploit details in a public issue.
