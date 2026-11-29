import { getSql } from "./client";

/*
 * Proposals — a held tool call, waiting for a person (docs/approvals.md).
 *
 * The store is deliberately dumb: it records what was held and what was
 * decided. Which calls are held, and who may decide, is policy and lives in
 * apps/web/src/lib/approvals.ts, next to the code that executes them.
 */

export type ProposalStatus = "pending" | "approved" | "executed" | "failed" | "rejected";

export interface Proposal {
  id: string;
  agentId: string | null;
  runId: string | null;
  principalId: string | null;
  server: string;
  tool: string;
  args: Record<string, unknown>;
  description: string;
  /** The agent's one line for the approver; null when it gave none. */
  reason: string | null;
  /**
   * The people it was sent to decide, in the order they were picked; empty
   * when it is with whoever the run acted as. Any one of them may decide.
   */
  sentTo: { id: string; name: string }[];
  /** Who sent it; null with a non-empty sentTo means the agent's own setting sent it. */
  assignedBy: string | null;
  assignedAt: string | null;
  assignNote: string | null;
  /** What the agent asked for, when a person has changed `args` since; null when nobody has. */
  originalArgs: Record<string, unknown> | null;
  editedBy: string | null;
  editedAt: string | null;
  status: ProposalStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  result: string | null;
  error: string | null;
  createdAt: string;
  /** Its arguments and result were removed by retention after the decision (docs/retention.md). */
  contentExpiredAt: string | null;
  /** Joined for display. */
  agentName: string | null;
  agentSlug: string | null;
  principalName: string | null;
  assignedByName: string | null;
  editedByName: string | null;
  /** The label of the run that proposed it (docs/sensitivity.md); its arguments may carry that material. */
  runSensitivity: "internal" | "confidential" | "special";
  runPrompt: string | null;
  /** When the run that made it started — proposals are shown grouped by run. */
  runAt: string | null;
}

export interface ProposalInput {
  agentId?: string | null;
  runId?: string | null;
  principalId?: string | null;
  server: string;
  tool: string;
  args: Record<string, unknown>;
  description?: string;
  reason?: string | null;
  /** Sent to these people as it is made: the agent's "send its approvals to" setting. */
  sentTo?: string[];
}

const COLUMNS = `
  p.id, p.agent_id as "agentId", p.run_id as "runId", p.principal_id as "principalId",
  p.server, p.tool, p.args, p.description, p.reason, p.status,
  p.decided_by as "decidedBy", p.decided_at as "decidedAt", p.note, p.result, p.error,
  p.created_at as "createdAt", p.content_expired_at as "contentExpiredAt",
  coalesce((select json_agg(json_build_object('id', x.id, 'name', coalesce(nullif(pp.display_name, ''), pp.email, x.id)) order by x.n)
              from unnest(p.sent_to) with ordinality as x(id, n)
              left join principals pp on pp.id = x.id), '[]'::json) as "sentTo",
  p.assigned_by as "assignedBy",
  p.assigned_at as "assignedAt", p.assign_note as "assignNote",
  p.original_args as "originalArgs", p.edited_by as "editedBy", p.edited_at as "editedAt",
  pe.display_name as "editedByName",
  a.name as "agentName", a.slug as "agentSlug",
  pr.display_name as "principalName",
  pb.display_name as "assignedByName",
  coalesce(s.sensitivity, 'internal') as "runSensitivity",
  s.prompt as "runPrompt",
  s.created_at as "runAt"
`;
const JOINS = `
  from proposals p
  left join agents a on a.id = p.agent_id
  left join principals pr on pr.id = p.principal_id
  left join principals pb on pb.id = p.assigned_by
  left join principals pe on pe.id = p.edited_by
  left join agent_sessions s on s.id = p.run_id
`;

export async function createProposal(input: ProposalInput): Promise<Proposal> {
  const sql = getSql();
  const sentTo = [...new Set(input.sentTo ?? [])];
  const [row] = await sql<{ id: string }[]>`
    insert into proposals (agent_id, run_id, principal_id, server, tool, args, description, reason,
                           sent_to, assigned_to, assigned_at)
    values (${input.agentId ?? null}, ${input.runId ?? null}, ${input.principalId ?? null},
            ${input.server}, ${input.tool},
            ${sql.json((input.args ?? {}) as Parameters<typeof sql.json>[0])},
            ${(input.description ?? "").slice(0, 2000)},
            ${input.reason?.trim().slice(0, 1000) || null},
            ${sentTo}::text[], ${sentTo[0] ?? null}, ${sentTo.length ? sql`now()` : null})
    returning id
  `;
  return (await getProposal(row.id))!;
}

export async function getProposal(id: string): Promise<Proposal | null> {
  const sql = getSql();
  const rows = await sql<Proposal[]>`select ${sql.unsafe(COLUMNS)} ${sql.unsafe(JOINS)} where p.id = ${id}`;
  return rows[0] ?? null;
}

export interface ProposalFilter {
  status?: ProposalStatus | ProposalStatus[];
  /** Only proposals whose run acted as this principal. */
  principalId?: string;
  /** Only proposals this principal may see without being an admin: the run acted as them, or it was sent to them (among others). */
  visibleTo?: string;
  runId?: string;
  agentId?: string;
  limit?: number;
}

export async function listProposals(filter: ProposalFilter = {}): Promise<Proposal[]> {
  const sql = getSql();
  const statuses = filter.status === undefined ? null : Array.isArray(filter.status) ? filter.status : [filter.status];
  return sql<Proposal[]>`
    select ${sql.unsafe(COLUMNS)} ${sql.unsafe(JOINS)}
     where ${statuses ? sql`p.status = any(${statuses}::text[])` : sql`true`}
       and ${filter.principalId ? sql`p.principal_id = ${filter.principalId}` : sql`true`}
       and ${filter.visibleTo ? sql`(p.principal_id = ${filter.visibleTo} or ${filter.visibleTo} = any(p.sent_to))` : sql`true`}
       and ${filter.runId ? sql`p.run_id = ${filter.runId}` : sql`true`}
       and ${filter.agentId ? sql`p.agent_id = ${filter.agentId}` : sql`true`}
     order by p.created_at desc
     limit ${filter.limit ?? 50}
  `;
}

export async function pendingProposalCount(principalId?: string): Promise<number> {
  const sql = getSql();
  const [row] = await sql<{ n: number }[]>`
    select count(*)::int as n from proposals
     where status = 'pending'
       and ${principalId ? sql`principal_id = ${principalId}` : sql`true`}
  `;
  return row?.n ?? 0;
}

/**
 * What is waiting on one person: sent to them, plus their own runs' writes
 * that were not sent on to someone else. The count the rail shows.
 */
export async function waitingOnCount(principalId: string): Promise<number> {
  const sql = getSql();
  const [row] = await sql<{ n: number }[]>`
    select count(*)::int as n from proposals
     where status = 'pending'
       and (${principalId} = any(sent_to) or (principal_id = ${principalId} and cardinality(sent_to) = 0))
  `;
  return row?.n ?? 0;
}

/**
 * Send a pending proposal to people to decide — one or several; the list
 * replaces whoever it was with. Conditional on `pending`, like every other
 * transition: a proposal decided a second ago cannot be sent on. An empty
 * list takes it back to whoever the run acted as.
 */
export async function assignProposal(
  id: string,
  to: string[],
  by: string,
  note?: string | null,
): Promise<boolean> {
  const sql = getSql();
  const list = [...new Set(to)];
  const sent = list.length > 0;
  const rows = await sql`
    update proposals
       set sent_to = ${list}::text[], assigned_to = ${list[0] ?? null},
           assigned_by = ${sent ? by : null},
           assigned_at = ${sent ? sql`now()` : null},
           assign_note = ${sent ? (note ?? "").trim().slice(0, 1000) || null : null}
     where id = ${id} and status = 'pending'
  `;
  return rows.count > 0;
}

/**
 * Replace a pending proposal's arguments with a person's corrected ones. What
 * the agent asked for is kept the first time, and never overwritten after.
 * Conditional on `pending`: a write that already ran cannot be rewritten.
 */
export async function editProposal(id: string, args: Record<string, unknown>, editedBy: string): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    update proposals
       set original_args = coalesce(original_args, args),
           args = ${sql.json(args as Parameters<typeof sql.json>[0])},
           edited_by = ${editedBy}, edited_at = now()
     where id = ${id} and status = 'pending'
  `;
  return rows.count > 0;
}

/**
 * Take a pending proposal for execution. Conditional on `pending`, so two
 * people approving at the same second produce one execution, not two.
 */
export async function claimProposal(id: string, decidedBy: string): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    update proposals set status = 'approved', decided_by = ${decidedBy}, decided_at = now()
     where id = ${id} and status = 'pending'
  `;
  return rows.count > 0;
}

export async function finishProposal(id: string, outcome: { result: string } | { error: string }): Promise<void> {
  const sql = getSql();
  if ("result" in outcome) {
    await sql`update proposals set status = 'executed', result = ${outcome.result.slice(0, 20000)} where id = ${id}`;
  } else {
    await sql`update proposals set status = 'failed', error = ${outcome.error.slice(0, 2000)} where id = ${id}`;
  }
}

export async function rejectProposal(id: string, decidedBy: string, note?: string): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    update proposals set status = 'rejected', decided_by = ${decidedBy}, decided_at = now(),
                         note = ${(note ?? "").slice(0, 2000) || null}
     where id = ${id} and status = 'pending'
  `;
  return rows.count > 0;
}

/**
 * A proposal for exactly this call that is still waiting or already ran —
 * for callers that must not hold the same write twice (a webhook GitHub
 * redelivers). A rejected or failed one does not count: proposing again
 * after a "no" is a new question.
 */
export async function findLiveProposal(server: string, tool: string, args: Record<string, unknown>): Promise<Proposal | null> {
  const sql = getSql();
  const rows = await sql<Proposal[]>`
    select ${sql.unsafe(COLUMNS)} ${sql.unsafe(JOINS)}
     where p.server = ${server} and p.tool = ${tool}
       and p.args = ${sql.json(args as Parameters<typeof sql.json>[0])}::jsonb
       and p.status in ('pending', 'approved', 'executed')
     order by p.created_at desc
     limit 1
  `;
  return rows[0] ?? null;
}

/** A meeting an agent has already followed up, as its proposals record it. */
export interface ProposedTranscript {
  transcriptId: string;
  /** When the newest proposal for it was made. */
  at: string;
  status: ProposalStatus;
}

/**
 * The transcripts an agent's runs have proposed a meeting note for, newest
 * first — the hub's record of which meetings are followed up.
 *
 * Read off proposals rather than kept in the agent's memory. A follow-up run
 * reads Teams before it could write a memory, so that write is always held
 * (lib/approvals.ts, F10) and the record never moved on its own: every hourly
 * run in the window proposed the same meeting again. A proposal is written by
 * the hub the moment it is held, whatever the founders later decide — which is
 * exactly "handled means proposed". Any status counts: a "no" is an answer,
 * not a reason to ask again every hour.
 *
 * Bounded by `sinceDays`, and only as good as retention allows: a decided
 * proposal's arguments are cleared after the answers period (docs/retention.md),
 * which is far longer than the 30 days of meetings Teams lists.
 */
export async function proposedTranscripts(agentId: string, sinceDays = 60, tool = "teams_notes_save"): Promise<ProposedTranscript[]> {
  const sql = getSql();
  const rows = await sql<ProposedTranscript[]>`
    select distinct on (p.args->>'transcriptId')
           p.args->>'transcriptId' as "transcriptId", p.created_at as at, p.status
      from proposals p
     where p.agent_id = ${agentId} and p.tool = ${tool}
       and coalesce(p.args->>'transcriptId', '') <> ''
       and p.created_at > now() - make_interval(days => ${sinceDays})
     order by p.args->>'transcriptId', p.created_at desc
  `;
  return [...rows].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}
