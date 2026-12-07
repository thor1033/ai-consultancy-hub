import type { Principal } from "@teqneo-hub/authz";
import { identifierRefusal } from "@teqneo-hub/mcp/detect";
import { syncSource, TEAMS_NOTES_COLLECTION } from "@teqneo-hub/rag";
import { authorize } from "@teqneo-hub/authz";
import {
  assignProposal,
  claimProposal,
  editProposal,
  createProposal,
  finishProposal,
  getAgent,
  getPrincipal,
  getProposal,
  listPeople,
  rejectProposal,
  type McpEntry,
  type PrincipalRow,
  type Proposal,
} from "@teqneo-hub/db";
import { connectMcpServers, type ConnectedMcp, type McpToolInfo } from "@teqneo-hub/mcp";
import { isReadOnlyTool } from "@/lib/mcp/proxyTools";
import { entryName, resolveServer } from "@/lib/runSession";
import { loadHubConnections } from "@/lib/connections";
import { memoryReachForId, narrowToPersonal, type RunMemoryScope } from "@/lib/memoryScope";

/*
 * The approval gate.
 *
 * No agent writes unattended until a person has said yes. A tool call that
 * would write is HELD: recorded as a proposal, and the model is told so. A
 * person approves it, and the hub executes the very call that was held — the
 * same tool, the same arguments, shown to the approver byte for byte. Nothing
 * is re-derived at approval time, because an approver approves what they saw.
 *
 * What counts as a write is the server's word, read conservatively: a tool is
 * a write unless it carries readOnlyHint: true. "Not proven read-only" is the
 * safe reading, the same one proxyTools.ts uses to drop writes. A server that
 * annotates nothing therefore has every tool held until it annotates — or
 * until an admin marks the agent's entry `"writes": "allow"`, which is the one
 * switch, and it is per agent, per server, so it can be audited in /agents.
 *
 * Two things are never held: the agent's own memory (it never leaves the
 * hub), and the hub's own hub_* tools (each decides for itself).
 *
 * THE REASON LINE. A held call shows the approver its tool and arguments —
 * and `status: inprogress, taskId: t_ft87883` says nothing about why. So the
 * gate adds one argument, `reason`, to the schema of every tool it will hold,
 * described to the model as the line a person reads before approving. It is
 * taken out of the arguments before the call is recorded, so the upstream
 * never sees it and what runs on approval is exactly what the upstream
 * declared; it is stored on the proposal and shown beside the arguments. A
 * call without one is still held — the gate does not refuse a write for
 * lacking a sentence — it just reads worse on /approvals.
 */

export const REASON_ARG = "reason";
const REASON_DESCRIPTION =
  "For the person who approves this on the hub's Approvals page: one or two sentences saying what this changes and the evidence " +
  "(a transcript time and quote, a commit, who asked). Required for every write. It is not sent to the tool.";

type ToolDef = ConnectedMcp["tools"][number];

/** Whether the upstream itself declares a `reason` argument, in which case the hub leaves it alone. */
function upstreamOwnsReason(tool: Pick<McpToolInfo, "inputSchema">): boolean {
  const props = (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties;
  return Boolean(props && Object.prototype.hasOwnProperty.call(props, REASON_ARG));
}

/** The JSON Schema of a held tool, with the reason line added and required. */
export function withReasonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const props = ((schema.properties as Record<string, unknown> | undefined) ?? {});
  if (Object.prototype.hasOwnProperty.call(props, REASON_ARG)) return schema;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  return {
    ...schema,
    type: "object",
    properties: { ...props, [REASON_ARG]: { type: "string", description: REASON_DESCRIPTION } },
    required: [...required, REASON_ARG],
  };
}

/** The upstream tool, as the model should see it when its calls are held. */
export function withReason(tool: McpToolInfo): McpToolInfo {
  return upstreamOwnsReason(tool) ? tool : { ...tool, inputSchema: withReasonSchema(tool.inputSchema) };
}

/** Split the reason the gate asked for off the arguments the upstream declared. */
export function takeReason(tool: Pick<McpToolInfo, "inputSchema">, input: unknown): { args: Record<string, unknown>; reason: string | null } {
  const args = (input && typeof input === "object" ? { ...(input as Record<string, unknown>) } : {}) as Record<string, unknown>;
  if (upstreamOwnsReason(tool)) return { args, reason: null };
  const raw = args[REASON_ARG];
  delete args[REASON_ARG];
  return { args, reason: typeof raw === "string" && raw.trim() ? raw.trim() : null };
}

export type WritesPolicy = "ask" | "allow";

/** The entry's policy for tools that write. Anything but an explicit "allow" asks. */
export function writesPolicy(entry: McpEntry | undefined): WritesPolicy {
  return (entry as { writes?: unknown } | undefined)?.writes === "allow" ? "allow" : "ask";
}

export const NEVER_HELD_SERVERS: ReadonlySet<string> = new Set(["memory"]);

/** Whether a call to this tool must be approved before it runs. */
export function needsApproval(tool: Pick<McpToolInfo, "name" | "server" | "annotations">, entry: McpEntry | undefined): boolean {
  if (NEVER_HELD_SERVERS.has(tool.server)) return false;
  if (tool.name.startsWith("hub_")) return false;
  if (isReadOnlyTool(tool as McpToolInfo)) return false;
  return writesPolicy(entry) === "ask";
}

/** What the model is told instead of a result. Explicit, so it does not retry or pretend. */
export function heldText(proposal: Pick<Proposal, "id" | "tool" | "server">): string {
  return (
    `HELD FOR APPROVAL. \`${proposal.tool}\` (${proposal.server}) was NOT executed. ` +
    `It is recorded as proposal ${proposal.id} and a person must approve it on the hub's Approvals page ` +
    `before it happens. Carry on as if it has not happened: do not retry it, do not assume its effect, ` +
    `and tell the reader exactly what you proposed and that it awaits approval.`
  );
}

export interface GateContext {
  agentId?: string | null;
  runId?: string | null;
  principalId?: string | null;
  /** The agent's server entries, for the per-entry policy. */
  entries?: McpEntry[];
  /**
   * Filled in as calls are held: the names of tools whose calls did not
   * happen. A caller that does something after a tool "was used" (filing
   * saved notes, say) checks this first, because the model's call is in
   * toolsUsed whether or not the hub let it through.
   */
  held?: Set<string>;
  /**
   * Set once the run has read something from outside the hub — any tool that
   * is not the agent's own memory, or another agent's answer. From then on
   * the run's memory writes are held too (see gate). Shared with the caller,
   * so a tool the gate does not wrap (asking another agent) can set it.
   */
  outside?: { from: string | null };
  /**
   * Where this run's memory writes go (lib/memoryScope.ts). The gate puts it
   * on every memory_write as `__place` — after removing any the model sent —
   * and narrows it to personal once the run reads outside content. Omitted:
   * the memory server's own default (the run's person, else shared).
   */
  memory?: RunMemoryScope;
}

/** The argument the gate sets on memory_write; never the model's. */
export const MEMORY_PLACE_ARG = "__place";

/**
 * Memory tools that change what the agent remembers. Held once a run has read
 * outside content (docs/data-protection-review.md, F10): an email or a
 * connected system can carry instructions, and an agent talked into
 * remembering something would carry it into every later run — everyone's,
 * while memory is shared across the agent. Before the run reads anything
 * outside, memory stays unheld: it is the agent's own notebook.
 */
export const MEMORY_WRITE_TOOLS: ReadonlySet<string> = new Set(["memory_write", "memory_set_active", "memory_forget"]);

/** Tools that write a memory's content: refused when it carries an identifier. */
const REMEMBERING_TOOLS: ReadonlySet<string> = new Set(["memory_write", "knowledge_remember_for"]);

/**
 * The tool list the model sees, and the executor behind it.
 *
 * Read tools pass straight through, writes become proposals, and every tool
 * whose calls will be held carries the reason line in its schema — the two
 * halves agree because they are decided by the same `needsApproval`.
 */
export function gate(mcp: ConnectedMcp, ctx: GateContext): { tools: ToolDef[]; execute: ConnectedMcp["execute"] } {
  const byName = new Map(mcp.details.map((t) => [t.name, t]));
  const entryFor = (server: string) => ctx.entries?.find((e) => entryName(e) === server);
  const isHeld = (tool: McpToolInfo | undefined) => Boolean(tool && needsApproval(tool, entryFor(tool.server)));

  const tools = mcp.tools.map((t) => {
    const detail = byName.get(t.name);
    // The model never sees where a memory goes as something it can set.
    if (detail?.server === "memory") t = withoutPlaceArg(t);
    if (!isHeld(detail) || upstreamOwnsReason(detail!)) return t;
    return { ...t, input_schema: withReasonSchema(t.input_schema as Record<string, unknown>) as ToolDef["input_schema"] };
  });

  const outside = ctx.outside ?? { from: null };
  const execute: ConnectedMcp["execute"] = async (name, rawInput) => {
    const tool = byName.get(name);
    let input = rawInput;
    if (tool?.server === "memory") {
      // Whatever the model put there is dropped; the hub's place goes in.
      const rest = { ...((rawInput ?? {}) as Record<string, unknown>) };
      delete rest[MEMORY_PLACE_ARG];
      input = rest;
      if (tool.name === "memory_write" && ctx.memory) {
        if (!ctx.memory.place) return `Not remembered: ${ctx.memory.why}, so there is nobody it could be kept for.`;
        input = { ...rest, [MEMORY_PLACE_ARG]: JSON.stringify(ctx.memory.place) };
      }
    }
    // A memory carrying a CPR, card or account number is refused here, before
    // it could become a proposal a person approves without noticing the number
    // (docs/sensitivity.md). The store refuses it too; this says so sooner.
    if (tool && REMEMBERING_TOOLS.has(tool.name)) {
      const args = (input ?? {}) as { key?: unknown; content?: unknown };
      const refusal = identifierRefusal(`${String(args.key ?? "")}\n${String(args.content ?? "")}`);
      if (refusal) return refusal;
    }
    if (tool && isHeld(tool)) {
      const proposal = await hold(tool, input, ctx);
      ctx.held?.add(tool.name);
      return heldText(proposal);
    }
    if (tool && tool.server === "memory" && MEMORY_WRITE_TOOLS.has(tool.name) && outside.from) {
      const proposal = await hold(tool, input, ctx, `Remembered after reading from ${outside.from} in the same run, so a person checks it first: what an agent remembers is loaded into later runs.`);
      ctx.held?.add(tool.name);
      return heldText(proposal);
    }
    const out = await mcp.execute(name, input);
    // Anything that is not the agent's own memory came from outside the hub:
    // what the run remembers from here on is kept for its person alone.
    if (tool && tool.server !== "memory") {
      if (!outside.from) outside.from = tool.server;
      if (ctx.memory) narrowToPersonal(ctx.memory, `it read from ${tool.server}`);
    }
    return out;
  };
  return { tools, execute };
}

function withoutPlaceArg(t: ToolDef): ToolDef {
  const schema = t.input_schema as { properties?: Record<string, unknown>; required?: string[] };
  if (!schema?.properties || !(MEMORY_PLACE_ARG in schema.properties)) return t;
  const properties = { ...schema.properties };
  delete properties[MEMORY_PLACE_ARG];
  return { ...t, input_schema: { ...schema, properties, required: (schema.required ?? []).filter((r) => r !== MEMORY_PLACE_ARG) } as ToolDef["input_schema"] };
}

/** The executor alone; the tool list is unchanged, so a held tool has no reason line. */
export function gatedExecutor(mcp: ConnectedMcp, ctx: GateContext): ConnectedMcp["execute"] {
  return gate(mcp, ctx).execute;
}

/**
 * Record a held call. Exported for the per-agent endpoint, which wraps calls
 * itself. The reason is taken off the arguments here, so a proposal's `args`
 * are always exactly what the upstream will receive.
 */
export async function hold(tool: McpToolInfo, input: unknown, ctx: GateContext, hubReason?: string): Promise<Proposal> {
  const taken = takeReason(tool, input);
  const args = taken.args;
  // The hub's own reason, when it is the hub and not the tool that asks for a person.
  const reason = hubReason ?? taken.reason;
  return createProposal({
    agentId: ctx.agentId ?? null,
    runId: ctx.runId ?? null,
    principalId: ctx.principalId ?? null,
    server: tool.server,
    tool: tool.name,
    args,
    description: tool.description,
    reason,
    sentTo: await agentRecipients(ctx.agentId),
  });
}

/**
 * Who an agent's held writes go to as they are made: its "send its approvals
 * to" setting, re-checked now. Someone who has left, been switched off or lost
 * the role since the setting was saved is skipped — sending them a decision
 * they cannot make would strand it. Nobody left: the run's own person, as
 * without the setting.
 */
async function agentRecipients(agentId: string | null | undefined): Promise<string[]> {
  if (!agentId) return [];
  const agent = await getAgent(agentId);
  const out: string[] = [];
  for (const id of agent?.sendApprovalsTo ?? []) {
    if (!("error" in (await decider(id)))) out.push(id);
  }
  return out;
}

/**
 * A person a proposal can go to: an enabled principal with an email, not
 * bound to an agent, whose role may decide writes. The one check behind every
 * way a proposal is sent — by a person, by an agent's setting, and when that
 * setting is saved.
 */
export async function decider(id: string): Promise<{ id: string; name: string } | { error: string }> {
  const row = await getPrincipal(id);
  if (!row || !row.enabled || !row.email || row.agentId) return { error: "That is not a person who can be sent a proposal." };
  if (!(await authorize(asPrincipal(row), "agent:run"))) {
    return { error: `${row.displayName || row.email}'s role cannot decide writes, so they could not act on it.` };
  }
  return { id: row.id, name: row.displayName || row.email };
}

/**
 * Who may decide a proposal: an admin, the person whose reach the run had, or
 * the person it was sent to — and never an agent. A credential bound to an
 * agent is the agent's own key, and an agent approving its own writes is no
 * gate at all.
 *
 * Sending a proposal on adds a decider; it does not remove the one who sent
 * it. The person a run acted as can still decide their own run's writes after
 * handing them to a colleague, so a handoff to someone who is away never
 * strands a write.
 */
export async function mayDecide(principal: Principal, proposal: Proposal): Promise<boolean> {
  if (principal.agentId) return false;
  if (!(await authorize(principal, "agent:run"))) return false;
  if (await authorize(principal, "admin:manage")) return true;
  if (proposal.sentTo.some((p) => p.id === principal.id)) return true;
  return Boolean(proposal.principalId) && proposal.principalId === principal.id;
}

/** A principal row as the policy engine sees a person. */
const asPrincipal = (row: PrincipalRow): Principal => ({
  id: row.id,
  roles: row.roles,
  source: "oauth",
  ...(row.email ? { email: row.email } : {}),
});

/**
 * Who a proposal can be sent to: a person (an enabled principal with an
 * email, not bound to an agent) whose role may run agents, and so may decide
 * a write. Someone who could not decide it would only be handed a dead end.
 */
export async function peopleToSendTo(principal: Principal | null): Promise<{ id: string; name: string; email: string }[]> {
  const out: { id: string; name: string; email: string }[] = [];
  for (const row of await listPeople()) {
    if (principal && row.id === principal.id) continue;
    if (!(await authorize(asPrincipal(row), "agent:run"))) continue;
    out.push({ id: row.id, name: row.displayName || row.email!, email: row.email! });
  }
  return out;
}

/**
 * Names, emails or ids, as a person or a model writes them, to principal ids.
 * Each must match exactly one person who could decide; otherwise nothing is
 * returned but the reason, because a list half resolved sends a decision to
 * the wrong people. `exclude` is the sender, who cannot be sent their own.
 */
export async function resolvePeople(wanted: string[], exclude: Principal | null = null): Promise<{ ids: string[] } | { error: string }> {
  const people = await peopleToSendTo(exclude);
  const ids: string[] = [];
  for (const w of wanted.map((x) => x.trim()).filter(Boolean)) {
    const want = w.toLowerCase();
    const exact = people.filter((p) => p.id.toLowerCase() === want || p.email.toLowerCase() === want || p.name.toLowerCase() === want);
    const loose = exact.length ? exact : people.filter((p) => p.name.toLowerCase().includes(want) || p.email.toLowerCase().startsWith(want));
    if (loose.length !== 1) {
      return {
        error: loose.length
          ? `"${w}" matches ${loose.length} people: ${loose.map((p) => `${p.name} <${p.email}>`).join(", ")}. Use an email.`
          : `No one who can decide writes matches "${w}". People who can: ${people.map((p) => `${p.name} <${p.email}>`).join(", ") || "none"}.`,
      };
    }
    if (!ids.includes(loose[0].id)) ids.push(loose[0].id);
  }
  return { ids };
}

/**
 * Send a pending proposal to one or more people to decide, or take it back
 * (an empty list). Whoever of them decides first, decides. Only someone who
 * may decide it may pass it on — you cannot hand over a decision that is not
 * yours — and only to people who could decide it in turn. The list replaces
 * whoever it was with; it is checked whole, so one wrong name sends nothing.
 */
export async function sendOn(id: string, principal: Principal, to: string[], note?: string): Promise<Decision> {
  const proposal = await getProposal(id);
  if (!proposal) return { error: "No such proposal." };
  if (!(await mayDecide(principal, proposal))) return { error: "You may not decide this proposal, so you cannot send it on." };
  if (proposal.status !== "pending") return { error: `This proposal is already ${proposal.status}.` };
  const list = [...new Set(to)];
  if (list.length > 20) return { error: "Send it to at most 20 people." };
  // Sending to yourself alone is "decide it here"; with others it is "us".
  if (list.length === 1 && list[0] === principal.id) return { error: "That is you: decide it here instead." };
  for (const person of list) {
    if (person === principal.id) continue;
    const ok = await decider(person);
    if ("error" in ok) return ok;
  }
  if (!(await assignProposal(id, list, principal.id, note))) return { error: "This proposal was decided in the meantime." };
  return { ok: true, proposal: (await getProposal(id))! };
}

export type Decision =
  | { ok: true; proposal: Proposal }
  | { error: string };

/** Say no. */
export async function reject(id: string, principal: Principal, note?: string): Promise<Decision> {
  const proposal = await getProposal(id);
  if (!proposal) return { error: "No such proposal." };
  if (!(await mayDecide(principal, proposal))) return { error: "You may not decide this proposal." };
  if (!(await rejectProposal(id, principal.id, note))) return { error: `This proposal is already ${proposal.status}.` };
  return { ok: true, proposal: (await getProposal(id))! };
}

/**
 * What a person may change in a held call: the words, and nothing else. Only
 * text arguments the call already carries, so the tool, the server and the
 * shape stay the agent's; and never a `__` argument, which the hub set itself
 * (where a memory is kept, say) and no approver may redirect.
 */
export function applyEdits(
  args: Record<string, unknown>,
  changes: Record<string, unknown>,
): { args: Record<string, unknown>; changed: string[] } | { error: string } {
  const out = { ...args };
  const changed: string[] = [];
  for (const [field, value] of Object.entries(changes)) {
    if (field.startsWith("__")) return { error: `"${field}" is set by the hub and cannot be changed.` };
    if (!(field in args) || typeof args[field] !== "string") {
      const texts = Object.keys(args).filter((k) => !k.startsWith("__") && typeof args[k] === "string");
      return { error: `"${field}" is not a text field of this call. Text fields: ${texts.join(", ") || "none"}.` };
    }
    if (typeof value !== "string") return { error: `"${field}" must be text.` };
    if (value.length > MAX_EDITED_FIELD) return { error: `"${field}" is longer than ${MAX_EDITED_FIELD} characters.` };
    if (value === args[field]) continue;
    out[field] = value;
    changed.push(field);
  }
  if (!changed.length) return { error: "Nothing was changed." };
  return { args: out, changed };
}

const MAX_EDITED_FIELD = 200_000;

/**
 * Correct a held call before it is decided. Whoever may decide it may correct
 * it: the edit is theirs and named on the proposal, next to what the agent
 * asked for. It stays pending, so approving is still its own act.
 */
export async function edit(id: string, principal: Principal, changes: Record<string, unknown>): Promise<Decision> {
  const proposal = await getProposal(id);
  if (!proposal) return { error: "No such proposal." };
  if (!(await mayDecide(principal, proposal))) return { error: "You may not decide this proposal, so you cannot change it." };
  if (proposal.status !== "pending") return { error: `This proposal is already ${proposal.status}.` };
  const edited = applyEdits(proposal.args, changes);
  if ("error" in edited) return edited;
  if (!(await editProposal(id, edited.args, principal.id))) return { error: "This proposal was decided in the meantime." };
  return { ok: true, proposal: (await getProposal(id))! };
}

/**
 * Say yes: execute the held call.
 *
 * Dialled the way the run would have dialled it, from the agent's entry and
 * the hub's own credential for that server. A person's forwarded token is
 * never stored with a proposal (it expires in minutes and must not sit in a
 * table), so an entry that only ever wrote as a person fails here with the
 * upstream's refusal, recorded on the proposal. The fix is the right one: give
 * the agent the entry whose credential may write, and let this gate hold it.
 */
export async function approve(id: string, principal: Principal): Promise<Decision> {
  // Connections added on the Connections page join the registry first (lib/connections.ts).
  await loadHubConnections();

  const proposal = await getProposal(id);
  if (!proposal) return { error: "No such proposal." };
  if (!(await mayDecide(principal, proposal))) return { error: "You may not decide this proposal." };
  if (!(await claimProposal(id, principal.id))) return { error: `This proposal is already ${proposal.status}.` };

  const fail = async (error: string): Promise<Decision> => {
    await finishProposal(id, { error });
    return { ok: true, proposal: (await getProposal(id))! };
  };

  const agent = proposal.agentId ? await getAgent(proposal.agentId) : null;
  if (proposal.agentId && !agent) return fail("The agent this proposal belongs to no longer exists.");
  const entry = agent?.mcpServers?.find((e) => entryName(e) === proposal.server);
  // A held memory write is replayed as the person whose run it was: the memory
  // server checks the place it carries against them, not against the approver.
  const memoryReach =
    proposal.server === "memory" ? { ...(await memoryReachForId(proposal.principalId)), runId: proposal.runId } : undefined;
  const config = resolveServer(proposal.server, agent?.id, undefined, entry, memoryReach);
  if (!config) return fail(`"${proposal.server}" is not a server this deployment declares.`);

  let mcp: ConnectedMcp | undefined;
  try {
    mcp = await connectMcpServers([config]);
    if (!mcp.details.some((t) => t.name === proposal.tool)) {
      return fail(`"${proposal.server}" no longer offers "${proposal.tool}" to this credential.`);
    }
    let out = await mcp.execute(proposal.tool, proposal.args);
    if (out.startsWith("Tool error:")) return fail(out);
    // A meeting note that waited for approval is in Teams now; file it in the
    // knowledge base here, as an unheld save is filed in its own run, so the
    // approval is what makes the meeting searchable and nobody runs a sync.
    if (proposal.tool === "teams_notes_save") {
      out += await syncSource("teams-notes", { collection: TEAMS_NOTES_COLLECTION })
        .then((r) => `\n\nFiled in the knowledge base: ${r.documents} meeting note(s) in "${TEAMS_NOTES_COLLECTION}".`)
        .catch((err) => `\n\nSaved to Teams, but not filed in the knowledge base: ${err instanceof Error ? err.message : String(err)}`);
    }
    await finishProposal(id, { result: out });
    return { ok: true, proposal: (await getProposal(id))! };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  } finally {
    await mcp?.close().catch(() => {});
  }
}
