// Pure and browser-safe: the server and the page both import this.

export const byRank = (a, b) => b.importance - a.importance || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// Room in the brain and brainstem. The top ranks fill the brain, the next the brainstem, all others the body.
export const brainRoom = (total) => Math.max(40, Math.round(total * 0.12));
export const stemRoom = (total) => Math.max(12, Math.round(total * 0.04));

/** rank counts from 0, highest importance first. */
export const regionOf = (rank, total) =>
  rank < brainRoom(total) ? "brain" : rank < brainRoom(total) + stemRoom(total) ? "brainstem" : "body";

/** The rank a note would have among `notes` if it scored `importance`. */
export function rankOf(notes, path, importance) {
  const me = { path, importance };
  return notes.reduce((n, other) => n + (other.path !== path && byRank(other, me) < 0 ? 1 : 0), 0);
}

// The body fills in passes, each from the crown to the feet and twice as fine as the one before.
export const FIRST_PASS = 96;

/** rank among the body notes -> its pass, the places in that pass, and how far down the skin area it sits (0..1). */
export function bodyPlace(rank) {
  let pass = 0, size = FIRST_PASS, index = rank;
  while (index >= size) { index -= size; size *= 2; pass++; }
  return { pass, size, at: (index + 0.5) / size };
}

const HOME = /^(readme|index|claude|agents|memory|start[ _-]*here|home)$/i;

// Capped below 90, so a note scored 90 to 100 by hand outranks every automatic score.
export function autoImportance({ name = "", backlinks = 0, links = 0, words = 0 }) {
  const bulk = Math.min(14, 3 * Math.log2(1 + words / 50)) + Math.min(8, 2 * Math.log2(1 + links));
  let score = 12 + bulk + 16 * Math.log2(1 + backlinks);
  if (HOME.test(name.replace(/\.md$/i, ""))) score = Math.max(score, 75 + Math.min(14, backlinks));
  return Math.min(89, Math.round(score));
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
