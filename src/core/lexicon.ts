import { lookupTagPosition, resolveTag } from "./tag-vocabulary";
import type { Vec3 } from "./types";

/**
 * 好み空間の 3 軸。
 * X: エネルギー (穏やか -1 ↔ +1 激しい)
 * Y: ムード (暗い・切ない -1 ↔ +1 明るい)
 * Z: サウンド (アコースティック -1 ↔ +1 エレクトロニック)
 */
export const AXIS_LABELS = ["エネルギー", "ムード", "サウンド"] as const;

/** 各部分の最も具体的な一致を取り、複合名では解決できた座標の平均を返す。 */
export function lookupGenre(tag: string): Vec3 | undefined {
  const resolved = resolveTag(tag);
  const positions: Readonly<Vec3>[] = [];
  for (const part of resolved.parts?.map(({ resolution }) => resolution) ?? [resolved]) {
    for (const name of part.direct) {
      const position = lookupTagPosition(name);
      if (!position) continue;
      positions.push(position);
      break;
    }
  }
  if (!positions.length) return undefined;
  return [0, 1, 2].map((axis) => positions.reduce((sum, position) => sum + position[axis], 0) / positions.length) as Vec3;
}
