// zotero-opacity-pen — semi-transparent brush plugin for Zotero 9
//
// Strategy (revised — "Option D"):
//
//   The plugin's job is purely to STORE the user's opacity choice in the
//   annotation's `position.opacity` field. Rendering the saved opacity is
//   handled by the zotero/reader upstream PR (adds `globalAlpha` in
//   `_drawInk` / `_drawImage` when `position.opacity` is present). No
//   monkey-patching of the iframe rendering pipeline is done here.
//
// Pieces:
//   1. `createColorContextMenu` hook injects an opacity slider into the
//      brush color picker (labeled "半透：" via injected CSS).
//   2. `renderToolbar` hook installs a hook on the iframe's
//      `AnnotationManager._onSave` which stamps `position.opacity` onto
//      every ink annotation before it reaches the parent save pipeline.
//   3. `setupPopupObserver` injects CSS that renames the second slider's
//      label from "Size" to "半透：".

import { log } from './debug'

const PREFS_KEY = 'extensions.zotero-opacity-pen.opacity'
// Zotero's Prefs API treats numeric values as integers and truncates
// fractional parts. We store 0-100 internally and convert to/from 0-1
// at the boundary.
const DEFAULT_OPACITY = 50
const OPACITY_STEPS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]

function getOpacity(): number {
  const v = Zotero.Prefs.get(PREFS_KEY, true)
  return typeof v === 'number' && v >= 0 && v <= 100 ? v / 100 : DEFAULT_OPACITY / 100
}

function setOpacity(value: number): void {
  const int = Math.max(0, Math.min(100, Math.round(value * 100)))
  Zotero.Prefs.set(PREFS_KEY, int, true)
}

function onColorContextMenu(event: any): void {
  const { reader, append } = event
  // Only show the slider for the brush (ink) tool.
  let toolType: string | undefined
  try {
    const internal = reader?._internalReader as any
    toolType = internal?._state?.tool?.type
    if (!toolType && internal?.wrappedJSObject) {
      toolType = internal.wrappedJSObject._state?.tool?.type
    }
  }
  catch (e) {
    log.warn('tool type detection failed', e)
  }
  if (toolType !== 'ink') return
  // Mirror the current opacity to the iframe window so the renderer can
  // use it as a fallback while drawing (before position.opacity is saved).
  try {
    const wrappedWindow = reader?._iframe?.contentWindow?.wrappedJSObject
    if (wrappedWindow) {
      wrappedWindow._opacityPenCurrentOpacity = getOpacity()
    }
  }
  catch (e) {
    log.warn('failed to write fallback opacity', e)
  }
  append({
    slider: true,
    size: getOpacity(),
    steps: OPACITY_STEPS,
    onCommand: (opacity: number) => {
      setOpacity(opacity)
      try {
        const wrappedWindow = reader?._iframe?.contentWindow?.wrappedJSObject
        if (wrappedWindow) {
          wrappedWindow._opacityPenCurrentOpacity = opacity
        }
      }
      catch (e) {
        log.warn('failed to update fallback opacity', e)
      }
    },
  })
}

function patchPopupLabels(iframeDoc: any): void {
  // The color picker renders the brush-width slider AND our opacity slider
  // with the hardcoded label "Size". We hide the original label of the
  // second slider and show "半透：" via CSS ::before. The second slider is
  // uniquely identifiable by its input `max="9"` (OPACITY_STEPS has 10
  // entries → max=9; INK_ANNOTATION_WIDTH_STEPS has 50 → max=49).
  const style = iframeDoc.createElement('style')
  style.textContent = `
    .context-menu .row.slider:has(input[type="range"][max="9"]) > div:first-child {
      font-size: 0;
    }
    .context-menu .row.slider:has(input[type="range"][max="9"]) > div:first-child::before {
      content: '半透:';
      font-size: 12px;
      display: inline;
    }
  `
  iframeDoc.head?.appendChild(style)
}

// Per-annotation-id opacity map. `_onSave` stamps position.opacity on the
// saved JSON, but the renderer's re-draw reads the OLD annotation object
// from PDFView._annotations (which never gains the field). So we keep our
// own id → opacity map and have the renderer patch consult it first.
const opacityById = new Map<string, number>()

function patchRendererMethod(renderer: any, methodName: '_drawInk' | '_drawImage', wrappedWindow: any): boolean {
  // zotero/reader 9.0.6: annotation drawing lives in a Renderer class
  // (Page._pageRenderer / Page._detailRenderer), NOT the Page class. The
  // renderer draws on a Canvas 2D context (`this._context`). We wrap
  // _drawInk / _drawImage to set `ctx.globalAlpha` from
  // annotation.position.opacity (fallback: current slider value) before
  // the original draw, then restore. This mirrors what the upstream PR
  // does; it's the plugin-side stopgap until the PR lands.
  //
  // Deliberately does NOT call iframeReader.setAnnotations or
  // pdfView.setAnnotations — those triggered React re-renders that
  // corrupted the active drawing action (strokes followed the cursor).
  if (typeof renderer[methodName] !== 'function') return false
  const original = renderer[methodName].bind(renderer)
  renderer[methodName] = function(annotation: any): void {
    // Prefer our per-id map (authoritative once _onSave stamped it). Then
    // fall back to the annotation's own position.opacity, then the live
    // slider value for strokes still being drawn.
    let opacity = annotation?.id !== undefined ? opacityById.get(annotation.id) : undefined
    if (opacity === undefined) opacity = annotation?.position?.opacity
    if (opacity === undefined) {
      try {
        opacity = wrappedWindow?._opacityPenCurrentOpacity
      }
      catch {}
    }
    if (opacity !== undefined && this._context?.globalAlpha !== undefined) {
      this._context.save()
      this._context.globalAlpha = opacity
      original(annotation)
      this._context.restore()
    }
    else {
      original(annotation)
    }
  }
  return true
}

function patchIframeRenderers(reader: any): void {
  const iframe = reader?._iframe
  if (!iframe) return
  const iframeWindow = iframe.contentWindow
  if (!iframeWindow) return
  const wrappedWindow = iframeWindow.wrappedJSObject
  if (!wrappedWindow) return

  let pollCount = 0
  const apply = () => {
    pollCount++
    const iframeReader = wrappedWindow._reader as any
    if (!iframeReader) return
    const view = iframeReader._primaryView
    if (!view) return
    const pages = view._pages
    if (!pages) return
    if (pages.length === 0) return
    for (const page of pages) {
      if (!page || page._opacityPenPatched) continue
      const targets = [
        { name: 'page._pageRenderer', host: page._pageRenderer },
        { name: 'page._detailRenderer', host: page._detailRenderer },
      ]
      for (const t of targets) {
        if (!t.host) continue
        for (const m of ['_drawInk', '_drawImage']) {
          if (patchRendererMethod(t.host, m as any, wrappedWindow)) {
            Zotero.debug(`[opacity-pen] patched ${t.name}.${m}`)
          }
        }
      }
      page._opacityPenPatched = true
    }
  }

  apply()
  const interval = setInterval(apply, 100)
  setTimeout(() => clearInterval(interval), 5 * 60 * 1000)
}

// Global sweep: find every reader instance and make sure the renderer
// patch + _onSave hook + popup CSS are installed. Runs continuously so
// newly opened PDFs get patched before their first page render — this
// fixes the 'reopen PDF -> strokes opaque until you click' bug, where
// the first render happened before renderToolbar fired.
function sweepAllReaders(): void {
  const readers = (Zotero.Reader as any)?._readers || []
  for (const reader of readers) {
    try {
      patchIframeRenderers(reader)
      hookIframeAnnotationManagerOnSave(reader)
      setupPopupObserver(reader)
    }
    catch (e) {
      // reader may be mid-teardown; ignore
    }
  }
}

function setupPopupObserver(reader: any): void {
  const iframe = reader?._iframe
  if (!iframe) return
  const iframeDoc = iframe.contentDocument
  if (!iframeDoc) return
  if ((iframeDoc as any)._opacityPenObserverInstalled) return
  ;(iframeDoc as any)._opacityPenObserverInstalled = true
  patchPopupLabels(iframeDoc)
}

function hookIframeAnnotationManagerOnSave(reader: any): void {
  // The iframe's AnnotationManager calls `this._onSave(annotations)` to
  // dispatch saved annotations to the parent. By wrapping that hook we
  // stamp `position.opacity` onto each ink annotation's position JSON
  // before the parent writes it to the database. This is the ONLY way to
  // get the opacity into the saved data reliably (the parent's Notifier
  // handler filters out events fired by this reader instance, so an
  // onItemAdd Notifier observer never sees them).
  const iframe = reader?._iframe
  if (!iframe) return
  const wrappedWindow = iframe.contentWindow?.wrappedJSObject
  if (!wrappedWindow) return
  const iframeReader = wrappedWindow._reader
  if (!iframeReader) return
  const mgr = iframeReader._annotationManager
  if (!mgr || mgr._opacityPenOnSaveHooked) return
  mgr._opacityPenOnSaveHooked = true
  const originalOnSave = mgr._onSave
  if (typeof originalOnSave !== 'function') {
    Zotero.debug(`[opacity-pen] _onSave is not a function: ${typeof originalOnSave}`)
    return
  }
  mgr._onSave = function(annotations: any[]) {
    for (const annotation of annotations) {
      if (annotation && annotation.type === 'ink' && annotation.position) {
        try {
          const pos = typeof annotation.position === 'string'
            ? JSON.parse(annotation.position)
            : annotation.position
          if (pos && pos.opacity === undefined) {
            pos.opacity = getOpacity()
            // CRITICAL: keep annotation.position as an OBJECT. Zotero's
            // saveFromJSON does JSON.stringify(Object.assign({}, json.position))
            // — if we pre-stringify, the string gets character-indexed into
            // {\"0\":\"{\", ...} and the annotation is corrupted on reload.
            annotation.position = pos
            if (annotation.id) opacityById.set(annotation.id, pos.opacity)
            Zotero.debug(`[opacity-pen] _onSave: stamped opacity=${pos.opacity} on ${annotation.id}`)
          }
        }
        catch (e) {
          Zotero.debug(`[opacity-pen] _onSave: failed to stamp opacity: ${e}`)
        }
      }
    }
    return originalOnSave.call(this, annotations)
  }
}

function onRenderToolbar(event: any): void {
  setupPopupObserver(event.reader)
  hookIframeAnnotationManagerOnSave(event.reader)
  patchIframeRenderers(event.reader)
}

export const OpacityPen = {
  async startup(): Promise<void> {
    Zotero.Reader.registerEventListener('createColorContextMenu', onColorContextMenu)
    Zotero.Reader.registerEventListener('renderToolbar', onRenderToolbar)
    // Continuous sweep so patches land before first render on reopen.
    sweepAllReaders()
    const sweep = setInterval(sweepAllReaders, 100)
    ;(this as any)._sweep = sweep
    log.info('started')
  },

  async shutdown(): Promise<void> {
    Zotero.Reader.unregisterEventListener('createColorContextMenu', onColorContextMenu)
    Zotero.Reader.unregisterEventListener('renderToolbar', onRenderToolbar)
    const sweep = (this as any)._sweep
    if (sweep) {
      clearInterval(sweep)
      ;(this as any)._sweep = undefined
    }
    log.info('shutdown')
  },
} // Expose to the bootstrap context. Inside the script, globalThis === ctx
 // (the object bootstrap.ts passes to loadSubScript). The bootstrap reads
// ctx.OpacityPen after loadSubScript returns.
;(globalThis as any).OpacityPen = OpacityPen
