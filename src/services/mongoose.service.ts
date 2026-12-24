import mongoose, { ConnectOptions } from "mongoose";

export const DB_CONNECT_OPTIONS: ConnectOptions = {
  serverSelectionTimeoutMS: 10000,
  socketTimeoutMS: 45000,
  maxPoolSize: 10,
};

/** Returns MONGODB_URI, or throws a message that never contains the URI itself. */
export const getMongoUri = (): string => {
  const uri = process.env.MONGODB_URI;
  if (typeof uri !== "string" || !uri.trim()) {
    throw new Error("MONGODB_URI is not set");
  }
  return uri.trim();
};

/**
 * Connects to MongoDB and resolves only once the connection is established.
 * Throws on a missing URI or a failed connection so the caller can refuse to
 * start. Errors are rethrown as-is; callers must not print the URI.
 */
export const connectDb = async (): Promise<void> => {
  const uri = getMongoUri();
  try {
    await mongoose.connect(uri, DB_CONNECT_OPTIONS);
    console.log("MongoDB connection established.");
  } catch (error) {
    console.error(
      "MongoDB connection failed:",
      error instanceof Error ? error.message : String(error),
    );
    throw error;
  }
};
