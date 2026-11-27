export function startDevReload(): void {
  let buildId: string | undefined;
  let checking = false;
  let reloading = false;

  async function checkBuild(): Promise<void> {
    if (checking || reloading) return;
    checking = true;
    try {
      const response = await fetch(chrome.runtime.getURL("dev-build.json"), { cache: "no-store" });
      if (!response.ok) return;
      const next: { buildId?: unknown } = await response.json();
      if (typeof next.buildId !== "string" || !next.buildId) return;
      if (buildId !== undefined && buildId !== next.buildId) {
        reloading = true;
        clearInterval(timer);
        clearInterval(keepAlive);
        chrome.runtime.reload();
      }
      buildId = next.buildId;
    } catch {
      // ビルド途中でファイルを読めなかった場合は次の確認で再試行する。
    } finally {
      checking = false;
    }
  }

  const timer = setInterval(() => void checkBuild(), 2000);
  // MV3 のアイドル終了で監視が止まらないよう、開発版でだけタイマーを維持する。
  const keepAlive = setInterval(() => {
    void chrome.runtime.getPlatformInfo().catch(() => {});
  }, 20_000);
  void checkBuild();
}
