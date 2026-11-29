import type { AiMessage } from "../shared/ai-config";
import { hasAiConsent } from "../shared/ai-consent";
import type { MixDashboardRequest } from "../shared/messages";
import { buildMixPrompt, cleanMixText, parseMixResponse } from "../shared/mix-selection-ai";
import type { MixAiResponse } from "../shared/mix-selection-ai";
import { buildMixCandidates, selectMixTracks } from "../shared/mix-selection";
import type { MixMember } from "../shared/mix-selection";
import { hasRemovedMixMembers, MIX_COUNTS } from "../shared/mixes";
import type { Mix } from "../shared/mixes";
import type { LocalData } from "../shared/storage";
import { publicMusicLibrary } from "../shared/ai-songs";

interface MixDeps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  getGeneration(): number;
  save(patch: Partial<LocalData>): Promise<void>;
  requestAi(messages: AiMessage[], parse: (content: string) => MixAiResponse | undefined, isValid: () => boolean): Promise<MixAiResponse | undefined>;
}

function getMembers(data: LocalData, requested: string[]): MixMember[] {
  const members: MixMember[] = [{ id: "self", name: data.settings.displayName, library: publicMusicLibrary(data.library) }];
  if (!Array.isArray(requested) || requested.length < 2 || !requested.includes("self") || new Set(requested).size !== requested.length) {
    throw new Error("自分とフレンドを 1 人以上選んでください。");
  }
  for (const id of requested) {
    if (id === "self") continue;
    const friend = data.friendState.friends.find(item => item.did === id);
    if (!friend) throw new Error("解除されたメンバーを含むため、ミックスを作成できません。");
    members.push({ id: friend.did, name: friend.name, library: data.friendState.libraries[friend.did]?.tracks ?? [] });
  }
  return members;
}

function nextMixName(mixes: Mix[]): string {
  const names = new Set(mixes.map(mix => mix.name));
  let number = 1;
  while (names.has(`フレンドミックス ${number}`)) number++;
  return `フレンドミックス ${number}`;
}

export function createMixManager(deps: MixDeps) {
  const { run, getData, getGeneration, save, requestAi } = deps;
  const findMix = (id: string) => getData().mixes.find(mix => mix.id === id);

  function requireMix(id: string): Mix {
    const mix = findMix(id);
    if (!mix) throw new Error("ミックスが見つかりませんでした。");
    return mix;
  }

  async function generate(request: Extract<MixDashboardRequest, { type: "mix-create" | "mix-remake" }>): Promise<void> {
    const plan = await run(async () => {
      const data = getData();
      const previous = request.type === "mix-remake" ? requireMix(request.id) : undefined;
      const count = request.type === "mix-create" ? request.count : data.mixTracks[request.id]?.count;
      if (count === undefined || !MIX_COUNTS.includes(count)) throw new Error("曲数を 20、30、50 の中から選んでください。");
      const members = getMembers(data, request.type === "mix-create" ? request.members : previous!.members);
      return { members, count, previous, generation: getGeneration(), ai: hasAiConsent(data, "mix") };
    });
    const { members, count, previous } = plan;
    const candidates = buildMixCandidates(members);
    if (!candidates.length) throw new Error("選んだメンバーのライブラリに候補曲がありません。");
    const target = Math.min(count, candidates.length);
    const id = previous?.id ?? crypto.randomUUID();
    const draft: Mix = { id, name: "", createdAt: previous?.createdAt ?? Date.now(), members: members.map(member => member.id), trackKeys: [], ai: false };
    const isCurrent = () => getGeneration() === plan.generation
      && (!previous || findMix(id)?.trackKeys === previous.trackKeys)
      && !hasRemovedMixMembers(draft, getData().friendState.friends);
    const reply = plan.ai ? await requestAi(
      [{ role: "user", content: buildMixPrompt(candidates, members, target) }],
      content => parseMixResponse(content, candidates, target), isCurrent,
    ) : undefined;
    const seed = reply?.order ?? [];
    const ordered = selectMixTracks(candidates, members, target, seed);
    if (!ordered.length) throw new Error("ミックスの候補曲を選べませんでした。");
    const trackKeys = ordered.map(candidate => candidate.key);
    const tracks = Object.fromEntries(ordered.map(candidate => [candidate.key, candidate.track]));

    await run(async () => {
      if (!isCurrent()) throw new Error("ミックスまたはメンバーが変更されました。もう一度お試しください。");
      const data = getData();
      const mix: Mix = {
        ...draft, trackKeys, ai: seed.length > 0,
        name: findMix(id)?.name || (seed.length ? reply?.title : "") || nextMixName(data.mixes),
        ...(seed.length && reply?.description ? { description: reply.description } : {}),
      };
      await save({
        mixes: previous ? data.mixes.map(item => item.id === id ? mix : item) : [...data.mixes, mix],
        mixTracks: { ...data.mixTracks, [id]: { count, tracks } },
      });
    });
  }

  async function handle(request: MixDashboardRequest): Promise<void> {
    if (request.type === "mix-create" || request.type === "mix-remake") return generate(request);
    await run(async () => {
      const mix = requireMix(request.id);
      const { mixes, mixTracks } = getData();
      if (request.type === "mix-rename") {
        const name = cleanMixText(request.name, 40);
        if (!name) throw new Error("ミックス名を入力してください。");
        await save({ mixes: mixes.map(item => item === mix ? { ...mix, name } : item) });
      } else {
        const snapshots = { ...mixTracks };
        delete snapshots[mix.id];
        await save({ mixes: mixes.filter(item => item !== mix), mixTracks: snapshots });
      }
    });
  }

  return { handle };
}
