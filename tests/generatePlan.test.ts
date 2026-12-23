/// <reference path="../src/types/express.d.ts" />
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { generateAwrad } from "../src/utils/generatePlan";
import { initQuranMaps, AYAH_MAP, PAGE_MAP } from "../src/services/quran.service";

before(async () => {
  await initQuranMaps();
});

const pagesOf = (surah: number, from: number, to: number) => {
  const s = new Set<number>();
  for (let a = from; a <= to; a++) s.add(AYAH_MAP[`${surah}:${a}`].page);
  return s.size;
};

test("generateAwrad: empty ranges produce no awrad", () => {
  assert.deepEqual(generateAwrad([], 3), []);
});

test("generateAwrad: dailyCapacity < 1 throws", () => {
  assert.throws(() => generateAwrad([{ surah: 1, from: 1, to: 7 }], 0), /at least 1/);
  assert.throws(() => generateAwrad([], -2), /at least 1/);
});

test("generateAwrad: a surah on one page is a single werd", () => {
  assert.deepEqual(generateAwrad([{ surah: 1, from: 1, to: 7 }], 1), [
    { order: 1, surah: 1, range: { from: 1, to: 7 } },
  ]);
  assert.deepEqual(generateAwrad([{ surah: 114, from: 1, to: 6 }], 5), [
    { order: 1, surah: 114, range: { from: 1, to: 6 } },
  ]);
});

test("generateAwrad: capacity 1 splits a full surah into one werd per page", () => {
  const awrad = generateAwrad([{ surah: 2, from: 1, to: 286 }], 1);
  assert.equal(awrad.length, pagesOf(2, 1, 286));
  assert.equal(awrad[0].range.from, 1);
  assert.equal(awrad[awrad.length - 1].range.to, 286);
  awrad.forEach((w, i) => {
    assert.equal(w.order, i + 1);
    assert.equal(w.surah, 2);
    if (i > 0) assert.equal(w.range.from, awrad[i - 1].range.to + 1);
  });
});

test("generateAwrad: each werd covers at most dailyCapacity pages and the awrad tile the range", () => {
  for (const capacity of [1, 2, 3, 5, 10]) {
    const awrad = generateAwrad([{ surah: 2, from: 1, to: 286 }], capacity);
    assert.equal(awrad.length, Math.ceil(pagesOf(2, 1, 286) / capacity));
    for (const w of awrad) {
      assert.ok(pagesOf(2, w.range.from, w.range.to) <= capacity);
    }
    for (let i = 1; i < awrad.length; i++) {
      assert.equal(awrad[i].range.from, awrad[i - 1].range.to + 1);
    }
  }
});

test("generateAwrad: capacity larger than the range gives one werd", () => {
  const awrad = generateAwrad([{ surah: 2, from: 1, to: 286 }], 1000);
  assert.deepEqual(awrad, [{ order: 1, surah: 2, range: { from: 1, to: 286 } }]);
});

test("generateAwrad: partial range starts and ends exactly at from/to", () => {
  const awrad = generateAwrad([{ surah: 2, from: 3, to: 40 }], 1);
  assert.equal(awrad[0].range.from, 3);
  assert.equal(awrad[awrad.length - 1].range.to, 40);
  assert.equal(awrad.length, pagesOf(2, 3, 40));
});

test("generateAwrad: single ayah range", () => {
  assert.deepEqual(generateAwrad([{ surah: 2, from: 255, to: 255 }], 1), [
    { order: 1, surah: 2, range: { from: 255, to: 255 } },
  ]);
});

test("generateAwrad: multiple surahs keep input order and continuous ordering; awrad never cross surahs", () => {
  const awrad = generateAwrad(
    [
      { surah: 114, from: 1, to: 6 },
      { surah: 112, from: 1, to: 4 },
      { surah: 2, from: 1, to: 20 },
    ],
    1,
  );
  awrad.forEach((w, i) => assert.equal(w.order, i + 1));
  const surahSeq = awrad.map((w) => w.surah);
  const firstIdx = (s: number) => surahSeq.indexOf(s);
  assert.ok(firstIdx(114) < firstIdx(112) && firstIdx(112) < firstIdx(2));
  // grouping: all awrad of a surah are contiguous in this input (each surah appears once)
  for (const s of [114, 112, 2]) {
    const idx = surahSeq.map((x, i) => (x === s ? i : -1)).filter((i) => i >= 0);
    assert.equal(idx[idx.length - 1] - idx[0] + 1, idx.length);
  }
});

test("generateAwrad: batches restart for each input range (no sharing across ranges)", () => {
  const a = generateAwrad([{ surah: 112, from: 1, to: 4 }], 5);
  const b = generateAwrad([{ surah: 113, from: 1, to: 5 }], 5);
  const both = generateAwrad(
    [
      { surah: 112, from: 1, to: 4 },
      { surah: 113, from: 1, to: 5 },
    ],
    5,
  );
  assert.equal(both.length, a.length + b.length);
});

test("generateAwrad: unknown ayah throws a metadata error", () => {
  assert.throws(() => generateAwrad([{ surah: 1, from: 1, to: 99 }], 1), /No page/);
  assert.throws(() => generateAwrad([{ surah: 200, from: 1, to: 1 }], 1), /No page metadata/);
});

test("PAGE_MAP sanity: pages referenced by awrad exist", () => {
  const awrad = generateAwrad([{ surah: 3, from: 1, to: 200 }], 2);
  for (const w of awrad) {
    const page = AYAH_MAP[`3:${w.range.from}`].page;
    assert.ok(PAGE_MAP[page].some((r) => r.surah === 3));
  }
});
