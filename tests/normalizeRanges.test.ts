import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Memorization from "../src/models/Memorization";
import {
  normalizeRangesObject,
  normalizeSurahRanges,
} from "../src/utils/normalizeRanges";
import { subtractRangeFromRanges } from "../src/utils/mergeRanges";

// Shape of a document written by older code / edited by hand: no rangeId and
// overlapping, unmerged pieces.
const legacyRanges = {
  "1": [{ from: 1, to: 7 }],
  "2": [
    { from: 1, to: 16 },
    { from: 6, to: 16 },
    { from: 75, to: 79 },
    { from: 81, to: 126 },
  ],
};

test("legacy ranges without rangeId fail Memorization validation (the 400 on delete)", () => {
  const doc = new Memorization({
    userId: new mongoose.Types.ObjectId(),
    ranges: legacyRanges,
  });
  const error = doc.validateSync();
  assert.ok(error, "expected a validation error");
  assert.match(String(error), /rangeId: Path `rangeId` is required/);
});

test("normalized ranges pass validation", () => {
  const doc = new Memorization({
    userId: new mongoose.Types.ObjectId(),
    ranges: normalizeRangesObject(legacyRanges),
  });
  assert.equal(doc.validateSync(), undefined);
});

test("normalizeSurahRanges merges overlaps and adds rangeId", () => {
  assert.deepEqual(normalizeSurahRanges(2, legacyRanges["2"]), [
    { rangeId: "2:1:16", from: 1, to: 16 },
    { rangeId: "2:75:79", from: 75, to: 79 },
    { rangeId: "2:81:126", from: 81, to: 126 },
  ]);
});

test("normalizeSurahRanges merges adjacent ranges, coerces numbers, drops junk", () => {
  assert.deepEqual(
    normalizeSurahRanges(2, [
      { from: "6", to: "16" },
      { from: 1, to: 5 },
      { from: 20, to: 10 },
      { from: null, to: 3 },
    ]),
    [{ rangeId: "2:1:16", from: 1, to: 16 }],
  );
});

test("normalizeRangesObject drops empty surahs and keeps valid ones", () => {
  assert.deepEqual(normalizeRangesObject({ "1": [], "3": [{ from: 1, to: 2 }] }), {
    "3": [{ rangeId: "3:1:2", from: 1, to: 2 }],
  });
});

test("deleting 6–16 from normalized legacy data leaves 1–5", () => {
  const normalized = normalizeSurahRanges(2, legacyRanges["2"]).map(
    ({ from, to }) => ({ from, to }),
  );
  assert.deepEqual(subtractRangeFromRanges(normalized, { from: 6, to: 16 }), [
    { from: 1, to: 5 },
    { from: 75, to: 79 },
    { from: 81, to: 126 },
  ]);
});
