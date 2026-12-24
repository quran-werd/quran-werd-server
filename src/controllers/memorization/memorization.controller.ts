import { Request, Response } from "express";
import * as MemorizationService from "../../services/memorization.service";
import {
  resyncIncompleteAfterMemorizationAdd,
  resyncIncompleteAfterMemorizationDelete,
} from "../../services/revisionPlan.service";
import { sendError, sendSuccess } from "../../utils/apiResponse";

export const getMemorizations = async (req: Request, res: Response) => {
  try {
    const data = await MemorizationService.getMemorizations(req.user_id!);
    return sendSuccess(res, data);
  } catch {
    return sendError(res, "Internal server error", 500);
  }
};

// Messages thrown by validateRange(); safe, user-facing sentences.
const RANGE_VALIDATION_MESSAGES = new Set([
  "Invalid surah number",
  "range.from must be >= 1",
  "range.from must be less than or equal to range.to",
  "range.to exceeds total ayahs in this surah",
]);

// addRanges prefixes each message with "ranges[i] (surah S, F-T): ".
const isRangeValidationMessage = (message: string): boolean =>
  [...RANGE_VALIDATION_MESSAGES].some((m) => message.endsWith(m));

export const MAX_RANGES_PER_REQUEST = 200;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const addRangesHandler = async (req: Request, res: Response) => {
  const ranges: unknown = req.body?.ranges;

  if (!Array.isArray(ranges) || ranges.length === 0) {
    return sendError(res, "ranges must be a non-empty array", 400);
  }
  if (ranges.length > MAX_RANGES_PER_REQUEST) {
    return sendError(
      res,
      `ranges must contain at most ${MAX_RANGES_PER_REQUEST} items`,
      400
    );
  }

  for (let index = 0; index < ranges.length; index++) {
    const entry: unknown = ranges[index];
    if (!isPlainObject(entry)) {
      return sendError(
        res,
        `ranges[${index}]: must be an object with surah, from, and to`,
        400
      );
    }
    const { surah, from, to } = entry;
    if (
      typeof surah !== "number" ||
      typeof from !== "number" ||
      typeof to !== "number"
    ) {
      return sendError(
        res,
        `ranges[${index}]: surah, from, and to must be numbers`,
        400
      );
    }
  }

  try {
    const {
      ranges: updatedRanges,
      results,
      changed,
    } = await MemorizationService.addRanges(req.user_id!, ranges);

    let planRegenerated = false;
    let planSyncFailed = false;
    if (changed) {
      try {
        planRegenerated = await resyncIncompleteAfterMemorizationAdd(req.user_id!);
      } catch (error) {
        // The ranges are already saved; report the stale plan instead of
        // failing the whole request or pretending the plan is in sync.
        planSyncFailed = true;
        console.error(
          "Revision plan resync after memorization add failed:",
          error instanceof Error ? error.name + ": " + error.message : String(error)
        );
      }
    }

    return sendSuccess(
      res,
      {
        ranges: updatedRanges,
        results,
        changed,
        planRegenerated,
        ...(planSyncFailed ? { planSyncFailed: true } : {}),
      },
      "Ranges added successfully"
    );
  } catch (error) {
    // Only our own range validation errors are safe to return as 400.
    if (error instanceof Error && isRangeValidationMessage(error.message)) {
      return sendError(res, error.message, 400);
    }
    throw error;
  }
};

// Express 4 does not catch rejected promises from async handlers; an
// unexpected error (e.g. a malformed body) would crash the whole process.
export const addRanges = async (req: Request, res: Response) => {
  try {
    return await addRangesHandler(req, res);
  } catch {
    return sendError(res, "Internal server error", 500);
  }
};

export const deleteRange = async (req: Request, res: Response) => {
  const surah = Number(req.params.surah);
  const from = Number(req.params.from);
  const to = Number(req.params.to);

  if (Number.isNaN(surah) || Number.isNaN(from) || Number.isNaN(to)) {
    return sendError(res, "Invalid range parameters", 400);
  }

  try {
    const {
      ranges: updatedRanges,
      results,
      changed,
    } = await MemorizationService.deleteRange(req.user_id!, surah, from, to);

    let planRegenerated = false;
    let planSyncFailed = false;
    if (changed) {
      try {
        planRegenerated = await resyncIncompleteAfterMemorizationDelete(
          req.user_id!,
          surah,
          from,
          to
        );
      } catch (error) {
        planSyncFailed = true;
        console.error(
          "Revision plan resync after memorization delete failed:",
          error instanceof Error ? error.name + ": " + error.message : String(error)
        );
      }
    }

    return sendSuccess(
      res,
      {
        ranges: updatedRanges,
        results,
        changed,
        planRegenerated,
        ...(planSyncFailed ? { planSyncFailed: true } : {}),
      },
      "Range deleted successfully"
    );
  } catch (error) {
    if (error instanceof Error && RANGE_VALIDATION_MESSAGES.has(error.message)) {
      return sendError(res, error.message, 400);
    }
    throw error;
  }
};
