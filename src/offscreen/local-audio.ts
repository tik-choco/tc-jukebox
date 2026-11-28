import type { LocalAudioEvent, LocalAudioRequest } from "../shared/local-audio";
import { getAiSong } from "./ai-song-store";
import { createVaultParts } from "./vault-parts";
import { validateAiAudio } from "../shared/ai-song-response";

export function createLocalAudio(
  notify: (event: LocalAudioEvent) => void,
  read = async (id: string) => {
    const song = await getAiSong(id);
    if (!song) throw new Error("曲が見つかりません。");
    const bytes = await createVaultParts().read(song.partId);
    if (!bytes || bytes.byteLength !== song.bytes || validateAiAudio(bytes) !== song.mime) throw new Error("音声データを読み込めませんでした。");
    return new Blob([new Uint8Array(bytes)], { type: song.mime });
  },
  makeAudio = () => new Audio(),
  isValidId = (id: string) => /^ai:[a-f0-9]{64}$/.test(id),
) {
  let audio: HTMLAudioElement | undefined;
  let url: string | undefined;
  let generation = 0;
  let id = "";
  let revision = 0;
  let wantsPlay = false;
  let position = 0;
  function stop() {
    revision++;
    if (audio) {
      const previous = audio;
      audio = undefined;
      previous.pause();
      previous.removeAttribute("src");
      previous.load();
    }
    if (url) URL.revokeObjectURL(url);
    url = undefined;
  }
  function state() {
    if (!audio) return;
    notify({ target: "background", type: "local-audio-event", generation, id, event: "state",
      position: Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0,
      duration: Number.isFinite(audio.duration) ? Math.max(0, audio.duration) : 0,
      playing: !audio.paused && !audio.ended, ended: audio.ended });
  }
  async function play(current: HTMLAudioElement) {
    try { await current.play(); }
    catch {
      if (audio === current) notify({ target: "background", type: "local-audio-event", generation, id, event: "blocked" });
    }
  }
  return {
    get media() { return audio; },
    stop,
    async command(message: LocalAudioRequest, readAudio = read): Promise<void> {
      if (!Number.isSafeInteger(message.generation) || message.generation < generation) return;
      if (message.cmd === "stop") { generation = message.generation; stop(); return; }
      if (message.cmd === "load") {
        if (!isValidId(message.id)) throw new Error("曲の識別子が不正です。");
        stop();
        generation = message.generation;
        id = message.id;
        wantsPlay = message.playing;
        position = message.position;
        const token = revision;
        const blob = await readAudio(id);
        if (token !== revision) return;
        const current = makeAudio();
        audio = current;
        current.volume = Math.max(0, Math.min(100, message.volume)) / 100;
        current.muted = message.muted;
        for (const event of ["timeupdate", "play", "pause", "ended", "durationchange"]) {
          current.addEventListener(event, () => { if (audio === current) state(); });
        }
        current.addEventListener("error", () => {
          if (audio === current) notify({ target: "background", type: "local-audio-event", generation, id, event: "error" });
        });
        current.addEventListener("loadedmetadata", () => {
          if (audio !== current) return;
          current.currentTime = Math.max(0, Math.min(position, Number.isFinite(current.duration) ? current.duration : position));
          if (wantsPlay) void play(current);
          else state();
        }, { once: true });
        url = URL.createObjectURL(blob);
        current.src = url;
        current.load();
        return;
      }
      if (!audio) throw new Error("音声を読み直してください。");
      if (message.generation !== generation) return;
      if (message.cmd === "play") { wantsPlay = true; await play(audio); }
      if (message.cmd === "pause") { wantsPlay = false; audio.pause(); }
      if (message.cmd === "seek" && Number.isFinite(message.value)) {
        position = Math.max(0, Math.min(message.value!, Number.isFinite(audio.duration) ? audio.duration : message.value!));
        audio.currentTime = position;
      }
      if (message.cmd === "volume" && Number.isFinite(message.value)) audio.volume = Math.max(0, Math.min(100, message.value!)) / 100;
      if (message.cmd === "mute") audio.muted = Boolean(message.value);
      state();
    },
  };
}
