// Verification of the team view behind Teqneo Code's Hub page
// (src/lib/mcp/teamTools.ts, src/lib/teamView.ts).
//
//   node --experimental-transform-types apps/web/verify-team-tools.mjs
//
// No database, no network: it checks how a schedule is described and, by
// reading the source, the rules that keep the tools from widening anything:
// every tool needs agent:run, team-wide approval counts are an admin's,
// schedules go through the one copy of the page's rules, and nothing here
// reaches the PM tool. Not proven here: the tools against a real database,
// which needs DATABASE_URL.
import { readFileSync } from "node:fs";
import { describeSchedule, originOf, startedBy } from "./src/lib/teamView.ts";

const checks = [];
function check(label, ok, detail = "") {
  checks.push({ label, ok });
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

console.log("— schedules, as a person reads them —");
const base = { intervalMinutes: null, atMinute: null, weekdays: [], timezone: "Europe/Copenhagen" };
check("every 30 min", describeSchedule({ ...base, kind: "every", intervalMinutes: 30 }) === "every 30 min");
check("every 2 h", describeSchedule({ ...base, kind: "every", intervalMinutes: 120 }) === "every 2 h");
check("daily 07:05", describeSchedule({ ...base, kind: "daily", atMinute: 425 }) === "daily 07:05 (Europe/Copenhagen)");
check("weekdays", describeSchedule({ ...base, kind: "daily", atMinute: 540, weekdays: [1, 2, 3, 4, 5] }).startsWith("weekdays 09:00"));
check("named days", describeSchedule({ ...base, kind: "daily", atMinute: 0, weekdays: [1, 3] }).startsWith("Mon, Wed 00:00"));

console.log("\n— what the tools may not do —");
const src = readFileSync(new URL("./src/lib/mcp/teamTools.ts", import.meta.url), "utf8");
const toolBodies = src.split("server.registerTool(").slice(1);
check("four tools", toolBodies.length === 4);
check("every tool checks agent:run first", toolBodies.every((b) => /if \(!\(await may\("agent:run"\)\)\) return notAllowed\(\);/.test(b)));
check("team-wide approval counts only for an admin", /if \(!admin\) continue;/.test(src) && /\.\.\.\(admin\s*\?\s*\{ waitingOn/.test(src));
check("non-admins list only proposals visible to them", /visibleTo: principal\.id/.test(src));
check("no tool here reaches the PM tool: the board is the PM tool's to serve", !/connectMcpServers|mcp\.execute\(|pm_[a-z_]+/.test(src));
check("schedules use the page's rules, not a copy", /createScheduleFor\(principal\.id/.test(src) && /scheduleChangeableBy\(principal\.id/.test(src));
check("an agent's own credential cannot own a schedule", /principal\.agentId\) return text\(/.test(src));
const hub = readFileSync(new URL("./src/lib/mcp/hubServer.ts", import.meta.url), "utf8");
check("the hub registers them only for callers who may run agents", /if \(canRunAgents\) registerTeamTools\(server, principal\);/.test(hub));
const actions = readFileSync(new URL("./src/app/agents/actions.ts", import.meta.url), "utf8");
check("the agent page uses the same rules", /createScheduleFor\(principal\.id, input\)/.test(actions) && /scheduleChangeableBy\(/.test(actions));

console.log("— what started a run —");
const clocks = new Map([["s1", { id: "s1", name: "Meeting Followup", when: "every 1 h", enabled: false }]]);
check(
  "a scheduled run is the clock's, though it acts as its owner",
  startedBy({ scheduleId: "s1", parentAgent: null, askedBy: "Thor" }, clocks).kind === "schedule",
);
check(
  "a run another run started names that agent, and a person's names the person",
  startedBy({ scheduleId: null, parentAgent: "Secretary", askedBy: "Thor" }, clocks).agent === "Secretary" &&
    startedBy({ scheduleId: null, parentAgent: null, askedBy: "Thor" }, clocks).name === "Thor" &&
    startedBy({ scheduleId: "gone", parentAgent: null, askedBy: null }, clocks).name === "someone",
);
const origin = originOf(
  [
    { hop: 0, id: "r2", at: "2026-11-28T14:03:00Z", agentName: "Context Steward", skill: null, scheduleId: null, askedBy: "Thor" },
    { hop: 1, id: "r1", at: new Date("2026-11-28T14:00:00Z"), agentName: "Secretary", skill: "Meeting followup", scheduleId: "s1", askedBy: "Thor" },
  ],
  clocks,
);
check(
  "a held write is traced from what started the first run down to the run that asked",
  origin.startedBy.kind === "schedule" && origin.startedBy.name === "Meeting Followup" && origin.steps.map((s) => s.run).join() === "r1,r2" && origin.steps[0].at === "2026-11-28T14:00:00.000Z",
  JSON.stringify(origin),
);
check("a run nobody knows has no origin", originOf([], clocks) === null);
check("the activity list is an admin's for every run, a person's for their own", /listActivityRuns\(\{ \.\.\.\(admin \? \{\} : \{ principalId: principal\.id \}\)/.test(src));
check("the activity list quotes only a question a person typed, outside labelled material", /by\.kind === "person" && !r\.skill && mayLeave\(r\.sensitivity\)/.test(src));

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed.`);
if (failed.length) process.exit(1);
