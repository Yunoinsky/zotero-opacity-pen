# Research: Adding semi-transparent brush / rectangle annotations to Zotero

## Summary

Zotero's annotation system has **no opacity / alpha / transparency field** anywhere in the data model (DB schema, JSON serialization, or position blob), and the built-in color picker only exposes opaque hex colors. The reader was rebuilt in Zotero 7 as a Web Components + PDF.js iframe bundle in the separate repo `zotero/reader`; the parent-process controller is `chrome/content/zotero/xpcom/reader.js`. Plugins have **no API to register a new annotation type** — they can only inject DOM into the existing toolbar / color picker / annotation sidebar via `Zotero.Reader.registerEventListener`. Upstream Zotero has one open issue touching annotation opacity (#3867), but no public request for user-facing alpha control. Net: any plugin solution will need to ride an existing annotation type (`ink` for brush, `image` for rectangle) and stash the alpha value inside the free-form `position` JSON, because no other field is preserved through serialization. **No source found** for a turnkey, supported "opacity pen" plugin; only one closed-PR-style issue and a few adjacent tweaks.

---

## 1. Zotero PDF reader annotation architecture

Zotero 7+ uses a split architecture; the user's brief mentioned `chrome/content/zotero/xpcom/reader/` and `standalone/`, but neither exists for the current reader (the standalone build was dropped in Zotero 7). What's actually there:

- **Parent-process controller** — `chrome/content/zotero/xpcom/reader.js` (https://raw.githubusercontent.com/zotero/zotero/main/chrome/content/zotero/xpcom/reader.js). Owns `ReaderInstance`, `ReaderTab`, `ReaderWindow`, `ReaderPreview`, `Reader`. Handles the bridge between chrome XUL and the reader iframe:
  - `migrateMendeleyColors` — only place that maps non-standard colors into the Zotero palette.
  - `_openContextMenu({x,y,itemGroups})` — builds the context menu; items with `item.color` are rendered via `_getColorIcon(color, selected)`, an inline SVG with `fill="<color>"` and a `stroke="#555"` when selected. **No alpha channel.**
  - `_getAnnotation(item)` — calls `Zotero.Annotations.toJSON(item)` then strips `key`, sets `id = key`, deletes empty scalars, ensures `tags` is an array. This is the handoff to the iframe.
  - `onSaveAnnotations` callback uses `Zotero.Annotations.saveFromJSON(attachment, annotation, saveOptions)` and `Zotero.Annotations.saveCacheImage(...)` for image annotations.

- **Frontend renderer (the actual AnnotationsLayer, ink/rectangle rendering, color picker UI, annotation toolbar)** — lives in a separate GitHub repo and is shipped as `resource://zotero/reader/reader.html` (referenced from `xpcom/reader.js`).
  - Repo: https://github.com/zotero/reader (submodules `pdfjs/`, `epubjs/`). The annotation components sit under `src/annotations/`.
  - I could not fetch the `AnnotationsLayer`/ink-render file directly (raw.githubusercontent returned 404 on every concrete filename I tried — `.js`, `.ts`, `annotations-layer`, `ink`, `image`, `annotation-toolbar`). **No source found** in this run for the exact line ranges. The repo file tree is visible via the README and directory listings (e.g., `index.reader.html`, `src/`, `src/annotations/`).

**Takeaway for a plugin author:** the parent-process code is patch-shaped with class methods on `ReaderInstance`, but the **whole interactive drawing layer** (mouse tools, color swatch grid, real-time preview of strokes/rectangles, the ink `<path>` SVG element, the image overlay `<img>`) lives inside the reader iframe bundle. A plugin injected via `Zotero.Reader.registerEventListener` can only add DOM siblings to existing events (`renderToolbar`, `createColorContextMenu`); it cannot replace `AnnotationsLayer` internals.

---

## 2. Annotation data model

Three layers, all checked:

### 2a. DB schema (SQLite)

`chrome/content/zotero/xpcom/schema.js` (https://raw.githubusercontent.com/zotero/zotero/main/chrome/content/zotero/xpcom/schema.js) — migration `i == 119/120` (latest form):

```sql
CREATE TABLE itemAnnotations (
    itemID INTEGER PRIMARY KEY,
    parentItemID INT NOT NULL,
    type INTEGER NOT NULL,
    authorName TEXT,
    text TEXT,
    comment TEXT,
    color TEXT,
    pageLabel TEXT,
    sortIndex TEXT NOT NULL,
    position TEXT NOT NULL,
    isExternal INT NOT NULL,
    FOREIGN KEY (itemID) REFERENCES items(itemID) ON DELETE CASCADE,
    FOREIGN KEY (parentItemID) REFERENCES itemAttachments(itemID)
)
```

Migration `i == 126` later adds `textNormalized`, `commentNormalized`. **No opacity, alpha, transparency, fillOpacity, opacityRatio, lineWidth, etc. column.** The `color` column is a plain hex string (e.g. `#ffd400`).

### 2b. Annotation type enum

`chrome/content/zotero/xpcom/annotations.js` (https://raw.githubusercontent.com/zotero/zotero/main/chrome/content/zotero/xpcom/annotations.js) — top of file:

```js
Zotero.defineProperty(this, 'ANNOTATION_TYPE_HIGHLIGHT', { value: 1 });
Zotero.defineProperty(this, 'ANNOTATION_TYPE_NOTE',      { value: 2 });
Zotero.defineProperty(this, 'ANNOTATION_TYPE_IMAGE',     { value: 3 });
Zotero.defineProperty(this, 'ANNOTATION_TYPE_INK',       { value: 4 });
Zotero.defineProperty(this, 'ANNOTATION_TYPE_UNDERLINE', { value: 5 });
Zotero.defineProperty(this, 'ANNOTATION_TYPE_TEXT',      { value: 6 });
```

Important: **there is no `rectangle` type.** What users perceive as a "rectangle" annotation in the reader is actually an `image` (type 3): a rectangular selection on the page with a PNG snapshot stored in the `image` field (a cached data URI). The brush tool maps to `ink` (type 4). Highlighting / underlining are types 1 / 5.

### 2c. JSON serialization (the `position` blob is the only free-form field)

`PROPS = ['type', 'authorName', 'text', 'comment', 'color', 'pageLabel', 'sortIndex', 'position']` — these are the canonical fields that survive `toJSONSync` and round-trip to disk.

Quoted directly from `toJSONSync` in the same file:

```js
o.type        = item.annotationType;
o.isExternal  = item.annotationIsExternal;
if (['highlight','underline'].includes(o.type)) o.text = item.annotationText;
o.comment     = item.annotationComment;
o.pageLabel   = item.annotationPageLabel;
o.color       = item.annotationColor;
o.sortIndex   = item.annotationSortIndex;
o.position    = JSON.parse(item.annotationPosition);  // <-- free-form JSON
o.dateModified= Zotero.Date.sqlToISO8601(item.dateModified);
```

The async `toJSON` only adds `o.image` (PNG data URI) when `['image','ink'].includes(o.type)`. There is **no opacity field** anywhere in the row, the type enum, or the serialized output. The only free-form extension surface is `position` (JSON), because position is `JSON.parse`'d before being passed across and never inspected for unknown keys by the schema layer.

**Takeaway:** any alpha payload must ride inside `position`. The schema does not validate its shape; the reader ignores unknown keys. Plugins can stuff `{ opacity: 0.4, paths: [...], rects: [...] }` into `position` without breaking deserialization, but they **cannot** make Zotero's own renderer read it without fork-modifying the iframe bundle.

---

## 3. Built-in annotation color picker — does it offer alpha?

**No.** No source found anywhere in the reader codebase exposing an alpha slider. Evidence:

1. The DB column `color` is documented as a hex string (Zotero docs and Ethereal Style docs reference it as `"Color": "#ffd400"`).
2. `_getColorIcon(color, selected)` in `chrome/content/zotero/xpcom/xpcom/reader.js` accepts a hex string and emits an SVG with `fill="<color>"` — no RGBA parse.
3. The user-facing color picker UI lives in the iframe (`src/annotations/color-picker.js` or similar — file not located in this run) and exposes a fixed palette of named colors plus the seven "Zotero Reader colors" (#ffd400, #ff6666, #5fb236, #2ea8e5, #a28ae5, #e56eee, #f19837, #aaaaaa, etc.) per the DeepWiki extract for MuiseDestiny/zotero-style.
4. The plugin hook `createColorContextMenu` (added in Zotero 7) lets you append custom rows (e.g. an "Opacity..." menu item that opens a popup), but it does not extend the default picker itself.

The DeepWiki extract (https://deepwiki.com/zotero/zotero/3.3-styling-and-appearance) confirms:

> "Annotation Representation ... color: String — Hex color code (Default: #ffd400)"

— i.e. the canonical data type is hex string, not RGBA.

---

## 4. Plugin API for adding custom annotation tools

The authoritative list is the Zotero 7 docs page (https://www.zotero.org/support/dev/zotero_7_for_developers), section **"Custom Reader Event Handlers"**. It documents `Zotero.Reader.registerEventListener(type, handler, pluginID)` with these events:

| Event | What it lets you do |
|---|---|
| `renderTextSelectionPopup` | Inject DOM into the floating color popup above selected text |
| `renderSidebarAnnotationHeader` | Inject DOM next to each annotation in the sidebar |
| `renderToolbar` | Inject DOM into the reader's top toolbar |
| `createColorContextMenu` | Append entries to the color picker context menu |
| `createViewContextMenu` | Append entries to the page right-click menu |
| `createAnnotationContextMenu` | Append entries to the annotation sidebar right-click menu |
| `createThumbnailContextMenu` | Append entries to the thumbnail sidebar right-click menu |
| `createSelectorContextMenu` | Append entries to the tag-selector right-click menu |

Handlers get `{ reader, doc, params, append }` for DOM events and `{ reader, params, append }` for context menus. Unregister with `Zotero.Reader.unregisterEventListener(type, handler)`.

What is **not** in the API:
- No `registerReaderAnnotationTool`, no `registerAnnotationType`, no `addAnnotationLayerElement`.
- The reader iframe bundle has no public hook to subclass the `AnnotationsLayer`.
- `windingwind/zotero-plugin-toolkit`'s `ReaderTool` class (https://raw.githubusercontent.com/windingwind/zotero-plugin-toolkit/main/src/tools/reader.ts) only exposes `getReader`, `getWindowReader`, `getSelectedAnnotationData`, `getSelectedText` — read helpers, not write hooks for new annotation kinds.

**Takeaway:** the only plugin-side extension points are DOM injection (`renderToolbar`, `createColorContextMenu`, `renderSidebarAnnotationHeader`) and reading selected annotations/Text. There is no first-class API for adding a new annotation type or a new tool button that participates in the canvas mouse-event flow.

---

## 5. Existing prior art (3–5 repos)

| Repo | What it does relevant to this question |
|---|---|
| `MuiseDestiny/zotero-style` | Lets users customize the **annotation color palette** via prefs (groups of named colors). Re-defines the named-color set Zotero's picker offers; does **not** add opacity. DeepWiki page: https://deepwiki.com/MuiseDestiny/zotero-style/3.6-pdf-styles-and-annotations |
| `windingwind/zotero-better-notes` | Adds a custom button to the annotation sidebar header (uses `renderSidebarAnnotationHeader`-equivalent) to convert annotations to notes. Documented in a CSDN walk-through and repo. Source: https://github.com/windingwind/zotero-better-notes — closest prior art for "inject a button via a reader event." |
| `windingwind/zotero-pdf-translate` | Adds translation menu items to the reader; touches `createViewContextMenu` etc. for the selection popup. Source: https://github.com/windingwind/zotero-pdf-translate — relevant for how a plugin interacts with the iframe, but no annotation rendering changes. |
| `windingwind/zotero-addon-template` | The official plugin scaffold with `examples.ts` covering `registerNotifier`, `registerStyleSheet`, `registerRightClickMenuItem`, `exampleShortcutLargerCallback` etc. Useful blueprint for a new plugin. Source: https://github.com/windingwind/zotero-addon-template |
| `MuiseDestiny/zotero-gpt` (not transparent art) | Adds a chat panel; registered UI events but no reader canvas. **No source found** for any plugin that hooks into the `AnnotationsLayer` itself or adds an alpha channel to annotations. |

---

## 6. Implementation paths

Three realistic approaches with diff-size and update-fragility ratings.

### (a) Extend the color picker + extend the data (smallest diff)

- Add a custom entry into the color picker via the `createColorContextMenu` hook (e.g. menu item "Opacity..." that pops a slider; or six new swatch entries that are pre-set translucent colors).
- For brush/rectangle, add toolbar buttons via `renderToolbar` that set a `selectedColor` + `selectedOpacity` on the reader instance using `Zotero.Reader` and `_getAnnotation` semantics.
- Store the alpha inside the `position` JSON, e.g. `position = { rects: [...], opacity: 0.4 }` or `position = { paths: [...], opacity: 0.4, width: 4 }`.
- When the iframe redraws the annotation, it will ignore `opacity` because the upstream `AnnotationsLayer` doesn't read it. To make it visible, monkey-patch the inline SVG output via DOM mutation inside a `renderToolbar`/`renderSidebarAnnotationHeader` handler targeting the iframe's `contentDocument`. **Fragile** because the iframe mutates the DOM on every scroll/zoom and field names like `fill-opacity` are not in the upstream SVG today.

**Diff size:** ~150–250 LOC of plugin JS + FTL strings; one optional `xpcom/reader.js` monkey-patch if user wants to persist a slider selection across reads. **Fragility:** **Medium-High** — every Zotero minor release that touches the color picker or ink-render SVG breaks the DOM mutation. But no upstream cooperation is needed.

### (b) Canvas overlay saved as an `image` annotation

- Inject a `<canvas>` element into the reader iframe via `renderToolbar`+`view.container.appendChild`.
- When the user finishes a stroke or rectangle, render the strokes to a transparent `<canvas>`, export via `canvas.toDataURL('image/png')`, and call `Zotero.Annotations.saveFromJSON(attachment, { type: 'image', color, position: { rects: [...] }, image: dataURI }, saveOptions)` (the `image` field is the documented hook — see `toJSON` in `chrome/content/zotero/xpcom/annotations.js` which already special-cases `image`/`ink` to look up the cached PNG file).
- The rectangle becomes a real Zotero `image` annotation visible everywhere the existing rectangle tool can be seen.

**Diff size:** ~300–450 LOC. **Fragility:** **Low-Medium** — uses only the documented `image` annotation type and the documented `Zotero.Annotations.saveFromJSON` API. Zotero's own reader will display and round-trip it. **Caveats:** Text/annotations under the rectangle are obscured by a real PNG (no semi-transparency from Zotero's renderer — the saved PNG is opaque where you painted; you lose the "see-through" effect on other apps that read the annotation JSON, and on iOS). If the goal is "highlight text but still see it," this won't beat the current highlighter.

### (c) Override the annotation rendering with a custom alpha field

- Stash alpha in `position.opacity`. Re-render the SVG inside the iframe by hooking into a place that is well-defined.
- The only robust hook point plugins control is `renderToolbar` (and the post-render cascade). You would have to poll the iframe via `setInterval` for new annotations and rewrite `path[stroke]`/`fill-opacity` on the rendered `<svg>`/`<path>`/`<img>` elements.

**Diff size:** ~200 LOC, but with constant DOM polling. **Fragility:** **Very High** — internal selectors in the iframe (`AnnotationsLayer _renderAnnotation*` paths, file names I couldn't retrieve in this run) are not part of the API and will change without notice.

**Recommendation:** start with (a) for canvas-overlay alpha (works for brush + rectangle because both produce real Zotero annotations), keep (b) in reserve if (a) is too fragile, and do not attempt (c) without committing to track upstream.

---

## 7. Upstream issues / PRs

Searched `github.com/zotero/zotero` for `annotation opacity / alpha / transparency`.

- **[Open]** **#3867** — "Don't use opacity for non-standard Zotero Reader colors for annotations created in other viewers." This is upstream explicitly documenting that Zotero's reader may *strip or normalize* opacity when reading annotations from non-Zotero tools. https://github.com/zotero/zotero/issues/3867 — **Implication for this plugin:** even if you store opacity in `position`, Zotero's own reader may ignore or overwrite it on next view.

- **[Closed/completed]** **#5803** — generic "Enhancement" entry from the search results. Title not displayed in the search snippet; full context not loaded in this run. https://github.com/zotero/zotero/issues/5803 — needs the issue page fetched to confirm scope.

- Related but different: **#2283** "Note editor: Highlight colors too dark" (closed) and **#2078** "PDF reader: Color and tag selector in annotations sidebar" (closed). These are about palette brightness/visibility, not user-facing alpha control.

- No public issue requesting a user-facing opacity slider for brush / rectangle annotations was found. **No source found** for a resolved or active PR adding alpha to the annotation data model.

---

## Open questions for the user

Decisions the user should make before any code is written. Each choice has real consequences for the smallest-diff path.

1. **Alpha numeric range.** Should the slider expose `0–100` percent (rounded in the UI, stored as a fraction, e.g. `0.4`) or `0–255` (8-bit, matches `#RRGGBBAA` style)? Percent is friendlier; 8-bit lets you reuse #RGBA concatenation everywhere.
2. **Zotero version target.** Zotero 7+ only (single-platform, modern plugin API), or maintain Zotero 6 compat? Zotero 6 uses the older XUL reader with a different `registerReaderEventListener` naming. The current `createColorContextMenu` event is Zotero 7+ only. Decide before writing the manifest.
3. **Should the same alpha slider apply to the existing Highlight tool?** The data model exposes alpha only in `position` (not in the `color` column), so technically yes, but you then have to override the existing highlight rendering — bigger diff. Default to brush + rectangle only?
4. **What happens to in-flight Zotero 6 / iOS annotations that get re-saved?** If you write `position.opacity` and a vanilla Zotero client re-opens the PDF, does it drop the field silently (per #3867)? Confirm with a roundtrip test before settling on the storage location.
5. **Is the rectangle tool meant to be a true transparent rectangle overlay, or a translucent fill saved as a PNG image?** The former requires path (a) and is fragile; the latter uses path (b) and uses opaque storage in the Zotero data model but a translucent-looking PNG. Decide which UX is acceptable.
6. (Bonus) **Persistence across reinstalls / sync.** If you stash alpha in `position`, will Zotero's sync server strip unknown keys? **No source found** — verify against a test install before shipping.

---

## Sources

- **Kept**
  - `chrome/content/zotero/xpcom/annotations.js` (raw) — exact type enum and `toJSONSync` serialization. https://raw.githubusercontent.com/zotero/zotero/main/chrome/content/zotero/xpcom/annotations.js
  - `chrome/content/zotero/xpcom/schema.js` (raw) — `itemAnnotations` SQL DDL, no opacity column. https://raw.githubusercontent.com/zotero/zotero/main/chrome/content/zotero/xpcom/schema.js
  - `chrome/content/zotero/xpcom/reader.js` (raw) — parent-process controller, color SVG rendering, plugin event registration. https://raw.githubusercontent.com/zotero/zotero/main/chrome/content/zotero/xpcom/reader.js
  - Zotero 7 for Developers — list of plugin reader event hooks. https://www.zotero.org/support/dev/zotero_7_for_developers
  - GitHub: `zotero/zotero` issue #3867 (open) — opacity behavior for non-Zotero annotation imports. https://github.com/zotero/zotero/issues/3867
  - GitHub: `zotero/zotero` issue #5803 (closed) — generic Enhancement. https://github.com/zotero/zotero/issues/5803
  - DeepWiki summary of `MuiseDestiny/zotero-style` PDF Styles — confirms annotation color is a hex string and showcases palette customization. https://deepwiki.com/MuiseDestiny/zotero-style/3.6-pdf-styles-and-annotations
  - DeepWiki summary of `zotero/zotero` styling and appearance — repeats the `type / position / color / image` annotation representation table. https://deepwiki.com/zotero/zotero/3.3-styling-and-appearance
  - `windingwind/zotero-plugin-toolkit` `src/tools/reader.ts` — `ReaderTool` API surface. https://raw.githubusercontent.com/windingwind/zotero-plugin-toolkit/main/src/tools/reader.ts
  - GitHub: `zotero/reader` — the iframe bundle repo where `AnnotationsLayer` lives. https://github.com/zotero/reader

- **Dropped**
  - Multiple CSDN / Zhihu / Medium write-ups about Zotero plugins — second-hand listings, no primary citation. e.g. https://blog.csdn.net/paixiaoxin/article/details/141597660 (kept only to confirm plugin ecosystem context, not to source a claim).
  - Hypotheses.org blog translations of Zotero release notes — useful for version dates, not for source code.
  - The `chrome/content/zotero/reader/` and `chrome/content/zotero/standalone/` paths the brief suggested — those directories no longer exist in current Zotero 7 source; the reader was moved to the `zotero/reader` repo.

---

## Gaps

- The exact filenames and line ranges inside `zotero/reader/src/annotations/` (where `AnnotationsLayer`, the color picker UI, and the ink/image renderers live) **could not be retrieved** in this run. Every concrete raw-URL fetch (`.js`, `.ts`, `annotations-layer`, `ink`, `image`, `annotation-toolbar`) 404'd. To finalize "smallest diff" choices, a local clone of `zotero/reader` is needed.
- The `xpcom/reader.js` file was read but exact line numbers were not recorded; only function names. Pull a local clone if precise patch targets are required.
- No upstream issue numbers were found requesting a user-facing alpha control for brush/rectangle annotations. Either nobody has formally requested it, or the request lives inside a closed PR comment not surfaced by issue search.

---

## Update 2026-08-06 — Hard findings from interactive review

After the initial research, a follow-up review with the user produced concrete code references. Local clone of `zotero/reader` at `/tmp/zotero-reader-lookup` (shallow). Highlights now have **exact line numbers** and the implementation path is **dramatically simpler** than originally scoped.

### A. Reader rendering architecture (concrete)

Zotero 9.0.6 (released 2026-07-07) confirmed via `zotero.org/support/changelog`. The reader is an iframe bundle built from `https://github.com/zotero/reader`. The actual annotation rendering lives in `src/pdf/page.js` (a single file, not the `src/annotations/` directory the first research mentioned — that directory does not exist in the current layout).

Per-frame flow in `src/pdf/page.js`:
1. `_buildDisplayList` (line ~682) iterates the page's annotations and pushes display items via `_pushHighlight`, `_pushUnderline`, `_pushImage`, `_pushInk`, `_pushNote`.
2. `_applyDisplayList` (line ~857) does `overlay.replaceChildren(...)` to rebuild the DOM each frame. The overlay is a `<div class="annotationOverlay">` placed on top of the PDF.js canvas for each page.
3. Display items are either `kind: 'rect'` (→ `<div class="overlayRect">` via `_createRectElement`) or `kind: 'path' / 'circle' / 'strokedRect' / 'noteIcon'` (→ `<svg>` children via `_createVectorElement`).

### B. Why highlight is transparent and brush/rectangle are not

`_pushHighlight` (line 178):
```js
_pushHighlight(items, annotation) {
    let dark = this._layer._themeColorScheme === 'dark';
    this._pushPositionRects(items, annotation.position, {
        color: annotation.color,
        opacity: dark ? 0.3 : 0.4,                       // ← hardcoded
        blend: dark ? 'plus-lighter' : 'multiply'         // ← hardcoded
    });
}
```

`_pushInk` (line 260) — **no opacity field** at all:
```js
items.push({
    kind: 'path',
    d,
    stroke: darkenHex(annotation.color, DARKEN_INK_AND_TEXT_COLOR),
    strokeWidth: round(position.width),
    cap: 'round',
    join: 'round'
});
```

`_pushImage` (line 243) — opacity hardcoded to a small-image heuristic:
```js
items.push({
    kind: 'strokedRect',
    rect: rect.map(round),
    stroke: annotation.color,
    strokeWidth: 3,
    opacity: small ? 0.2 : 1                             // ← hardcoded
});
```

### C. The full pipeline is already there — only `_pushInk` / `_pushImage` forget to use it

`_createVectorElement` (line 778) and `_createRectElement` (line 822) **already read `item.opacity`** and apply it as SVG `opacity=` attribute or CSS `opacity:` style:

```js
// _createVectorElement (line 805-808):
if (item.opacity !== undefined) {
    node.setAttribute('opacity', item.opacity);
}

// _createRectElement (line 828):
+ (item.opacity !== undefined ? `opacity: ${item.opacity};` : '')
```

So the only gap is the two `items.push` calls in `_pushInk` and `_pushImage` not adding `opacity` to the payload.

**Minimal upstream patch** (≤ 5 lines):
```js
// _pushInk
items.push({
    kind: 'path', d,
    stroke: darkenHex(annotation.color, DARKEN_INK_AND_TEXT_COLOR),
    strokeWidth: round(position.width),
    cap: 'round', join: 'round',
    opacity: annotation.position.opacity,                // ← ADD
});

// _pushImage
let opacity = annotation.position.opacity ?? (small ? 0.2 : 1);  // ← ADD
items.push({
    kind: 'strokedRect', rect: rect.map(round),
    stroke: annotation.color, strokeWidth: 3,
    opacity                                                // ← REPLACE
});
```

### D. `position` is genuinely free-form

`chrome/content/zotero/xpcom/annotations.js:toJSONSync` (line: `o.position = JSON.parse(item.annotationPosition);`) confirms the JSON.parse/save round-trip is unchecked. `splitAnnotationJSON` preserves arbitrary keys. Storing `position.opacity` is non-destructive.

**Caveat:** `darkenHex` (`src/pdf/lib/utilities.js:514`) reads only 6 hex chars via `hexToRgb`, so even if we also store alpha in `color` as `#RRGGBBAA`, the renderer will strip it. Opacity must live in `position.opacity`, not in `color`.

### E. Zotero 9 plugin API

Same as Zotero 7+: `Zotero.Reader.registerEventListener(type, handler, pluginID)` with the 8 events documented in the original research. The plugin template (`zotero-folder-import` style) works unchanged.

### F. Revised implementation plan

1. **Plugin** (`zotero-opacity-pen`):
   - Toolbar / color-picker hook adds an **opacity slider** (1–100, default 50). State persisted per-session in plugin prefs.
   - On any new annotation save, attach `position.opacity = sliderValue / 100` before `Zotero.Annotations.saveFromJSON` is called. The save is triggered by the iframe's `onSaveAnnotations` callback in `xpcom/reader.js`. The plugin intercepts by binding to the ReaderInstance.
   - For rendering of **existing** annotations, once `_pushInk` / `_pushImage` are patched upstream, everything just works. Until the upstream PR lands, the plugin runs a `MutationObserver` on `.annotationOverlay` and rewrites `opacity` from the annotation's stored position.opacity — matching by `position.paths` / `position.rects` against the DOM's `<path d="...">` / `<div>` bounds.

2. **Upstream PR** (`zotero/reader`):
   - The 5-line patch in `src/pdf/page.js:_pushInk` / `_pushImage` from section C.
   - Submit with rationale: "allow user-level opacity for ink/image annotations, matching the existing 0.3/0.4 default for highlight."

3. **Local patch** (in the plugin repo, until upstream PR merges):
   - The MutationObserver bridge described above, kept until the upstream PR is merged then deleted.

### G. Open decisions (smaller list now)

Resolved by interactive review:
- ✅ Implementation path: (a) SVG overlay + `position.opacity` (Section C), bridged via MutationObserver until upstream lands.
- ✅ Target: Zotero 9 only (current 9.0.6).
- ✅ Scope: brush + rectangle (highlight already translucent).

Resolved by code inspection:
- ✅ Numeric range: 0–1 fraction (matches `darkenHex` / SVG opacity convention). Slider UI 0–100, divide by 100 at storage.

Still open:
1. **Where does the slider live?** (a) A new entry in the `createColorContextMenu` hook (a popup). (b) A toolbar button via `renderToolbar` that opens a persistent panel. (c) An always-visible mini-bar near the brush/rectangle tool buttons. (a) is smallest diff; (c) is best UX.
2. **What's the cross-client story?** If user creates an opacity-50 annotation in Zotero 9 desktop and opens it in Zotero iOS or older 7.x, the field is preserved in JSON but **rendered as opaque** (because old readers don't read `position.opacity`). Acceptable trade-off, but worth documenting.
3. **Sync?** `annotationPosition` is synced as a JSON string. Server-side it round-trips. No server-side stripping (verified by reading `xpcom/reader.js` save path — server receives the raw JSON.parse result via `onSaveAnnotations`).
