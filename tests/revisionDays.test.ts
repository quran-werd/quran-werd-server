import test, { before } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_REVISION_DAYS,
  normalizeStoredRevisionDays,
  parseRevisionDays,
} from "../src/utils/revisionDays";
import { generateAwrad } from "../src/utils/generatePlan";
import { initQuranMaps } from "../src/services/quran.service";

// Loads the committed offline cache (src/data/quranMaps.mushaf2.cache.json).
before(async () => {
  await initQuranMaps();
});

test("parseRevisionDays sorts and de-duplicates", () => {
  assert.deepEqual(parseRevisionDays([3, 1, 3, 6]), [1, 3, 6]);
});

test("parseRevisionDays rejects empty, non-array and out-of-range values", () => {
  for (const bad of [[], "1,2", null, {}, [7], [-1], [1.5], ["1"], [1, null]]) {
    assert.throws(() => parseRevisionDays(bad), /revisionDays/);
  }
});

test("normalizeStoredRevisionDays: legacy plans revise every day", () => {
  assert.deepEqual(normalizeStoredRevisionDays(undefined), [...ALL_REVISION_DAYS]);
  assert.deepEqual(normalizeStoredRevisionDays([]), [...ALL_REVISION_DAYS]);
  assert.deepEqual(normalizeStoredRevisionDays([9, "x"]), [...ALL_REVISION_DAYS]);
  assert.deepEqual(normalizeStoredRevisionDays([5, 1]), [1, 5]);
});

test("generateAwrad groups exactly dailyCapacity pages per werd (no days input)", () => {
  const ranges = [{ surah: 2, from: 1, to: 286 }];
  const pages = generateAwrad(ranges, 1).length; // one page per werd
  assert.ok(pages > 3);
  assert.equal(generateAwrad(ranges, 2).length, Math.ceil(pages / 2));
  assert.equal(generateAwrad(ranges, 3).length, Math.ceil(pages / 3));
});
