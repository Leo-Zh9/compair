import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://compair@localhost:5432/compair" },
  migrations: { table: "__drizzle_migrations", schema: "public" },
  strict: true,
  verbose: false,
});
