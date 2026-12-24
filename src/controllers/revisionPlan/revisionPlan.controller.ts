import { Request, Response } from "express";
import * as RevisionPlanService from "../../services/revisionPlan.service";
import { sendError, sendSuccess } from "../../utils/apiResponse";

/** Total pages in the Mushaf: nobody revises more than that in one day. */
export const MAX_DAILY_CAPACITY = 604;

export const getRevisionPlan = async (req: Request, res: Response) => {
  const plan = await RevisionPlanService.getPlan(req.user_id!);
  if (!plan) {
    return sendError(res, "Plan not found", 404);
  }
  return sendSuccess(res, plan);
};

export const generateRevisionPlan = async (req: Request, res: Response) => {
  const { dailyCapacity, revisionDays } = req.body;
  if (typeof dailyCapacity !== "number") {
    return sendError(res, "dailyCapacity is required", 400);
  }
  if (!Number.isInteger(dailyCapacity) || dailyCapacity < 1) {
    return sendError(res, "dailyCapacity must be a positive integer", 400);
  }
  if (dailyCapacity > MAX_DAILY_CAPACITY) {
    return sendError(
      res,
      `dailyCapacity must be at most ${MAX_DAILY_CAPACITY}`,
      400
    );
  }

  try {
    const plan = await RevisionPlanService.generatePlan(
      req.user_id!,
      dailyCapacity,
      revisionDays
    );
    return sendSuccess(res, plan, "Plan generated successfully");
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === "No memorized ranges found" ||
        error.message.startsWith("revisionDays"))
    ) {
      return sendError(res, error.message, 400);
    }
    // Unexpected errors (e.g. internal metadata errors) go to the global handler.
    throw error;
  }
};

export const updateCapacity = async (req: Request, res: Response) => {
  const { dailyCapacity, revisionDays } = req.body;
  if (typeof dailyCapacity !== "number") {
    return sendError(res, "dailyCapacity is required", 400);
  }
  if (!Number.isInteger(dailyCapacity) || dailyCapacity < 1) {
    return sendError(res, "dailyCapacity must be a positive integer", 400);
  }
  if (dailyCapacity > MAX_DAILY_CAPACITY) {
    return sendError(
      res,
      `dailyCapacity must be at most ${MAX_DAILY_CAPACITY}`,
      400
    );
  }

  try {
    const plan = await RevisionPlanService.updateCapacity(
      req.user_id!,
      dailyCapacity,
      revisionDays
    );
    return sendSuccess(res, plan, "Capacity updated and plan regenerated");
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Plan not found") {
        return sendError(res, error.message, 404);
      }
      if (
        error.message.startsWith("revisionDays") ||
        error.message === "No memorized ranges found"
      ) {
        return sendError(res, error.message, 400);
      }
    }
    throw error;
  }
};

export const getCurrent = async (req: Request, res: Response) => {
  try {
    const data = await RevisionPlanService.getCurrentAndNextWerd(
      req.user_id!
    );
    return sendSuccess(res, data);
  } catch {
    return sendError(res, "Internal server error", 500);
  }
};

export const complete = async (req: Request, res: Response) => {
  const { werdId } = req.body;
  if (!werdId || typeof werdId !== "string") {
    return sendError(res, "werdId is required", 400);
  }

  try {
    const { werd, alreadyCompleted } = await RevisionPlanService.completeWerd(
      req.user_id!,
      werdId
    );
    return sendSuccess(
      res,
      { werd, status: "completed", alreadyCompleted },
      alreadyCompleted ? "Werd already completed" : "Werd marked as completed"
    );
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === "Plan not found" || error.message === "Werd not found")
    ) {
      return sendError(res, error.message, 404);
    }
    throw error;
  }
};
