/// <reference path="../src/types/express.d.ts" />
// Render deploy prep: /health endpoint, rate-limit exemption, graceful shutdown.
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";
process.env.RATE_LIMIT_TEST = "true";
process.env.RATE_LIMIT_MAX = "2";

import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { startTestDb, assertLocalUri, type TestDb } from "./helpers/testDb";
import { startHttpServer, type TestServer } from "./helpers/http";
import app from "../src/routes";
import { registerGracefulShutdown } from "../src/utils/gracefulShutdown";

let db: TestDb;
let srv: TestServer;
let logStub: ReturnType<typeof mock.method>;

before(async () => {
  db = await startTestDb();
  assertLocalUri(db.uri);
  logStub = mock.method(console, "log", () => {});
  srv = await startHttpServer(app);
});
after(async () => {
  await srv.close();
  logStub.mock.restore();
  await db.stop();
});

test("GET /health: 200 { status: ok, db: connected } when connected, no auth needed", async () => {
  assert.equal(mongoose.connection.readyState, 1);
  const res = await srv.request("GET", "/health");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: "ok", db: "connected" });
});

test("GET /health is not rate limited (RATE_LIMIT_TEST=true, max 2)", async () => {
  for (let i = 0; i < 10; i++) {
    const res = await srv.request("GET", "/health");
    assert.equal(res.status, 200, "probe " + i);
  }
  // Sanity: the limiter really is active for other routes.
  const statuses: number[] = [];
  for (let i = 0; i < 4; i++) statuses.push((await srv.request("GET", "/")).status);
  assert.ok(statuses.includes(429), "expected limiter to trigger: " + statuses.join(","));
});

test("GET /health: 503 { status: error, db: disconnected } when disconnected", async () => {
  await mongoose.disconnect();
  try {
    const res = await srv.request("GET", "/health");
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, { status: "error", db: "disconnected" });
  } finally {
    await mongoose.connect(db.uri);
  }
  const ok = await srv.request("GET", "/health");
  assert.equal(ok.status, 200);
});

const listen = (server: http.Server) =>
  new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));

test("graceful shutdown: SIGTERM closes server and mongoose, exits 0, duplicate signals ignored", async () => {
  const server = http.createServer(app);
  await listen(server);
  const exits: number[] = [];
  const before = { term: process.listenerCount("SIGTERM"), int: process.listenerCount("SIGINT") };
  registerGracefulShutdown(server, { exit: (c) => exits.push(c) });
  assert.equal(process.listenerCount("SIGTERM"), before.term + 1);
  try {
    process.emit("SIGTERM", "SIGTERM");
    process.emit("SIGTERM", "SIGTERM");
    process.emit("SIGINT", "SIGINT");
    const deadline = Date.now() + 5000;
    while (exits.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(exits, [0]);
    assert.equal(server.listening, false);
    assert.equal(mongoose.connection.readyState, 0);
  } finally {
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
    await mongoose.connect(db.uri);
  }
});

test("graceful shutdown: hanging close is forced to exit 1 by the safety timeout", async () => {
  // Fake server whose close never calls back.
  const hanging = { close: () => hanging, closeIdleConnections: () => {} } as unknown as http.Server;
  const exits: number[] = [];
  const errStub = mock.method(console, "error", () => {});
  const shutdown = registerGracefulShutdown(hanging, { timeoutMs: 50, exit: (c) => exits.push(c) });
  try {
    void shutdown("SIGTERM");
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(exits, [1]);
  } finally {
    errStub.mock.restore();
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
    await mongoose.connect(db.uri);
  }
});
