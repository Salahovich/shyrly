<img src="assets/icon.svg" width="64" height="64" alt="">

# Shyrly

Share files between the computers on your local network. Drop files on a device, the other side accepts, done. Phones join through their browser. No account and no server.

## Use

Open Shyrly on two or more computers on the same network. They find each other.

For a phone, choose **Connect phone** and scan the code with its camera. A page opens in the browser, and the phone is in the sidebar while that page is open. It stays connected until you disconnect it in Settings.

- Drop files or folders onto a device in the sidebar to send them right away.
- Drop them anywhere else, paste them, or use **Add files** and **Add folder** to collect them first, then press **Send**. With **All devices** open they go to everyone online.
- Received files land in `Downloads/Shyrly`. Nothing is ever overwritten.

Windows Firewall often blocks Shyrly without asking. The app then shows a notice with an **Allow** button, which adds a rule for the local network only. The ports are TCP 53531 (computers), TCP 53532 (phones) and UDP 53530 (discovery). If a computer still does not show up, use **+** to add it by IP address.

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
- **It is plain HTTP.** Browsers do not accept self-signed certificates, so someone who can listen in on the network can read these transfers and the phone's key.

### Tailscale

Multicast does not cross a tailnet, so devices there are not found automatically yet. Adding a device by its Tailscale IP or MagicDNS name uses the same path. The planned step is to read peers from `tailscale status --json` and pass them to `probe()` in `src/core/node.ts`.
