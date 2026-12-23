import { spawn, spawnSync, ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";

/**
 * Local-only test database helper.
 *
 * - Uses process.env.TEST_MONGODB_URI when provided (must be localhost).
 * - Otherwise starts an ephemeral local mongod on a free 127.0.0.1 port with
 *   a temporary dbPath under os.tmpdir(), and stops + deletes it on stop().
 * - Refuses any URI whose hosts are not 127.0.0.1 / localhost / ::1.
 */

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const assertLocalUri = (uri: string): void => {
  if (!uri.startsWith("mongodb://")) {
    throw new Error(
      "Refusing test MongoDB URI: only plain mongodb:// localhost URIs are allowed",
    );
  }
  const rest = uri.slice("mongodb://".length).split(/[/?]/)[0];
  const hostPart = rest.includes("@") ? rest.slice(rest.lastIndexOf("@") + 1) : rest;
  const hosts = hostPart.split(",").map((h) => h.trim()).filter(Boolean);
  if (hosts.length === 0) {
    throw new Error("Refusing test MongoDB URI: no host");
  }
  for (const h of hosts) {
    const host = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0];
    if (!LOCAL_HOSTS.has(host.toLowerCase())) {
      throw new Error(`Refusing non-localhost test MongoDB URI (host: ${host})`);
    }
  }
};

const findMongod = (): string => {
  const candidates = [process.env.MONGOD_PATH, "mongod"].filter(
    (c): c is string => Boolean(c),
  );
  for (const c of candidates) {
    const probe = spawnSync(c, ["--version"], { stdio: "ignore" });
    if (!probe.error && probe.status === 0) return c;
  }
  const local = path.resolve(
    process.cwd(),
    "..",
    ".local-mongo",
    "bin",
    "mongod",
  );
  if (fs.existsSync(local)) return local;
  throw new Error(
    "mongod not found. Install mongod, set MONGOD_PATH, or set TEST_MONGODB_URI to a local MongoDB.",
  );
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

const waitForPort = async (port: number, timeoutMs = 20000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.connect({ port, host: "127.0.0.1" });
      sock.once("connect", () => {
        sock.destroy();
        resolve(true);
      });
      sock.once("error", () => resolve(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`mongod did not start on port ${port}`);
};

export interface TestDb {
  uri: string;
  stop: () => Promise<void>;
}

let dbCounter = 0;

export const startTestDb = async (): Promise<TestDb> => {
  const provided = process.env.TEST_MONGODB_URI;
  let baseUri: string;
  let proc: ChildProcess | null = null;
  let dbPath: string | null = null;

  if (provided) {
    assertLocalUri(provided);
    baseUri = provided;
  } else {
    const mongod = findMongod();
    const port = await freePort();
    dbPath = fs.mkdtempSync(path.join(os.tmpdir(), "qw-test-mongo-"));
    proc = spawn(
      mongod,
      [
        "--dbpath",
        dbPath,
        "--port",
        String(port),
        "--bind_ip",
        "127.0.0.1",
        "--nounixsocket",
      ],
      { stdio: "ignore" },
    );
    const started = proc;
    const cleanup = () => {
      try {
        started.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      if (dbPath) fs.rmSync(dbPath, { recursive: true, force: true });
    };
    process.once("exit", cleanup);
    try {
      await waitForPort(port);
    } catch (err) {
      cleanup();
      throw err;
    }
    baseUri = `mongodb://127.0.0.1:${port}`;
  }

  const dbName = `qw_test_${process.pid}_${++dbCounter}`;
  const uri = `${baseUri.replace(/\/$/, "")}/${dbName}`;
  assertLocalUri(uri);

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  // Build declared indexes (unique constraints) so duplicate tests are reliable.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

  const stop = async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        await mongoose.connection.dropDatabase();
      }
    } catch {
      /* ignore */
    }
    await mongoose.disconnect();
    if (proc) {
      const exited = new Promise<void>((resolve) => {
        if (proc!.exitCode !== null) return resolve();
        proc!.once("exit", () => resolve());
      });
      proc.kill("SIGTERM");
      const timer = setTimeout(() => proc!.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(timer);
    }
    if (dbPath) fs.rmSync(dbPath, { recursive: true, force: true });
  };

  return { uri, stop };
};

export const clearCollections = async (): Promise<void> => {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
};
