// Self-check for the _onSave opacity-stamping logic in content/opacity-pen.ts.
// Run: node selfcheck.mjs
//
// This simulates what hookIframeAnnotationManagerOnSave does: given an ink
// annotation JSON, stamp position.opacity before it reaches the parent save.

const PREFS_KEY = 'extensions.zotero-opacity-pen.opacity'
const DEFAULT_OPACITY = 50
const OPACITY_STEPS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]

// mirror of getOpacity() in the plugin (pref is 0-100 int, converted to 0-1)
function getOpacity(prefValue) {
  const v = prefValue
  return typeof v === 'number' && v >= 0 && v <= 100 ? v / 100 : DEFAULT_OPACITY / 100
}

// mirror of setOpacity() in the plugin
function setOpacity(value) {
  return Math.max(0, Math.min(100, Math.round(value * 100)))
}

// mirror of the stamping block inside mgr._onSave
function stampOpacity(annotation, prefValue) {
  if (!annotation || annotation.type !== 'ink' || !annotation.position) return null
  try {
    const pos = typeof annotation.position === 'string'
      ? JSON.parse(annotation.position)
      : annotation.position
    if (pos && pos.opacity === undefined) {
      pos.opacity = getOpacity(prefValue)
      annotation.position = JSON.stringify(pos)
      return pos.opacity
    }
    return pos.opacity
  }
  catch {
    return null
  }
}

let failures = 0
function assert(cond, msg) {
  if (cond) {
    console.log('  ✓', msg)
  }
  else {
    console.error('  ✗ FAIL:', msg)
    failures++
  }
}

// --- getOpacity / setOpacity conversion ---
console.log('getOpacity/setOpacity conversion')
assert(setOpacity(0.3) === 30, 'setOpacity(0.3) → 30 (int pref)')
assert(setOpacity(0.5) === 50, 'setOpacity(0.5) → 50')
assert(setOpacity(0.99) === 99, 'setOpacity(0.99) → 99')
assert(setOpacity(-5) === 0, 'setOpacity(-5) clamps to 0')
assert(setOpacity(2) === 100, 'setOpacity(2) clamps to 100')
assert(getOpacity(30) === 0.3, 'getOpacity(30) → 0.3')
assert(getOpacity(50) === 0.5, 'getOpacity(50) → 0.5')
assert(getOpacity(undefined) === 0.5, 'getOpacity(undefined) → default 0.5')

// --- stamping behavior ---
console.log('stampOpacity')
const a1 = { type: 'ink', id: 'A1', position: JSON.stringify({ pageIndex: 0, paths: [[1,2,3,4]] }) }
const stamped1 = stampOpacity(a1, 30)
assert(stamped1 === 0.3, 'stamps 0.3 onto fresh ink annotation')
assert(JSON.parse(a1.position).opacity === 0.3, 'position.opacity is in the JSON string')

const a2 = { type: 'ink', id: 'A2', position: JSON.stringify({ pageIndex: 0, paths: [[1,2]], opacity: 0.9 }) }
assert(stampOpacity(a2, 30) === 0.9, 'does NOT overwrite existing opacity (0.9 stays)')

const a3 = { type: 'image', id: 'A3', position: JSON.stringify({ pageIndex: 0, rects: [[0,0,10,10]] }) }
assert(stampOpacity(a3, 50) === null, 'skips non-ink annotation (image)')

const a4 = { type: 'ink', id: 'A4' }
assert(stampOpacity(a4, 50) === null, 'skips ink without position')

const a5 = { type: 'ink', id: 'A5', position: '{broken json' }
assert(stampOpacity(a5, 50) === null, 'catches malformed position JSON')

// --- final ---
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
