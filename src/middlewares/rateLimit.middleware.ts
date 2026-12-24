import { rateLimit } from "express-rate-limit";

// Limits are per client IP (the real IP thanks to "trust proxy").
// During tests the limiters are skipped unless RATE_LIMIT_TEST=true, so the
// normal endpoint tests can make as many requests as they like; the dedicated
// rate-limit test turns them on with small limits.
const skipInTests = () =>
  process.env.NODE_ENV === "test" && process.env.RATE_LIMIT_TEST !== "true";

const envInt = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

const FIFTEEN_MINUTES = 15 * 60 * 1000;

export const apiLimiter = rateLimit({
  windowMs: FIFTEEN_MINUTES,
  limit: () => envInt("RATE_LIMIT_MAX", 300),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipInTests,
  handler: (_req, res) => {
    res
      .status(429)
      .json({ success: false, error: "Too many requests, please try again later" });
  },
});

export const authLimiter = rateLimit({
  windowMs: FIFTEEN_MINUTES,
  limit: () => envInt("AUTH_RATE_LIMIT_MAX", 20),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: skipInTests,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: "Too many login attempts, please try again later",
    });
  },
});
