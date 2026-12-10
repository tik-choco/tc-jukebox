import type { RecommendationReason } from "../core/types";
import { localizedMessage as t } from "./localized-message";

/** Format structured or legacy stored recommendation reasons in the active UI locale. */
export function formatRecommendationReason(reason: RecommendationReason): string {
  if (typeof reason === "string") return reason;
  switch (reason.type) {
    case "peer-likes":
      return reason.count === 1 ? t("recReasonPeerLikesOne") : t("recReasonPeerLikes", reason.count);
    case "similar-peer": {
      const label = reason.name || t("dashboardAnonymousPeer", reason.peerId.slice(0, 8));
      return t("recReasonSimilarPeer", label);
    }
    case "shared-tags":
      return t("recReasonTags", reason.tags.join(", "));
    case "friend-liked":
      return reason.name.trim() ? t("recReasonFriendLiked", reason.name) : t("dashboardRecommendationReason");
  }
}
