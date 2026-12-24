import { NextFunction, Request, RequestHandler, Response } from "express";

// Express 4 does not catch rejected promises from async handlers, so an
// unexpected error would crash the process. Forward it to the error handler.
export const asyncHandler =
  (
    fn: (req: Request, res: Response, next: NextFunction) => unknown
  ): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
