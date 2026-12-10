import { localizedMessage as t } from "../shared/localized-message";
import { AiConsentRequiredError } from "../shared/ai-errors";
import { AppError, appErrorReply } from "../shared/app-error";
import type { Track } from "../core/types";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import { resolveAiTarget } from "../shared/ai-config";
import type { AiSongDashboardRequest, AiSongInternalRequest, AiSongOffscreenRequest, AiSongReply } from "../shared/ai-song-messages";
import { aiSongTrack, AI_SONG_ID, MAX_GLOBAL_AI_SONG_BYTES, emptyAiSongs, parseAiSong } from "../shared/ai-songs";
import type { AiSong, AiSongs } from "../shared/ai-songs";
import type { LocalData } from "../shared/storage";

interface Deps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  ensureOffscreen(): Promise<void>;
  save(patch: Partial<LocalData>): Promise<void>;
  isCurrent(): number;
  play(track: Track): Promise<void>;
  remove(id: string): Promise<void>;
  send(request: AiSongOffscreenRequest): Promise<AiSongReply | undefined>;
}

function title(value: unknown): string {
  if (typeof value !== "string" || value.length > 80 || !value.trim()) throw new AppError("errAiSongTitleLength");
  return value.trim();
}

export function songReferencePatch(data: LocalData, songs: AiSongs): Partial<LocalData> {
  const refresh = (track: Track) => {
    const id = track.localAudioId;
    if (!id) return track;
    const song = songs.items[id];
    if (!song) return songs.deleted[id] === undefined ? track : undefined;
    const current = aiSongTrack(song);
    return track.title === current.title && track.artist === current.artist ? track : { ...track, ...current };
  };
  const updated = (tracks: Track[]) => tracks.map(refresh).filter((track): track is Track => track !== undefined);
  const patch: Partial<LocalData> = {};
  const library = data.library.flatMap(entry => {
    const track = refresh(entry.track);
    return track ? [track === entry.track ? entry : { ...entry, track, shared: false }] : [];
  });
  if (library.length !== data.library.length || library.some((entry, i) => entry !== data.library[i])) patch.library = library;
  const playlists = Object.values(data.playlists.items).map(item => {
    const tracks = updated(item.tracks);
    return tracks.length === item.tracks.length && tracks.every((track, i) => track === item.tracks[i]) ? item
      : { ...item, tracks, updatedAt: Math.max(Date.now(), item.updatedAt + 1) };
  });
  if (playlists.some(item => item !== data.playlists.items[item.id])) {
    patch.playlists = { ...data.playlists, items: Object.fromEntries(playlists.map(item => [item.id, item])) };
  }
  const queue = data.player.queue.map(track => refresh(track) ?? track);
  if (queue.some((track, i) => track !== data.player.queue[i])) patch.player = { ...data.player, queue };
  return patch;
}

export function createAiSongManager(deps: Deps) {
  const { run, getData, save, send } = deps;
  const songs = () => getData().aiSongs ?? emptyAiSongs();
  const copy = () => ({ items: { ...songs().items }, deleted: { ...songs().deleted } });
  const success = { ok: true } as const;
  const cancelled = () => new AppError("errAiCompositionCancelled");
  let active: { id: string; cancelled: boolean } | undefined;

  async function update(next: AiSongs) {
    await save({ aiSongs: next, ...songReferencePatch(getData(), next) });
  }

  async function remove(song: AiSong) {
    const next = copy();
    delete next.items[song.id];
    next.deleted[song.id] = Math.max(Date.now(), song.updatedAt + 1);
    await deps.remove(song.id);
    await update(next);
  }

  async function insert(song: AiSong, reoffer = false) {
    const next = copy();
    const existing = next.items[song.id];
    if (existing && !existing.source) return existing;
    if (existing?.source && song.source) {
      if (existing.source.did !== song.source.did || existing.source.title === song.title) return existing;
      const title = existing.title === existing.source.title ? song.title : existing.title;
      song = { ...existing, title, source: song.source, updatedAt: Math.max(song.updatedAt, existing.updatedAt + 1) };
    }
    if (song.source && next.deleted[song.id] !== undefined && !reoffer) return undefined;
    song = { ...song, updatedAt: Math.max(song.updatedAt, (next.deleted[song.id] ?? -1) + 1) };
    delete next.deleted[song.id];
    next.items[song.id] = song;
    await update(next);
    return song;
  }

  function requireConnection(expected?: { consentTarget?: string; aiRevision?: string }): string {
    const data = getData();
    const resolved = resolveAiTarget(data.settings, "composition");
    if (!resolved || !hasAiConsent(data, "composition")) throw new AiConsentRequiredError();
    const target = aiTarget(resolved);
    if (expected?.consentTarget !== undefined && expected.consentTarget !== target
      || expected?.aiRevision !== undefined && expected.aiRevision !== data.settings.ai.updatedAt) throw cancelled();
    return target;
  }

  const stopActive = () => {
    if (!active) return;
    active.cancelled = true;
    void send({ target: "offscreen", type: "ai-song-cancel", requestId: active.id }).catch(() => {});
  };

  async function compose(message: Extract<AiSongDashboardRequest, { type: "ai-song-compose" }>): Promise<AiSongReply> {
    if (active) throw new AppError("errAiCompositionInProgress");
    if (typeof message.prompt !== "string" || !message.prompt.trim() || message.prompt.length > 500) {
      throw new AppError("errAiPromptLength");
    }
    if (typeof message.model !== "string" || !message.model.trim() || message.model.length > 200) {
      throw new AppError("errAiCompositionModelRequired");
    }
    if (message.requestId !== undefined && (typeof message.requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(message.requestId))) {
      throw new AppError("errAiCompositionInvalidRequest");
    }
    const request = { id: message.requestId ?? crypto.randomUUID(), cancelled: false };
    active = request;
    const heartbeat = setInterval(() => { void chrome.storage.local.get("aiConsent").catch(() => {}); }, 20_000);
    try {
      const plan = await run(async () => {
        const target = requireConnection(message);
        const revision = getData().settings.ai.updatedAt;
        await deps.ensureOffscreen();
        if (requireConnection({ consentTarget: target, aiRevision: revision }) !== target) throw cancelled();
        return { target, revision, generation: deps.isCurrent() };
      });
      if (request.cancelled || requireConnection({ consentTarget: plan.target, aiRevision: plan.revision }) !== plan.target) throw cancelled();
      const reply = await send({ target: "offscreen", type: "ai-song-compose", requestId: request.id,
        prompt: message.prompt.trim(), model: message.model.trim(), consentTarget: plan.target,
        ...(plan.revision !== undefined ? { aiRevision: plan.revision } : {}) });
      if (request.cancelled) throw cancelled();
      if (reply?.ok === false) return reply;
      return run(async () => {
        if (request.cancelled || deps.isCurrent() !== plan.generation
          || requireConnection({ consentTarget: plan.target, aiRevision: plan.revision }) !== plan.target) throw cancelled();
        const candidate = reply?.song && {
          ...reply.song,
          title: typeof reply.song.title === "string" && reply.song.title.trim() ? reply.song.title : t("aiSongUntitled"),
        };
        const song = candidate && parseAiSong(candidate, candidate.id);
        if (!song || song.source) throw new AppError("errAiSongSaveFailed");
        return { ...success, song: await insert(song) };
      });
    } finally {
      clearInterval(heartbeat);
      if (active === request) active = undefined;
    }
  }

  return {
    stopActive,
    async dashboard(message: AiSongDashboardRequest): Promise<AiSongReply> {
      if (message.type === "ai-song-cancel") { stopActive(); return success; }
      if (message.type === "ai-song-compose") return compose(message);
      if (message.type === "ai-song-models") {
        const plan = await run(async () => {
          const target = requireConnection(message);
          const revision = getData().settings.ai.updatedAt;
          await deps.ensureOffscreen();
          if (requireConnection({ consentTarget: target, aiRevision: revision }) !== target) throw cancelled();
          return { target, revision };
        });
        requireConnection({ consentTarget: plan.target, aiRevision: plan.revision });
        return await send({ target: "offscreen", type: "ai-song-models", consentTarget: plan.target,
          aiRevision: plan.revision }) ?? appErrorReply(undefined, "errAiSongModelsFailed");
      }
      if (!("id" in message) || typeof message.id !== "string" || !AI_SONG_ID.test(message.id)) throw new AppError("errAiSongInvalidTrack");
      const id = message.id;
      const delivery = await run(async () => {
        const song = songs().items[id];
        if (!song) throw new AppError("errAiSongNotFound");
        if (message.type === "ai-song-play") await deps.play(aiSongTrack(song));
        if (message.type === "ai-song-add-library" && !getData().library.some(entry => entry.track.localAudioId === id)) {
          const entry = { track: aiSongTrack(song), liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: Date.now() };
          await save({ library: [...getData().library, entry] });
        }
        if (message.type === "ai-song-delete") { await remove(song); return song.visibility === "friends" ? "ai-song-revoke" : undefined; }
        if (message.type === "ai-song-global-share") {
          if (typeof message.globalShare !== "boolean") throw new AppError("errAiSongInvalidVisibility");
          if (message.globalShare && (getData().consent?.global !== "share" || song.source || song.bytes > MAX_GLOBAL_AI_SONG_BYTES)) {
            throw new AppError("errAiSongGlobalUnavailable");
          }
          if (message.globalShare === (song.globalShare === true)) return;
          const next = copy();
          const updated: AiSong = { ...song, updatedAt: Math.max(Date.now(), song.updatedAt + 1) };
          if (message.globalShare) updated.globalShare = true;
          else delete updated.globalShare;
          next.items[id] = updated;
          await update(next);
          return;
        }
        if (message.type === "ai-song-rename" || message.type === "ai-song-visibility") {
          const next = copy();
          const updated = { ...song, updatedAt: Math.max(Date.now(), song.updatedAt + 1) };
          if (message.type === "ai-song-rename") updated.title = title(message.title);
          else {
            if (message.visibility !== "friends" && message.visibility !== "private") throw new AppError("errAiSongInvalidVisibility");
            if (message.visibility === "friends") {
              if (!hasAiConsent(getData())) throw new AiConsentRequiredError();
              if (song.source) throw new AppError("errAiSongReshareForbidden");
            }
            updated.visibility = message.visibility;
          }
          next.items[id] = updated;
          await update(next);
          if (updated.visibility === "friends" && hasAiConsent(getData())) return "ai-song-share";
          if (song.visibility === "friends" && updated.visibility === "private") return "ai-song-revoke";
        }
      });
      if (delivery) void send({ target: "offscreen", type: delivery, id }).catch(() => {});
      return success;
    },
    async internal(message: AiSongInternalRequest): Promise<AiSongReply> {
      return run(async () => {
        if (message.type === "ai-song-backup") {
          if (JSON.stringify(message.backup) !== JSON.stringify(getData().aiSongBackup ?? {})) await save({ aiSongBackup: message.backup });
        } else if (message.type === "ai-song-received") {
          const song = message.song && parseAiSong(message.song, message.song.id);
          if (!song?.source || !hasAiConsent(getData()) || !getData().friendState.friends.some(friend => friend.did === song.source!.did)) {
            throw new AppError("errAiSongUnverifiedFriend");
          }
          await insert(song, message.reoffer === true);
        } else {
          const song = songs().items[message.id];
          if (song?.source?.did === message.did) await remove(song);
        }
        return success;
      });
    },
  };
}
