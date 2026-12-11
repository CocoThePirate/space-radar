# Space Radar

**See what's eating your disk, and clean it up without breaking anything.**

Space Radar is a fast, cross-platform (macOS · Windows · Linux) disk space analyzer that runs from your terminal. It scans a folder or drive, sorts everything into **Safe to Clean**, **Review First** and **Keep / Protected**, explains each verdict in plain English, and opens a local dashboard with a radial bar chart and one-click **Move to Trash** buttons.

```bash
npx space-radar --demo     # try it with fake data, nothing on your disk is touched
npx space-radar            # scan your whole drive
```

> 📸 **Screenshot placeholder.** Run `npx space-radar --demo`, capture the dashboard, save it as `docs/screenshot.png`, then replace this note with:
> `![Space Radar dashboard](docs/screenshot.png)`

---

## Features

- **Fast, dependency-light scanner.** Async `fs.promises.readdir` with a concurrency limiter. No native build step, just Node.js 22+.
- **Never crashes on permissions.** `EACCES`/`EPERM` folders (system-protected dirs, other users' files) are skipped and counted, not fatal.
- **Never follows symlinks or junctions**, so nothing is counted twice and scans can't escape into other volumes.
- **Smart diagnosis** with an explanation for every item:
  - 🟢 **Safe to Clean:** rebuildable caches & junk
  - 🟠 **Review First:** big and possibly personal
  - 🔒 **Keep / Protected:** OS, apps, your source code, `.git`
- **Radial bar chart** in pure SVG + vanilla JS (no chart library, no CDN). Bars protrude by size, are stacked by bucket colour, and carry non-overlapping callout labels (`Xcode DerivedData — 18.4 GB`).
- **Drill down** into any folder, hover for full path and diagnosis, filter to **Safe to Clean only**, or switch to an accessible **table view**.
- **Safe cleanup:** items go to the OS Trash / Recycle Bin via [`trash`](https://github.com/sindresorhus/trash), never `rm -rf`. A confirmation bar and a live "freed" counter come with it.
- **Terminal mode** (`--cli`) for a quick summary without a browser.
- **Offline demo** (`--demo`) with a realistic fake drive you can click around and "delete" from.

## Quick start

Requires **Node.js 22 or newer**.

```bash
# Explore with fake data first (macOS / Windows / Linux flavours)
npx space-radar --demo
npx space-radar --demo --platform windows

# Scan your whole drive (C:\ on Windows, / on macOS/Linux) and open the dashboard
npx space-radar

# Scan only your home folder (much faster)
npx space-radar --home

# Scan a specific folder or a whole drive
npx space-radar ~/code
npx space-radar D:\

# Terminal summary only
npx space-radar ~/code --cli
```

The dashboard opens at **http://127.0.0.1:3456** (the next free port is used if 3456 is busy). Press `Ctrl+C` to stop.

### Options

| Option | Description |
| --- | --- |
| `[path]` | Folder or drive to scan (default: the whole drive your home folder is on: `C:\` on Windows, `/` on macOS/Linux) |
| `--home` | Scan only your home folder (much faster than a whole drive) |
| `--demo` | Use a generated virtual drive. Your filesystem is never read or modified |
| `--platform <os>` | Demo only: `mac`, `windows` or `linux` (default: your OS) |
| `--cli` | Print a terminal summary instead of opening the dashboard |
| `--port <n>` | Dashboard port (default `3456`) |
| `--no-open` | Don't open the browser automatically |
| `--concurrency <n>` | Parallel filesystem operations (default `64`) |

### From source

```bash
git clone https://github.com/CocoThePirate/space-radar.git
cd space-radar
npm install
npm run build
node dist/cli.js --demo        # or: npm run demo
npm link && space-radar --demo  # optional: install the command globally
```

## How the diagnosis keeps you safe

Every folder and large file goes through an ordered rule list ([`src/diagnose/rules.ts`](src/diagnose/rules.ts)). The first rule that matches wins, and children inherit their parent's verdict unless a more specific rule applies.

### 🟢 Safe to Clean: caches & junk

Things your tools re-create automatically. Each one comes with the reason it's safe, for example *"Re-downloads automatically next time you run npm install."*

| What | Where (examples) |
| --- | --- |
| `node_modules` in **stale** projects (no source edits in 60+ days) | `~/code/old-app/node_modules` |
| npm / pnpm / Yarn / pip / Cargo / Gradle / Maven / Go / NuGet caches | `~/.npm`, `~/.cache/pip`, `%LOCALAPPDATA%\npm-cache`, `~/.cargo/registry` |
| Rust `target/` and Python virtualenvs in stale projects | `~/code/raytracer/target`, `.venv` |
| Xcode DerivedData, device support files, simulator caches | `~/Library/Developer/Xcode/DerivedData` |
| GPU / Steam shader caches | `steamapps/shadercache`, `NVIDIA/DXCache`, `D3DSCache` |
| Browser caches (Chrome, Edge, Brave, Firefox, Safari) | `.../User Data/Default/Cache`, `~/Library/Caches/Google` |
| Per-app caches & temp files | each folder inside `~/Library/Caches`, `~/.cache`, `%TEMP%` |
| Old installers in Downloads (30+ days) | `.dmg .pkg .exe .msi .iso .AppImage .deb .rpm` |
| OS Trash / Recycle Bin | shown with an "empty it from your OS" note, no button |

> **Staleness** is measured from the project's own files: `node_modules`, `.git`, `dist`, `target` and similar are ignored, because their timestamps come from package tarballs or builds, not from you.

### 🟠 Review First: large, possibly personal

Big wins that **might** matter to you. The confirmation bar asks you to tick *"I've checked this"* before they can be trashed.

- Large archives (`.zip`, `.tar.gz`, `.7z`, ...) ≥ 50 MB and videos ≥ 200 MB
- Backups (`*backup*`, `.bak`, iPhone/iPad backups, Xcode archives)
- Duplicate-looking downloads: `report (1).pdf`, `setup (2).exe`
- Recent installers, single files over 1 GB
- `node_modules` in projects you're **actively** working on
- **Docker / WSL / VM disk images** (`Docker.raw`, `docker_data.vhdx`, `ext4.vhdx`, `.vdi`, `.vmdk`). These look like caches but can hold your containers, databases or an entire Linux install, so they're deliberately *not* in the green bucket. Prune from inside Docker/WSL instead.

### 🔒 Keep / Protected: locked

- **System & applications:** `C:\Windows`, `Program Files`, `ProgramData`, `/System`, `/Library`, `/Applications`, `/usr`, `/bin`, `/etc`, `/var`, ... and everything inside them.
- **`.git` folders**, plus `.ssh`, `.gnupg`, `.aws`, `.kube` (history, keys & credentials).
- **Your source code:** any folder with project markers (`package.json`, `Cargo.toml`, `go.mod`, `pyproject.toml`, ...). Only its rebuildable parts are ever offered.
- **Personal folders:** Documents, Desktop, Pictures, Music, Videos, OneDrive, ... (large archives/videos *inside* them are still flagged for review).

### Defence in depth

The rules decide what's *offered*. A separate, independent guard ([`src/safety/guard.ts`](src/safety/guard.ts)) decides what can *actually* be trashed, and it re-checks on every request:

1. **Trash only.** Items are moved to the OS Trash / Recycle Bin, never permanently deleted, so you can always restore them.
2. **The browser never sends paths.** It can only send an item **id**; the path is looked up in the server's own scan results.
3. The guard refuses filesystem/drive roots, your home folder and its parents, every system location above, anything containing a `.git`/`.ssh`/credential segment, structural folders like `~/Library`, `AppData\Local` or `~/.cache` themselves, relative/UNC/device paths, and **anything outside the folder you scanned**.
4. **Symlink/junction check:** the real path must match the scanned path, or the request is refused.
5. Items that *contain* anything locked (e.g. a cache folder with a `.git` inside) can't be trashed as a whole.

### Local server security

- Bound strictly to **127.0.0.1**, never your network.
- **Host header check** (blocks DNS-rebinding attacks).
- Every state-changing request needs an exact same-origin **`Origin`**, a per-session random **CSRF token**, and a JSON content type.
- Strict **Content-Security-Policy** (`default-src 'none'`, scripts from self only) and no third-party assets.

## Good to know

- **Trash ≠ free space (yet).** Moving something to the Trash frees the space only once you empty the Trash. The dashboard's "freed" counter tells you this.
- Sizes are **apparent sizes** (what `ls -l` / Explorer show). Hard links, APFS clones, sparse files and cloud placeholders (OneDrive/iCloud "online-only" files) can make this differ from actual disk usage.
- **Whole-drive scans are the default and take a while** (they're I/O-bound; several minutes for a full Windows drive on first run). Use `--home` or pass a folder for a quick scan.
- **Run as Administrator (Windows) / with sudo (Linux) to see more.** As a normal user, some system folders (`System Volume Information`, parts of `ProgramData`, other users' profiles) can't be read; they're skipped and listed in the dashboard footer, and their size isn't counted. System folders are always locked regardless.
- On macOS / Linux, `/` means the boot drive only: virtual filesystems (`/proc`, `/sys`, `/dev`), other volumes (`/Volumes`, `/mnt`, `/media`) and macOS's `/System/Volumes` firmlinks are skipped so nothing is counted twice. Scan them explicitly by passing their path. On macOS you may be asked to allow Terminal access to folders like Documents or Desktop.
- Windows stores many system files as hard links (`C:\Windows\WinSxS`), so a whole-drive total can read a little higher than Explorer's "used space".
- The default port is 3456. If it's taken, Space Radar quietly uses the next free one.

## Development

```bash
npm install
npm run typecheck   # tsc --noEmit (src + tests)
npm run build       # compile to dist/
npm test            # vitest
npm run demo        # build output + demo dashboard
```

```
src/
  cli.ts              argument parsing, CLI/dashboard entry point
  scanner/            concurrent, permission-tolerant directory walker
  diagnose/           path normalisation + rule engine (safe/review/keep)
  safety/             delete guard + Trash executor
  web/                127.0.0.1 HTTP server (CSRF/Host/Origin checks)
  demo/               deterministic virtual drive for --demo
  report/             terminal summary for --cli
  tree.ts session.ts  pruning, indexing, cleanup bookkeeping
web/                  dashboard (vanilla JS + SVG radial chart, no build step)
test/                 vitest suites
```

Adding a rule? Put it in `RULES` in `src/diagnose/rules.ts` (order matters: first match wins), give it a plain-English `reason`, and add test cases for macOS, Windows and Linux paths in `test/diagnose.test.ts`.

## License

[MIT](LICENSE)
