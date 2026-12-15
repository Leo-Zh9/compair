// Applies the versioned migrations in ./migrations. Used by `make migrate`, Compose and Jenkins.
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  await migrate(drizzle(pool), { migrationsFolder: new URL("../migrations", import.meta.url).pathname, migrationsTable: "__drizzle_migrations", migrationsSchema: "public" });
  console.log("migrations applied");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
