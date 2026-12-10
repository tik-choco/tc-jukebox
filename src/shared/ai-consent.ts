import { localizedMessage as t } from "./localized-message";
import { confirmDialog } from "./confirm-dialog";
import { AI_TASKS, resolveAiTarget } from "./ai-config";
import type { AiConfiguration, AiSettings, AiTarget, AiTaskId } from "./ai-config";
import type { SharedLlmConfigV1 } from "@tik-choco/mistai/llm-config";
import { currentConsent } from "./consent";

export interface AiConsent {
  at: number;
  target: string;
  targets?: string[];
}

export function aiTarget(input: AiSettings | SharedLlmConfigV1): string {
  const settings = "mode" in input ? input : resolveAiTarget({ ai: input });
  if (!settings) return "";
  return JSON.stringify([settings.mode, settings.mode === "room" ? settings.roomId : settings.baseUrl, settings.model]);
}

export function hasAiConsent(data: { consent?: unknown; aiConsent?: AiConsent; settings: AiConfiguration }, taskId?: AiTaskId): boolean {
  const consent = data.aiConsent;
  if (!currentConsent(data.consent) || !consent || !Number.isFinite(consent.at) || consent.at <= 0) return false;
  const approved = (target: AiTarget | undefined) => !!target
    && (consent.target === aiTarget(target) || consent.targets?.includes(aiTarget(target)) === true);
  if (taskId) return approved(resolveAiTarget(data.settings, taskId));
  return approved(resolveAiTarget(data.settings)) || AI_TASKS.some(task => approved(resolveAiTarget(data.settings, task.id as AiTaskId)));
}

export function aiTargetRequiresApproval(previous: AiTarget | undefined, next: AiTarget): boolean {
  return !previous || aiTarget(previous) !== aiTarget(next) || !!next.apiKey && previous.apiKey !== next.apiKey;
}

export async function confirmAiUse(settings: AiSettings, onConfirm?: () => Promise<boolean>): Promise<boolean> {
  if (settings.mode === "none") return true;
  const destination = settings.mode === "room" ? t("aiSongsAINetworkRoom1", settings.roomId) : settings.baseUrl;
  const items = [t("aiConsentTrackTitlesArtistsAndExistingTags"), t("aiConsentVideoTitlesAndChannelNamesForTitleAnalysis"), t("aiConsentDisplayNamesAndTopTagsForCreatingMixes"), t("aiConsentThePromptYouReviewBeforeComposing"), t("aiConsentTheTextYouEnterForPlaylists"), t("aiConsentLyricsForTranslation")];
  if (settings.mode === "http" && settings.apiKey) items.push(t("aiConsentTheAPIKeyIsAlsoSentForAuthentication"));
  return confirmDialog({ title: t("aiConsentAllowSendingDataToTheAIEndpoint"), confirmLabel: t("aiConsentAllowSendingData"), onConfirm, sections: [
    { title: t("aiSongsRecipient"), items: [destination, t("aiSongsModel1", settings.model || t("aiConsentChosenByTheProvider"))] },
    { title: t("aiSongsDataToSend"), items },
    { title: t("aiSongsPurpose"), items: [t("aiConsentDataIsSentToAnalyzeTitlesFillIn"), t("aiConsentPlaylistAndCompositionReviewEachTime"), t("aiConsentLyricsTranslationPurpose")] },
  ] });
}

export function confirmAiModels(baseUrl: string, onConfirm?: () => Promise<boolean>): Promise<boolean> {
  return confirmDialog({ title: t("aiConsentFetchTheModelList"), confirmLabel: t("aiSongsFetch"), onConfirm, sections: [
    { title: t("aiSongsRecipient"), items: [baseUrl] },
    { title: t("aiSongsDataToSend"), items: [t("aiConsentTheAPIKeyYouEnteredWillBeSent")] },
    { title: t("aiSongsPurpose"), items: [t("aiConsentTheModelListWillBeFetchedAndThe")] },
  ] });
}
