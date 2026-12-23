# Twinframe

[![Windows CI](https://github.com/New-user0/TwinFrame/actions/workflows/ci.yml/badge.svg)](https://github.com/New-user0/TwinFrame/actions/workflows/ci.yml) [Releases](https://github.com/New-user0/TwinFrame/releases) · [Setup](docs/setup.md) · [Playback controls](Twinframe-0.7.md) · [Build from source](docs/development.md)

**Watch together from separate devices.** Start a room on a Windows PC, send a private invitation and press play. Your friend only installs the browser extension. Each viewer plays their own stream or local copy, so the host never has to upload the movie.

![Two browsers play the same scene. The host invites a guest, approves the guest's browser and keeps both players in sync.](docs/how-it-works.svg)

## Get started

Download the ZIPs from [Releases](https://github.com/New-user0/TwinFrame/releases). If there is no published release yet, sign in to GitHub, open a successful [Windows CI run on main](https://github.com/New-user0/TwinFrame/actions/workflows/ci.yml?query=branch%3Amain) and extract **Artifacts → Twinframe-Windows**. Or [build locally](docs/development.md).

| | Host | Guest |
| --- | --- | --- |
| Download | `Twinframe-Host.zip` for Windows x64 | `Twinframe-Extension.zip` for desktop Edge or Chrome |
| Install | Extract the ZIP and open **Twinframe.exe**. Load the included **Extension** folder. | Extract the ZIP. In `edge://extensions` or `chrome://extensions` enable **Developer mode** and choose **Load unpacked**. |
| Connect | Start Studio, pair your browser with the private code and open an episode. Click **Start party & copy invite**. | Paste the guest invitation into Twinframe. Read the verification characters back to the host. |
| Watch | Approve the matching guest in **Security**. Wait for both players to be ready and press play. | Choose **Open episode** and approve the exact site, or select your own copy in **Local**. |

**Watching from different homes?** Before creating the invitation, the host enables internet guests through a compatible Tailscale Funnel or Cloudflare Quick Tunnel helper. Only the host needs the helper. On a trusted LAN, use the host's private address. [Choose a connection and check helper versions](docs/setup.md#1-choose-the-connection).

> [!IMPORTANT]
> Send a **guest invitation** to each friend. Keep the Studio pairing code, device links and data folder private. Never forward port 4288 on your router. Turn off internet access when the party ends.

## Inside a watch party

<table>
<tr><td width="72%" valign="top"><img src="docs/studio.png" alt="Studio on Windows showing browser pairing, guest routing and connected viewers"></td><td width="28%" valign="top"><img src="docs/room.png" alt="Twinframe chat, synchronized position and room controls in the sidebar"></td></tr>
</table>

- **Playback** · Play, pause and seek together. Follow supported episode changes, wait for buffering and see who needs to reconnect.
- **Conversation** · Pop out chat, reply, hide spoilers, send offline GIFs or react without leaving a permanent message. Optional voice and camera calls require a direct WebRTC route.
- **Movie night** · Vote on a shared watchlist, resume from saved progress and arrange a local series. Select files individually. Names and content stay on the device.
- **Privacy** · Approve new devices, lock a room, mute guests or choose a private session. Normal history lives in SQLite on the host. [Storage, encryption and recovery limits](Twinframe-0.7.md#privacy-and-recovery).

## Compatibility

| Component | Status |
| --- | --- |
| Studio | Windows x64 · Rust, egui and SQLite |
| Desktop Edge | Tested with isolated profiles and synthetic playback |
| Chrome and other Chromium browsers | Side panel and separate window packages. Chromium runtime tested. Individual browser builds still need verification. |
| Firefox | Temporary unsigned test build |
| Safari | Source archive for Mac packaging and signing |
| Video services | YouTube, Netflix, JioHotstar, Prime Video and SonyLIV adapters. Real availability depends on account access, region and provider controls. |
| Local files | Matching user-selected videos and optional subtitles. Codec support varies. |

All Twinframe features are free. Each viewer needs their own permitted access to the title. No hosted database or deployment is required. Generic HTML5 playback requires an explicitly approved hostname in a custom build. Mobile and TV playback are unverified.

## Documentation

- [Host setup, guest setup and troubleshooting](docs/setup.md)
- [Browser packages, controls and two-device test plan](Twinframe-0.7.md)
- [Architecture, local builds, tests and release process](docs/development.md)
- [Security and shutdown](docs/setup.md#security-and-shutdown)

Twinframe is an independent project. It has no affiliation with the streaming services listed here.
