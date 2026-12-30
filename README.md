# <picture><source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg"><img src="assets/logo.svg" height="56" alt="Shyrly"></picture>

Share files between the computers and phones on your local network or tailnet, from any device to any other. Drop files on a device, the other side accepts, done. Phones join through their browser. No account and no server.

**[Download for Windows](https://salahovich.github.io/shyrly/)**

## Use

Open Shyrly on two or more computers on the same network. They find each other.

For a phone, choose **Connect phone** and scan the code with its camera. A page opens in the browser, and the phone is in the sidebar while that page is open. It stays connected until you disconnect it in Settings.

The page lists every device that is online: your computers, and the phones connected to any of them. Choose one, add files and press **Send**. A phone reaches the other devices through the computer whose code it scanned, so that computer has to be on. While a phone is sending, its page has to stay open.

There are three ways to connect:

| | Encrypted | Needs |
| --- | --- | --- |
| **Wi-Fi** | No | Nothing |
| **Encrypted Wi-Fi** | Yes | Installing a certificate on the phone, once |
| **Tailscale** | Yes | The Tailscale app on the phone. Also works away from home |

To make sure a computer is the one you think it is, open it and choose **Verify**. Both screens show a six-digit code. If they match, confirm on both. Shyrly then marks it as verified, and warns you when another device sends files under the same name.

- Drop files or folders onto a device in the sidebar to send them right away.
- Drop them anywhere else, paste them, or use **Add files** and **Add folder** to collect them first, then press **Send**. With **All devices** open they go to everyone online.
- Received files land in `Downloads/Shyrly`. Nothing is ever overwritten.

Closing the window leaves Shyrly running beside the clock, so files keep arriving. The icon gets a pink dot when something waits for your answer. Right-click it to quit. In Settings you can turn this off, or have Shyrly start with Windows.

Windows Firewall often blocks Shyrly without asking. The app then shows a notice with a **Fix firewall** button, which adds a rule for the local network only. The ports are TCP 53531 (computers), TCP 53532 and 53533 (phones) and UDP 53530 (discovery). If a computer still does not show up, use **+** to add it by IP address.

### Agents

Agents such as Claude Code and Codex can send files for you: "send the report to my phone". Turn it on under **Settings, Agent access**, and copy the setup for your agent. Shyrly has to be running, but its window can be closed.

Shyrly asks you before anything leaves, and lists the real path of every file. For verified computers and encrypted phones you can choose to always allow it. Files that look like passwords or keys are asked about every time.

## Develop

```sh
npm install
npm run dev
npm test
npm run typecheck
npm run icons  # PNG icons from the SVG files in assets/
npm run dist   # installer for the current system, in dist/
```

To run a second copy on the same computer, start it with its own data folder: set `SHYRLY_DATA_DIR` to any empty directory.

### Release

1. Raise the version in `package.json`, and commit.
2. Tag it with the release notes as the message: `git tag -a v0.6.0`, then `git push origin v0.6.0`.

GitHub then builds the installer and publishes it. The button on the download page always points to the latest release.

The page itself is in `docs`. GitHub Pages publishes every change to it on `master`.

## How it works

| Path | Role |
| --- | --- |
| `src/core` | Discovery, connections and transfers. Plain Node, no Electron. |
| `src/main`, `src/preload` | Window, tray, notifications and the bridge to the page. |
| `src/renderer` | React interface. |
| `assets` | Logo and icons, see [BRAND.md](assets/BRAND.md). |

- **Discovery:** each device announces itself every three seconds over UDP multicast and broadcast.
- **Identity:** each device has its own certificate, and its fingerprint is the device id. Transfers use mutual TLS 1.3, and the sender checks the fingerprint before sending anything.
- **Transfers:** the sender posts an offer and waits. After the receiver accepts, files are streamed one by one into `.part` files that are renamed when complete.

### Phones

`src/core/phones.ts` serves the page in `src/phone`. It only runs while the Connect phone window is open or a phone is paired.

- The scanned code works until that window closes. The phone trades it for its own key, and only a hash of the key is stored.
- Offers, accepting and saving work as they do between computers. Folders are sent to phones as zip files.
- Port 53532 is plain HTTP. Without Tailscale, someone who can listen in on the network can read these transfers and the phone's key.
- Port 53533 is HTTPS. It has its own pairing code, which is refused on an unencrypted connection. A phone that moves from HTTP to HTTPS gets a new key.

**Certificates** (`src/core/certificates.ts`): phones only accept a certificate authority, and an authority could vouch for any website. So Shyrly makes one per home network, signs a single certificate for that network's 254 addresses, and never stores the authority's key. The certificate lasts 800 days. The phone downloads the authority over plain HTTP, so its fingerprint has to be compared with the one on the computer.

### From any device to any other

A browser page cannot listen for connections, so the computer a phone is connected to (its hub) passes files on. `src/core/relay.ts` and `src/core/node.ts` do this without storing anything: bytes go from one connection straight into the next.

- **Listing:** computers tell each other which phones are connected to them, over mutual TLS, when that changes and every 15 seconds. Hidden computers do not. A phone of another computer has that computer's fingerprint in its id, so no other computer can speak for it.
- **From a phone:** the page is told which part of which file is wanted, and uploads just that. The hub passes it to the other computer or phone.
- **To a phone of another computer:** the offer stays open while the phone's owner decides, and carries the progress back. Tapping Save makes the hub fetch the file from its sender.
- **Trust:** the receiver always decides. "Always accept" for a computer does not cover the phones connected to it.
- **Privacy:** the hub's owner sees the names of files that pass through, and could read them. A phone on plain Wi-Fi is not encrypted up to its hub, whoever it sends to.

### Verifying computers

`src/core/verification.ts` derives the code from both certificates and a random number from each side. The computer that starts commits to its number first, so a device in between has one guess in a million.

### Tailscale

Multicast does not cross a tailnet, so every 15 seconds `src/core/tailscale.ts` reads `tailscale status --json` and Shyrly asks the user's own online computers whether they run it. Shared, tagged and other people's devices are left alone, but can be added by address. A device that is reachable both ways is reached through the local network. The search can be turned off in Settings.

### Agents

`src/core/agents.ts` is an MCP server on `127.0.0.1:53534`. It only runs while agent access is on.

- **Tools:** `list_devices`, `send_files`, `get_transfer` and `cancel_transfer`. Agents cannot accept files, connect devices, change settings or see transfers that no agent started.
- **Access:** every request needs the key. Requests from websites are refused by their `Origin` and `Host` headers.
- **Approval:** the list of files is fixed before the user is asked, and exactly that list is sent. Network paths are refused before they are opened, because opening one gives the user's Windows login to that server.
- **Limits:** this protects against an agent that was tricked into using these tools. It cannot stop a program that already runs with the user's rights, which could read the key or send files by itself. The check for secrets goes by file name, so a renamed file gets past it.

## Code signing policy

Releases are not signed yet. The [code signing policy](https://salahovich.github.io/shyrly/code-signing.html) says who builds and approves them, what Shyrly sends over your network, and how to uninstall it. How signing gets turned on is in [.signpath](.signpath/README.md).

## License

[MIT](LICENSE)
