import Memorization, { Range, buildRangeId } from "../models/Memorization";
import {
  addRangeToSurahRanges,
  subtractRangeFromRanges,
} from "../utils/mergeRanges";
import { normalizeRangesObject } from "../utils/normalizeRanges";
import { validateRange } from "../utils/quranMetadata";

export type MemorizationData = {
  ranges: Record<string, Range[]>;
};

const rangesMapToObject = (
  ranges: Map<string, Range[]> | Record<string, Range[]>,
): Record<string, Range[]> => {
  if (ranges instanceof Map) {
    const obj: Record<string, Range[]> = {};
    ranges.forEach((value, key) => {
      obj[key] = value;
    });
    return obj;
  }
  return { ...ranges };
};

const toMemorizationData = (doc: {
  ranges: Map<string, Range[]> | Record<string, Range[]>;
}): MemorizationData => ({
  ranges: normalizeRangesObject(rangesMapToObject(doc.ranges)),
});

const toUniqueRanges = (
  surah: number,
  ranges: Array<{ from: number; to: number }>,
): Range[] => {
  const seen = new Set<string>();

  return ranges.reduce<Range[]>((unique, range) => {
    const rangeId = buildRangeId(surah, range.from, range.to);
    if (seen.has(rangeId)) {
      return unique;
    }

    seen.add(rangeId);
    unique.push({ rangeId, from: range.from, to: range.to });
    return unique;
  }, []);
};

const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: number }).code === 11000;

/** Atomic get-or-create: concurrent requests for a new user never hit E11000. */
export const getOrCreateMemorization = async (userId: string) => {
  try {
    return await Memorization.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId, ranges: {} } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const doc = await Memorization.findOne({ userId });
    if (!doc) throw error;
    return doc;
  }
};

const MAX_WRITE_ATTEMPTS = 5;

export class ConcurrentModificationError extends Error {
  constructor() {
    super("Memorization was modified concurrently; please retry");
    this.name = "ConcurrentModificationError";
  }
}

/**
 * Read-modify-write with optimistic concurrency: the update only applies if
 * the document version is still the one that was read, otherwise the change
 * is recomputed on the fresh document. Prevents lost updates when two
 * requests edit the same user's ranges at the same time.
 */
const updateRangesWithRetry = async <T>(
  userId: string,
  compute: (
    rangesObj: Record<string, Range[]>,
  ) => { rangesObj: Record<string, Range[]>; write: boolean; result: T },
): Promise<T> => {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const doc = await getOrCreateMemorization(userId);
    const rangesObj = normalizeRangesObject(rangesMapToObject(doc.ranges));
    const { rangesObj: next, write, result } = compute(rangesObj);
    if (!write) return result;

    const version = (doc as unknown as { __v?: number }).__v;
    const versionFilter =
      typeof version === "number"
        ? { __v: version }
        : { __v: { $exists: false } };

    const updated = await Memorization.findOneAndUpdate(
      { _id: doc._id, ...versionFilter },
      { $set: { ranges: next }, $inc: { __v: 1 } },
      { returnDocument: "after" }
    );
    if (updated) return result;
  }
  throw new ConcurrentModificationError();
};

export const getMemorizations = async (
  userId: string,
): Promise<MemorizationData> => {
  const doc = await getOrCreateMemorization(userId);
  return toMemorizationData(doc as Parameters<typeof toMemorizationData>[0]);
};

export type RangeInput = {
  surah: number;
  from: number;
  to: number;
};

export type AddRangeResult = RangeInput & { merged: boolean };

const totalAyahCount = (rangesObj: Record<string, Range[]>): number =>
  Object.values(rangesObj).reduce(
    (sum, surahRanges) =>
      sum + surahRanges.reduce((s, r) => s + (r.to - r.from + 1), 0),
    0,
  );

export const addRanges = async (
  userId: string,
  ranges: RangeInput[],
): Promise<{
  ranges: Record<string, Range[]>;
  results: AddRangeResult[];
  changed: boolean;
}> => {
  ranges.forEach(({ surah, from, to }, index) => {
    const validationError = validateRange(surah, from, to);
    if (validationError) {
      throw new Error(
        `ranges[${index}] (surah ${surah}, ${from}–${to}): ${validationError}`,
      );
    }
  });

  return updateRangesWithRetry(userId, (rangesObj) => {
    const beforeAyahCount = totalAyahCount(rangesObj);
    const results: AddRangeResult[] = [];

    for (const { surah, from, to } of ranges) {
      const surahKey = String(surah);
      const existing = (rangesObj[surahKey] || []).map(({ from: rangeFrom, to: rangeTo }) => ({
        from: rangeFrom,
        to: rangeTo,
      }));
      const beforeCount = existing.length;
      const mergedRanges = addRangeToSurahRanges(existing, { from, to });
      const merged = mergedRanges.length < beforeCount + 1;

      rangesObj[surahKey] = toUniqueRanges(surah, mergedRanges);
      results.push({ surah, from, to, merged });
    }

    const changed = totalAyahCount(rangesObj) > beforeAyahCount;
    // Saved unconditionally before, keep that behaviour.
    return {
      rangesObj,
      write: true,
      result: { ranges: rangesObj, results, changed },
    };
  });
};

export type DeleteRangeResult = RangeInput;

export const deleteRange = async (
  userId: string,
  surah: number,
  from: number,
  to: number,
): Promise<{
  ranges: Record<string, Range[]>;
  results: DeleteRangeResult[];
  changed: boolean;
}> => {
  const validationError = validateRange(surah, from, to);
  if (validationError) {
    throw new Error(validationError);
  }

  return updateRangesWithRetry(userId, (rangesObj) => {
    const surahKey = String(surah);
    const existing = rangesObj[surahKey] || [];
    const updated = subtractRangeFromRanges(
      existing.map(({ from: rangeFrom, to: rangeTo }) => ({
        from: rangeFrom,
        to: rangeTo,
      })),
      { from, to },
    );

    const existingAyahCount = existing.reduce(
      (sum, range) => sum + (range.to - range.from + 1),
      0,
    );
    const updatedAyahCount = updated.reduce(
      (sum, range) => sum + (range.to - range.from + 1),
      0,
    );
    const changed = updatedAyahCount < existingAyahCount;
    const results: DeleteRangeResult[] = [{ surah, from, to }];

    if (changed) {
      if (updated.length === 0) {
        delete rangesObj[surahKey];
      } else {
        rangesObj[surahKey] = toUniqueRanges(surah, updated);
      }
    }

    return {
      rangesObj,
      write: changed,
      result: { ranges: rangesObj, results, changed },
    };
  });
};

export const getAllRangesFlat = (
  ranges: Record<string, Range[]>,
): Array<{ surah: number; from: number; to: number }> => {
  const result: Array<{ surah: number; from: number; to: number }> = [];
  for (const [surahKey, surahRanges] of Object.entries(ranges)) {
    const surah = Number(surahKey);
    for (const range of surahRanges) {
      result.push({ surah, from: range.from, to: range.to });
    }
  }
  return result.sort((a, b) => a.surah - b.surah || a.from - b.from);
};
