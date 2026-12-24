/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";
import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import mongoose from "mongoose";
import { startTestDb, type TestDb } from "./helpers/testDb";
import { startHttpServer, mockGoogleToken, type TestServer } from "./helpers/http";
import app from "../src/routes";
import User from "../src/models/User";
import * as AuthService from "../src/services/auth.service";
import { asyncHandler } from "../src/utils/asyncHandler";
import { HttpError } from "../src/utils/httpError";
import { errorHandler, notFoundHandler } from "../src/middlewares/error.middleware";

let db: TestDb;
let srv: TestServer;

before(async () => {
  db = await startTestDb();
  srv = await startHttpServer(app);
  await User.init();
});
after(async () => {
  await srv.close();
  await db.stop();
});

const signUp = async (googleId: string) => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId, email: googleId + "@example.com", name: googleId }) },
  });
  assert.equal(res.status, 200);
  return res.body.data as { token: string; user: { _id: string } };
};

test("helmet security headers are present and x-powered-by is absent", async () => {
  const res = await srv.request("GET", "/");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-powered-by"), null);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.ok(res.headers.get("strict-transport-security"));
  assert.ok(res.headers.get("content-security-policy"));
});

test("trust proxy is configured to 1", () => {
  assert.equal(app.get("trust proxy"), 1);
});

test("malformed JSON returns 400 JSON without parser internals", async () => {
  const res = await srv.request("POST", "/auth/google", { rawBody: "{not json" });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { success: false, error: "Invalid JSON in request body" });
  assert.doesNotMatch(res.text, /SyntaxError|position|Unexpected/i);
});

test("JSON body larger than 50kb returns 413 JSON", async () => {
  const big = JSON.stringify({ idToken: "x".repeat(60 * 1024) });
  const res = await srv.request("POST", "/auth/google", { rawBody: big });
  assert.equal(res.status, 413);
  assert.deepEqual(res.body, { success: false, error: "Request body is too large" });

  const ok = JSON.stringify({ idToken: "x".repeat(40 * 1024) });
  const small = await srv.request("POST", "/auth/google", { rawBody: ok });
  assert.notEqual(small.status, 413);
});

test("unknown route returns 404 JSON in the API error shape", async () => {
  for (const [method, path] of [["GET", "/does-not-exist"], ["POST", "/auth/nope"], ["DELETE", "/x"]] as const) {
    const res = await srv.request(method, path);
    assert.equal(res.status, 404, path);
    assert.deepEqual(res.body, { success: false, error: "Route not found" });
  }
});

test("rejected async controller error is caught and returns generic 500 without leaking details", async () => {
  const { token } = await signUp("hard-async");
  const secret = "mongodb://user:SECRET@internal-host/db exploded";
  const stub = mock.method(AuthService, "getUserById", async () => {
    throw new Error(secret);
  });
  const errStub = mock.method(console, "error", () => {});
  try {
    const res = await srv.request("GET", "/auth/me", { token });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { success: false, error: "Internal server error" });
    assert.doesNotMatch(res.text, /SECRET|exploded|stack|at /);
  } finally {
    stub.mock.restore();
    errStub.mock.restore();
  }
  // Server still alive.
  assert.equal((await srv.request("GET", "/")).status, 200);
});

test("Mongoose CastError maps to 400 without raw message", async () => {
  const { token } = await signUp("hard-cast");
  const stub = mock.method(AuthService, "getUserById", async () => {
    throw new mongoose.Error.CastError("ObjectId", "abc", "_id");
  });
  try {
    const res = await srv.request("GET", "/auth/me", { token });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { success: false, error: "Invalid value" });
    assert.doesNotMatch(res.text, /Cast to ObjectId/);
  } finally {
    stub.mock.restore();
  }
});

test("Mongoose ValidationError maps to 400 without raw message", async () => {
  const { token } = await signUp("hard-valid");
  const stub = mock.method(AuthService, "getUserById", async () => {
    const err = new mongoose.Error.ValidationError();
    err.addError("email", new mongoose.Error.ValidatorError({ message: "Path email is weird", path: "email" }));
    throw err;
  });
  try {
    const res = await srv.request("GET", "/auth/me", { token });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { success: false, error: "Validation failed" });
    assert.doesNotMatch(res.text, /Path|weird/);
  } finally {
    stub.mock.restore();
  }
});

test("duplicate key 11000 maps to 409 without raw driver message", async () => {
  const { token } = await signUp("hard-dup");
  const stub = mock.method(AuthService, "getUserById", async () => {
    throw Object.assign(new Error("E11000 duplicate key error collection: qw.users index: email_1 dup key"), { code: 11000 });
  });
  try {
    const res = await srv.request("GET", "/auth/me", { token });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { success: false, error: "Duplicate value" });
    assert.doesNotMatch(res.text, /E11000|index/);
  } finally {
    stub.mock.restore();
  }
});

test("domain validation messages are preserved (no regression)", async () => {
  const { token } = await signUp("hard-domain");
  const bad = await srv.request("POST", "/memorizations/ranges", { token, body: { ranges: [{ surah: 1, from: 1, to: 8 }] } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /exceeds total ayahs/);
  const gen = await srv.request("POST", "/revision-plan/generate", { token, body: { dailyCapacity: 1 } });
  assert.equal(gen.status, 400);
  assert.deepEqual(gen.body, { success: false, error: "No memorized ranges found" });
  const plan = await srv.request("GET", "/revision-plan", { token });
  assert.equal(plan.status, 404);
});

// ---------- direct unit checks of the handlers ----------
const fakeRes = () => {
  const state: { status?: number; body?: unknown } = {};
  const res = {
    headersSent: false,
    status(code: number) {
      state.status = code;
      return res;
    },
    json(body: unknown) {
      state.body = body;
      return res;
    },
  };
  return { res: res as never, state };
};

test("errorHandler: HttpError keeps its status and safe message", () => {
  const { res, state } = fakeRes();
  errorHandler(new HttpError(403, "Forbidden action"), {} as never, res, (() => {}) as never);
  assert.equal(state.status, 403);
  assert.deepEqual(state.body, { success: false, error: "Forbidden action" });
});

test("errorHandler: unknown thrown values become generic 500", () => {
  const stub = mock.method(console, "error", () => {});
  try {
    for (const err of ["string failure", { weird: true }, new TypeError("Cannot read properties of undefined")]) {
      const { res, state } = fakeRes();
      errorHandler(err, {} as never, res, (() => {}) as never);
      assert.equal(state.status, 500);
      assert.deepEqual(state.body, { success: false, error: "Internal server error" });
    }
  } finally {
    stub.mock.restore();
  }
});

test("notFoundHandler returns 404 JSON", () => {
  const { res, state } = fakeRes();
  notFoundHandler({} as never, res);
  assert.equal(state.status, 404);
  assert.deepEqual(state.body, { success: false, error: "Route not found" });
});

test("asyncHandler forwards rejected promises and sync throws to next(err)", async () => {
  const tiny = express();
  tiny.get("/reject", asyncHandler(async () => {
    throw new Error("boom-async");
  }));
  tiny.get("/sync", asyncHandler(() => {
    throw new Error("boom-sync");
  }));
  tiny.use(errorHandler);
  const t = await startHttpServer(tiny);
  const errStub = mock.method(console, "error", () => {});
  try {
    for (const p of ["/reject", "/sync"]) {
      const res = await t.request("GET", p);
      assert.equal(res.status, 500, p);
      assert.deepEqual(res.body, { success: false, error: "Internal server error" });
    }
  } finally {
    errStub.mock.restore();
    await t.close();
  }
});
