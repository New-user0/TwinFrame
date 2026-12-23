# Building and maintaining Twinframe

[Overview](../README.md) · [Installation](setup.md) · [Release process](#release-process)

## Build on Windows x64

Use a writable checkout on Windows with [Git](https://git-scm.com/download/win), [Rust stable](https://rustup.rs/) using the MSVC toolchain, Visual Studio Build Tools with **Desktop development with C++** and a Windows SDK, [Node.js 24](https://nodejs.org/en/download) with npm, and Windows `tar.exe`. Edge is used for browser testing. You do not need tunnel helpers to build or test.

```powershell
git clone https://github.com/New-user0/TwinFrame.git
Set-Location TwinFrame
rustup target add wasm32-unknown-unknown
npm.cmd ci --ignore-scripts
npm.cmd test
npm.cmd run package
node tests/archives.js
node tests/portable.js
```

The first build downloads the locked dependencies and compiles the native Windows host. Allow time for Rust compilation. A successful build puts the ZIPs and `SHA256SUMS.txt` in **release**. Open `release\Reelroom\Twinframe.exe` and load `release\Reelroom\Extension`. The historical directory name preserves the portable data location. Keep this folder private. Distribute the ZIPs.

For development run `npm.cmd start` in one terminal and `npm.cmd run build` in another. Load **dist** as an unpacked extension. After changes, rebuild, reload the extension and refresh the video tab. Stop a previously packaged Studio before replacing its EXE. The development EXE and packaged EXE use different data directories by default.

## How it works

| Source | Responsibility |
| --- | --- |
| `src/gui.rs`, `src/tray.rs` | Studio UI, window recovery and host lifecycle |
| `src/net.rs`, `src/party.rs`, `src/party/` | Device approval, room clock, presence, playback and moderation |
| `src/storage.rs`, `src/schema.sql` | SQLite, migration, retention and backup |
| `src/sync.rs`, `secure/` | Rust timing and transport compiled to WebAssembly by `scripts/wasm.js` |
| `extension/worker.js`, `shared/` | Host connection, messages, canonical episode links and route choice |
| `extension/adapters.ts`, `extension/controller.ts` | Player detection, playback events and local timing corrections |
| `extension/public/manifest.json` | Exact optional host permissions. No default site access. |

A guest submits a one-use invitation, then Studio asks the host to approve that browser. The room leader sends a media identifier and playback changes. The host distributes timestamped state. Each extension estimates the host clock, measures its local player and applies corrections. A room can pause while an ad plays or a player buffers. For local files the browser compares the file size and a partial digest with the selected local copy. The Windows host has no video delivery endpoint.

## Verification

```powershell
cargo fmt --check
$env:CHROME_PATH = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
node tests/permissions.js dist
npm.cmd run test:browser
$env:REELROOM_TEST_DELAY = '75'
$env:REELROOM_TEST_INTERNET = '1'
npm.cmd run test:browser
npm.cmd run test:live-checker
```

Run after packaging. Use a fresh shell afterwards to clear test flags. The permission check uses the actual manifest. The browser suite uses temporary profiles, fake cameras, local fixtures and a test-only copy with fixture sites preapproved. The delay adds 75 ms each way. The internet simulation routes test hostnames to a local TLS bridge. It never enables a public tunnel. Set `TF_WINDOW=1` to test the separate window variant. `python tests/tray.py` requires a Windows desktop and tests an isolated copy of Studio with a loopback host.

Live Check is a separate developer tool with its own broader test-only manifest. Its synthetic preflight uses temporary profiles. The checker is excluded from the release ZIPs. Use the [two-home checklist](../Twinframe-0.7.md#verification-in-two-homes) for real service tests. Never include account details, guest links or live codes in public logs or issues.

## Release process

1. Update the Studio version in `Cargo.toml` and regenerate the root lockfile. Change the browser manifest version when the extension changes. Their versions can differ.
2. Merge the reviewed commit into **main** and check [Windows CI](https://github.com/New-user0/TwinFrame/actions/workflows/ci.yml). CI runs the tests and builds the five ZIPs on Windows. The **Twinframe-Windows** artifact is retained for 14 days on successful main pushes and manual runs.
3. When authorized to prepare a release, create an annotated tag matching Studio, such as `v0.7.1`. Push only that tag. The [release workflow](https://github.com/New-user0/TwinFrame/blob/main/.github/workflows/release.yml) checks the tag, reruns CI and verifies SHA-256 sums in a separate job. Only the draft job has permission to write releases.
4. Review the draft assets, notes and both version numbers. Test a clean extraction, local playback, remote guest approval and a normal shutdown. Publish the draft manually after approval. No browser store upload or tunnel activation is part of CI.

The release job stages only the five ZIPs and their checksums. Native app data, tunnel clients, build directories and developer profiles must stay out of release assets. Local packaging also records the loose executable hash for the host's own verification.

## Reporting an issue

Include both app versions, browser version, the service, local or remote mode, and steps to reproduce. Share only redacted diagnostics. For a sensitive report use GitHub private vulnerability reporting if available. Avoid posting personal information, links with codes, pairing keys or databases.
