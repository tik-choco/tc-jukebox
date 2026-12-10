import { Radio } from "lucide";
import { Icon } from "./icons";
import { localizedMessage as t } from "./localized-message";
import type { PlayerView } from "./messages";
import { radioName } from "./radio";

/** Shows the playing radio and its starting point, with a button that ends the radio. */
export function RadioStatus({ radio, pending, stop, className = "" }: {
  radio: NonNullable<PlayerView["radio"]>;
  pending: boolean;
  stop: () => void;
  className?: string;
}) {
  const name = radioName(radio.seed);
  return <div class={`radio-status ${className}`.trim()} role="group" aria-label={t("radioActiveLabel", name)}>
    <Icon icon={Radio} />
    <span class="radio-status-label">{t("radioActive")}</span>
    <span class="radio-status-name" title={name}>{name}</span>
    <button type="button" class="text motion-press" disabled={pending} onClick={stop}>{t("radioStop")}</button>
  </div>;
}
