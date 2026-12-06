// The release command (fly.toml): bring the database up to the code being
// deployed, before that code serves a request.
//
//   migrate.mjs — schema.sql, idempotent
//
// A failure stops here with its exit code, and Fly aborts the deploy with the
// old version still up. A release changes the schema and nothing else: no
// agent is installed or updated by a deploy. Agents are the hub's content,
// made on their pages or installed from a definition file by hand
// (install-agent.mjs).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, [join(here, "migrate.mjs")], { stdio: "inherit", env: process.env });
if (r.status !== 0) {
  console.error(`[release] migrate failed (exit ${r.status ?? r.signal}) — the deploy stops here.`);
  process.exit(r.status || 1);
}
console.log("[release] database migrated.");
