# Native Shell pilot, first pass (2026-12-15)

App: `~/Code/operad-nsh-pilot` (nsh 0.9.0, TSX, about 180 lines). Stand-in server: `~/Code/operad-nsh-pilot-server/fake.ts` (Bun; chats, a streamed reply, a terminal page on a real pseudo terminal). The server has no token and offers a shell on 127.0.0.1:4777: run it only while testing.

Run: `bun ~/Code/operad-nsh-pilot-server/fake.ts`, then in the app folder `nsh run` (macOS window) or `nsh run --target ios`. Tests: `nsh test --target macos`, `nsh test --target ios --device "iPhone 18 Pro"`.

## Checked by tests in a real macOS window and in the iPhone simulator

| Item | macOS | iPhone simulator |
|---|---|---|
| Reply streamed over server-sent events into `TextView` (Chinese, list, link, highlighted code, table) | pass | pass (first run after the simulator booted timed out once, then passed) |
| Chinese composed by an input method into the message box, sent | pass (simulated composition) | pass (simulated) |
| Terminal: xterm.js in a `WebView` on a real shell | renders the prompt | page loads; not looked at closely |
| App starts the server when none answers, server outlives the app | pass, but only through a double-fork launcher: a plain `spawn` child ends with the app | not applicable |

## Not checked

- A person typing with the real input method; keys into the terminal web view (Esc, Ctrl+C, Shift+Tab); copy and paste.
- The menu bar item: `Tray.set` is called without error, nobody looked at the menu bar.
- A real iPhone.
- mermaid: `TextView` shows the block as code. It needs a web view or a render function of our own.

## Gaps found

- Pairing by QR code: `nsh-extra` has `camera` (takes a photo), no live scanner. Decoding needs a module of our own.
- Keeping the token in the keychain: no module; needs a Rust module of our own.
- The tailnet node on iOS (libtailscale): needs a Rust module of our own; not tried.
- Push: `nsh-extra` has `push`; not tried.
- Once `capabilities` is in `nsh.json`, every host, web view host, command and the tray must be listed.
- The phone layout is the desktop's two columns; a phone needs its own layout (expected, not a framework gap).
