import express, { Request, Response } from "express";
import mongoose from "mongoose";
import morgan from "morgan";
import helmet from "helmet";
import authRouter from "./auth.route";
import memorizationRouter from "./memorization.route";
import revisionPlanRouter from "./revisionPlan.route";
import { apiLimiter } from "../middlewares/rateLimit.middleware";
import {
  errorHandler,
  notFoundHandler,
} from "../middlewares/error.middleware";

const app = express();

app.disable("x-powered-by");
// Behind Render's proxy: trust one hop so req.ip is the real client IP.
app.set("trust proxy", 1);
app.use(helmet());

if (process.env.NODE_ENV !== "test") {
  app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
}

// Health probe for Render: before the rate limiter so frequent probes are
// never throttled, and without auth. Reveals only the DB connection state.
app.get("/health", (_req: Request, res: Response) => {
  if (mongoose.connection.readyState === 1) {
    return res.status(200).json({ status: "ok", db: "connected" });
  }
  return res.status(503).json({ status: "error", db: "disconnected" });
});

app.use(express.json({ limit: "50kb" }));
app.use(apiLimiter);

app.get("/", (_request: Request, response: Response) => {
  response.status(200).send("Hello World");
});

app.use("/auth", authRouter);
app.use("/memorizations", memorizationRouter);
app.use("/revision-plan", revisionPlanRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
