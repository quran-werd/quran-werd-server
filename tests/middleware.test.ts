/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";
import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import { jwtAuth } from "../src/middlewares/auth.middleware";
import { generateToken } from "../src/services/jwt.service";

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

test("jwtAuth: missing Authorization header -> 401", async () => {
  const { state } = await run(undefined);
  assert.equal(state.status, 401);
  assert.deepEqual(state.json, unauthorized);
  assert.equal(state.nextCalls, 0);
});

test("jwtAuth: malformed headers -> 401", async () => {
  for (const h of ["", "Bearer", "Bearer ", "Token", generateToken("u1")]) {
    const { state } = await run(h);
    assert.equal(state.status, 401, h);
    assert.equal(state.nextCalls, 0);
  }
});

test("jwtAuth: invalid, expired or foreign-signed tokens -> 401", async () => {
  const expired = jwt.sign({ user_id: "u1" }, process.env.JWT_SECRET!, { expiresIn: -5 });
  const foreign = jwt.sign({ user_id: "u1" }, "other-secret");
  for (const t of ["garbage", expired, foreign, generateToken("u1") + "x"]) {
    const { state } = await run(`Bearer ${t}`);
    assert.equal(state.status, 401);
    assert.deepEqual(state.json, unauthorized);
    assert.equal(state.nextCalls, 0);
  }
});

test("jwtAuth: valid token attaches req.user_id and calls next()", async () => {
  const { req, state } = await run(`Bearer ${generateToken("user-abc")}`);
  assert.equal(state.nextCalls, 1);
  assert.equal(state.status, undefined);
  assert.equal(req.user_id, "user-abc");
});

test("jwtAuth: scheme is not checked, only the second part is used (documents current behaviour)", async () => {
  const { req, state } = await run(`Whatever ${generateToken("user-xyz")}`);
  assert.equal(state.nextCalls, 1);
  assert.equal(req.user_id, "user-xyz");
});
