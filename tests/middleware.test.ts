/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { jwtAuth } from "../src/middlewares/auth.middleware";
import { generateToken } from "../src/services/jwt.service";
import User from "../src/models/User";
import { startTestDb, clearCollections, type TestDb } from "./helpers/testDb";

let db: TestDb;
before(async () => {
  db = await startTestDb();
});
after(async () => {
  await db.stop();
});
beforeEach(async () => {
  await clearCollections();
});

const run = async (authorization?: string) => {
  const state: { status?: number; json?: unknown; nextCalls: number } = { nextCalls: 0 };
  const req = {
    header: (name: string) => (name.toLowerCase() === "authorization" ? authorization : undefined),
  } as unknown as Request;
  const res = {
    status(code: number) {
      state.status = code;
      return res;
    },
    json(body: unknown) {
      state.json = body;
      return res;
    },
  } as unknown as Response;
  const next: NextFunction = () => {
    state.nextCalls++;
  };
  await jwtAuth(req, res, next);
  return { req, state };
};

const unauthorized = { success: false, error: "Unauthorized" };

let counter = 0;
const newUser = (tokenVersion?: number) =>
  User.create({
    name: "U",
    email: `u${++counter}@example.com`,
    googleId: `g${counter}`,
    ...(tokenVersion === undefined ? {} : { tokenVersion }),
  });

test("jwtAuth: missing Authorization header -> 401", async () => {
  const { state } = await run(undefined);
  assert.equal(state.status, 401);
  assert.deepEqual(state.json, unauthorized);
  assert.equal(state.nextCalls, 0);
});

test("jwtAuth: malformed headers -> 401", async () => {
  const u = await newUser();
  const t = generateToken(u.id);
  for (const h of ["", "Bearer", "Bearer ", "Token", t, `Bearer ${t} extra`]) {
    const { state } = await run(h);
    assert.equal(state.status, 401, h);
    assert.equal(state.nextCalls, 0);
  }
});

test("jwtAuth: non-Bearer schemes are rejected even with a valid token", async () => {
  const u = await newUser();
  const t = generateToken(u.id);
  for (const scheme of ["Whatever", "Basic", "Token", "bearer-x"]) {
    const { state } = await run(`${scheme} ${t}`);
    assert.equal(state.status, 401, scheme);
    assert.deepEqual(state.json, unauthorized);
    assert.equal(state.nextCalls, 0);
  }
});

test("jwtAuth: invalid, expired or foreign-signed tokens -> 401", async () => {
  const u = await newUser();
  const expired = jwt.sign({ user_id: u.id }, process.env.JWT_SECRET!, { expiresIn: -5 });
  const foreign = jwt.sign({ user_id: u.id }, "other-secret");
  for (const t of ["garbage", expired, foreign, generateToken(u.id) + "x"]) {
    const { state } = await run(`Bearer ${t}`);
    assert.equal(state.status, 401);
    assert.deepEqual(state.json, unauthorized);
    assert.equal(state.nextCalls, 0);
  }
});

test("jwtAuth: valid Bearer token for an existing user attaches req.user_id and calls next()", async () => {
  const u = await newUser();
  for (const scheme of ["Bearer", "bearer", "BEARER"]) {
    const { req, state } = await run(`${scheme} ${generateToken(u.id)}`);
    assert.equal(state.nextCalls, 1, scheme);
    assert.equal(state.status, undefined);
    assert.equal(req.user_id, u.id);
  }
});

test("jwtAuth: valid token for a non-existent (deleted) user or malformed id -> 401", async () => {
  const missing = new mongoose.Types.ObjectId().toString();
  for (const id of [missing, "user-abc"]) {
    const { state } = await run(`Bearer ${generateToken(id)}`);
    assert.equal(state.status, 401, id);
    assert.equal(state.nextCalls, 0);
  }
});

test("jwtAuth: token whose tv differs from the user's tokenVersion -> 401", async () => {
  const u = await newUser(2);
  const stale = await run(`Bearer ${generateToken(u.id, 1)}`);
  assert.equal(stale.state.status, 401);
  const old = await run(`Bearer ${generateToken(u.id)}`); // tv 0
  assert.equal(old.state.status, 401);
  const fresh = await run(`Bearer ${generateToken(u.id, 2)}`);
  assert.equal(fresh.state.nextCalls, 1);
});

test("jwtAuth: legacy token without tv is treated as tv 0", async () => {
  const u = await newUser();
  const legacy = jwt.sign({ user_id: u.id }, process.env.JWT_SECRET!, { expiresIn: "1h" });
  assert.equal((await run(`Bearer ${legacy}`)).state.nextCalls, 1);
  await User.updateOne({ _id: u._id }, { $inc: { tokenVersion: 1 } });
  assert.equal((await run(`Bearer ${legacy}`)).state.status, 401);
});
