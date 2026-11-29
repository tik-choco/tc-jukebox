import { buildInfo, REPOSITORY_URL } from "../shared/build-info";

/** Version details let people compare builds across devices when peers cannot see each other. */
export function AboutSection() {
  const info = buildInfo();
  return <section class="panel settings-panel about-panel" aria-labelledby="about-heading">
    <h2 id="about-heading">この拡張機能について</h2>
    <dl class="about-list">
      <dt>バージョン</dt><dd>{info.extensionVersion || "不明"}</dd>
      <dt>プロトコル</dt><dd>{info.protocolVersion}</dd>
      <dt>ビルド</dt><dd><code>{info.buildId}</code></dd>
    </dl>
    <p class="description">プロトコルが異なる端末どうしは、GLOBAL でお互いを表示しません。つながらないときは、両方のバージョンとビルドをそろえてください。</p>
    <a href={REPOSITORY_URL} target="_blank" rel="noreferrer">GitHub でソースコードを見る</a>
  </section>;
}
