import dotenv from "dotenv";
import app from "./src/routes";
import { connectDb, initQuranMaps } from "./src/services";
import { validateStartupEnv } from "./src/config/env";
import { getMongoUri } from "./src/services/mongoose.service";
import { registerGracefulShutdown } from "./src/utils/gracefulShutdown";

// configures dotenv to work in your application
dotenv.config();

try {
  validateStartupEnv();
  getMongoUri();
} catch (error) {
  console.error(
    "Invalid configuration:",
    error instanceof Error ? error.message : error
  );
  process.exit(1);
}

const PORT = Number(process.env.PORT) || 3000;

const start = async () => {
  // Never accept traffic before the database connection is ready.
  try {
    await connectDb();
  } catch {
    // connectDb already logged the failure (without the URI).
    process.exit(1);
  }

  try {
    await initQuranMaps();
  } catch (error) {
    console.error(
      "Failed to initialize Quran maps:",
      error instanceof Error ? error.message : error
    );
    process.exit(1);
  }

  const server = app
    .listen(PORT, "0.0.0.0", () => {
      console.log("Server running at PORT: ", PORT);
      console.log(
        "Server accessible from network at: http://<your-local-ip>:" + PORT
      );
    })
    .on("error", (error) => {
      // gracefully handle error
      throw new Error(error.message);
    });

  registerGracefulShutdown(server);
};

void start();
