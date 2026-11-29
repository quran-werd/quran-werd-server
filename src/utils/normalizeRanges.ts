import { Range, buildRangeId } from "../models/Memorization";
import { mergeRanges } from "./mergeRanges";

type StoredRange = { from?: unknown; to?: unknown; rangeId?: unknown };

// Brings one surah's stored ranges into the shape the schema requires:
// numeric, merged (no overlaps or adjacent pieces), sorted, and each with a
// rangeId. Documents written by older code or edited directly in the DB can
// miss rangeId or hold overlapping ranges; saving such a document fails
// Mongoose validation ("ranges.N.M.rangeId: Path `rangeId` is required"),
// which made every add/delete for that user return 400.
export const normalizeSurahRanges = (
  surah: number,
  ranges: StoredRange[] | undefined | null,
): Range[] => {
  const numeric = (ranges || [])
    .map((range) => ({ from: Number(range?.from), to: Number(range?.to) }))
    .filter(
      ({ from, to }) =>
        Number.isInteger(from) && Number.isInteger(to) && from >= 1 && from <= to,
    );

  return mergeRanges(numeric).map(({ from, to }) => ({
    rangeId: buildRangeId(surah, from, to),
    from,
    to,
  }));
};

export const normalizeRangesObject = (
  rangesObj: Record<string, StoredRange[] | undefined | null>,
): Record<string, Range[]> => {
  const result: Record<string, Range[]> = {};
  for (const [surahKey, ranges] of Object.entries(rangesObj)) {
    const surah = Number(surahKey);
    if (!Number.isInteger(surah)) continue;
    const normalized = normalizeSurahRanges(surah, ranges);
    if (normalized.length > 0) {
      result[String(surah)] = normalized;
    }
  }
  return result;
};
