import express from "express";
import {
  addRanges,
  deleteRange,
  getMemorizations,
} from "../controllers/memorization/memorization.controller";
import { jwtAuth } from "../middlewares/auth.middleware";
import { asyncHandler } from "../utils/asyncHandler";

const memorizationRouter = express.Router();

memorizationRouter.get("/", asyncHandler(jwtAuth), asyncHandler(getMemorizations));
memorizationRouter.post("/ranges", asyncHandler(jwtAuth), asyncHandler(addRanges));
memorizationRouter.delete(
  "/range/:surah/:from/:to",
  asyncHandler(jwtAuth),
  asyncHandler(deleteRange)
);

export default memorizationRouter;
