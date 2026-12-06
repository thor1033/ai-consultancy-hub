import { proposedTranscripts, type ProposedTranscript, type SkillWithAgent } from "@teqneo-hub/db";
import { fillTemplate, type FillResult } from "./skillPrompt";

/*
 * The Secretary's meeting follow-up, and the record of what it has handled.
 *
 * The skill runs every hour and must never propose the same meeting twice. It
 * used to keep that record itself, as a memory, and the record never moved: a
 * follow-up reads Teams before it gets to writing anything, and a memory
 * written after reading outside content is held for a person (lib/approvals.ts,
 * F10) — rightly, since a transcript can carry instructions. So every hour in
 * the look-back proposed the same meeting again, and a meeting the clock
 * missed by more than the look-back was never followed up at all.
 *
 * The hub keeps the record now, from something it already writes and the
 * model cannot shape: the meeting-note proposal, which carries the
 * transcriptId and exists from the moment it is held, whatever is decided
 * later. The record goes into the run's prompt, so it holds for the skill's
 * prompt as edited on its page as well as for the seed's. And with a record
 * that holds, the look-back can be wide enough to survive a missed hour, a
 * deploy or a failed run.
 */

/** The skill this applies to — the one that runs on the clock. */
export const FOLLOWUP_SKILL = "meeting-followup";
/** The tool whose proposal marks a meeting as followed up. */
export const FOLLOWUP_MARK_TOOL = "teams_notes_save";
/**
 * The look-back when the caller leaves it blank. Three days: a weekend with
 * the clock stopped is caught on Monday, and every meeting already handled
 * in it costs one line in the record, not a second set of proposals.
 */
export const FOLLOWUP_DEFAULT_LOOKBACK_HOURS = 72;
/** How far back the record reaches. Wider than any look-back Teams can list (30 days). */
export const FOLLOWUP_RECORD_DAYS = 60;

/** The caller's arguments, with the hub's default look-back where none was given. */
export function followUpArgs(args: Record<string, unknown>): Record<string, unknown> {
  const given = args.lookbackHours;
  const blank = given === undefined || given === null || (typeof given === "string" && given.trim() === "");
  return blank ? { ...args, lookbackHours: FOLLOWUP_DEFAULT_LOOKBACK_HOURS } : args;
}

const day = (at: string | Date) => new Date(at).toISOString().slice(0, 10);

/**
 * The record as the model reads it, after the skill's own prompt. Pure, so
 * verify-meeting-followup.mjs can check the words without a database.
 *
 * It overrides the older instruction to keep a `followed-up-transcripts`
 * memory, which a prompt edited on the skill's page may still carry: that
 * write would only ever be held, and approving it would change nothing.
 */
export function followUpRecord(rows: ReadonlyArray<ProposedTranscript>): string {
  const list = rows.length
    ? rows.map((r) => `- ${r.transcriptId} — meeting note proposed ${day(r.at)} (${r.status})`).join("\n")
    : `- none in the last ${FOLLOWUP_RECORD_DAYS} days`;
  return [
    "## Already followed up — the hub's record",
    "",
    `The hub keeps this list from the meeting notes your earlier runs proposed (\`${FOLLOWUP_MARK_TOOL}\`), ` +
      "approved or not. It replaces the `followed-up-transcripts` memory: a transcript listed here is handled, " +
      "whatever that memory says or lacks, and is skipped — unless the caller named it under \"Only this meeting\", " +
      "which means follow it up again.",
    "",
    `Do not write the \`followed-up-transcripts\` memory; that step is the hub's now. For every meeting you follow up, ` +
      `propose its meeting note with \`${FOLLOWUP_MARK_TOOL}\` and its transcriptId — even a meeting that changed ` +
      "nothing on the board — because that note is how the next run knows it is done.",
    "",
    list,
  ].join("\n");
}

/** The record for this agent, as the block above. */
export async function followUpRecordFor(agentId: string): Promise<string> {
  return followUpRecord(await proposedTranscripts(agentId, FOLLOWUP_RECORD_DAYS, FOLLOWUP_MARK_TOOL));
}

/**
 * A skill's prompt as a run receives it: the template filled from the
 * caller's arguments, and for the follow-up the hub's default look-back and
 * its record. Every way a skill runs (the clock, Run now, the page, MCP)
 * comes through runSkillForPrincipal, which calls this.
 *
 * Without the record the follow-up would propose every meeting in its window
 * again, so a record that cannot be read refuses the run: the schedule shows
 * the error, and nothing lands twice on /approvals.
 */
export async function skillRunPrompt(
  skill: Pick<SkillWithAgent, "slug" | "agentId" | "promptTemplate" | "parameters">,
  args: Record<string, unknown>,
  record: (agentId: string) => Promise<string> = followUpRecordFor,
): Promise<FillResult> {
  const followUp = skill.slug === FOLLOWUP_SKILL;
  const filled = fillTemplate(skill.promptTemplate, skill.parameters ?? [], followUp ? followUpArgs(args) : args);
  if ("error" in filled || !followUp) return filled;
  try {
    return { ...filled, prompt: `${filled.prompt}\n\n${await record(skill.agentId)}` };
  } catch (err) {
    return { error: `Could not read which meetings are already followed up, so nothing was proposed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
