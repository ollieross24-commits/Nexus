import test from "node:test";
import assert from "node:assert/strict";
import { regionOf, rankOf, byRank, brainRoom, stemRoom, bodyPlace, autoImportance, hashUnit, FIRST_PASS } from "../shared/anatomy.js";

const count = (total) => {
  const out = { brain: 0, brainstem: 0, body: 0 };
  for (let r = 0; r < total; r++) out[regionOf(r, total)]++;
  return out;
};

test("the brain fills first, then the brainstem, then the body", () => {
  assert.deepEqual(count(30), { brain: 30, brainstem: 0, body: 0 });
  assert.deepEqual(count(50), { brain: 40, brainstem: 10, body: 0 });
  assert.deepEqual(count(53), { brain: 40, brainstem: 12, body: 1 });
  assert.deepEqual([brainRoom(5000), stemRoom(5000)], [600, 200]);
});

test("rank is by importance, then path", () => {
  const notes = [{ path: "b", importance: 10 }, { path: "a", importance: 10 }, { path: "c", importance: 50 }];
  assert.deepEqual([...notes].sort(byRank).map((n) => n.path), ["c", "a", "b"]);
  assert.deepEqual(notes.map((n) => rankOf(notes, n.path, n.importance)), [2, 1, 0]);
  assert.equal(rankOf(notes, "b", 100), 0);
});

test("the body fills from the top in passes, each twice as fine", () => {
  assert.deepEqual(bodyPlace(0), { pass: 0, size: FIRST_PASS, at: 0.5 / FIRST_PASS });
  assert.equal(bodyPlace(FIRST_PASS - 1).at, 1 - 0.5 / FIRST_PASS);
  assert.deepEqual(bodyPlace(FIRST_PASS), { pass: 1, size: FIRST_PASS * 2, at: 0.25 / FIRST_PASS });
  assert.equal(bodyPlace(FIRST_PASS * 3).pass, 2);
  for (let r = 1; r < FIRST_PASS; r++) assert.ok(bodyPlace(r).at > bodyPlace(r - 1).at);
});

test("automatic importance", () => {
  const score = (o) => autoImportance({ name: "a", backlinks: 0, links: 0, words: 0, ...o });
  for (const words of [0, 100, 1000, 100000]) assert.ok(score({ words }) >= 10 && score({ words }) <= 40);
  assert.ok(score({ backlinks: 2, words: 300 }) < score({ backlinks: 8, words: 300 }));
  assert.equal(score({ backlinks: 10000 }), 89);
  for (const name of ["README.md", "index", "CLAUDE.md", "AGENTS", "MEMORY.md", "Start Here", "home"]) {
    assert.ok(score({ name }) >= 75, name);
  }
});

test("hash", () => {
  assert.equal(hashUnit("x"), hashUnit("x"));
  assert.ok(hashUnit("x") >= 0 && hashUnit("x") < 1 && hashUnit("x") !== hashUnit("y"));
});
