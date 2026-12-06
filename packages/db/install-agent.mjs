// Install an agent from its definition file — the agent, its skills, the
// memories it starts with and the hand-offs into it, as JSON (agents/*.json).
//
//   npm run agents:install -w @teqneo-hub/db -- ../../agents/secretary.json
//   npm run agents:check   -w @teqneo-hub/db -- ../../agents/*.json
//
//   --check        read and check the files; write nothing, need no database
//   --skills-only  refresh the skills; leave the agent row and memories alone
//
// The hub's code holds no agent, and no release installs one: a person runs
// this, against the database DATABASE_URL names. It applies the rules in
// src/seeds/apply.ts, so running it again is safe — what a person changed on
// the agent's page since the last install is kept, an agent that was deleted
// stays deleted, and a definition that has not changed changes nothing.
//
// A file that fails its check stops the run before anything is written, with
// every problem in every file. It exits 1 on that, on a missing DATABASE_URL
// and on a failed write.
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, resolve } from "node:path";

// The package's TypeScript uses extensionless relative imports, which only a
// bundler resolves. Same hook as the verify scripts.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (!specifier.startsWith(".") || !context.parentURL) throw err;
      for (const ext of [".ts", ".mjs", ".js", "/index.ts"]) {
        const url = new URL(specifier + ext, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
      throw err;
    }
  },
});

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const skillsOnly = args.includes("--skills-only");
const files = args.filter((a) => !a.startsWith("--"));
if (files.length === 0) {
  console.error("Name at least one definition file, e.g. ../../agents/secretary.json");
  process.exit(1);
}

const { parseDefinition } = await import("./src/seeds/definition.ts");

// Every file is read and checked before any is installed: a set of agents
// that hand to each other should not be left half-installed by a typo in the
// last one.
const definitions = [];
let bad = 0;
for (const file of files) {
  const name = basename(file);
  let json;
  try {
    json = JSON.parse(readFileSync(resolve(file), "utf8"));
  } catch (err) {
    console.error(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
    bad++;
    continue;
  }
  const parsed = parseDefinition(json);
  if ("problems" in parsed) {
    for (const p of parsed.problems) console.error(`FAIL  ${name}: ${p}`);
    bad++;
    continue;
  }
  const d = parsed.definition;
  if (definitions.some((o) => o.agent.slug === d.agent.slug)) {
    console.error(`FAIL  ${name}: the agent "${d.agent.slug}" is defined by another file too.`);
    bad++;
    continue;
  }
  console.log(`ok    ${name}: ${d.agent.slug} — ${d.skills.length} skill(s), ${d.memories.length} memory(ies), ${d.handoffs?.length ?? 0} hand-off(s)`);
  definitions.push(d);
}
if (bad) {
  console.error(`\n${bad} of ${files.length} file(s) failed the check — nothing was installed.`);
  process.exit(1);
}
if (checkOnly) process.exit(0);

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set — nothing installed. Run with --env-file=apps/web/.env.local, or --check to only check the files.");
  process.exit(1);
}

const { applySeed } = await import("./src/seeds/apply.ts");
const { getSql } = await import("./src/client.ts");

let code = 0;
try {
  for (const definition of definitions) {
    await applySeed(definition, { skillsOnly, log: (line) => console.log(line) });
  }
  console.log(`\n${definitions.length} agent(s) installed.`);
} catch (err) {
  console.error(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  code = 1;
} finally {
  await getSql().end({ timeout: 5 }).catch(() => {});
}
process.exit(code);
