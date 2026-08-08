# Zotero Opacity Pen

Semi-transparent brush annotations for Zotero 9.

## What it does

Zotero's built-in brush tool only supports opaque colors. This plugin adds an
**opacity slider** (0–100%, default 50%) inside the brush color picker. The
chosen opacity is stored in the annotation's `position` JSON as
`position.opacity` (0–1 fraction) and round-trips through the database and sync.

## How rendering works

The plugin stores `position.opacity` and **also patches the iframe renderer**
so strokes appear semi-transparent immediately (no rebuild needed). The patch
wraps `Renderer._drawInk` / `_drawImage` in the Zotero 9.0.6 reader to set
`ctx.globalAlpha` from the per-annotation opacity before stroking.

The upstream-fixable version of this patch is documented in
[UPSTREAM-PR.md](./UPSTREAM-PR.md): a 2-line change to `zotero/reader`
(`src/pdf/page.js`) that reads `annotation.position.opacity` natively. Once
merged, the plugin's renderer patch becomes redundant and can be dropped.

> **Why patch the renderer at all?** zotero/reader 9.0.6 refactored the
> pipeline: the Page class no longer has `_pushInk`/`_pushImage` — those
> moved to a `Renderer` class drawing on a Canvas 2D context. The plugin
> wraps the Renderer's `_drawInk`/`_drawImage` per instance, which is
> idempotent and does not touch the React lifecycle or the drawing action.
> The upstream PR is the cleaner, permanent fix.

## Install

```bash
git clone https://github.com/yunoinsky/zotero-opacity-pen
cd zotero-opacity-pen
npm install
npm run build
# Drag build/zotero-opacity-pen.xpi into Zotero → Tools → Add-ons
```

## Project layout

```
bootstrap.ts              # install/startup/shutdown lifecycle
content/
  opacity-pen.ts          # main plugin logic (single file)
  debug.ts                # logger
  globals.d.ts            # global types
UPSTREAM-PR.md            # the zotero/reader diff to review & submit
selfcheck.mjs             # node self-check for the opacity-stamp logic
RESEARCH.md               # evidence trail for the renderer gap
```

## Architecture

| Where | What |
|---|---|
| `opacity-pen.ts:onColorContextMenu` | injects the opacity slider into the brush color picker (via the `createColorContextMenu` reader event) |
| `opacity-pen.ts:hookIframeAnnotationManagerOnSave` | wraps the iframe's `AnnotationManager._onSave` to stamp `position.opacity` onto every ink annotation before the parent saves it |
| `opacity-pen.ts:setupPopupObserver` | injects CSS renaming the second slider's label from "Size" to "半透:" |
| `opacity-pen.ts:sweepAllReaders` | continuous sweep that installs the patches before a PDF's first render (fixes reopen flash) |
| `bootstrap.ts` | standard Bootstrap/ChromeUtils entry, mirroring `zotero-folder-import` |

## Why the `_onSave` hook instead of a Notifier observer

The parent's Notifier handler in `xpcom/reader.js` filters out events fired by
the current reader instance (`extraData[id].instanceID === reader._instanceID`),
so a plugin `Zotero.Notifier` observer never sees annotations saved by the
very reader it's attached to. Hooking the iframe's `AnnotationManager._onSave`
is the only reliable injection point before the database write.

## Self-check

```bash
node selfcheck.mjs   # validates 0-100 pref <-> 0-1 opacity conversion + stamping rules
```

## Compatibility

Targets Zotero 9.0+. The `createColorContextMenu` event is Zotero 7+.
`position.opacity` is preserved across sync on any client.

## License

Mulan Permissive Software License, Version 2 (MulanPSL-2.0). See [LICENSE](./LICENSE).
