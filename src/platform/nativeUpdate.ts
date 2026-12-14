/**
 * In-app update of the signed Android release app. Its WebView injects this bridge
 * (android/.../AppUpdater.java); browsers, debug and QA builds never have it, so the
 * 教材 tab offers 更新を確認 only inside the release app. Results show as native dialogs.
 */
interface NativeUpdateBridge {
  checkForUpdate(): void;
  installedVersion(): string;
}

export function nativeUpdate(): NativeUpdateBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  const bridge = (window as Window & { LoopDeckUpdate?: NativeUpdateBridge }).LoopDeckUpdate;
  return bridge && typeof bridge.checkForUpdate === 'function' ? bridge : undefined;
}
