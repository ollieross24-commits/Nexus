import test from "node:test";
import assert from "node:assert/strict";
import { regionOf, autoImportance, assignSlots, skin, hashUnit, FILL_COUNT } from "../shared/anatomy.js";

test("regions", () => {
  assert.deepEqual([100, 90, 89, 70, 69, 0].map(regionOf), ["brainstem", "brainstem", "brain", "brain", "body", "body"]);
});

test("automatic importance", () => {
  const score = (o) => autoImportance({ name: "a", backlinks: 0, links: 0, words: 0, ...o });
  for (const words of [0, 100, 1000, 100000]) assert.ok(score({ words }) >= 10 && score({ words }) <= 40);
  assert.ok(score({ backlinks: 2, words: 300 }) < 70);
  assert.ok(score({ backlinks: 8, words: 300 }) >= 70);
  assert.equal(score({ backlinks: 10000 }), 89);
  for (const name of ["README.md", "index", "CLAUDE.md", "AGENTS", "MEMORY.md", "Start Here", "home"]) {
    assert.ok(score({ name }) >= 75, name);
  }
});

test("slots are ordered and fill from the top", () => {
  const slots = assignSlots([{ path: "b", importance: 10 }, { path: "a", importance: 10 }, { path: "c", importance: 50 }]);
  assert.deepEqual([...slots.keys()], ["c", "a", "b"]);
  assert.equal(slots.get("c"), 0.5 / FILL_COUNT);
});

test("skin and hash", () => {
  assert.deepEqual(skin(0), { coverage: 0, density: 0.1 });
  assert.equal(skin(60).coverage, 0.5);
  assert.equal(skin(2000).density, 1);
  for (let n = 1; n <= 2000; n++) assert.ok(skin(n).density > skin(n - 1).density);
  assert.equal(hashUnit("x"), hashUnit("x"));
  assert.ok(hashUnit("x") >= 0 && hashUnit("x") < 1 && hashUnit("x") !== hashUnit("y"));
});
