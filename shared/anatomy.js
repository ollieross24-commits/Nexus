// Pure and browser-safe: the server and the page both import this.
export const BRAINSTEM = 90;
export const BRAIN = 70;
export const FILL_COUNT = 120;
export const DENSE_COUNT = 2000;

export const regionOf = (importance) =>
  importance >= BRAINSTEM ? "brainstem" : importance >= BRAIN ? "brain" : "body";

const HOME = /^(readme|index|claude|agents|memory|start[ _-]*here|home)$/i;

export function autoImportance({ name = "", backlinks = 0, links = 0, words = 0 }) {
  const bulk = Math.min(14, 3 * Math.log2(1 + words / 50)) + Math.min(8, 2 * Math.log2(1 + links));
  let score = 12 + bulk + 16 * Math.log2(1 + backlinks);
  if (HOME.test(name.replace(/\.md$/i, ""))) score = Math.max(score, 75 + Math.min(14, backlinks));
  return Math.min(89, Math.round(score));
}

export function assignSlots(bodyNotes) {
  const sorted = [...bodyNotes].sort(
    (a, b) => b.importance - a.importance || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  const size = Math.max(sorted.length, FILL_COUNT);
  return new Map(sorted.map((note, rank) => [note.path, (rank + 0.5) / size]));
}

export function skin(bodyCount) {
  return {
    coverage: Math.min(1, bodyCount / FILL_COUNT),
    density: 0.1 + 0.9 * Math.sqrt(Math.min(1, bodyCount / DENSE_COUNT)),
  };
}

// FNV-1a
export function hashUnit(string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < string.length; i++) hash = Math.imul(hash ^ string.charCodeAt(i), 0x01000193);
  // Mix the bits, or names that differ only at the end land side by side.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000;
}
