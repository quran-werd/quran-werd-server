/// <reference path="../src/types/express.d.ts" />
import test from "node:test";
import assert from "node:assert/strict";
import type { Response } from "express";
import { sendSuccess, sendError } from "../src/utils/apiResponse";
import {
  mergeRanges,
  addRangeToSurahRanges,
  subtractRangeFromRanges,
} from "../src/utils/mergeRanges";
import {
  SURAH_AYAH_COUNTS,
  getSurahAyahCount,
  validateRange,
} from "../src/utils/quranMetadata";

// ---------- fake express Response ----------
const fakeRes = () => {
  const calls: { status?: number; json?: unknown } = {};
  const res = {
    status(code: number) {
      calls.status = code;
      return res;
    },
    json(body: unknown) {
      calls.json = body;
      return res;
    },
  };
  return { res: res as unknown as Response, calls };
};

test("sendSuccess returns 200 with success/data and no message by default", () => {
  const { res, calls } = fakeRes();
  const returned = sendSuccess(res, { a: 1 });
  assert.equal(returned, res);
  assert.equal(calls.status, 200);
  assert.deepEqual(calls.json, { success: true, data: { a: 1 } });
});

test("sendSuccess includes message and custom status when given", () => {
  const { res, calls } = fakeRes();
  sendSuccess(res, null, "Created", 201);
  assert.equal(calls.status, 201);
  assert.deepEqual(calls.json, { success: true, data: null, message: "Created" });
});

test("sendSuccess omits an empty-string message", () => {
  const { res, calls } = fakeRes();
  sendSuccess(res, [], "");
  assert.deepEqual(calls.json, { success: true, data: [] });
});

test("sendError returns 400 by default and custom status otherwise", () => {
  const a = fakeRes();
  sendError(a.res, "Bad");
  assert.equal(a.calls.status, 400);
  assert.deepEqual(a.calls.json, { success: false, error: "Bad" });

  const b = fakeRes();
  sendError(b.res, "Unauthorized", 401);
  assert.equal(b.calls.status, 401);
  assert.deepEqual(b.calls.json, { success: false, error: "Unauthorized" });
});

// ---------- mergeRanges ----------
test("mergeRanges: empty input returns empty array", () => {
  assert.deepEqual(mergeRanges([]), []);
});

test("mergeRanges: single and single-ayah ranges are kept", () => {
  assert.deepEqual(mergeRanges([{ from: 3, to: 9 }]), [{ from: 3, to: 9 }]);
  assert.deepEqual(mergeRanges([{ from: 5, to: 5 }]), [{ from: 5, to: 5 }]);
});

test("mergeRanges: overlapping ranges are merged", () => {
  assert.deepEqual(
    mergeRanges([{ from: 1, to: 5 }, { from: 3, to: 8 }]),
    [{ from: 1, to: 8 }],
  );
});

test("mergeRanges: adjacent ranges (touching by one ayah) are merged", () => {
  assert.deepEqual(
    mergeRanges([{ from: 1, to: 3 }, { from: 4, to: 6 }]),
    [{ from: 1, to: 6 }],
  );
  assert.deepEqual(
    mergeRanges([{ from: 5, to: 5 }, { from: 6, to: 6 }, { from: 7, to: 7 }]),
    [{ from: 5, to: 7 }],
  );
});

test("mergeRanges: disjoint ranges stay separate", () => {
  assert.deepEqual(
    mergeRanges([{ from: 1, to: 3 }, { from: 5, to: 6 }]),
    [{ from: 1, to: 3 }, { from: 5, to: 6 }],
  );
});

test("mergeRanges: unsorted input is sorted and merged", () => {
  assert.deepEqual(
    mergeRanges([
      { from: 10, to: 12 },
      { from: 1, to: 2 },
      { from: 3, to: 4 },
      { from: 20, to: 20 },
    ]),
    [{ from: 1, to: 4 }, { from: 10, to: 12 }, { from: 20, to: 20 }],
  );
});

test("mergeRanges: contained range does not shrink the outer range", () => {
  assert.deepEqual(
    mergeRanges([{ from: 1, to: 20 }, { from: 5, to: 6 }]),
    [{ from: 1, to: 20 }],
  );
});

test("mergeRanges: duplicates collapse", () => {
  assert.deepEqual(
    mergeRanges([{ from: 2, to: 4 }, { from: 2, to: 4 }]),
    [{ from: 2, to: 4 }],
  );
});

test("mergeRanges: does not mutate the input array or its objects", () => {
  const input = [{ from: 5, to: 6 }, { from: 1, to: 5 }];
  const copy = structuredClone(input);
  mergeRanges(input);
  assert.deepEqual(input, copy);
});

test("addRangeToSurahRanges merges the new range into existing ones", () => {
  assert.deepEqual(
    addRangeToSurahRanges([{ from: 1, to: 3 }, { from: 8, to: 9 }], { from: 4, to: 7 }),
    [{ from: 1, to: 9 }],
  );
  assert.deepEqual(
    addRangeToSurahRanges([], { from: 2, to: 2 }),
    [{ from: 2, to: 2 }],
  );
  assert.deepEqual(
    addRangeToSurahRanges([{ from: 1, to: 3 }], { from: 10, to: 12 }),
    [{ from: 1, to: 3 }, { from: 10, to: 12 }],
  );
});

test("subtractRangeFromRanges: no overlap leaves ranges unchanged", () => {
  assert.deepEqual(
    subtractRangeFromRanges([{ from: 1, to: 5 }], { from: 7, to: 9 }),
    [{ from: 1, to: 5 }],
  );
  assert.deepEqual(
    subtractRangeFromRanges([{ from: 5, to: 8 }], { from: 1, to: 4 }),
    [{ from: 5, to: 8 }],
  );
});

test("subtractRangeFromRanges: removing the middle splits a range", () => {
  assert.deepEqual(
    subtractRangeFromRanges([{ from: 1, to: 10 }], { from: 4, to: 6 }),
    [{ from: 1, to: 3 }, { from: 7, to: 10 }],
  );
});

test("subtractRangeFromRanges: trimming start and end", () => {
  assert.deepEqual(
    subtractRangeFromRanges([{ from: 1, to: 10 }], { from: 1, to: 3 }),
    [{ from: 4, to: 10 }],
  );
  assert.deepEqual(
    subtractRangeFromRanges([{ from: 1, to: 10 }], { from: 8, to: 10 }),
    [{ from: 1, to: 7 }],
  );
});

test("subtractRangeFromRanges: removing the whole range or more deletes it", () => {
  assert.deepEqual(subtractRangeFromRanges([{ from: 3, to: 6 }], { from: 3, to: 6 }), []);
  assert.deepEqual(subtractRangeFromRanges([{ from: 3, to: 6 }], { from: 1, to: 100 }), []);
});

test("subtractRangeFromRanges: single-ayah removal and across several ranges", () => {
  assert.deepEqual(
    subtractRangeFromRanges([{ from: 5, to: 5 }], { from: 5, to: 5 }),
    [],
  );
  assert.deepEqual(
    subtractRangeFromRanges(
      [{ from: 1, to: 5 }, { from: 10, to: 15 }, { from: 20, to: 25 }],
      { from: 3, to: 22 },
    ),
    [{ from: 1, to: 2 }, { from: 23, to: 25 }],
  );
});

// ---------- quranMetadata ----------
test("SURAH_AYAH_COUNTS has all 114 surahs and 6236 ayat", () => {
  const keys = Object.keys(SURAH_AYAH_COUNTS).map(Number).sort((a, b) => a - b);
  assert.equal(keys.length, 114);
  assert.deepEqual(keys, Array.from({ length: 114 }, (_, i) => i + 1));
  const total = Object.values(SURAH_AYAH_COUNTS).reduce((a, b) => a + b, 0);
  assert.equal(total, 6236);
});

test("SURAH_AYAH_COUNTS known boundary values", () => {
  assert.equal(SURAH_AYAH_COUNTS[1], 7);
  assert.equal(SURAH_AYAH_COUNTS[2], 286);
  assert.equal(SURAH_AYAH_COUNTS[108], 3);
  assert.equal(SURAH_AYAH_COUNTS[114], 6);
});

test("getSurahAyahCount returns count or undefined outside 1..114", () => {
  assert.equal(getSurahAyahCount(1), 7);
  assert.equal(getSurahAyahCount(114), 6);
  assert.equal(getSurahAyahCount(0), undefined);
  assert.equal(getSurahAyahCount(115), undefined);
});

test("validateRange accepts valid ranges including full surahs", () => {
  assert.equal(validateRange(1, 1, 7), null);
  assert.equal(validateRange(2, 1, 286), null);
  assert.equal(validateRange(114, 6, 6), null);
  assert.equal(validateRange(2, 255, 255), null);
});

test("validateRange rejects invalid surah numbers", () => {
  for (const s of [0, -1, 115, 1.5, NaN]) {
    assert.equal(validateRange(s, 1, 1), "Invalid surah number");
  }
});

test("validateRange rejects invalid from values", () => {
  for (const f of [0, -3, 1.5, NaN]) {
    assert.equal(validateRange(2, f, 5), "range.from must be >= 1");
  }
});

test("validateRange rejects to < from and non-integer to", () => {
  assert.equal(validateRange(2, 5, 4), "range.from must be less than or equal to range.to");
  assert.equal(validateRange(2, 5, 5.5), "range.from must be less than or equal to range.to");
});

test("validateRange rejects to beyond the surah length", () => {
  assert.equal(validateRange(1, 1, 8), "range.to exceeds total ayahs in this surah");
  assert.equal(validateRange(114, 1, 7), "range.to exceeds total ayahs in this surah");
  assert.equal(validateRange(108, 1, 4), "range.to exceeds total ayahs in this surah");
});
