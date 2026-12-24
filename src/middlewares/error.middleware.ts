import { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { HttpError } from "../utils/httpError";

export const notFoundHandler = (_req: Request, res: Response) => {
  res.status(404).json({ success: false, error: "Route not found" });
};

type AnyError = {
  name?: string;
  type?: string;
  status?: number;
  statusCode?: number;
  body?: unknown;
  code?: number | string;
};

// Global error handler. Only known, safe messages are returned; everything
// else becomes a generic 500 so internal/Mongoose/driver details never leak.
export const errorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  if (res.headersSent) {
    return next(err);
  }

  const e = (err ?? {}) as AnyError;

  if (err instanceof HttpError) {
    return res.status(err.status).json({ success: false, error: err.message });
  }

  if (e.type === "entity.too.large" || e.status === 413 || e.statusCode === 413) {
    return res
      .status(413)
      .json({ success: false, error: "Request body is too large" });
  }

  if (
    err instanceof SyntaxError &&
    (e.status === 400 || e.statusCode === 400) &&
    "body" in e
  ) {
    return res
      .status(400)
      .json({ success: false, error: "Invalid JSON in request body" });
  }

  if (e.type === "entity.parse.failed") {
    return res
      .status(400)
      .json({ success: false, error: "Invalid JSON in request body" });
  }

  if (e.type === "encoding.unsupported" || e.type === "charset.unsupported") {
    return res
      .status(415)
      .json({ success: false, error: "Unsupported request encoding" });
  }

  if (err instanceof mongoose.Error.ValidationError || e.name === "ValidationError") {
    return res.status(400).json({ success: false, error: "Validation failed" });
  }

  if (err instanceof mongoose.Error.CastError || e.name === "CastError") {
    return res.status(400).json({ success: false, error: "Invalid value" });
  }

  if (e.code === 11000 || e.code === 11001) {
    return res.status(409).json({ success: false, error: "Duplicate value" });
  }

  // body-parser errors such as malformed bodies carry a 4xx status.
  const status = e.status ?? e.statusCode;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return res.status(status).json({ success: false, error: "Bad request" });
  }

  console.error(
    "Unhandled error:",
    err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  );
  return res
    .status(500)
    .json({ success: false, error: "Internal server error" });
};
