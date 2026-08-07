import { log } from './content/debug'

declare const Components: any
declare const Services: any

let chromeHandle: any
let pluginCtx: any

export function install() {
  log.info('installed')
}

export async function startup({ id, version, rootURI }: { id: string; version: string; rootURI: string }) {
  log.info('startup', id, version)

  const aomStartup = Components.classes['@mozilla.org/addons/addon-manager-startup;1']
    .getService(Components.interfaces.amIAddonManagerStartup)
  const manifestURI = Services.io.newURI(`${rootURI}manifest.json`)
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ['content', 'zotero-opacity-pen', 'content/'],
  ])

  // pluginCtx is held at module scope so shutdown() can call
  // ctx.OpacityPen.shutdown() after the script has set globalThis.OpacityPen
  // (where globalThis is bound to pluginCtx itself, see content/opacity-pen.ts).
  pluginCtx = { rootURI, Zotero }
  pluginCtx._globalThis = pluginCtx
  ;(globalThis as any).rootURI = rootURI
  Services.scriptloader.loadSubScript(`${rootURI}content/opacity-pen.js`, pluginCtx)
  await pluginCtx.OpacityPen.startup()
  log.info('startup', id, version, 'ready')
}

export async function shutdown() {
  log.info('shutdown')
  try {
    await pluginCtx?.OpacityPen?.shutdown()
  }
  catch (e) {
    log.warn('shutdown error', e)
  }
  if (chromeHandle) {
    chromeHandle.destruct()
    chromeHandle = undefined
  }
  pluginCtx = undefined
}

export function onMainWindowLoad({ window }: { window: any }) {
  log.info('onMainWindowLoad')
}
