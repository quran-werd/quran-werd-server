import express from "express";
import {
  complete,
  generateRevisionPlan,
  getCurrent,
  getRevisionPlan,
  updateCapacity,
} from "../controllers/revisionPlan/revisionPlan.controller";
import { jwtAuth } from "../middlewares/auth.middleware";
import { asyncHandler } from "../utils/asyncHandler";

const revisionPlanRouter = express.Router();

revisionPlanRouter.get("/", asyncHandler(jwtAuth), asyncHandler(getRevisionPlan));
revisionPlanRouter.post("/generate", asyncHandler(jwtAuth), asyncHandler(generateRevisionPlan));
revisionPlanRouter.put("/capacity", asyncHandler(jwtAuth), asyncHandler(updateCapacity));
revisionPlanRouter.get("/current", asyncHandler(jwtAuth), asyncHandler(getCurrent));
revisionPlanRouter.post("/complete", asyncHandler(jwtAuth), asyncHandler(complete));

export default revisionPlanRouter;
