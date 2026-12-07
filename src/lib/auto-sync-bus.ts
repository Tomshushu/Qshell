/**
 * 轻量级自动云同步事件总线，避免 service/store 层之间产生循环依赖。
 */

type AutoSyncHandler = (source?: string) => void

let registeredHandler: AutoSyncHandler | null = null

export function registerAutoSyncHandler(handler: AutoSyncHandler): void {
  registeredHandler = handler
}

export function emitAutoSync(source?: string): void {
  registeredHandler?.(source)
}
