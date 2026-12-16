# LumenFrame (com.lumenframe.slideshow) — project memory

## Layout
- `app/` — React 18 + Vite TV UI, Remotion player, Hyperframes engine. Builds to `app/dist`.
- `service/` — zero-dependency Node.js webOS background service (HTTP :8765, SSE, USB, storage).
- `release/` — generated `.ipk` output. Never read.
- `.claude/skills/` — load on demand, do not preload:
  - `webos-packaging` — builds, `.ipk`, appinfo/services.json, ares CLI, Developer Mode
  - `remotion-hyperframes` — transitions, Ken Burns, diptych layout (`app/src/remotion/`)
  - `wifi-storage-service` — HTTP/SSE, multipart, USB, Google Photos, `sweepOrphanFiles()`
  - `tv-remote-ui` — focus rings, remote keycodes, ControlDock, ManagePhotos

## Commands
- `cd app && npm install && npm run build` — production frontend to `app/dist`
- `ares-package app/dist service --no-minify -o release/` — creates the `.ipk`
- `ares-install -r com.lumenframe.slideshow` then `ares-install release/*.ipk`, `ares-launch com.lumenframe.slideshow`
- Local service test: `node service/service.js` (data goes to `.devdata/`)

## Hard constraints
- `service/` has ZERO external npm dependencies. Built-ins plus `webos-service` only.
- Max 25 photos (`MAX_PHOTOS` in service.js and `MAX_PHOTOS` in app). Max 5 audio tracks.
- All media lives in `service/data/media/` on the TV so uninstall removes it.
- Keep `app/` and `service/` as siblings. Never copy one into the other.
- Vite target `chrome87`, `base: './'`, `sourcemap: false`.

## Conventions
- Service code uses ES5-style syntax for old webOS Node runtimes.
- Do not add UI features outside the spec without asking.
