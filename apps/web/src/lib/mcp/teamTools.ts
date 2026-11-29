/*
 * The team, as a client outside the hub sees it: Teqneo Code's Hub page asks
 * these with the person's own hub credential (docs/teqneo-code.md).
 *
 *   hub_team_overview ....... the agents as an org chart: function, owner, where
 *                             each runs, who decides its writes, its skills and
 *                             schedules; and what is waiting on whom
 *   hub_team_board .......... the open work on the PM board, per person
 *   hub_team_projects ....... the PM tool's projects, to choose one
 *   hub_team_tasks .......... one project's open tasks, to pick one up
 *   hub_team_meetings ....... what the Secretary proposed from recent meetings
 *   hub_team_activity ....... what agents did lately, and what started each run
 *   hub_schedule_create ..... set an agent to run on a clock, owned by the caller
 *   hub_schedule_set_enabled  pause or resume one's own schedule (or any, as admin)
 *
 * Nothing here widens what a person may do. All eight need agent:run, the same
 * as the agent pages they mirror. The board is read through the hub's own
 * read-only PM-tool connection, which any agent:run caller already reaches by
 * asking the Project Manager. Team-wide approval counts are an admin's view;
 * everyone else sees only what waits for them. Schedules obey the page's rules
 * (lib/scheduleRules.ts), which is the one copy of them.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { authorize, type Principal } from "@ai-hub/authz";
import {
  getAgent,
  listActivityRuns,
  listAgents,
  listPrincipals,
  listProposals,
  listSchedules,
  listSkills,
  COMPANY_BOARD_PROJECT_ID,
  type PrincipalRow,
} from "@ai-hub/db";
import { connectMcpServers, type ConnectedMcp } from "@ai-hub/mcp";
import { mayDecide } from "@/lib/approvals";
import { resolveServer } from "@/lib/runSession";
import { createScheduleFor, pauseOrResumeSchedule, scheduleChangeableBy } from "@/lib/scheduleRules";
import { connectionsKeptInside, mayLeave } from "@/lib/sensitivity";
import { boardByOwner, describeSchedule, meetingsFrom, openTasks, projectChoices, startedBy, withTrackNames, type ScheduleLabel } from "@/lib/teamView";
import { text } from "@/lib/mcp/memoryTools";

/** The board the team view reads: a deployment's own (HUB_BOARD_PROJECT_ID), else the company's. */
const boardProject = () => process.env.HUB_BOARD_PROJECT_ID?.trim() || COMPANY_BOARD_PROJECT_ID;

/** The agent whose runs are meetings: it reads the transcripts and proposes what they changed. */
const MEETING_AGENT = "secretary";

/** The hub's read-scoped PM-tool connection, the one the product owners hold. */
const PM_READ_SERVER = "pm-tool-read";

const toolNameFor = (slug: string) => `hub_agent_${slug.replace(/-/g, "_")}`;

function nameOf(row: PrincipalRow | undefined, fallback: string): string {
  return row?.displayName?.trim() || row?.email || fallback;
}

/**
 * One read of the PM tool through the hub's read-only connection, for the
 * three tools that show the board. Fails closed, in words: not declared, or
 * labelled above internal (docs/sensitivity.md: such a connection is not
 * handed to a client outside the hub), or the PM tool's own refusal.
 */
async function readPm(tool: "pm_list_tasks" | "pm_list_projects" | "pm_get_project", args: Record<string, unknown>): Promise<{ ok: true; data: unknown } | { ok: false; why: string }> {
  const config = resolveServer(PM_READ_SERVER);
  if (!config) return { ok: false, why: `The PM board is not connected to this hub ("${PM_READ_SERVER}" is not declared).` };
  if ((await connectionsKeptInside()).has(PM_READ_SERVER)) {
    return { ok: false, why: "The PM board is labelled confidential on this hub, so it is read in the hub, not from here." };
  }
  let mcp: ConnectedMcp | undefined;
  try {
    mcp = await connectMcpServers([config]);
    const out = await mcp.execute(tool, args);
    if (out.startsWith("Tool error:") || out.startsWith("Error:")) return { ok: false, why: `The PM board answered: ${out}` };
    return { ok: true, data: JSON.parse(out) as unknown };
  } catch (err) {
    return { ok: false, why: `Could not read the PM board: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    await mcp?.close().catch(() => {});
  }
}

/** Every schedule by id, as a run's origin names it. */
export async function scheduleLabels(): Promise<Map<string, ScheduleLabel>> {
  return new Map((await listSchedules()).map((s) => [s.id, { id: s.id, name: s.name, when: describeSchedule(s), enabled: s.enabled }]));
}

/** How much of a question a person typed is shown in the activity list. */
const ASKED_MAX = 200;

export function registerTeamTools(server: McpServer, principal: Principal): void {
  const may = (action: Parameters<typeof authorize>[1]) => authorize(principal, action);
  const notAllowed = () => text("You are not permitted to run agents, so the team view is not offered.");

  server.registerTool(
    "hub_team_overview",
    {
      description:
        "The team of agents as an org chart: each agent's function, owner, where it runs (hub, Claude Code, or both), " +
        "who decides its writes, its skills and its schedules; plus what is waiting for your approval (and, for an admin, on whom).",
      inputSchema: {},
    },
    async () => {
      if (!(await may("agent:run"))) return notAllowed();
      const admin = await may("admin:manage");
      const [summaries, people, schedules, skills, pending] = await Promise.all([
        listAgents(),
        listPrincipals(),
        listSchedules(),
        listSkills(),
        listProposals({ status: "pending", ...(admin ? {} : { visibleTo: principal.id }), limit: 500 }),
      ]);
      const byId = new Map(people.map((p) => [p.id, p]));

      const agents = await Promise.all(
        summaries.map(async (a) => {
          const full = await getAgent(a.slug);
          return {
            slug: a.slug,
            name: a.name,
            description: a.description ?? "",
            enabled: a.enabled,
            tool: toolNameFor(a.slug),
            placement: a.placement,
            function: a.functionName?.trim() || null,
            owner: a.owner?.trim() || null,
            approvalsTo: (full?.sendApprovalsTo ?? []).map((id) => nameOf(byId.get(id), id)),
            skills: skills.filter((s) => s.agentId === a.id && s.enabled).map((s) => ({ slug: s.slug, name: s.name })),
            schedules: schedules
              .filter((s) => s.agentId === a.id)
              .map((s) => ({
                id: s.id,
                name: s.name,
                when: describeSchedule(s),
                enabled: s.enabled,
                lastRunAt: s.lastRunAt,
                lastError: s.lastError,
                owner: nameOf(byId.get(s.ownerPrincipalId), "someone"),
                yours: s.ownerPrincipalId === principal.id,
              })),
          };
        }),
      );

      // What waits on whom: a write waits on the person whose run it was and on
      // whoever it was sent to (admins can always decide, so they are not listed).
      let waitingForYou = 0;
      const waitingOn = new Map<string, number>();
      for (const p of pending) {
        if (await mayDecide(principal, p)) waitingForYou++;
        if (!admin) continue;
        const deciders = new Set<string>(p.sentTo.map((x) => x.name));
        if (p.principalId) deciders.add(nameOf(byId.get(p.principalId), p.principalId));
        if (deciders.size === 0) deciders.add("an admin");
        for (const d of deciders) waitingOn.set(d, (waitingOn.get(d) ?? 0) + 1);
      }

      const me = byId.get(principal.id);
      return text({
        you: { name: nameOf(me, principal.email ?? principal.id), admin },
        agents,
        approvals: {
          waitingForYou,
          ...(admin
            ? { waitingOn: [...waitingOn.entries()].map(([person, count]) => ({ person, count })).sort((a, b) => b.count - a.count) }
            : {}),
        },
      });
    },
  );

  server.registerTool(
    "hub_team_board",
    {
      description:
        "The open work on the PM board, per person: how many open, late and in review, and each person's tasks, late first. " +
        "Read through the hub's read-only PM-tool connection.",
      inputSchema: {
        projectId: z.string().optional().describe("PM project id. Default: the company's own board."),
      },
    },
    async ({ projectId }) => {
      if (!(await may("agent:run"))) return notAllowed();
      const read = await readPm("pm_list_tasks", { projectId: projectId ?? boardProject() });
      if (!read.ok) return text(read.why);
      const parsed = read.data as { tasks?: Parameters<typeof boardByOwner>[0] };
      return text({ projectId: projectId ?? boardProject(), people: boardByOwner(parsed.tasks ?? []) });
    },
  );

  server.registerTool(
    "hub_team_projects",
    {
      description:
        "The PM tool's projects, most recently touched first: id, name and how many tasks are open. " +
        "Read through the hub's read-only PM-tool connection. Use an id with hub_team_tasks.",
      inputSchema: {},
    },
    async () => {
      if (!(await may("agent:run"))) return notAllowed();
      const read = await readPm("pm_list_projects", {});
      if (!read.ok) return text(read.why);
      return text({ board: boardProject(), projects: projectChoices(read.data) });
    },
  );

  server.registerTool(
    "hub_team_tasks",
    {
      description:
        "One PM project's open tasks, each with its id, track, owner, due date and description: what a person needs to pick one up. " +
        "Read through the hub's read-only PM-tool connection; it changes nothing.",
      inputSchema: {
        projectId: z.string().optional().describe("PM project id, from hub_team_projects. Default: the company's own board."),
      },
    },
    async ({ projectId }) => {
      if (!(await may("agent:run"))) return notAllowed();
      const id = projectId ?? boardProject();
      // The track names are a second read. Without them the list still answers, with the ids.
      const [read, project] = await Promise.all([
        readPm("pm_list_tasks", { projectId: id }),
        readPm("pm_get_project", { projectId: id, sections: ["tracks"] }),
      ]);
      if (!read.ok) return text(read.why);
      const parsed = read.data as { tasks?: Record<string, unknown>[] };
      const tracks = project.ok ? (project.data as { tracks?: unknown }).tracks : [];
      return text({ projectId: id, tasks: openTasks(withTrackNames(parsed.tasks ?? [], tracks)) });
    },
  );

  server.registerTool(
    "hub_team_meetings",
    {
      description:
        "What the Secretary proposed from recent meetings, one entry per meeting, newest first: each change to the board " +
        "(a task created or updated, a note), whether it still waits for approval, and the agent a task is meant for. " +
        "Yours: the ones you may decide (all of them, for an admin). Decide one with hub_decide_proposal.",
      inputSchema: {
        days: z.number().int().min(1).max(60).optional().describe("How far back to look. Default 14."),
      },
    },
    async ({ days }) => {
      if (!(await may("agent:run"))) return notAllowed();
      const secretary = await getAgent(MEETING_AGENT);
      if (!secretary) return text(`This hub has no "${MEETING_AGENT}" agent, so there are no meetings to show.`);
      const admin = await may("admin:manage");
      // The same reach as hub_list_proposals: a person's own runs and what was sent to them.
      const rows = await listProposals({ agentId: secretary.id, ...(admin ? {} : { visibleTo: principal.id }), limit: 500 });
      const since = Date.now() - (days ?? 14) * 86_400_000;
      const recent = rows.filter((p) => new Date(p.runAt ?? p.createdAt).getTime() >= since);
      return text({
        days: days ?? 14,
        meetings: meetingsFrom(
          recent.map((p) => ({
            id: p.id,
            runId: p.runId,
            runAt: p.runAt,
            createdAt: p.createdAt,
            tool: p.tool,
            status: p.status,
            reason: p.reason,
            error: p.error,
            // A run that read confidential material keeps its arguments and result in the hub (docs/sensitivity.md).
            args: mayLeave(p.runSensitivity) ? p.args : null,
            result: mayLeave(p.runSensitivity) ? p.result : null,
          })),
        ),
      });
    },
  );

  server.registerTool(
    "hub_team_activity",
    {
      description:
        "What agents did lately, newest first: each run with its agent, what started it (a schedule, another agent's run, or a person), " +
        "how it went, and how many writes it left waiting for approval. Yours: the runs that acted as you (every run, for an admin). " +
        "Use it to see why approvals are arriving, and pause a schedule with hub_schedule_set_enabled.",
      inputSchema: {
        days: z.number().int().min(1).max(30).optional().describe("How far back to look. Default 2."),
        limit: z.number().int().min(1).max(200).optional().describe("How many runs. Default 60."),
      },
    },
    async ({ days, limit }) => {
      if (!(await may("agent:run"))) return notAllowed();
      const admin = await may("admin:manage");
      const [runs, schedules] = await Promise.all([
        listActivityRuns({ ...(admin ? {} : { principalId: principal.id }), days: days ?? 2, limit: limit ?? 60 }),
        scheduleLabels(),
      ]);
      return text({
        days: days ?? 2,
        runs: runs.map((r) => {
          const by = startedBy({ scheduleId: r.scheduleId, parentAgent: r.parentSessionId ? r.parentAgentName ?? "another agent" : null, askedBy: r.askedBy }, schedules);
          // Only a question a person typed is quoted, and only outside labelled material: a skill's
          // filled template and a hand-off carry what another run read (docs/sensitivity.md).
          const quotable = by.kind === "person" && !r.skill && mayLeave(r.sensitivity);
          return {
            run: r.id,
            agent: r.agentName ?? "an agent",
            agentSlug: r.agentSlug,
            skill: r.skill,
            at: new Date(r.at).toISOString(),
            status: r.status,
            startedBy: by,
            ...(quotable && r.prompt ? { asked: r.prompt.slice(0, ASKED_MAX) } : {}),
            ...(r.status === "failed" ? { error: mayLeave(r.sensitivity) ? (r.error ?? "It did not finish.").slice(0, 300) : "It did not finish." } : {}),
            proposed: r.proposed,
            waiting: r.waiting,
          };
        }),
      });
    },
  );

  server.registerTool(
    "hub_schedule_create",
    {
      description:
        "Set a hub agent to run on a clock: every N minutes, or daily at a time on chosen weekdays. " +
        "The schedule is yours and runs with your reach; its writes wait for approval like any run's.",
      inputSchema: {
        agent: z.string().describe("The agent's slug."),
        name: z.string().min(1).describe("What the schedule is for, e.g. 'Monday status'."),
        prompt: z.string().min(1).describe("What to ask the agent each time."),
        kind: z.enum(["every", "daily"]),
        intervalMinutes: z.number().int().min(5).optional().describe("For kind 'every'."),
        time: z
          .string()
          .regex(/^\d{1,2}:\d{2}$/)
          .optional()
          .describe("For kind 'daily': local time, HH:MM."),
        weekdays: z.array(z.number().int().min(0).max(6)).optional().describe("For kind 'daily': 0=Sunday … 6=Saturday. Empty: every day."),
        timezone: z.string().optional().describe("IANA zone, e.g. Europe/Copenhagen. Default: the hub's."),
      },
    },
    async ({ agent: slug, name, prompt, kind, intervalMinutes, time, weekdays, timezone }) => {
      if (!(await may("agent:run"))) return notAllowed();
      if (principal.agentId) return text("An agent's own credential cannot own a schedule; a person sets it up.");
      const agent = await getAgent(slug);
      if (!agent) return text(`No agent "${slug}".`);
      let atMinute: number | null = null;
      if (kind === "daily") {
        if (!time) return text("A daily schedule needs a time (HH:MM).");
        const [h, m] = time.split(":").map(Number);
        if (h! > 23 || m! > 59) return text(`"${time}" is not a time of day.`);
        atMinute = h! * 60 + m!;
      } else if (!intervalMinutes) {
        return text("An 'every' schedule needs intervalMinutes.");
      }
      const created = await createScheduleFor(principal.id, {
        agentId: agent.id,
        name,
        prompt,
        kind,
        intervalMinutes: kind === "every" ? intervalMinutes ?? null : null,
        atMinute,
        weekdays: weekdays ?? [],
        ...(timezone ? { timezone } : {}),
      });
      if ("error" in created) return text(`Not created: ${created.error}`);
      return text({ created: { id: created.schedule.id, name: created.schedule.name, agent: slug, when: describeSchedule(created.schedule) } });
    },
  );

  server.registerTool(
    "hub_schedule_set_enabled",
    {
      description: "Pause or resume a schedule. Yours, or any as an admin.",
      inputSchema: { id: z.string(), enabled: z.boolean() },
    },
    async ({ id, enabled }) => {
      if (!(await may("agent:run"))) return notAllowed();
      const schedule = await scheduleChangeableBy(principal.id, await may("admin:manage"), id);
      if ("error" in schedule) return text(schedule.error);
      await pauseOrResumeSchedule(schedule, enabled);
      return text({ id, enabled });
    },
  );
}
