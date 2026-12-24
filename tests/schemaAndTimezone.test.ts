/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";

process.env.AUTH_MOCK_GOOGLE = "true";
import test, { before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestDb, clearCollections, type TestDb } from "./helpers/testDb";
import { startHttpServer, mockGoogleToken, type TestServer } from "./helpers/http";
import app from "../src/routes";
import User from "../src/models/User";
import Memorization from "../src/models/Memorization";
import RevisionPlan from "../src/models/RevisionPlan";
import { initQuranMaps } from "../src/services/quran.service";
import { getCurrentAndNextWerd } from "../src/services/revisionPlan.service";
import {
  FALLBACK_TIMEZONE,
  dateKeyInTimeZone,
  getDefaultTimeZone,
  isSameDayInTimeZone,
  isValidTimeZone,
} from "../src/utils/timezone";
import { MAX_RANGES_PER_REQUEST } from "../src/controllers/memorization/memorization.controller";
import { MAX_DAILY_CAPACITY } from "../src/controllers/revisionPlan/revisionPlan.controller";

let db: TestDb;
let srv: TestServer;
let logStub: ReturnType<typeof mock.method>;

before(async () => {
  db = await startTestDb();
  await initQuranMaps();
  logStub = mock.method(console, "log", () => {});
  srv = await startHttpServer(app);
  await Promise.all([User.init(), Memorization.init(), RevisionPlan.init()]);
});
after(async () => {
  await srv.close();
  logStub.mock.restore();
  await db.stop();
});
beforeEach(async () => {
  await clearCollections();
});

const oid = () => new mongoose.Types.ObjectId();
const isValidationError = (err: unknown) => err instanceof mongoose.Error.ValidationError;

type Session = { token: string; userId: string };
const signUp = async (
  googleId: string,
  ranges: Array<{ surah: number; from: number; to: number }> = [{ surah: 2, from: 1, to: 60 }],
): Promise<Session> => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId, email: `${googleId}@example.com`, name: googleId }) },
  });
  assert.equal(res.status, 200);
  const s = { token: res.body.data.token, userId: res.body.data.user._id };
  if (ranges.length) {
    const add = await srv.request("POST", "/memorizations/ranges", { token: s.token, body: { ranges } });
    assert.equal(add.status, 200);
  }
  return s;
};

// ---------- M1: timezone ----------
// 2026-12-23T22:30Z == 2026-12-24 01:30 in Asia/Amman (UTC+3)
const jordanNight = new Date("2026-12-23T22:30:00Z");
const jordanMorning = new Date("2026-12-24T08:00:00Z");

test("timezone: Jordan 01:30 and same-day morning are the same day in Asia/Amman, different in UTC", () => {
  assert.equal(dateKeyInTimeZone(jordanNight, "Asia/Amman"), "2026-12-24");
  assert.equal(dateKeyInTimeZone(jordanNight, "UTC"), "2026-12-23");
  assert.equal(isSameDayInTimeZone(jordanNight, jordanMorning, "Asia/Amman"), true);
  assert.equal(isSameDayInTimeZone(jordanNight, jordanMorning, "UTC"), false);
});

test("timezone: default is Asia/Amman, DEFAULT_TIMEZONE is honoured, invalid values fall back", () => {
  const prev = process.env.DEFAULT_TIMEZONE;
  try {
    delete process.env.DEFAULT_TIMEZONE;
    assert.equal(getDefaultTimeZone(), FALLBACK_TIMEZONE);
    assert.equal(dateKeyInTimeZone(jordanNight), "2026-12-24");
    assert.equal(isSameDayInTimeZone(jordanNight, jordanMorning), true);

    process.env.DEFAULT_TIMEZONE = "UTC";
    assert.equal(getDefaultTimeZone(), "UTC");
    assert.equal(dateKeyInTimeZone(jordanNight), "2026-12-23");

    for (const bad of ["Not/AZone", "", "   "]) {
      process.env.DEFAULT_TIMEZONE = bad;
      assert.equal(getDefaultTimeZone(), "Asia/Amman", JSON.stringify(bad));
    }
  } finally {
    if (prev === undefined) delete process.env.DEFAULT_TIMEZONE;
    else process.env.DEFAULT_TIMEZONE = prev;
  }
});

test("timezone: invalid explicit timezone falls back to Asia/Amman without throwing", () => {
  assert.equal(isValidTimeZone("Asia/Amman"), true);
  assert.equal(isValidTimeZone("Mars/Base"), false);
  assert.equal(isValidTimeZone(42), false);
  assert.doesNotThrow(() => dateKeyInTimeZone(jordanNight, "Mars/Base"));
  assert.equal(dateKeyInTimeZone(jordanNight, "Mars/Base"), "2026-12-24");
  assert.equal(isSameDayInTimeZone(jordanNight, jordanMorning, ""), true);
});

test("GET /revision-plan/current: completed at 21:00 Jordan, at 01:30 Jordan next day the next werd is current", async () => {
  const prev = process.env.DEFAULT_TIMEZONE;
  delete process.env.DEFAULT_TIMEZONE;
  try {
    const u = await signUp("tz-1");
    const gen = await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 5 } });
    assert.equal(gen.status, 200);

    // Complete the first werd at 21:00 Jordan on 2026-12-23.
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-23T18:00:00Z").getTime() });
    const current = await srv.request("GET", "/revision-plan/current", { token: u.token });
    const werdId = current.body.data.current.werd._id;
    const done = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId } });
    assert.equal(done.status, 200);

    // 22:30 UTC same day = 01:30 Jordan on 2026-12-24: a new Jordan day -> next werd is current.
    mock.timers.setTime(jordanNight.getTime());
    const nextDay = await srv.request("GET", "/revision-plan/current", { token: u.token });
    assert.equal(nextDay.status, 200);
    assert.equal(nextDay.body.data.current.isCompleted, false);
    assert.notEqual(nextDay.body.data.current.werd._id, werdId);

    // Same Jordan day (23:00 Jordan on 2026-12-23, 20:00 UTC) -> completed werd still shown.
    mock.timers.setTime(new Date("2026-12-23T20:00:00Z").getTime());
    const sameDay = await srv.request("GET", "/revision-plan/current", { token: u.token });
    assert.equal(sameDay.body.data.current.isCompleted, true);
    assert.equal(sameDay.body.data.current.werd._id, werdId);
  } finally {
    mock.timers.reset();
    if (prev !== undefined) process.env.DEFAULT_TIMEZONE = prev;
  }
});

test("getCurrentAndNextWerd: completed at 23:30 Jordan, checked at 00:30 Jordan -> new day", async () => {
  const u = await signUp("tz-2");
  await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 5 } });
  const plan = await RevisionPlan.findOne({ userId: u.userId });
  const first = plan!.incompleteAwrad.shift()!;
  plan!.completedAwrad.push({
    _id: first._id,
    order: first.order,
    surah: first.surah,
    range: { from: first.range.from, to: first.range.to },
    // 23:30 Jordan 2026-12-23
    completedAt: new Date("2026-12-23T20:30:00Z"),
  } as any);
  await plan!.save();

  // 23:50 Jordan: still same day
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-23T20:50:00Z").getTime() });
  try {
    const same = await getCurrentAndNextWerd(u.userId);
    assert.equal(same.current?.isCompleted, true);
    // 00:30 Jordan 2026-12-24 (21:30 UTC 12-23, still the same UTC day) -> new Jordan day
    mock.timers.setTime(new Date("2026-12-23T21:30:00Z").getTime());
    const next = await getCurrentAndNextWerd(u.userId);
    assert.equal(next.current?.isCompleted, false);
  } finally {
    mock.timers.reset();
  }
});

// ---------- M2: schema hygiene ----------
test("User: email is trimmed and lowercased, name is trimmed, googleId is untouched", async () => {
  const u = await User.create({ name: "  Osama  ", email: "  Osama.Test@Example.COM ", googleId: "  G-Mixed  " });
  assert.equal(u.email, "osama.test@example.com");
  assert.equal(u.name, "Osama");
  assert.equal(u.googleId, "  G-Mixed  ");
  const raw = await User.collection.findOne({ _id: u._id });
  assert.equal(raw!.email, "osama.test@example.com");
});

test("User: whitespace-only name is rejected; tokenVersion cannot be negative", async () => {
  await assert.rejects(new User({ name: "   ", email: "a@example.com", googleId: "g" }).validate(), isValidationError);
  await assert.rejects(
    new User({ name: "A", email: "a@example.com", googleId: "g", tokenVersion: -1 }).validate(),
    isValidationError,
  );
  await new User({ name: "A", email: "a@example.com", googleId: "g", tokenVersion: 0 }).validate();
});

test("Memorization: range from/to must be >= 1", async () => {
  const mk = (from: number, to: number) =>
    new Memorization({ userId: oid(), ranges: { "2": [{ rangeId: `2:${from}:${to}`, from, to }] } });
  await mk(1, 5).validate();
  await assert.rejects(mk(0, 5).validate(), isValidationError);
  await assert.rejects(mk(1, -3).validate(), isValidationError);
});

test("RevisionPlan: surah 1..114, range >= 1, dailyCapacity 1..604, revisionDays 0..6, order 0 allowed", async () => {
  const mk = (over: Record<string, unknown>) =>
    new RevisionPlan({
      userId: oid(),
      dailyCapacity: 5,
      incompleteAwrad: [{ order: 1, surah: 2, range: { from: 1, to: 5 } }],
      completedAwrad: [{ order: 0, surah: 1, range: { from: 1, to: 7 }, completedAt: new Date() }],
      ...over,
    });
  await mk({}).validate();
  await mk({ dailyCapacity: 604 }).validate();
  for (const bad of [
    { dailyCapacity: 0 },
    { dailyCapacity: 605 },
    { revisionDays: [7] },
    { revisionDays: [1.5] },
    { incompleteAwrad: [{ order: 1, surah: 0, range: { from: 1, to: 5 } }] },
    { incompleteAwrad: [{ order: 1, surah: 115, range: { from: 1, to: 5 } }] },
    { incompleteAwrad: [{ order: 1, surah: 2, range: { from: 0, to: 5 } }] },
    { completedAwrad: [{ order: 1, surah: 115, range: { from: 1, to: 5 }, completedAt: new Date() }] },
  ]) {
    await assert.rejects(mk(bad).validate(), isValidationError, JSON.stringify(bad));
  }
});

test("schemas: unique fields declare no redundant index, and real unique indexes still exist", async () => {
  const uniquePaths: Array<[mongoose.Schema, string]> = [
    [User.schema, "email"],
    [User.schema, "googleId"],
    [Memorization.schema, "userId"],
    [RevisionPlan.schema, "userId"],
  ];
  for (const [schema, path] of uniquePaths) {
    const opts = schema.path(path).options as { unique?: boolean; index?: boolean };
    assert.equal(opts.unique, true, path);
    assert.notEqual(opts.index, true, path);
  }
  for (const model of [User, Memorization, RevisionPlan]) {
    const indexes = await model.collection.indexes();
    const unique = indexes.filter((i) => i.unique);
    assert.ok(unique.length >= 1, model.modelName);
    const keys = indexes.map((i) => JSON.stringify(i.key));
    assert.equal(new Set(keys).size, keys.length, `duplicate index on ${model.modelName}`);
  }
});

// ---------- M3: input bounds ----------
test("POST /memorizations/ranges: more than 200 ranges -> 400, exactly 200 accepted, empty still 400", async () => {
  assert.equal(MAX_RANGES_PER_REQUEST, 200);
  const u = await signUp("bounds-1", []);
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ surah: 2, from: i + 1, to: i + 1 }));

  const tooMany = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: many(201) } });
  assert.equal(tooMany.status, 400);
  assert.deepEqual(tooMany.body, { success: false, error: "ranges must contain at most 200 items" });
  const stored = await Memorization.findOne({ userId: u.userId }).lean();
  assert.equal(Object.keys(stored?.ranges ?? {}).length, 0);

  const empty = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [] } });
  assert.equal(empty.status, 400);

  const ok = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: many(200) } });
  assert.equal(ok.status, 200);
});

test("dailyCapacity > 604 -> 400 on generate and capacity update; 604 accepted; plan unchanged after rejection", async () => {
  assert.equal(MAX_DAILY_CAPACITY, 604);
  const u = await signUp("bounds-2");

  const genBad = await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 605 } });
  assert.equal(genBad.status, 400);
  assert.deepEqual(genBad.body, { success: false, error: "dailyCapacity must be at most 604" });
  assert.equal(await RevisionPlan.countDocuments({ userId: u.userId }), 0);

  const genOk = await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 604 } });
  assert.equal(genOk.status, 200);
  assert.equal(genOk.body.data.dailyCapacity, 604);
  const total = genOk.body.data.incompleteAwrad.length + genOk.body.data.completedAwrad.length;
  assert.equal(total, 1, "604 pages/day should pack the whole memorized range into one werd");

  const updBad = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body: { dailyCapacity: 100000 } });
  assert.equal(updBad.status, 400);
  assert.deepEqual(updBad.body, { success: false, error: "dailyCapacity must be at most 604" });
  assert.equal((await RevisionPlan.findOne({ userId: u.userId }).lean())!.dailyCapacity, 604);

  const updOk = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body: { dailyCapacity: 604 } });
  assert.equal(updOk.status, 200);
  const small = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body: { dailyCapacity: 10 } });
  assert.equal(small.status, 200);
});

test("revisionDays out of 0..6 is still rejected with 400", async () => {
  const u = await signUp("bounds-3");
  const res = await srv.request("POST", "/revision-plan/generate", {
    token: u.token,
    body: { dailyCapacity: 2, revisionDays: [0, 7] },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
});
