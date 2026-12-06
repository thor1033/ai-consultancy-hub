import type { McpEntry } from "./agents";

/*
 * Whom an agent may ask while it runs (docs/agent-patterns.md). The list is an
 * entry among the agent's servers, named "agents": { "name": "agents",
 * "agents": ["slug", …] }. The tool and its bounds are apps/web/src/lib/askAgents.ts.
 */

/** The pseudo-server an agent's entry names to be allowed to ask other agents. */
export const ASK_SERVER = "agents";

/** The slugs an agent's entries let it ask. No entry, or no list, means none. */
export function askedAgents(entries: readonly McpEntry[] | undefined): string[] {
  const entry = (entries ?? []).find((e) => e && typeof e === "object" && (e as { name?: unknown }).name === ASK_SERVER);
  const list = (entry as { agents?: unknown } | undefined)?.agents;
  return Array.isArray(list) ? [...new Set(list.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim()))] : [];
}
