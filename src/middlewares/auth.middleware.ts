import { NextFunction, Request, Response } from "express";
import { verifyAccessToken } from "../services/jwt.service";
import { sendError } from "../utils/apiResponse";
import User from "../models/User";

// Strict "Bearer <token>": the scheme "Bearer" (case-insensitive, as RFC 6750
// allows), one space, one non-empty token, and nothing else.
const parseBearerToken = (header: string | undefined): string | null => {
  if (!header) return null;
  const parts = header.trim().split(" ");
  if (parts.length !== 2) return null;
  const [scheme, token] = parts;
  if (scheme.toLowerCase() !== "bearer" || !token) return null;
  return token;
};

export const jwtAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const token = parseBearerToken(req.header("Authorization"));

  if (!token) {
    return sendError(res, "Unauthorized", 401);
  }

  const payload = verifyAccessToken(token);

  if (!payload || typeof payload.user_id !== "string") {
    return sendError(res, "Unauthorized", 401);
  }

  try {
    const user = await User.findById(payload.user_id)
      .select("tokenVersion")
      .lean();
    // Unknown/deleted user, or a token issued before the last logout.
    if (!user || (user.tokenVersion ?? 0) !== (payload.tv ?? 0)) {
      return sendError(res, "Unauthorized", 401);
    }
  } catch (error) {
    // Malformed id: treat as unauthorized. Real DB errors are server errors.
    if ((error as { name?: string })?.name === "CastError") {
      return sendError(res, "Unauthorized", 401);
    }
    return sendError(res, "Internal server error", 500);
  }

  req.user_id = payload.user_id;
  next();
};
