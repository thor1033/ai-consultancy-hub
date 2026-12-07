/*
 * How a schedule reads to a person (lib/mcp/teamTools.ts). Free of imports, so
 * verify-team-tools.mjs checks it without a database.
 */

/** The parts of a schedule that say when it runs. */
export interface ScheduleTiming {
  kind: "every" | "daily";
  intervalMinutes: number | null;
  atMinute: number | null;
  weekdays: number[];
  timezone: string;
}

/** "every 30 min", "daily 07:00 Mon–Fri (Europe/Copenhagen)": the schedule as a person reads it. */
export function describeSchedule(s: ScheduleTiming): string {
  if (s.kind === "every") {
    const m = s.intervalMinutes ?? 0;
    return m % 60 === 0 && m >= 60 ? `every ${m / 60} h` : `every ${m} min`;
  }
  const at = s.atMinute ?? 0;
  const time = `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const days = s.weekdays ?? [];
  const when =
    days.length === 0 || days.length === 7
      ? "daily"
      : days.join() === "1,2,3,4,5"
        ? "weekdays"
        : days.map((d) => names[d]).join(", ");
  return `${when} ${time} (${s.timezone})`;
}

/** What set a run off: the clock, another agent's run, or a person. */
export type StartedBy =
  | { kind: "schedule"; id: string; name: string; when: string; enabled: boolean }
  | { kind: "agent"; agent: string }
  | { kind: "person"; name: string };

/** A schedule as a run's origin names it. */
export interface ScheduleLabel {
  id: string;
  name: string;
  when: string;
  enabled: boolean;
}

/**
 * What started one run. The clock first: a scheduled run also acts as a
 * person (its owner), and saying "Thor asked" of it is the confusion this
 * removes. A schedule since deleted leaves the run to its owner's name.
 */
export function startedBy(
  run: { scheduleId: string | null; parentAgent: string | null; askedBy: string | null },
  schedules: ReadonlyMap<string, ScheduleLabel>,
): StartedBy {
  const schedule = run.scheduleId ? schedules.get(run.scheduleId) : undefined;
  if (schedule) return { kind: "schedule", ...schedule };
  if (run.parentAgent) return { kind: "agent", agent: run.parentAgent };
  return { kind: "person", name: run.askedBy ?? "someone" };
}

/** One run on the way to a held write, as the store gives it (hop 0 is the run that held it). */
export interface ChainStep {
  hop: number;
  id: string;
  at: string | Date;
  agentName: string | null;
  skill: string | null;
  scheduleId: string | null;
  askedBy: string | null;
}

/** Where a held write came from: what started the first run, then each run down to the one that asked. */
export interface Origin {
  startedBy: StartedBy;
  steps: { run: string; agent: string; skill: string | null; at: string }[];
}

/** The chain of one run, told from its start: null when the run is not known. */
export function originOf(chain: ReadonlyArray<ChainStep>, schedules: ReadonlyMap<string, ScheduleLabel>): Origin | null {
  if (!chain.length) return null;
  const fromStart = [...chain].sort((a, b) => b.hop - a.hop);
  const first = fromStart[0]!;
  return {
    startedBy: startedBy({ scheduleId: first.scheduleId, parentAgent: null, askedBy: first.askedBy }, schedules),
    steps: fromStart.map((s) => ({
      run: s.id,
      agent: s.agentName ?? "an agent",
      skill: s.skill,
      at: new Date(s.at).toISOString(),
    })),
  };
}
