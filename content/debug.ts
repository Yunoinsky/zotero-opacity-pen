declare const Zotero: any

export const log = {
  info: (...args: any[]) => Zotero.debug(`[opacity-pen] ${args.map(String).join(' ')}`),
  warn: (...args: any[]) => Zotero.debug(`[opacity-pen] WARN ${args.map(String).join(' ')}`),
  error: (...args: any[]) => Zotero.debug(`[opacity-pen] ERROR ${args.map(String).join(' ')}`),
}
