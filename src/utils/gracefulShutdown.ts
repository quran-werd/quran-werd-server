import type { Server } from "node:http";
import mongoose from "mongoose";

export interface GracefulShutdownOptions {
  /** Force exit if closing takes longer than this. Default 10s. */
  timeoutMs?: number;
  /** Injectable for tests. Defaults to process.exit. */
  exit?: (code: number) => void;
}

/**
 * Closes the HTTP server and the MongoDB connection on SIGTERM/SIGINT, then
 * exits. Repeated signals are ignored while a shutdown is in progress.
 * Returns the shutdown function (useful for tests).
 */
export const registerGracefulShutdown = (
  server: Server,
  options: GracefulShutdownOptions = {}
): ((signal: string) => Promise<void>) => {
  const timeoutMs = options.timeoutMs ?? 10000;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(signal + " received, shutting down gracefully...");

    const forceTimer = setTimeout(() => {
      console.error("Shutdown did not finish within " + timeoutMs + "ms, forcing exit");
      exit(1);
    }, timeoutMs);
    forceTimer.unref();

    try {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        // Drop idle keep-alive connections so close() does not wait on them.
        server.closeIdleConnections?.();
      });
      await mongoose.connection.close(false);
      clearTimeout(forceTimer);
      console.log("Shutdown complete");
      exit(0);
    } catch (error) {
      clearTimeout(forceTimer);
      console.error(
        "Error during shutdown:",
        error instanceof Error ? error.name + ": " + error.message : String(error)
      );
      exit(1);
    }
  };

  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
  return shutdown;
};
