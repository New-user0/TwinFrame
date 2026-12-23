# Your first watch party

[Overview](../README.md) · [Hosting](#host) · [Joining](#guest) · [Troubleshooting](#troubleshooting) · [Privacy](#security-and-shutdown)

One person hosts. Everyone watches through their own browser. Try a YouTube video first so you can check both players without signing into a subscription service.

## Get the files

Look under **Assets** in [GitHub Releases](https://github.com/New-user0/TwinFrame/releases). The automatic **Source code** downloads require a build. If a release is unavailable, sign into GitHub, open [Windows CI](https://github.com/New-user0/TwinFrame/actions/workflows/ci.yml), choose a successful **main** push and download **Twinframe-Windows** under **Artifacts**. Extract that outer ZIP first. You can also [build locally](development.md).

| Person | File to extract | What to open |
| --- | --- | --- |
| Host on Windows x64 | `Twinframe-Host.zip` | `Twinframe.exe` and the included `Extension` folder |
| Guest using Edge or Chrome | `Twinframe-Extension.zip` | The extracted folder containing `manifest.json` |

Choose a permanent writable folder. Keep the extension files in place while installed. The desktop executable is unsigned. Only run a build you trust. To check a download, compare this PowerShell output with its entry in `SHA256SUMS.txt`.

```powershell
Get-FileHash -Algorithm SHA256 .\Twinframe-Host.zip
```

## Install the browser extension

1. In desktop Edge open `edge://extensions`. In Chrome open `chrome://extensions`.
2. Turn on **Developer mode** and choose **Load unpacked**.
3. Select the folder that directly contains `manifest.json`. The host selects **Extension** next to the EXE. A guest selects the extracted guest folder.
4. Pin Twinframe to the toolbar. Leave **Allow access to file URLs** off. The **Local** player has its own file picker.

The browser package is unpacked and updates manually. For Firefox, Safari or browsers without side panels see the [browser matrix](../Twinframe-0.7.md#choosing-a-browser-package).

## Host

![Studio before a room starts](studio.png)

### 1. Choose the connection

| Where are the viewers? | Studio → Connection | What the host needs |
| --- | --- | --- |
| Testing on one PC | **This PC only** | No tunnel. Try two separate browser profiles with a local file. |
| Same trusted home network | The PC's LAN address | A reachable private address. Keep internet access off. |
| Different networks | **This PC only** | One supported tunnel helper on the host. Guests use only the extension. |

For remote guests choose one route. Both are optional third-party services and expose the guest endpoint to the internet. Do not forward the Studio port on your router.

- **Tailscale** — Install [Tailscale for Windows](https://tailscale.com/download/windows), sign in and connect on the host. Review the [Funnel requirements](https://tailscale.com/kb/1223/funnel) and approve the setup link from Studio if requested.
- **Cloudflare** — Obtain the Windows x64 binary from [Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/). Put it next to Studio as `cloudflared.exe`. A Quick Tunnel uses a temporary address. See [Quick Tunnel limitations](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/).
- **Auto** — Requires both helpers to compare routes. Choose one provider if you only have one installed.

**Check helper compatibility first.** Studio accepts specific executable hashes. A different installed version can prevent hosting across networks. See [Security and shutdown](#security-and-shutdown) for the accepted hashes. Keep the checks enabled.

### 2. Pair your own browser

1. Click **Start host**. For remote guests choose your route, click **Enable internet guests** and wait for an HTTPS guest address.
2. Select **Copy private code**. Enter your name and the code in your own extension and select **Connect to Twinframe**.
3. Open **Security** in Studio. Verify the eight characters shown in your browser match the **Host access** request. Approve that request only.

### 3. Invite your friend

1. Sign into the video service and open an episode. Open Twinframe. Choose the exact hostname on the first visit and allow that site when prompted.
2. Choose **Start party & copy invite**. In a saved room choose **Sync this tab** and **Invite**. For multiple guests use **People → Invite a group**.
3. Send one guest invitation privately per person. For remote guests it must start with HTTPS. Each link lasts five minutes and works once. Never send the private pairing code, a device link or the host data folder.
4. Compare each guest's eight characters over a separate trusted channel. Verify the guest name and role in **Security** before approving within two minutes. Keep Studio open.

## Guest

<p align="center"><img src="join.png" width="300" alt="Enter a display name and paste a guest invitation"> &nbsp; <img src="room.png" width="300" alt="The room shows the current title, drift, chat and participants"></p>

1. [Install the extension](#install-the-browser-extension) and sign into the same video service. No Windows host or tunnel client is required on your device.
2. Paste the entire link into Twinframe, enter a display name and select **Join watch party**. Reading the landing page alone does not join a room.
3. Read the verification characters to the host and wait for approval.
4. Check the title and hostname. Select **Open episode** and approve access to that site. Alternatively open the same episode manually and select **Sync this tab**.
5. Check **People**. When both players are ready, the leader clicks play in the room. If autoplay is blocked, press play once on that device.

For local movies both of you choose **Local → Open videos** and select matching copies. The leader can reorder episodes and choose **Start series**. The host does not deliver video files.

## Finish or reopen Studio

Click **Tray** to hide Studio. To restore it, click the Twinframe icon near the Windows clock, check the hidden icons under **^**, or launch the same **Twinframe.exe** again. Right-click the icon and choose **Stop host and internet access** to keep Studio open, or **Quit Twinframe** to shut down and exit. These actions preserve paired devices. The separate **Stop all** emergency action also forgets devices.

Use **Stop internet access** after watching with remote guests. Use **Stop host** to close the room listener.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No panel | Pin the extension, refresh the video page and open Twinframe again. For browsers without side panels use the Chromium window build. |
| Friend cannot connect | Check that Studio is open and internet guests are enabled. Generate a new invitation after changing routes. Check **Security** for an expired request or locked room. |
| Unrecognized tunnel helper | Check its SHA-256 against the supported values below. Use a compatible reviewed build or choose the other supported route. |
| Wrong episode or ad hold | Wait for ads to finish. Check season, episode and running time on both devices. Open the same cut and select **Resync**. |
| Netflix interruption | Close duplicate watch tabs, reload one episode and verify normal playback first. Use a different device for the guest. |
| Video works but calls do not | Calls require a direct WebRTC connection. Some networks prevent that even when playback works. |
| A local file will not play | Check browser codec support and confirm that both viewers selected identical copies. |

## Site permissions

No websites are granted at installation. The extension requests individual HTTPS hosts for YouTube, Netflix, Hotstar, JioHotstar, Prime Video and SonyLIV, including selected Amazon video hosts. The source list is in [the manifest](https://github.com/New-user0/TwinFrame/blob/main/extension/public/manifest.json). The release has no wildcard host, file URL, activeTab, tabs or webNavigation permission. Room invitations and the host connection are independent of video site permissions.

Edge and Chrome grant permission for a whole hostname. On an approved hostname, Twinframe limits the player to recognized video pages in the chosen top-level tab. Switching away from a supported page disconnects the tab. **Settings → Approved video sites → Remove** withdraws a grant. **Clear video site access** removes all site grants. Use the dedicated Prime Video site if you prefer to keep shopping domains separate.

Generic HTML5 requires an explicitly reviewed HTTPS hostname in the extension manifest before building. There are no arbitrary HTML5 domains in the distributed version. In a custom build, each added site still requires browser approval. An ordinary room participant cannot add sites for another browser.

## Security and shutdown

Keep **This PC only** selected even for friends in another home. The public tunnel forwards to a separate loopback listener for guest status, join instructions and the room connection. Keep port 4288 private. Enable internet access only while watching. Never send the host pairing code or an additional-device link to a friend.

- **Security** lists requests, unused invitations, sessions, trusted and blocked devices and recent local activity. Compare the code before approving each new browser. Requests expire after two minutes or when their single-use code expires, whichever comes first. Denial or cancellation invalidates the pending code. A trusted device can reconnect for up to 30 days. A session ends after eight hours at the latest.
- **Remove** or **Sign out** disconnects a device and withdraws trust. **Block** also refuses that browser key until unblocked. This identifies a browser profile. Someone with a different profile needs another valid invite and approval. **Sign out everywhere** removes all trust and unused codes. A disconnected browser cannot notify the host of a local sign-out, so remove that device in Security as well.
- **Stop internet access** disconnects remote guests. The default timeout closes guest access after ten minutes without a connected internet guest. Set it to 1–120 minutes in Security. **Stop all** is the emergency control. It stops Twinframe’s tunnel helpers and listeners, clears all codes and trusted devices, and disconnects everyone. A normal host shutdown preserves paired devices. Neither option removes Tailscale account settings or independently managed tunnels.
- Each extension pairs to the host key carried in the invitation. Rust [Snow](https://docs.rs/snow/) uses Noise IK with X25519, ChaChaPoly and BLAKE2s for the browser-to-host connection. Pairing, chat, playback state and call setup travel inside it. Tunnel operators can observe addresses, timing and traffic volume. The host PC processes room contents and stores history. A compromised host or browser cannot be protected by transport encryption.
- Windows DPAPI protects the host identity in `data/host.dpapi` under the current user account. Each browser wraps a separate device key for that host using Web Crypto and IndexedDB. Keep the Windows account and browser profile private. Chat bodies in SQLite use Windows DPAPI. Browser message caches use a local, non-exportable Web Crypto key. Room membership, viewing history and timestamps are readable locally. Treat the profile, older files and all backups as private. The activity log retains the latest 300 events, with up to 40 shown, and excludes message text, invite codes and IP addresses.
- The optional audio/video call needs an explicit join and uses direct WebRTC. Peers may learn network addresses. Mute, turn off the camera or leave from the call window.
- Studio 0.7.1 checks the SHA-256 of each tunnel helper before launching it. This build accepts Tailscale CLI `fc78417d49bd955197727e1fc9c39ec314982f6320849511d377e3fe8f3cc6ce` and cloudflared Windows x64 2026.12.2 `6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264`. Updated helpers require a reviewed hash in `src/guard.rs` and a new build. Keep helpers updated and use a compatible Twinframe build. The packages exclude the helpers and your personal data.

## Choosing a route

**Tailscale** is the default. It uses your existing Funnel address. **Cloudflare** uses a [Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) for this session. Place the official Windows x64 helper named `cloudflared.exe` next to Twinframe.exe or in its standard installation folder. The helper is optional and distributed separately from the ZIPs. Quick Tunnels have temporary hostnames and no uptime guarantee. Cloudflare terminates the outer HTTPS connection. The browser also encrypts the room channel to the host PC. When the hostname changes, use a new invite. If your guest was paired to the old address they can sign out on the invitation screen and join again. Pairing again replaces that browser’s existing registration on this host.

**Auto** starts both on the host and lists each active hostname. A new guest measures both from their own browser before pairing. Each route gets a warm-up request and three timed HTTPS status requests. The lowest median round trip plus jitter wins. The check excludes unavailable routes and mismatched sessions. It sends no guest code. If only one helper starts, invitations use that route. Live sessions stay on their chosen route to avoid interrupting playback. **Settings** shows the joining scores for a comparison. For a new comparison use a fresh invitation on an unpaired browser. Voice and camera still require a direct WebRTC route.

## Reading the live indicators

- **Ping** measures the actual WebSocket round trip every 2.5 seconds. **Jitter** is the mean absolute change between adjacent readings over the latest 12 samples. A connection is **Good** up to 90 ms ping and 20 ms jitter, **Fair** up to 230 ms and 60 ms respectively, otherwise **Weak**. These are Twinframe display thresholds. Measuring means there are too few recent samples.
- **Drift** compares a video sample with the synchronized room position at that instant. Positive means ahead, negative means behind. The sidebar labels less than 50 ms as in sync. **People** and **Studio** show each viewer. Missing, buffering or stale readings do not count as zero. Network quality is independent of the player offset.

## Connection and timing

- **Tailscale** starts a temporary [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) on HTTPS port 8443. This third-party relay makes the guest endpoint publicly reachable and the machine hostname may appear in public DNS and certificate logs. The host may need to approve changes to the Tailscale network policy and HTTPS certificates. Use a trusted host and keep codes private. The guest route accepts secure WebSockets, a minimal status check and static join instructions. It excludes private pairing, host accounts and file downloads. Chat history remains in local SQLite. Each person plays their own stream or matching local file.
- **Stop internet access** closes the guest listener and disconnects internet guests. Unused internet codes expire immediately. Paired guests can return when you re-enable access. Remove people from a room to end their membership. Stopping the listener does not undo Tailscale policy or certificate settings. No router port forwarding is needed. Keep the private HTTP listener on TCP 4288 off the public internet.
- **Check connection** in the guest extension tests the public endpoint without consuming the invitation. Allow a few minutes for first-time DNS and certificate setup. Check that Tailscale is connected on the host and port 8443 is free in Tailscale. **Check listener** and **Copy local status** in the desktop window refer only to the private address. Both apps display round-trip time to the host, which measures network delay separately from video drift.
- Room events are sent immediately with a one-second state refresh. Rust WebAssembly samples the host clock and estimates playback time on each device. The room play button schedules a common start. Releases from group buffering also schedule a common start. Independent media controls can still start immediately. On matching local files and approved generic HTML5, guests can use small temporary rate changes before resorting to a seek. Netflix uses its on-screen controls and has limited seek precision. Match the speed on Netflix manually.
- Voice and camera use WebRTC. Calls require a direct media route between participants, which can require additional private network access even if playback and chat work. No external STUN or TURN provider is configured. Camera resolution and bitrate are limited to reduce competition with playback.
- On a connection loss the extension retries and rejoins the saved room. After the last viewer leaves, the room reopens paused. If the host address changes, sign out and pair again. Use a private device link from an existing session to keep a guest identity on another device.

## Storage and optional media

Settings are in `data/reelroom.json` and SQLite lives in `data/watchparty.db` next to the executable. **Storage** can back up or restore the database. Stop hosting to restore. Restore reinstates room memberships and clears all device registrations. Keep backups private. The previous version's SQLite schema is supported. For an upgrade, stop the previous host and back up its data folder before installing. Keep the original data folder alongside the new executable or restore a snapshot. Reload the extension and refresh any active player tabs.

The host serves chat history while online. Cached messages stay available in the browser profile after disconnection. Removing someone from a room cannot erase their previous copies.

For local playback both viewers choose **Local → Open videos** and pick the same files, up to 100 at once. For multiple episodes the leader can reorder the list using the arrows before selecting **Start series**. Matching episodes advance together. Use the same cut and encoding. The extension matches files by size and a hash of the first and last 64 KiB. The room receives this identifier, playback information and a generic episode number. A matching identifier can reveal that two viewers selected the same file. Names, paths, subtitles and file contents stay on the selecting device. Choose SRT or VTT subtitles up to 2 MiB after opening a video. **Clear files** releases the selected files. Closing the local player or leaving its room also ends that selection.

The Rust host has no video folder scanner or media-serving route. A browser cannot fetch another participant's video through Twinframe.

Chrome codec support varies. To preconvert a file, install a current FFmpeg build and set `ffmpeg` to its executable path or have it on PATH. Run `.\Twinframe.exe convert "input.mkv" "output.mp4"`. This is an optional offline conversion. The Windows distribution does not bundle FFmpeg.

## Upgrading

Back up the existing data folder with Studio stopped before upgrading. On first start, the Windows account running Studio protects existing message bodies with Windows DPAPI. Keep that Windows account and its recovery credentials. The previous app cannot read converted chat. Close the previous host and use the updated **Twinframe.exe** beside your existing data folder. The portable folder is still named `Reelroom` to preserve the original database location. The app ignores older video folder settings. Upgrading does not erase your messages, history or backups. Older history or cached data can still include titles that were shared before the upgrade.

For versions older than 0.7, both people must update the extension. On `edge://extensions` or `chrome://extensions`, reload the updated unpacked folder and check that version **0.7.0** appears. If using a separate copy, extract the new ZIP into a clean folder and load that folder. Disable or remove obsolete copies and Live Check. Refresh video tabs. You can keep your regular browser profile. Leave file URL access disabled. Pair again if prompted.

Studio 0.7.1 works with the 0.7.0 browser build. If a future release changes both, close Studio, save the data folder, replace the application files and reload the extension on every device.
