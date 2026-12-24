/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";
// Turn the limiters on for this test file with small limits.
process.env.RATE_LIMIT_TEST = "true";
process.env.RATE_LIMIT_MAX = "5";
process.env.AUTH_RATE_LIMIT_MAX = "3";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startTestDb, type TestDb } from "./helpers/testDb";
import { startHttpServer, mockGoogleToken, type TestServer } from "./helpers/http";
import app from "../src/routes";

let db: TestDb;
let srv: TestServer;

before(async () => {
  db = await startTestDb();
  srv = await startHttpServer(app);
});
after(async () => {
  await srv.close();
  await db.stop();
});

test("auth limiter: POST /auth/google returns draft-7 RateLimit headers and 429 JSON after the limit", async () => {
  const body = { idToken: mockGoogleToken({ googleId: "rl-1", email: "rl1@example.com" }) };
  const first = await srv.request("POST", "/auth/google", { body });
  assert.equal(first.status, 200);
  assert.ok(first.headers.get("ratelimit"), "RateLimit header missing");
  assert.ok(first.headers.get("ratelimit-policy"));
  assert.equal(first.headers.get("x-ratelimit-limit"), null);

  assert.equal((await srv.request("POST", "/auth/google", { body })).status, 200);
  assert.equal((await srv.request("POST", "/auth/google", { body })).status, 200);
  const blocked = await srv.request("POST", "/auth/google", { body });
  assert.equal(blocked.status, 429);
  assert.deepEqual(blocked.body, {
    success: false,
    error: "Too many login attempts, please try again later",
  });
  assert.ok(blocked.headers.get("ratelimit"));
});

test("general API limiter returns 429 JSON after the limit", async () => {
  // The general limiter already counted the requests above (shared per IP).
  let last = await srv.request("GET", "/");
  for (let i = 0; i < 10 && last.status !== 429; i++) {
    last = await srv.request("GET", "/");
  }
  assert.equal(last.status, 429);
  assert.deepEqual(last.body, {
    success: false,
    error: "Too many requests, please try again later",
  });
  assert.ok(last.headers.get("ratelimit"));
});
