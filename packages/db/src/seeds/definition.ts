/*
 * An agent as a file: the whole definition — the agent, its skills, the
 * memories it starts with, the hand-offs into it — as JSON (agents/*.json at
 * the repository root holds Teqneo's own).
 *
 * The hub's code knows no agent by name. A definition is content: it is read
 * here, checked, and installed by hand with install-agent.mjs, which applies
 * it with the rules in apply.ts. No release installs one.
 *
 * The check is of the file, not of the agent's judgement: it refuses what
 * could not be installed or could not run (a slug the tool names cannot be
 * made from, a placeholder no parameter fills), and says every problem it
 * finds rather than the first.
 */
import type { Seed } from "./apply";

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PARAMETER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

function placeholders(template: string): string[] {
  return [...template.matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g)].map((m) => m[1]!);
}

/** Read a definition from parsed JSON. Every problem found, or the definition. */
export function parseDefinition(json: unknown): { definition: Seed } | { problems: string[] } {
  const problems: string[] = [];
  if (!isRecord(json)) return { problems: ["The file is not a JSON object."] };
  const { agent, skills = [], memories = [], handoffs = [] } = json;

  if (!isRecord(agent)) {
    problems.push('"agent" is missing.');
  } else {
    if (!isText(agent.slug) || !SLUG.test(agent.slug)) problems.push(`agent.slug must be lower-case words joined by hyphens — got ${JSON.stringify(agent.slug)}.`);
    if (!isText(agent.name)) problems.push("agent.name is missing.");
    if (agent.mcpServers !== undefined && !(Array.isArray(agent.mcpServers) && agent.mcpServers.every((e) => isRecord(e) && isText(e.name)))) {
      problems.push('agent.mcpServers must be a list of { "name": … } entries.');
    }
  }

  if (!Array.isArray(skills)) {
    problems.push('"skills" must be a list.');
  } else {
    const seen = new Set<string>();
    skills.forEach((s, i) => {
      const at = `skills[${i}]`;
      if (!isRecord(s)) return void problems.push(`${at} is not an object.`);
      if (!isText(s.slug) || !SLUG.test(s.slug)) problems.push(`${at}.slug must be lower-case words joined by hyphens — got ${JSON.stringify(s.slug)}.`);
      else if (seen.has(s.slug)) problems.push(`${at}.slug "${s.slug}" is used twice.`);
      else seen.add(s.slug);
      if (!isText(s.name)) problems.push(`${at}.name is missing.`);
      const params = s.parameters ?? [];
      if (!Array.isArray(params) || !params.every((p) => isRecord(p) && isText(p.name) && PARAMETER.test(p.name))) {
        return void problems.push(`${at}.parameters must be a list of named parameters.`);
      }
      const names = new Set(params.map((p) => (p as { name: string }).name));
      if (names.size !== params.length) problems.push(`${at} names a parameter twice.`);
      // A placeholder nothing fills reaches the model as literal braces.
      const unfilled = [...new Set(placeholders(typeof s.promptTemplate === "string" ? s.promptTemplate : ""))].filter((p) => !names.has(p));
      if (unfilled.length) problems.push(`${at} ("${String(s.slug)}") uses ${unfilled.map((p) => `{{${p}}}`).join(", ")}, which no parameter fills.`);
    });
  }

  if (!Array.isArray(memories) || !memories.every((m) => isRecord(m) && isText(m.key) && typeof m.content === "string")) {
    problems.push('"memories" must be a list of { "key", "content" }.');
  } else if (new Set(memories.map((m) => (m as { key: string }).key)).size !== memories.length) {
    problems.push("Two memories share a key.");
  }

  if (!Array.isArray(handoffs) || !handoffs.every((h) => isRecord(h) && isText(h.fromAgent) && isText(h.prompt) && (h.skill === undefined || isText(h.skill)))) {
    problems.push('"handoffs" must be a list of { "fromAgent", "prompt" } with an optional "skill".');
  }

  if (problems.length) return { problems };
  return { definition: { agent, skills, memories, ...((handoffs as unknown[]).length ? { handoffs } : {}) } as unknown as Seed };
}
