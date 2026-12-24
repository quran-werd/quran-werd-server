// Test environment defaults. Import this FIRST (before any src module) in
// test files that touch JWT, so jwt.service reads a known secret at load.
// Never reads any .env* file values beyond what dotenv itself does.
process.env.JWT_SECRET = process.env.JWT_SECRET || "quran-werd-test-secret";
process.env.NODE_ENV = "test";
// Make sure no inherited Atlas URI is ever used by app code during tests.
delete process.env.MONGODB_URI;
// Dummy client id so real-mode Google verification reaches the (mocked) verifier.
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "test-google-client-id";
