<img src="assets/icon.svg" width="64" height="64" alt="">

# Shyrly

Share files between the computers on your local network. Drop files on a device, the other side accepts, done. Phones join through their browser. No account and no server.

## Use

Open Shyrly on two or more computers on the same network. They find each other.

For a phone, choose **Connect phone** and scan the code with its camera. A page opens in the browser, and the phone is in the sidebar while that page is open. It stays connected until you disconnect it in Settings. There are three ways to connect:

| | Encrypted | Needs |
| --- | --- | --- |
| **Wi-Fi** | No | Nothing |
| **Encrypted Wi-Fi** | Yes | Installing a certificate on the phone, once |
| **Tailscale** | Yes | The Tailscale app on the phone. Also works away from home |

To make sure a computer is the one you think it is, open it and choose **Verify**. Both screens show a six-digit code. If they match, confirm on both. Shyrly then marks it as verified, and warns you when another device sends files under the same name.

- Drop files or folders onto a device in the sidebar to send them right away.
- Drop them anywhere else, paste them, or use **Add files** and **Add folder** to collect them first, then press **Send**. With **All devices** open they go to everyone online.
- Received files land in `Downloads/Shyrly`. Nothing is ever overwritten.

Windows Firewall often blocks Shyrly without asking. The app then shows a notice with an **Allow** button, which adds a rule for the local network only. The ports are TCP 53531 (computers), TCP 53532 and 53533 (phones) and UDP 53530 (discovery). If a computer still does not show up, use **+** to add it by IP address.

## Develop

```sh
npm install
npm run dev
npm test
npm run typecheck
npm run dist   # installer for the current system, in dist/
```

To run a second copy on the same computer, start it with its own data folder: set `SHYRLY_DATA_DIR` to any empty directory.

## How it works

| Path | Role |
| --- | --- |
| `src/core` | Discovery, connections and transfers. Plain Node, no Electron. |
| `src/main`, `src/preload` | Window, notifications and the bridge to the page. |
| `src/renderer` | React interface. |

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

### Verifying computers

`src/core/verification.ts` derives the code from both certificates and a random number from each side. The computer that starts commits to its number first, so a device in between has one guess in a million.

### Tailscale

Multicast does not cross a tailnet, so every 15 seconds `src/core/tailscale.ts` reads `tailscale status --json` and Shyrly asks the user's own online computers whether they run it. Shared, tagged and other people's devices are left alone, but can be added by address. A device that is reachable both ways is reached through the local network. The search can be turned off in Settings.
