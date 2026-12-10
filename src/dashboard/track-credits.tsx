import { useEffect, useState } from "preact/hooks";
import { localizedMessage as t, type MessageKey } from "../shared/localized-message";
import type { CreditRole, TrackCredits } from "../shared/metadata";
import type { DashboardRequest, TrackCreditsResult } from "../shared/messages";

type CreditsRequest = Extract<DashboardRequest, { type: "track-credits" }>;
export type CreditsView =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; credits: TrackCredits }
  | { status: "failed" }
  /** Fetched with no credits: the row no longer shows the credits section. */
  | { status: "empty" };

const ROLE_KEYS: Record<CreditRole, MessageKey> = {
  lyricist: "creditRoleLyricist", composer: "creditRoleComposer", writer: "creditRoleWriter",
  arranger: "creditRoleArranger", producer: "creditRoleProducer",
};
const IDLE: CreditsView = { status: "idle" };

/** Keeps the credits state per library track so it survives row re-renders. Nothing is fetched until a row is opened. */
export function createCreditsStore(request: (message: CreditsRequest) => Promise<TrackCreditsResult | undefined> = message => chrome.runtime.sendMessage(message)) {
  const views = new Map<string, CreditsView>();
  const listeners = new Set<() => void>();
  // Replies to requests sent before a reset are dropped.
  let epoch = 0;
  const get = (trackId: string) => views.get(trackId) ?? IDLE;
  const set = (trackId: string, view: CreditsView) => {
    views.set(trackId, view);
    for (const listener of listeners) listener();
  };
  const result = (credits: TrackCredits): CreditsView => credits.length ? { status: "loaded", credits } : { status: "empty" };
  return {
    get,
    /** Forgets every row, for example after erasing data or a change of consent. */
    reset() {
      epoch++;
      views.clear();
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Requests the credits when the row is opened for the first time, or again after a failure. */
    async open(trackId: string) {
      const status = get(trackId).status;
      if (status !== "idle" && status !== "failed") return;
      const started = epoch;
      set(trackId, { status: "loading" });
      let view: CreditsView;
      try {
        const reply = await request({ target: "background", type: "track-credits", trackId });
        view = reply?.ok ? result(reply.credits) : { status: "failed" };
      } catch {
        view = { status: "failed" };
      }
      if (started === epoch) set(trackId, view);
    },
    /** Updates a row from credits that are already saved, for example after "Fill in track info". Never sends a lookup. */
    async refreshCached(trackId: string) {
      if (get(trackId).status === "loading") return;
      const started = epoch;
      try {
        const reply = await request({ target: "background", type: "track-credits", trackId, cachedOnly: true });
        // A result that is not saved is still the latest answer when it names someone.
        if (started === epoch && reply?.ok && (reply.complete || reply.credits.length > 0) && get(trackId).status !== "loading") set(trackId, result(reply.credits));
      } catch {
        // The row keeps its state and asks again when opened.
      }
    },
  };
}
export type CreditsStore = ReturnType<typeof createCreditsStore>;

export function TrackCreditsDetails({ store, trackId }: { store: CreditsStore; trackId: string }) {
  const [view, setView] = useState(() => store.get(trackId));
  useEffect(() => {
    setView(store.get(trackId));
    return store.subscribe(() => setView(store.get(trackId)));
  }, [store, trackId]);
  if (view.status === "empty") return null;
  return <details class="track-credits" onToggle={event => { if (event.currentTarget.open) void store.open(trackId); }}>
    <summary>{t("dashboardCredits")}</summary>
    {view.status === "loading" && <p class="track-credits-status" role="status">{t("dashboardCreditsLoading")}</p>}
    {view.status === "failed" && <p class="track-credits-status" role="alert">{t("dashboardCreditsFailed")}</p>}
    {view.status === "loaded" && <dl>{view.credits.map(({ role, names }) => <div key={role}>
      <dt>{t(ROLE_KEYS[role])}</dt><dd>{names.join(t("dashboardCreditsSeparator"))}</dd>
    </div>)}</dl>}
  </details>;
}
