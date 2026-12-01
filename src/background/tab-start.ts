type StartAttempt = {
  playerId: number;
  previousId?: number;
  windowId?: number;
  activated: boolean;
  activationPending?: boolean;
  stage: "waiting" | "confirmation";
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
};

const FIRST_PLAYBACK_DELAY = 2_500;
const PLAYBACK_CONFIRMATION_TIMEOUT = 5_000;

export type PlaybackOrigin = { id: number; windowId?: number };

export function createTabStart(run: ((task: () => Promise<void>) => void) | undefined, retry: () => void, failed: () => Promise<void>, save: () => Promise<void>) {
  let attempt: StartAttempt | undefined;
  const activations: { tabId: number; windowId: number }[] = [];

  async function persist() {
    await save();
  }

  function schedule(current: StartAttempt) {
    current.timer = setTimeout(() => {
      const check = async () => { if (attempt === current) await resume(current); };
      if (run) run(check);
      else void check();
    }, Math.max(0, current.deadline - Date.now()));
  }

  async function finish() {
    const current = attempt;
    if (!current) return;
    clearTimeout(current.timer);
    try {
      // Respect a tab switch the user made while playback was starting.
      if (current.activated && current.previousId !== undefined) {
        const previousId = current.previousId;
        const player = await chrome.tabs.get(current.playerId);
        const previous = await chrome.tabs.get(previousId);
        if (current.previousId === previousId && player.active && player.windowId === current.windowId && previous.windowId === current.windowId) {
          await chrome.tabs.update(previousId, { active: true });
        }
      }
    } catch { /* Either tab can be closed while the player is starting. */ }
    attempt = undefined;
    await persist();
  }

  // Ownership was relinquished, not playback successfully started. Do not
  // return focus to the originating tab when the user is browsing this one.
  function cancel() {
    clearTimeout(attempt?.timer);
    attempt = undefined;
  }

  async function expire() {
    await finish();
    await failed();
  }

  async function activate(current: StartAttempt) {
    try {
      if (current.previousId !== undefined) {
        const previous = await chrome.tabs.get(current.previousId);
        const player = await chrome.tabs.get(current.playerId);
        if (previous.active && !player.active && previous.windowId === player.windowId) {
          current.windowId = player.windowId;
          current.activated = true;
          await persist();
          await chrome.tabs.update(current.playerId, { active: true });
        }
      }
      retry();
    } catch { /* The source or player tab may have closed. */ }
  }

  async function resume(current: StartAttempt) {
    if (current.stage === "confirmation") return expire();
    current.stage = "confirmation";
    current.deadline = Date.now() + PLAYBACK_CONFIRMATION_TIMEOUT;
    current.activationPending = true;
    await persist();
    await activate(current);
    current.activationPending = false;
    await persist();
    schedule(current);
  }

  return {
    get saved() { return attempt ? { ...attempt, timer: undefined } : null; },
    get pending() { return attempt !== undefined; },
    async stay() { if (attempt) { attempt.previousId = undefined; await persist(); } },
    async start(playerId: number, origin: PlaybackOrigin | undefined, first: boolean, requestedAt: number) {
      const previousId = origin?.id;
      const canActivate = first && previousId !== undefined && previousId !== playerId;
      const delay = canActivate ? FIRST_PLAYBACK_DELAY : PLAYBACK_CONFIRMATION_TIMEOUT;
      const current: StartAttempt = { playerId, previousId, windowId: origin?.windowId, activated: false,
        stage: canActivate ? "waiting" : "confirmation", deadline: requestedAt + delay };
      attempt = current;
      await persist();
      schedule(current);
    },
    async initialize(playerId: number | undefined, currentTabId: (id: number) => number) {
      const { playerTabStart: saved } = await chrome.storage.session.get<{ playerTabStart?: Partial<StartAttempt> | null }>("playerTabStart");
      if (!saved) return;
      if (typeof saved.playerId !== "number" || currentTabId(saved.playerId) !== playerId || !Number.isFinite(saved.deadline)
        || (saved.stage !== "waiting" && saved.stage !== "confirmation") || typeof saved.activated !== "boolean"
        || (saved.previousId !== undefined && !Number.isSafeInteger(saved.previousId))
        || (saved.windowId !== undefined && !Number.isSafeInteger(saved.windowId))) {
        await persist();
        return;
      }
      attempt = { playerId: currentTabId(saved.playerId), previousId: saved.previousId === undefined ? undefined : currentTabId(saved.previousId), windowId: saved.windowId,
        activated: saved.activated, activationPending: saved.activationPending === true, stage: saved.stage, deadline: saved.deadline! };
      if (attempt.activated && attempt.stage === "confirmation" && attempt.previousId !== undefined) {
        const player = await chrome.tabs.get(attempt.playerId).catch(() => undefined);
        const restored = attempt;
        const leftPlayer = activations.some(info => info.windowId === restored.windowId && info.tabId !== restored.playerId);
        if ((!player?.active && !attempt.activationPending) || leftPlayer) attempt.previousId = undefined;
      }
      activations.length = 0;
      if (attempt.activationPending) {
        if (attempt.deadline > Date.now()) await activate(attempt);
        attempt.activationPending = false;
      }
      await persist();
      if (attempt.deadline <= Date.now()) await resume(attempt);
      else schedule(attempt);
    },
    observeReplacement(removedId: number, addedId: number) {
      if (attempt?.playerId === removedId) attempt.playerId = addedId;
      if (attempt?.previousId === removedId) attempt.previousId = addedId;
      for (const info of activations) if (info.tabId === removedId) info.tabId = addedId;
    },
    observeActivation(info: { tabId: number; windowId: number }) {
      activations.push(info);
      if (attempt?.activated && attempt.windowId === info.windowId && attempt.playerId !== info.tabId) attempt.previousId = undefined;
    },
    async activated({ tabId, windowId }: { tabId: number; windowId: number }) {
      activations.length = 0;
      if (attempt?.activated && attempt.playerId !== tabId && attempt.windowId === windowId) {
        attempt.previousId = undefined;
        await persist();
      }
    },
    finish, cancel,
  };
}
