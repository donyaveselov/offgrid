# Offgrid

A private AI chat for macOS and Windows. Models run on your own computer through the [QVAC SDK](https://docs.qvac.tether.io/). There is no server and no account, and it works offline once a model is downloaded.

![Offgrid on a Mac: downloading a model with pause and resume, streaming an answer, reading a file, dark theme and diagnostics](docs/demo.gif)

*Recorded from the real app with Qwen3 0.6B on an M3 Pro. The download and the diagnostics are sped up, as captioned.*

## What it does

- **Streams answers** with Markdown, highlighted code, separate thinking, stop and try again. Each answer shows its speed and whether it ran on the GPU.
- **Manages models.** Download, pause and resume, also after a restart. Before you download, it estimates whether a model fits in memory.
- **Keeps chats local.** Search inside messages, rename, export to Markdown. Deleting a chat also deletes the model's prompt cache for it, and the caches together stay around 4 GB.
- **Tests itself.** In dev mode the Diagnostics page checks storage, the engine, downloads and answers on your computer, and writes a report you can share.
- **Reads text files** you attach, drop or paste.

![The model list](docs/models.png)

## Requirements

| | macOS | Windows |
| --- | --- | --- |
| System | 14 or later | 10 or later, x64 |
| Graphics | Metal on Apple silicon; CPU only on Intel | Vulkan 1.4 driver |
| Memory | 4 GB, 16 GB for the larger models | same |

Tested on:

- **macOS, Apple silicon (M3 Pro).** The full end-to-end test passes.
- **Windows 10 Pro x64 (Core i7-12700F, RTX 3080).** All 18 built-in diagnostics and the 8 manual checks pass on 0.2.0, with Qwen3 0.6B running on the GPU.
- **macOS, Intel.** Only run under Rosetta, where the interface stutters while answers stream. Not tested on Intel hardware.

The builds are not signed with a developer certificate. macOS asks you to allow the app in System Settings, Privacy & Security. Windows SmartScreen shows a warning.

## Develop

Needs Node 24.9 or later.

```sh
npm install
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests |
| `npm run test:e2e` | Drives the real app with a real model (downloads 382 MB) |
| `npm run build:demo` | Web preview in `dist/demo`: the real interface with sample data, no engine. Any folder or sub-path serves it |
| `node scripts/demo.mjs <executable>` | Records `docs/demo.gif` again (needs ffmpeg) |
| `npm run package` | App for this machine, in `out/` |
| `npm run dist:mac` | DMG installers for Apple silicon and Intel, in `release/` |
| `npm run dist:win` | Windows installer, in `release/`. Also works from a Mac |

### Dev mode

Adds the Diagnostics page, Reload and Developer Tools. On by default when running from source, off in builds. Turn it on with a variable or a flag:

```sh
# macOS
OFFGRID_DEV_MODE=1 /Applications/Offgrid.app/Contents/MacOS/Offgrid
```
```powershell
# Windows PowerShell
$env:OFFGRID_DEV_MODE = "1"; .\Offgrid.exe
# or
.\Offgrid.exe --dev-mode
```

Quit a running Offgrid first. `OFFGRID_DEV_MODE=0` turns it off, also when running from source.

## How it is built

```
renderer (React, Zustand)       no Node access, sandboxed, strict CSP
   │  typed IPC                 src/shared/ipc.ts
main (Electron)                 Engine: models, chat   Store: chats, settings
   │  @qvac/sdk
Bare worker process             llama.cpp on Metal, Vulkan, CUDA or CPU
```

Decisions worth knowing:

- **Streaming stays cheap.** Main joins tokens into one message per frame. The running answer lives apart from the chat, so a token re-renders one message. Markdown is split into blocks, so only the last block is parsed again. Off-screen messages skip layout and paint.
- **Only the newest load wins.** Clicking through models cancels earlier loads instead of queueing them.
- **The renderer is not trusted.** It sees a fixed list of calls. Model output cannot run HTML, load remote images or navigate the window.
- **Writes are atomic and ordered.** A crash mid-answer keeps what was written. An unreadable chat is set aside, not overwritten.
- **Data stays in one folder**, including the SDK's caches.

## Not there yet

Voice, document search, device-to-device sync, and code signing.

Offgrid is an independent project and is not affiliated with Tether.
