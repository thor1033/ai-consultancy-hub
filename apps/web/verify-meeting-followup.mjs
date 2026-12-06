// The Secretary's meeting follow-up and the hub's record of what it handled
// (src/lib/meetingFollowup.ts, proposedTranscripts in packages/db).
//
//   node --experimental-transform-types verify-meeting-followup.mjs
//   node --experimental-transform-types --env-file=.env.local verify-meeting-followup.mjs
//
// Why it exists: the follow-up used to keep its own record as a memory, and a
// memory written after reading Teams is always held for approval, so the
// record never moved — every hour proposed the same meeting again, and a
// meeting the clock missed by more than three hours was never followed up.
//
// Without DATABASE_URL it drives skillRunPrompt — the function every skill
// run goes through — with the seeded skill and a stand-in record: the default
// look-back, the record placed after the prompt (so it also overrides a prompt
// edited on the page that still says to write the memory), other skills left
// alone, and a record that cannot be read refusing the run. With DATABASE_URL
// it creates fixture agents and proposals and checks which ones count as
// followed up, through the real query. Fixtures are deleted here.
// Not proven: a real model honouring the record — that needs a real run.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = new URL("./src/", import.meta.url);
      for (const ext of ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"]) {
        const url = new URL(specifier.slice(2) + ext, base);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (!specifier.startsWith(".")) return nextResolve(`${specifier}.js`, context);
      if (!context.parentURL) throw err;
      for (const ext of [".ts", ".mjs", ".js", "/index.ts"]) {
        const url = new URL(specifier + ext, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
      throw err;
    }
  },
});

const checks = [];
function check(label, ok, detail = "") {
  checks.push({ label, ok });
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

const m = await import("./src/lib/meetingFollowup.ts");
// The Secretary's skills, as its definition file says them (agents/secretary.json).
const SECRETARY_SKILLS = JSON.parse(readFileSync(new URL("../../agents/secretary.json", import.meta.url), "utf8")).skills;
const followup = SECRETARY_SKILLS.find((s) => s.slug === m.FOLLOWUP_SKILL);
const prep = SECRETARY_SKILLS.find((s) => s.slug === "meeting-prep");
const skill = (s, agentId = "agent-fixture") => ({ ...s, agentId });

console.log("— the look-back —");
check("blank means the hub's default of 72 hours", [undefined, null, "", "  "].every((v) => m.followUpArgs({ lookbackHours: v }).lookbackHours === 72) && m.followUpArgs({}).lookbackHours === 72);
check("a look-back the caller gave is kept", m.followUpArgs({ lookbackHours: 720 }).lookbackHours === 720 && m.followUpArgs({ lookbackHours: "5" }).lookbackHours === "5");
check("other arguments pass through", m.followUpArgs({ only: "Check-In" }).only === "Check-In");

console.log("\n— the record, as the model reads it —");
const rows = [
  { transcriptId: "tr-newest", at: "2026-11-17T12:00:00Z", status: "pending" },
  { transcriptId: "tr-said-no", at: "2026-11-07T12:00:00Z", status: "rejected" },
];
const block = m.followUpRecord(rows);
check("it lists every transcript with its date and how it was decided", /tr-newest — meeting note proposed 2026-11-17 \(pending\)/.test(block) && /tr-said-no — meeting note proposed 2026-11-07 \(rejected\)/.test(block));
check("it says a listed transcript is skipped, unless the caller named it", /is handled/.test(block) && /Only this meeting/.test(block));
check("it says not to write the old memory, and why the note matters", /Do not write the `followed-up-transcripts` memory/.test(block) && /even a meeting that changed nothing/.test(block));
check("an empty record says so, rather than listing nothing", /none in the last 60 days/.test(m.followUpRecord([])));

console.log("\n— the prompt every skill run gets (skillRunPrompt) —");
let asked = [];
const reader = async (agentId) => {
  asked.push(agentId);
  return m.followUpRecord(rows);
};
const run = await m.skillRunPrompt(skill(followup), {}, reader);
check("the seeded follow-up fills with nothing given", !("error" in run), run.error ?? "");
check("with the hub's look-back in it", /Look back, in hours \(the hub fills in 72 when none is given\): 72/.test(run.prompt ?? ""));
check("and the record for its own agent, after the skill's prompt", asked.join() === "agent-fixture" && (run.prompt ?? "").trimEnd().endsWith("(rejected)") && run.prompt.indexOf("## Step 6") < run.prompt.indexOf("Already followed up — the hub's record"));
check("the seeded prompt no longer asks for a memory ledger", !/memory_write/.test((followup.promptTemplate.split("## Step 5")[1] ?? "")));

// A prompt edited on the skill's page before this change still tells the
// model to keep the memory; the record comes after it and says otherwise.
const edited = { ...followup, promptTemplate: `${followup.promptTemplate}\n\n## Step 5 (old)\nCall \`memory_write\` with key \`followed-up-transcripts\`.` };
const old = await m.skillRunPrompt(skill(edited), {}, reader);
check("a prompt edited on the page still gets the record, last, overriding its memory step", !("error" in old) && old.prompt.lastIndexOf("Do not write the `followed-up-transcripts` memory") > old.prompt.lastIndexOf("Call `memory_write`"));

asked = [];
const other = await m.skillRunPrompt(skill(prep), { day: "today" }, reader);
check("another skill's prompt is only filled: no record, no reader call", !("error" in other) && !/Already followed up/.test(other.prompt) && asked.length === 0);
const missing = await m.skillRunPrompt(skill(prep), {}, reader);
check("a missing required argument is still refused", "error" in missing && asked.length === 0);

const broken = await m.skillRunPrompt(skill(followup), {}, async () => {
  throw new Error("database unreachable");
});
check("a record that cannot be read refuses the run instead of proposing everything again", "error" in broken && /nothing was proposed/.test(broken.error) && /database unreachable/.test(broken.error));

console.log("\n— every skill run goes through it —");
const runs = readFileSync(new URL("./src/lib/agentRuns.ts", import.meta.url), "utf8");
const body = runs.slice(runs.indexOf("export async function runSkillForPrincipal"));
check("runSkillForPrincipal fills its prompt with skillRunPrompt, and nothing else", /await skillRunPrompt\(skill, input\.args/.test(body) && !/fillTemplate\(/.test(runs));

// ── with a database: which proposals count ──────────────────────────────────
if (!process.env.DATABASE_URL) {
  console.log("\n  (no DATABASE_URL — proposedTranscripts and the record from real proposals were not checked)\n");
} else {
  const db = await import("../../packages/db/src/index.ts");
  const sql = db.getSql();
  const stamp = Date.now();
  const made = [];
  try {
    const sec = await db.createAgent({ name: "Follow-up fixture", slug: `verify-followup-${stamp}`, instructions: "x" });
    const stranger = await db.createAgent({ name: "Other fixture", slug: `verify-followup-other-${stamp}`, instructions: "x" });
    made.push(sec, stranger);
    const note = (agentId, transcriptId, tool = "teams_notes_save") =>
      db.createProposal({ agentId, server: tool === "teams_notes_save" ? "teams-notes" : "pm-tool", tool, args: { transcriptId, meetingId: "m", summary: "s" } });
    const a1 = await note(sec.id, "tr-A");
    await sql`update proposals set created_at = now() - interval '2 days' where id = ${a1.id}`;
    await note(sec.id, "tr-A"); // proposed again: still one entry
    const b = await note(sec.id, "tr-B");
    await db.rejectProposal(b.id, "verify", "not this one");
    await note(sec.id, "tr-C", "pm_add_note"); // not the meeting note
    await note(stranger.id, "tr-D"); // another agent's
    const e = await note(sec.id, "tr-E");
    await sql`update proposals set created_at = now() - interval '90 days' where id = ${e.id}`; // older than the record
    await db.createProposal({ agentId: sec.id, server: "teams-notes", tool: "teams_notes_save", args: { summary: "no id" } });

    const got = await db.proposedTranscripts(sec.id, 60);
    check("a pending and a rejected meeting note both count as followed up", got.map((r) => r.transcriptId).sort().join() === "tr-A,tr-B", JSON.stringify(got.map((r) => r.transcriptId)));
    const a = got.filter((r) => r.transcriptId === "tr-A");
    check("a meeting proposed twice is listed once, at its newest proposal", a.length === 1 && Date.now() - new Date(a[0].at).getTime() < 60 * 60_000, a[0] && String(a[0].at));
    check("newest first", got.length === 2 && new Date(got[0].at) >= new Date(got[1].at));
    check("the rejected one says so", got.find((r) => r.transcriptId === "tr-B")?.status === "rejected");
    const fromDb = await m.skillRunPrompt(skill(followup, sec.id), {});
    check("the run's prompt carries the record from the real proposals", !("error" in fromDb) && /tr-A — meeting note proposed/.test(fromDb.prompt) && /tr-B — .*\(rejected\)/.test(fromDb.prompt));
    check("and not another tool's, another agent's, an old one or one without an id", !/tr-C|tr-D|tr-E/.test(fromDb.prompt));
  } finally {
    for (const a of made) await db.deleteAgent(a.id).catch(() => {}); // proposals go with them (on delete cascade)
    await sql.end();
  }
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed${failed.length ? ` — ${failed.length} FAILED` : ""}`);
process.exit(failed.length ? 1 : 0);
