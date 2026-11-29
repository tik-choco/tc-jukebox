import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { resolveDir: root, contents: `
    export { FEATURE_DIM } from "./src/core/constants";
    export { cosine, trackVectorForDimension } from "./src/core/features";
    export { TAG_VOCABULARY } from "./src/core/tag-vocabulary-data";
    export { resolveTag } from "./src/core/tag-vocabulary";
  ` },
  bundle: true, format: "esm", platform: "node", write: false,
});
const {
  FEATURE_DIM, cosine, trackVectorForDimension, TAG_VOCABULARY, resolveTag,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

const args = process.argv.slice(2);
const dimensions = [...new Set([FEATURE_DIM, ...args.map(Number)])];
if (args.some(arg => !/^\d+$/.test(arg)) || dimensions.some(dim => !Number.isSafeInteger(dim) || dim < 1 || dim > 65_536)) {
  console.error("Usage: node scripts/tag-collisions.mjs [dimension ...] (1–65536)");
  process.exit(1);
}

const names = TAG_VOCABULARY.map(({ name }) => name);
const parents = new Map(TAG_VOCABULARY.map(({ name, parent }) => [name, parent]));
const related = (a, b) => {
  const parentA = parents.get(a);
  const parentB = parents.get(b);
  return parentA === b || parentB === a || (parentA !== undefined && parentA === parentB);
};
const pairs = names.flatMap((a, i) => names.slice(i + 1).filter(b => !related(a, b)).map(b => [a, b]));

// Treat each resolved name as a separate axis to calculate the collision-free baseline.
const deepHouse = new Map(resolveTag("deep house").matched.map(({ name, weight }) => [name, weight]));
const house = new Map(resolveTag("house").matched.map(({ name, weight }) => [name, weight]));
const axes = [...new Set([...deepHouse.keys(), ...house.keys()])];
const ideal = cosine(axes.map(name => deepHouse.get(name) ?? 0), axes.map(name => house.get(name) ?? 0));
const rate = count => `${count}/${pairs.length} = ${(100 * count / pairs.length).toFixed(2)}%`;

console.log(`canonical tags: ${names.length}, pairs excluding direct parents and siblings: ${pairs.length}`);
for (const dimension of dimensions) {
  const vectors = new Map(names.map(name => [name, trackVectorForDimension({ tags: [name], artist: "" }, dimension)]));
  let over = 0;
  let nonzero = 0;
  let max = -1;
  let example;
  for (const [a, b] of pairs) {
    const value = cosine(vectors.get(a), vectors.get(b));
    const magnitude = Math.abs(value);
    if (magnitude >= 0.3) over++;
    if (magnitude > 1e-9) nonzero++;
    if (magnitude > max) {
      max = magnitude;
      example = `${a} vs ${b}, cos=${value.toFixed(4)}`;
    }
  }
  console.log(`dim=${dimension}: |cos| >= 0.3: ${rate(over)}; nonzero (|cos| > 1e-9): ${rate(nonzero)}`);
  console.log(`  max |cos|: ${max.toFixed(4)} (${example})`);
  console.log(`  deep house vs house: ${cosine(vectors.get("deep house"), vectors.get("house")).toFixed(4)} (collision-free: ${ideal.toFixed(4)})`);
}
