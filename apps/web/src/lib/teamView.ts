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
