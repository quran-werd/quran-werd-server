/// <reference path="../src/types/express.d.ts" />
// Integration tests (round-trip with local test MongoDB) for GET / and /auth/*.
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";
import test, { before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestDb, clearCollections, type TestDb } from "./helpers/testDb";
import { startHttpServer, mockGoogleToken, type TestServer } from "./helpers/http";
import app from "../src/routes";
import User from "../src/models/User";
import { verifyAccessToken } from "../src/services/jwt.service";

let db: TestDb;
let srv: TestServer;
let logStub: ReturnType<typeof mock.method>;

before(async () => {
  db = await startTestDb();
  logStub = mock.method(console, "log", () => {}); // silence morgan
  srv = await startHttpServer(app);
  await User.init();
});
after(async () => {
  await srv.close();
  logStub.mock.restore();
  await db.stop();
});
beforeEach(async () => {
  await clearCollections();
});

const PUBLIC_USER_KEYS = ["_id", "createdAt", "email", "fatherName", "firstName", "lineage", "name"];

const signUp = async (googleId: string, email = `${googleId}@example.com`, name = "Test User") => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId, email, name }) },
  });
  assert.equal(res.status, 200);
  return res.body.data as { token: string; user: Record<string, any> };
};

test("GET / returns 200 'Hello World' as plain text", async () => {
  const res = await srv.request("GET", "/");
  assert.equal(res.status, 200);
  assert.equal(res.text, "Hello World");
});

test("unknown route returns 404", async () => {
  const res = await srv.request("GET", "/does-not-exist");
  assert.equal(res.status, 404);
});

// ---------- POST /auth/google ----------
test("POST /auth/google: new user -> 200 {token,user}, persisted in DB, visible via GET /auth/me", async () => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId: "g-1", email: "one@example.com", name: "One" }) },
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(res.body.success, true);
  const { token, user } = res.body.data;
  assert.equal(typeof token, "string");
  assert.deepEqual(Object.keys(user).sort(), PUBLIC_USER_KEYS);
  assert.equal(typeof user._id, "string");
  assert.equal(user.name, "One");
  assert.equal(user.email, "one@example.com");
  assert.equal(user.firstName, null);
  assert.equal(user.fatherName, null);
  assert.equal(user.lineage, null);
  assert.ok(!Number.isNaN(Date.parse(user.createdAt)));
  assert.equal(verifyAccessToken(token)?.user_id, user._id);

  // DB round-trip
  const stored = await User.findOne({ googleId: "g-1" }).lean();
  assert.ok(stored);
  assert.equal(String(stored!._id), user._id);
  assert.equal(stored!.email, "one@example.com");
  assert.equal(stored!.name, "One");
  assert.equal(await User.countDocuments(), 1);

  // GET round-trip
  const me = await srv.request("GET", "/auth/me", { token });
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { success: true, data: user });
});

test("POST /auth/google: returning user gets the same _id and no duplicate", async () => {
  const a = await signUp("g-2");
  const b = await signUp("g-2");
  assert.equal(a.user._id, b.user._id);
  assert.equal(await User.countDocuments({ googleId: "g-2" }), 1);
});

test("POST /auth/google: missing or non-string idToken -> 400", async () => {
  for (const body of [{}, { idToken: "" }, { idToken: 123 }, { idToken: null }, { idToken: { a: 1 } }]) {
    const res = await srv.request("POST", "/auth/google", { body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(res.body, { success: false, error: "idToken is required" });
  }
  const empty = await srv.request("POST", "/auth/google");
  assert.equal(empty.status, 400);
  assert.equal(await User.countDocuments(), 0);
});

test("POST /auth/google: invalid token -> 401 and nothing persisted", async () => {
  for (const idToken of ["mock:%%%bad", mockGoogleToken({ email: "x@example.com" }), "real-looking-token"]) {
    const res = await srv.request("POST", "/auth/google", { body: { idToken } });
    assert.equal(res.status, 401, idToken);
    assert.deepEqual(res.body, { success: false, error: "Invalid Google token" });
  }
  assert.equal(await User.countDocuments(), 0);
});

test("POST /auth/google: malformed JSON body -> 400", async () => {
  const res = await srv.request("POST", "/auth/google", { rawBody: "{not json" });
  assert.equal(res.status, 400);
});

// ---------- POST /auth/logout ----------
test("POST /auth/logout requires auth; with auth returns success null; token still valid afterwards", async () => {
  const noAuth = await srv.request("POST", "/auth/logout");
  assert.equal(noAuth.status, 401);
  assert.deepEqual(noAuth.body, { success: false, error: "Unauthorized" });

  const { token } = await signUp("g-3");
  const res = await srv.request("POST", "/auth/logout", { token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true, data: null });
  // Documents current behaviour: logout is stateless, the JWT keeps working.
  const me = await srv.request("GET", "/auth/me", { token });
  assert.equal(me.status, 200);
});

// ---------- GET /auth/me ----------
test("GET /auth/me: missing/invalid token -> 401", async () => {
  for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: "Bearer" }] as Record<string, string>[]) {
    const res = await srv.request("GET", "/auth/me", { headers });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { success: false, error: "Unauthorized" });
  }
});

test("GET /auth/me: deleted user -> 404", async () => {
  const { token, user } = await signUp("g-4");
  await User.deleteOne({ _id: user._id });
  const res = await srv.request("GET", "/auth/me", { token });
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { success: false, error: "User not found" });
});

// ---------- PATCH /auth/me ----------
test("PATCH /auth/me: structured name saved in DB and returned by GET /auth/me", async () => {
  const { token, user } = await signUp("g-5");
  const res = await srv.request("PATCH", "/auth/me", {
    token,
    body: { firstName: "  أسامة ", lineage: "bin", fatherName: "محمد" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.deepEqual(Object.keys(res.body.data).sort(), PUBLIC_USER_KEYS);
  assert.equal(res.body.data._id, user._id);
  assert.equal(res.body.data.name, "أسامة بن محمد");
  assert.equal(res.body.data.firstName, "أسامة");
  assert.equal(res.body.data.lineage, "bin");
  assert.equal(res.body.data.fatherName, "محمد");

  const stored = await User.findById(user._id).lean();
  assert.equal(stored!.name, "أسامة بن محمد");
  assert.equal(stored!.firstName, "أسامة");
  assert.equal(stored!.fatherName, "محمد");
  assert.equal(stored!.lineage, "bin");

  const me = await srv.request("GET", "/auth/me", { token });
  assert.deepEqual(me.body.data, res.body.data);
});

test("PATCH /auth/me: bint lineage and first name only", async () => {
  const { token, user } = await signUp("g-6");
  const bint = await srv.request("PATCH", "/auth/me", {
    token,
    body: { firstName: "شهد", lineage: "bint", fatherName: "أحمد" },
  });
  assert.equal(bint.body.data.name, "شهد بنت أحمد");
  const only = await srv.request("PATCH", "/auth/me", { token, body: { firstName: "شهد" } });
  assert.equal(only.status, 200);
  assert.equal(only.body.data.name, "شهد");
  const stored = await User.findById(user._id).lean();
  assert.equal(stored!.name, "شهد");
  assert.equal(stored!.fatherName ?? "", "");
});

test("PATCH /auth/me: legacy plain name replaces name and clears parts (DB + GET)", async () => {
  const { token, user } = await signUp("g-7");
  await srv.request("PATCH", "/auth/me", { token, body: { firstName: "أسامة", fatherName: "محمد" } });
  const res = await srv.request("PATCH", "/auth/me", { token, body: { name: "  Legacy   Name " } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.name, "Legacy Name");
  assert.equal(res.body.data.firstName, null);
  const raw = await User.collection.findOne({ _id: new mongoose.Types.ObjectId(user._id) });
  assert.equal(raw!.name, "Legacy Name");
  assert.equal(raw!.firstName, undefined);
  const me = await srv.request("GET", "/auth/me", { token });
  assert.equal(me.body.data.name, "Legacy Name");
  assert.equal(me.body.data.firstName, null);
});

test("PATCH /auth/me: validation errors -> 400 and DB unchanged", async () => {
  const { token, user } = await signUp("g-8", "g8@example.com", "Original");
  const cases: Array<[unknown, string]> = [
    [{}, "name is required"],
    [{ name: 5 }, "name is required"],
    [{ name: "   " }, "name cannot be empty"],
    [{ name: "a".repeat(51) }, "name must be at most 50 characters"],
    [{ fatherName: "محمد" }, "firstName is required"],
    [{ firstName: "" }, "firstName is required"],
    [{ firstName: "   " }, "firstName is required"],
    [{ firstName: 7 }, "firstName is required"],
    [{ firstName: "أسامة", fatherName: 3 }, "fatherName must be a string"],
    [{ firstName: "أسامة", lineage: "ibn" }, "lineage must be one of: bin, bint"],
    [{ firstName: "a".repeat(31) }, "firstName and fatherName must be at most 30 characters"],
    [{ firstName: "أسامة", fatherName: "b".repeat(31) }, "firstName and fatherName must be at most 30 characters"],
  ];
  for (const [body, error] of cases) {
    const res = await srv.request("PATCH", "/auth/me", { token, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(res.body, { success: false, error });
  }
  const stored = await User.findById(user._id).lean();
  assert.equal(stored!.name, "Original");
  assert.equal(stored!.firstName, undefined);
});

test("PATCH /auth/me: boundary lengths accepted (30-char part, 50-char legacy)", async () => {
  const { token } = await signUp("g-9");
  const part = await srv.request("PATCH", "/auth/me", { token, body: { firstName: "a".repeat(30) } });
  assert.equal(part.status, 200);
  const legacy = await srv.request("PATCH", "/auth/me", { token, body: { name: "b".repeat(50) } });
  assert.equal(legacy.status, 200);
});

test("PATCH /auth/me: requires auth (401) and 404 for deleted user", async () => {
  const noAuth = await srv.request("PATCH", "/auth/me", { body: { name: "X" } });
  assert.equal(noAuth.status, 401);
  const { token, user } = await signUp("g-10");
  await User.deleteOne({ _id: user._id });
  const res = await srv.request("PATCH", "/auth/me", { token, body: { name: "X" } });
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { success: false, error: "User not found" });
});

test("users are isolated: PATCH by user A does not change user B", async () => {
  const a = await signUp("iso-a");
  const b = await signUp("iso-b", "iso-b@example.com", "B Name");
  await srv.request("PATCH", "/auth/me", { token: a.token, body: { firstName: "ألف" } });
  const bStored = await User.findById(b.user._id).lean();
  assert.equal(bStored!.name, "B Name");
  const bMe = await srv.request("GET", "/auth/me", { token: b.token });
  assert.equal(bMe.body.data.name, "B Name");
});
