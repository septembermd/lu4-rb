import { Pool } from "pg";
const connectionString = process.env.MIGRATION_DATABASE_URL;
const runtimePassword = process.env.RB_RUNTIME_PASSWORD;
if (!connectionString) throw Error("MIGRATION_DATABASE_URL required");
if (!runtimePassword || !/^[A-Za-z0-9_-]{32,128}$/.test(runtimePassword))
  throw Error("RB_RUNTIME_PASSWORD must be a 32-128 character URL-safe secret");
const db = new Pool({ connectionString, max: 1 });
try {
  const escaped = runtimePassword.replace(/'/g, "''");
  await db.query(
    `DO $role$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rb_runtime') THEN
        CREATE ROLE rb_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
    END $role$`,
  );
  await db.query(
    `ALTER ROLE rb_runtime WITH LOGIN PASSWORD '${escaped}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
  );
  await db.query("GRANT CONNECT ON DATABASE lu4_rb TO rb_runtime");
  await db.query("GRANT lu4_api TO rb_runtime");
  console.log("Restricted runtime role configured");
} finally {
  await db.end();
}
