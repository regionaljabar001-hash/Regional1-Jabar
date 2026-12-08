require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");
const { createApp } = require("./app");

const required = ["DATABASE_URL", "REGIONAL2_INTERNAL_PIN", "COOKIE_SECRET"];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
}
if (process.env.REGIONAL2_INTERNAL_PIN.length < 6) {
  throw new Error("REGIONAL2_INTERNAL_PIN must be at least 6 characters.");
}
if (process.env.COOKIE_SECRET.length < 32) {
  throw new Error("COOKIE_SECRET must be at least 32 characters.");
}
if (process.env.REGIONAL2_INTERNAL_PIN === "change-this-pin" || process.env.COOKIE_SECRET.startsWith("replace-")) {
  throw new Error("Replace the example PIN and cookie secret before starting the application.");
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function start() {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);

  const app = createApp({
    pool,
    pin: process.env.REGIONAL2_INTERNAL_PIN,
    cookieSecret: process.env.COOKIE_SECRET,
    production: process.env.NODE_ENV === "production",
    basePath: process.env.APP_BASE_PATH || "",
    uploadDir: process.env.UPLOAD_DIR || path.resolve(
      __dirname,
      process.env.NODE_ENV === "production" ? "../../uploads" : "../uploads"
    )
  });
  const port = Number(process.env.PORT || 3011);
  const host = process.env.HOST || "127.0.0.1";
  const server = app.listen(port, host, () => {
    console.log(`Regional 02 Jabar is listening on http://${host}:${port}`);
  });

  const shutdown = () => {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch(async (error) => {
  console.error("Unable to start Regional 02 Jabar:", error);
  await pool.end();
  process.exit(1);
});
