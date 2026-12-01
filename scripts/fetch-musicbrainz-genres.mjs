import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Curated genre names. Parent choices and coordinates are project data.
// Only genre names are imported, excluding user tags, associations and ratings.
const parents = {
  "acid house": "house", "afro house": "house", "electro house": "house",
  "future house": "house", "progressive house": "house", "tech house": "house",
  "tropical house": "house", "minimal techno": "techno", "detroit techno": "techno",
  "acid techno": "techno", "industrial techno": "techno", "psytrance": "trance",
  "progressive trance": "trance", "uplifting trance": "trance", "goa trance": "trance",
  "liquid funk": "drum and bass", "neurofunk": "drum and bass", "jungle": "drum and bass",
  "brostep": "dubstep", "chillstep": "dubstep", "melodic dubstep": "dubstep",
  "breakbeat": "electronic", "uk garage": "electronic", "electro": "electronic",
  "electroclash": "electronic", "hardstyle": "electronic", "hardcore techno": "electronic",
  "gabber": "hardcore techno", "happy hardcore": "hardcore techno", "j-core": "hardcore techno",
  "breakcore": "electronic", "trip hop": "downtempo",
  "dark ambient": "ambient", "space ambient": "ambient", "drone": "ambient",
  "psybient": "ambient", "new age": undefined, "dungeon synth": "ambient",
  "death metal": "metal", "black metal": "metal", "doom metal": "metal",
  "power metal": "metal", "thrash metal": "metal", "progressive metal": "metal",
  "symphonic metal": "metal", "folk metal": "metal", "nu metal": "metal",
  "deathcore": "metalcore", "melodic death metal": "metal", "sludge metal": "metal",
  "alternative rock": "rock", "progressive rock": "rock", "psychedelic rock": "rock",
  "garage rock": "rock", "glam rock": "rock", "blues rock": "rock",
  "folk rock": "rock", "art rock": "rock", "surf rock": "rock", "soft rock": "rock",
  "post-punk": "punk", "hardcore punk": "punk", "ska punk": "punk",
  "post-hardcore": "punk", "melodic hardcore": "punk",
  "noise rock": "rock", "noise pop": "pop", "power pop": "pop",
  "electropop": "pop", "dance-pop": "pop", "baroque pop": "pop",
  "art pop": "pop", "chamber pop": "pop", "folk pop": "pop",
  "bebop": "jazz", "cool jazz": "jazz", "hard bop": "jazz",
  "free jazz": "jazz", "jazz fusion": "jazz", "vocal jazz": "jazz",
  "latin jazz": "jazz", "swing": "jazz", "acid jazz": "jazz",
  "delta blues": "blues", "chicago blues": "blues", "electric blues": "blues",
  "bluegrass": "country", "alt-country": "country", "country rock": "country",
  "americana": "folk", "contemporary folk": "folk", "indie folk": "folk",
  "chamber music": "classical", "choral": "classical", "baroque": "classical",
  "contemporary classical": "classical", "minimalism": "classical",
  "east coast hip hop": "hip hop", "west coast hip hop": "hip hop",
  "alternative hip hop": "hip hop", "boom bap": "hip hop", "conscious hip hop": "hip hop",
  "gangsta rap": "rap", "jazz rap": "rap", "cloud rap": "rap",
  "neo soul": "soul", "contemporary r&b": "r&b", "alternative r&b": "r&b",
  "dancehall": "reggae", "roots reggae": "reggae", "dub": "reggae",
  "ska": undefined, "reggaeton": "latin", "salsa": "latin", "samba": "latin",
  "bachata": "latin", "merengue": "latin", "tango": "latin", "flamenco": undefined,
  "afrobeat": undefined, "afropop": "world", "gospel": undefined,
};

// X energy, Y mood, Z acoustic (-1) to electronic (+1).
const positions = {
  "hardcore techno": [0.95, 0.1, 0.9],
  "doom metal": [0.25, -0.8, -0.2],
  "soft rock": [0.1, 0.25, -0.4],
  "chillstep": [-0.25, 0.2, 0.85],
  "dungeon synth": [-0.65, -0.55, 0.65],
  "acid jazz": [0.35, 0.45, -0.25],
  "jazz fusion": [0.4, 0.2, -0.35],
  "reggaeton": [0.7, 0.55, 0.55],
  "flamenco": [0.05, 0.3, -0.65],
  "afrobeat": [0.05, 0.3, -0.65],
  "gospel": [0.1, 0.45, -0.4],
  "new age": [-0.9, 0, 0.55],
  "ska": [0.6, 0.65, -0.4],
};

const endpoint = "https://musicbrainz.org/ws/2/genre/all?fmt=txt";
export async function fetchGenreCatalog({ fetchImpl = fetch, sleep = delay, now = Date.now } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    let failure;
    try {
      response = await fetchImpl(endpoint, {
        headers: { "User-Agent": "TagVocabularyBuilder/1.0 (https://github.com/tik-choco/tc-jukebox)", Accept: "text/plain" },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return await response.text();
    } catch (error) {
      failure = error;
    }
    if (response && !response.ok) {
      await response.body?.cancel().catch(() => {});
      if (![429, 503].includes(response.status)) throw new Error(`MusicBrainz returned ${response.status}`);
      failure = new Error(`MusicBrainz returned ${response.status}`);
    }
    if (attempt === 2) throw failure;
    const retryAfter = response?.headers.get("retry-after") ?? "0";
    const seconds = Number(retryAfter);
    const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now();
    const retryDelay = Math.max(1100 * 2 ** attempt, wait || 0);
    if (retryDelay > 2 ** 31 - 1) throw new Error("MusicBrainz Retry-After exceeds the supported delay");
    // One request per second maximum, with exponential backoff and Retry-After.
    await sleep(retryDelay);
  }
}

export function generateGenreSource(catalog) {
  const names = new Set(catalog.split(/\r?\n/).filter(Boolean));
  if (names.size < 100 || [...names].some(name => name.includes("<html"))) {
    throw new Error("Unexpected MusicBrainz genre catalog");
  }
  const selected = Object.entries(parents).filter(([name]) => names.has(name))
    .map(([name, parent]) => ({
      name, aliases: [], ...(parent ? { parent } : {}),
      ...(positions[name] ? { position: positions[name] } : {}),
    }));
  const missing = Object.keys(parents).filter(name => !names.has(name));
  const header = "// Generated by scripts/fetch-musicbrainz-genres.mjs.\n"
    + "// Genre names are MusicBrainz core data, CC0. Parents are project-curated.\n"
    + `// Source ${endpoint}\n`;
  return {
    source: header + `export const MUSICBRAINZ_GENRES = ${JSON.stringify(selected, null, 2)} as const;\n`,
    names: names.size, selected: selected.length, missing,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = generateGenreSource(await fetchGenreCatalog());
  await writeFile(new URL("../src/core/tag-vocabulary-musicbrainz.ts", import.meta.url), result.source);
  console.log(`MusicBrainz catalog ${result.names} names, selected ${result.selected} curated genres.`);
  if (result.missing.length) console.log(`Excluded unavailable names: ${result.missing.join(", ")}`);
}
