# The secretary agent

> **Where this agent lives now.** Its definition is a file, `agents/secretary.json`,
> not code: the hub's code names no agent, and no release installs or updates
> one. Install or update it by hand, which keeps what was changed on its page:
> `npm run agents:install -w @teqneo-hub/db -- ../../agents/secretary.json`
> (`agents:check` only checks the file). Where this page names
> `packages/db/src/seeds/…`, a `seed-*.mjs` script or "the next release", read
> that file and that command. The checks the old seed script ran on this
> agent's brief are gone with it; the file's shape is still checked.

A secretary is not a chat box with a job title. The properties that make one
useful are the ones you would list in a job description, and each of them is a
field on a row rather than a paragraph of encouragement in a prompt:

| The property | Where it lives | Why it is that field |
| --- | --- | --- |
| A standing brief | `agents.instructions` | Who they work for, and what they do when asked for something they cannot do. |
| **Discretion** | the approval gate, on every server it holds | The defining trait. Every write it attempts — a task, a note, a saved meeting note — is held on `/approvals` until a founder approves it ([approvals.md](approvals.md)). Before the gate existed, a read-scoped credential kept the write tools out of its list; the gate makes the same promise for every server, and lets the Secretary draft the follow-up to a meeting by itself. |
| Fidelity to the record | the evidence rule, in the brief and the skill | Every claim carries a timestamp and a verbatim quote. No quote means it is inference, and it is labelled. |
| Knowing the people | `agent_memories` | Who the founders are, which exact owner strings match, and that Teams mislabels both of them. Seeded as an induction pack, corrected by use. |
| Stamina for a queue | `agents.max_iterations` = 30 | Ten rounds suits looking one thing up. This one reads a transcript in pages and grounds against a 160-task project before it proposes a dozen writes. |
| Named expertise | `agent_skills` → `meeting-to-pm`, `meeting-prep`, `meeting-followup` | Work a colleague can invoke by name with real arguments, not a paragraph retyped from memory. |
| A clock | `agent_schedules` | `meeting-prep` every morning; `meeting-followup` every hour. See [schedules.md](schedules.md) and below. |

The definition is **code, not a textarea**:
`packages/db/src/seeds/secretary.ts`. Every other agent here was typed into
`/agents` and exists only as a row, which is fine when the instructions are two
sentences. It is not fine when they are the difference between a reviewed change
set and a delivery record rewritten from a bad transcript.

## It proposes; a person applies

An agent run is an autonomous tool loop. An agent given a write credential and
told "update the PM tool" would write unattended — the one thing the founders
decided this flow must not do.

The answer is not a stern instruction. It is the **approval gate**
([approvals.md](approvals.md)): every tool call that would write is held as a
proposal and runs only when a founder approves it on `/approvals`. The
Secretary now holds the read+write `pm-tool` entry, the `teams` transcripts
and the `teams-notes` writer, and its brief says "proposed" for a held call
and "changed" only for one that ran. Until the gate existed the fence was a
read-scoped credential (`pm-tool-read`, which the product owners still hold);
the gate makes the same promise for every server at once, and the seed refuses
to provision an entry that switches it off (`"writes": "allow"`).

Two paths, one rule:

```
transcript ──▶ hub_skill_meeting_to_pm ──▶ changeset.json ──▶ .claude/skills/meeting-to-pm
               (Secretary, read-only)      (proposed)          (approve / edit / skip,
                                                                then apply, per row)
```

The halves interlock because the skill emits **exactly** the `changeset.json`
shape the Claude Code skill already reads — same `rows`, `section`, `decision`,
`evidence` and `call`. The hub does the grounded reading; the approval loop that
already exists does the confirming and the applying. `call.args` holds the
literal arguments to be sent, so what a reviewer approves is byte-for-byte what
gets sent, and nothing is re-derived at apply time.

The second path is the clock. `meeting-followup` runs every hour, finds the
transcripts that finished at least 45 minutes ago and that the hub has no
record of, reads each one in full, grounds against the board, and proposes
through the tools — `pm_update_task`, `pm_create_task`, one `pm_add_note` for
the manual and unresolved items, `teams_notes_save` for the meeting note — each
call held with its evidence in the task or the note. An hour with nothing to do
costs one `teams_meetings_list` call and no model work beyond saying so.

**What has been followed up is the hub's record, not the agent's memory.** A
meeting counts as handled once a run has proposed its meeting note
(`teams_notes_save` carrying its transcriptId), whatever the founders decide
about it. `skillRunPrompt` (apps/web/src/lib/meetingFollowup.ts) adds that list
to every follow-up run's prompt, and fills a blank look-back with 72 hours, so
a weekend, a deploy or a failed hour is caught up without proposing anything
twice. It used to be a `followed-up-transcripts` memory the run wrote itself;
that write comes after reading Teams, so it was always held for approval
(docs/data-protection-review.md, F10) and the record never moved — each hour in
the window proposed the same meeting again, and one the clock missed by more
than the old 3-hour look-back was never followed up. The record is added after
the skill's prompt, so it holds for a prompt edited on the skill's page too. If
the record cannot be read, the run is refused rather than proposing everything
again. `verify:meeting-followup` checks it.

```
Teams transcript ──▶ meeting-followup (hourly) ──▶ proposals on /approvals ──▶ a founder approves
                     reads, grounds, proposes          task · task · note · meeting note
```

**Setting the clock.** `/agents` → Secretary → Schedules → New: the skill
*Meeting follow-up*, both arguments blank, **every 60 minutes**. It runs as
whoever sets it up. "Run now, as you" is the way to test it on the last
meeting before leaving it to the clock. To catch up on older meetings, run it
by hand with a longer look-back (720 hours is the 30 days Teams lists); the
record keeps it from proposing a meeting twice. What it needs on the deployment:
the Secretary invited to the meeting series and transcription on
([teams.md](teams.md)), `M365_TEAMS_NOTES_FOLDER` set, and `HUB_SCHEDULER=1`.

**What the meeting taught the firm** is not the Secretary's to file. When a
run of `meeting-to-pm` or `meeting-followup` ends, the hub hands the meeting
to the Context Steward, which reads the run and proposes — through the same
queue — the decisions, definitions and corrections worth keeping
([context-steward.md](context-steward.md)). The Secretary's answer ends with
a line saying it was handed on, or why it was not.

What it deliberately does not do: fire on the meeting itself (the hub has no
event trigger from Teams; an hourly poll is within the hour, which is what was
asked, at the cost of 24 cheap runs a day), apply anything without a founder,
or tell anyone that proposals are waiting — that notification is the one gap
`docs/approvals.md` names, and it matters more now.

## The skills

`hub_skill_meeting_followup` takes `lookbackHours` (blank: 3) and `only` (a
transcriptId or words from a title; blank: every unhandled transcript), and is
described above. `hub_skill_meeting_prep` is the morning brief
([schedules.md](schedules.md)). `hub_skill_meeting_to_pm`, in any MCP client:

| Argument | | |
| --- | --- | --- |
| `transcript` | required | The transcript or notes as text. A Teams `.vtt` works; so do hand-written notes. |
| `meetingDate` | required | ISO `YYYY-MM-DD`. The record is dated to the meeting, never to today. |
| `attendees` | optional | Who was actually in the room. The fastest way to get owners right. |
| `focus` | optional | Limit it to part of the board. Blank means the whole meeting. |

Three things the prompt carries that cost a session to learn, and are not
recoverable from a transcript on its own:

- **The speaker tags lie.** Teams labels both founders with a variant of the
  host's name; in the first company meeting the title-cased `Thor Simonsen` was
  *Ditlev*. The skill must re-derive the mapping from self-reference and
  vocabulary split, and state its evidence, before it assigns a single owner.
- **The track ids are not discoverable.** `pm_create_task` takes `track` as an
  id and no MCP tool maps ids to labels, so the table is in the prompt.
- **Four kinds of change are not writable at all** — milestone dates, new
  milestones, new tracks, a task's `kind`. A meeting that moves four milestone
  dates yields *zero* writable rows for them. They become `manual` rows with
  the same evidence, never approximated by shifting the tasks underneath.

## Provisioning

**In production this happens on every deploy**: the release command applies
this agent with the rules in `packages/db/src/seeds/apply.ts`, keeping what was
changed on its page since the last release ([deploy.md](deploy.md)). The
commands below are for a laptop, and apply the same rules.

```bash
node packages/db/seed-secretary.mjs --check                       # no DB, no network
npm run seed:secretary -w @teqneo-hub/db                              # needs DATABASE_URL
```

Idempotent — the agent matches by slug, the skill by slug, memories by key — so
the same command provisions a laptop and production, and running it twice is not
a mistake. An existing row keeps what was tuned on its page (model, effort,
knowledge scope, placement) and takes from the definition only the brief, the
servers and the tool-use rounds.

The checks are not optional: they run first and **refuse to provision** if they
fail. What they catch is silent. A `{{placeholder}}` with no parameter behind it
renders as the literal text `{{transcript}}`, which the model reads as content
and answers confidently about a meeting it was never given.

It also warns when the environment does not declare a server the agent names
(`pm-tool`, `teams`, `teams-notes`). A run on a deployment that lacks one now
says so in its output and in the model's instructions
([agents.md](agents.md), "A run"), rather than quietly grounding a change set
on nothing — but a warning at seed time is still the earlier place to hear it.

Its PM-tool writes go through the same `pm-tool` entry the Project Manager
uses and are attributed to that token's label in Atlas's audit trail, with the
proposal on `/approvals` saying which agent asked.

## The mailbox and calendar

The `microsoft365` MCP server gives an agent **read-only** access to one
Microsoft 365 mailbox and its calendar: what is coming up and what has arrived,
on demand, from the hub UI or from Claude Code.

The secretary's entry names its mailbox: `{"name":"microsoft365","mailbox":
"secretary@teqneo.co"}` (`SECRETARY_MAILBOX` in the seed). The credentials are
the deployment's — one app registration — and **which mailbox** an agent reads
is its own setting (Settings → What it may use → Mailbox this agent reads), so a
second agent gets a second shared mailbox without a second registration. The
mailbox has to be inside the access policy's group below, or Graph refuses it.

**Order matters.** A bundled server whose credentials are missing refuses to
start, and `connectMcpServers` then fails the whole run — so an agent that
names `microsoft365` cannot run at all, not even for PM-tool work, until the
deployment holds the `M365_*` secrets. The seed warns about this; set the
secrets first, then provision or tick the box.

It cannot send, reply, accept, decline, create or delete anything. That is a
property of `packages/mcp/servers/microsoft365/server.mjs` — there is no tool
that writes — rather than a setting someone can flip. Keep it that way when
extending: drafting belongs behind a human approval step, and the hub still has
no such step of its own — the PM-tool half borrows Claude Code's, and a mailbox
has no equivalent.

```
agents.mcp_servers = ["microsoft365"]
  └── builtinServerConfig("microsoft365")        servers.ts
        └── node servers/microsoft365/server.mjs stdio child, per run
              ├── login.microsoftonline.com      client credentials → token
              └── graph.microsoft.com/v1.0/users/<M365_MAILBOX>/…
```

## Why app-only, not delegated

The credential is an OAuth 2.0 **client credentials** grant: tenant id, client
id, client secret. There is no browser consent screen and no refresh token to
rotate, which is what an agent that will eventually run unattended needs — a
delegated token dies the moment nobody is there to re-consent it.

The cost is the thing to be deliberate about. **Application permissions are
tenant-wide**: `Mail.Read` granted this way reads every mailbox in the
organisation, not just the secretary's. `M365_MAILBOX` narrows what this server
*asks for*, not what the credential *may* reach. Scope it properly in Exchange
Online:

```powershell
# The scope must be a MAIL-ENABLED SECURITY GROUP, not a mailbox: put every
# agent mailbox in one group and point the policy at it. Adding an agent later
# is then a group membership, not a new policy.
New-ApplicationAccessPolicy -AppId <client-id> `
  -PolicyScopeGroupId aihub-mailboxes@yourdomain.com -AccessRight RestrictAccess
Test-ApplicationAccessPolicy -Identity secretary@yourdomain.com -AppId <client-id>     # Granted
Test-ApplicationAccessPolicy -Identity someone-else@yourdomain.com -AppId <client-id>  # Denied
```

The second `Test-` line is the one that matters: it should come back `Denied`
for a mailbox outside the group. Until it does, the secret in
`M365_CLIENT_SECRET` is a key to the whole organisation's mail. Policies take
up to half an hour to apply.

## Setup

0. **The mailbox.** A **shared mailbox** (Microsoft 365 admin centre → Teams &
   groups → Shared mailboxes → Add): `secretary@yourdomain.com`. It needs no
   licence — the tenant just has to have a plan that includes Exchange — and it
   has a calendar. One per agent; never a person's inbox.
1. **Entra ID → App registrations → New registration.** Single tenant. No
   redirect URI — this flow never uses one.
2. **Certificates & secrets → New client secret.** Copy the *Value*. It is shown
   once.
3. **API permissions → Microsoft Graph → Application permissions.** Add
   `Mail.Read` and `Calendars.Read`. Nothing else: the server asks for no other
   scope: `m365_whoami` probes the inbox folder rather than the user object or
   `mailboxSettings`, so it needs neither `User.Read.All` nor
   `MailboxSettings.Read`. (Add the permissions under **Application**, not
   Delegated: a delegated grant is for a signed-in person and this server has
   none, so Graph answers `403 Authorization_RequestDenied`.)
4. **Grant admin consent.** The grant is inert until this is clicked.
5. **Apply the Application Access Policy** above, with the agent mailboxes in
   a mail-enabled security group.
6. **Fill in `apps/web/.env.local`** (in production, Fly secrets):

   ```
   M365_TENANT_ID=…
   M365_CLIENT_ID=…
   M365_CLIENT_SECRET=…
   M365_MAILBOX=secretary@yourdomain.com      # the default; an agent may name its own
   M365_TIMEZONE=Europe/Copenhagen
   HUB_TIMEZONE=Europe/Copenhagen             # what "today" means to every agent
   ```

   Missing any of the four and the server exits 1 naming what is missing, so the
   agent run fails loudly instead of reporting an empty inbox.

7. **Give an agent the mailbox** at `/agents` → the agent → Settings → What it
   may use: tick `microsoft365` and fill in **Mailbox this agent reads**;
   `memory` attaches itself. The secretary gets it from the seed. Suggested
   instructions for a new one:

   > You are the secretary. You read one mailbox and one calendar, and you
   > cannot send or change anything. Lead with what needs a decision today.
   > When someone asks you to reply, accept or reschedule, write the draft in
   > full and say plainly that it still has to be sent by hand.

## Meeting prep

`meeting-prep` is the Secretary's second skill: for each meeting on the
Secretary's calendar that day, who is coming, what moved since last time in
mail and the PM tool (every bullet sourced), what we owe them and the questions
to settle. Read-only like everything else it does. Invite `secretary@teqneo.co`
to a meeting and it is prepared for. Arguments: `day` (`today`, `tomorrow` or
`YYYY-MM-DD`) and an optional `focus`. Run it from the Secretary's page, from
Claude Code as `hub_skill_meeting_prep`, or every morning from a schedule on the
Secretary's page ([schedules.md](schedules.md)). Where the brief goes is the
skill's business, not the hub's: today it is the run's output; a file-upload
tool, when one exists, turns it into a document wherever the prompt says.

## The tools

| Tool | Answers |
|---|---|
| `m365_whoami` | Which mailbox am I reading, and is the connection working? |
| `m365_calendar_list` | What is on, between two times (default: next 7 days)? |
| `m365_calendar_get` | Who is attending this meeting, who accepted, what is the join link? |
| `m365_mail_list` | What has arrived — newest first, unread only, or matching a search? |
| `m365_mail_get` | The full body, recipients and attachment names of one message. |

Two Graph details are load-bearing and easy to regress:

- The calendar reads **`/calendarView`**, not `/events`. `/events` returns a
  recurring series as a single master row, so a weekly standup would be missing
  from "what's on tomorrow" every week but the first.
- A search sends **`$search` alone**. Graph returns 400 when it is combined with
  `$orderby` or `$filter`, so `unreadOnly` is reported as ignored rather than
  silently dropped.

Both are asserted in the verifier.

## Verify

```bash
node packages/mcp/verify-m365.mjs          # or: npm run verify:m365 -w @teqneo-hub/mcp
```

No tenant, no app registration, no API key, no database. A throwaway HTTP server
stands in for `login.microsoftonline.com` and `graph.microsoft.com`, and the real
server is pointed at it with `M365_LOGIN_BASE_URL` / `M365_GRAPH_BASE_URL`.
Everything else is the shipping path — `builtinServerConfig` →
`connectMcpServers` — so a pass means the tools work, not that a mock agrees
with itself. 32 checks, including that no tool name can write, that the token is
fetched once and reused, and that a wrong secret surfaces its AADSTS code.

Against the real tenant, the smoke test is `m365_whoami` — if it returns the
mailbox with its inbox counts, consent and the access policy are both right.

## What this increment deliberately does not do

- **Nothing triggers it.** There is no cron and no webhook anywhere in the hub;
  an agent runs when someone calls it. A secretary that acts on its own needs an
  inbound route and a clock, and that is the next increment.
- **One set of credentials per deployment.** Each agent names its own mailbox,
  but they all read through the same app registration, inside the same access
  policy. Per-agent credentials are the same build as per-user OAuth, and both
  should wait for a paying reason.
- **Triage depth is a setting now, not a constant.** A run's rounds of tool use
  are capped by `agents.max_iterations` (**Settings → Tool-use rounds per run**),
  null meaning the default of 10. Listing an inbox and opening five messages
  fits in ten; triaging forty does not, so raise it before asking for real inbox
  work. A run that hits the cap says so rather than returning a partial answer —
  see [agents.md](agents.md#tool-use-rounds).
