# Upstream PR — `zotero/reader`: support per-annotation opacity

## Summary

Allow ink and image annotations to carry an optional per-annotation
opacity value (`position.opacity`, 0–1). When present, the renderer sets
`ctx.globalAlpha` before stroking, so strokes/rectangles drawn with the
brush and rectangle tools can be semi-transparent. No change to the data
model: the field rides inside the free-form `position` JSON that already
round-trips through `Zotero.Annotations`.

The motivation is a plugin that lets users set a transparency for the
brush. The plugin writes `position.opacity` on save; this patch makes the
reader render it.

## Changes

Single file: `src/pdf/page.js`, two methods.

### 1. `_drawInk` — apply `position.opacity` before stroke

```diff
 	_drawInk(annotation) {
 		let position = this._p2v(annotation.position);
 		this._context.save();
 		this._context.beginPath();
+		if (annotation.position?.opacity !== undefined) {
+			this._context.globalAlpha = annotation.position.opacity;
+		}
 		this._context.strokeStyle = darkenHex(annotation.color, DARKEN_INK_AND_TEXT_COLOR);
 		this._context.lineWidth = position.width;
 		this._context.lineCap = 'round';
 		this._context.lineJoin = 'round';
```

### 2. `_drawImage` — prefer `position.opacity`, fall back to the small-image heuristic

```diff
 	_drawImage(annotation) {
 		let position = this._p2v(annotation.position);
 		this._context.save();
 		this._context.strokeStyle = annotation.color;
 		this._context.lineWidth = 3 * devicePixelRatio;
 		let rect = position.rects[0];
 
 		// Make image annotation more opaque if it's still too small
 		let pdfRect = annotation.position.rects[0];
 		let width = pdfRect[2] - pdfRect[0];
 		let height = pdfRect[3] - pdfRect[1];
-		if (width < MIN_IMAGE_ANNOTATION_SIZE || height < MIN_IMAGE_ANNOTATION_SIZE) {
-			this._context.globalAlpha = 0.2;
-		}
+		this._context.globalAlpha = annotation.position?.opacity
+			?? (width < MIN_IMAGE_ANNOTATION_SIZE || height < MIN_IMAGE_ANNOTATION_SIZE ? 0.2 : 1);
 		this._context.strokeRect(rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1]);
 		this._context.restore();
 	}
```

## Notes

- `annotation.position.opacity` is 0–1 (fraction), matching Canvas
  `globalAlpha` semantics. `_drawInk`/`_drawImage` restore the context
  afterwards via `this._context.restore()`, so no state leaks into other
  annotations or the page snapshot.
- `_drawHighlight` already hardcodes alpha (0.3/0.4); this patch does not
  change highlight behavior.
- The `position` blob is validated nowhere (free-form JSON), so the extra
  field is harmless for existing annotations and sync round-trips.

## Test plan

1. Create an ink annotation with `position.opacity = 0.3` (via a plugin or
   by hand-editing the annotation item in the database).
2. Open the PDF in Zotero 9.0.6 — the stroke should render at 30% alpha.
3. Repeat with an image (rectangle) annotation — the border renders at the
   given opacity instead of the small-image 0.2 heuristic.
4. Ensure highlight/underline rendering is unchanged.
