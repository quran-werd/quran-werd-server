import express from "express";
import { deleteMe, googleAuth, getMe, logout, updateMe } from "../controllers/auth/auth.controller";
import { jwtAuth } from "../middlewares/auth.middleware";
import { authLimiter } from "../middlewares/rateLimit.middleware";
import { asyncHandler } from "../utils/asyncHandler";

const authRouter = express.Router();

authRouter.post("/google", authLimiter, asyncHandler(googleAuth));
authRouter.post("/logout", asyncHandler(jwtAuth), asyncHandler(logout));
authRouter.get("/me", asyncHandler(jwtAuth), asyncHandler(getMe));
authRouter.patch("/me", asyncHandler(jwtAuth), asyncHandler(updateMe));

authRouter.delete("/me", asyncHandler(jwtAuth), asyncHandler(deleteMe));

export default authRouter;
