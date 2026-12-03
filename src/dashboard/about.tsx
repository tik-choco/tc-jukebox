import { buildInfo, REPOSITORY_URL } from "../shared/build-info";
import { localizedMessage as t } from "../shared/localized-message";

/** Version details let people compare builds across devices when peers cannot see each other. */
export function AboutSection() {
  const info = buildInfo();
  return <section class="panel settings-panel about-panel" aria-labelledby="about-heading">
    <h2 id="about-heading">{t("aboutHeading")}</h2>
    <dl class="about-list">
      <dt>{t("aboutVersion")}</dt><dd>{info.extensionVersion || t("aboutUnknownVersion")}</dd>
      <dt>{t("aboutProtocol")}</dt><dd>{info.protocolVersion}</dd>
      <dt>{t("aboutBuild")}</dt><dd><code>{info.buildId}</code></dd>
    </dl>
    <p class="description">{t("aboutMismatchHelp")}</p>
    <a href={REPOSITORY_URL} target="_blank" rel="noreferrer">{t("aboutSourceLink")}</a>
    <h3>{t("aboutDataSources")}</h3>
    <ul>
      <li>{t("aboutMusicBrainzCredit")} (<a href="https://creativecommons.org/licenses/by-nc-sa/3.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 3.0</a>)</li>
      <li><a href="https://www.apple.com/itunes/" target="_blank" rel="noreferrer">{t("aboutItunesCredit")}</a></li>
    </ul>
  </section>;
}
