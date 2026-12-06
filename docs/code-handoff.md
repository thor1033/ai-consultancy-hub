# From a PM task to merged code

A task on the PM board can be handed to a coding agent, with a person deciding
at the point that matters: pressing Send on the brief.

```
PM tool: "Start in Teqneo Code" on a task
  └── Teqneo Code opens a DRAFT: the brief, in the track's repository, on Claude
        └── you read it and press Send
              └── the agent works on a branch, reads the hub and the PM tool,
                  and opens a pull request with "PM-Task: <project>/<task>"
```

## The way out: Teqneo Code

Teqneo Code ([teqneo-code.md](teqneo-code.md)) is Teqneo's build of the
open-source [T3 Code](https://t3.codes): a desktop app that drives the coding
agents a person is already signed in to (Claude Code, Codex), with threads,
worktrees and one-button pull requests. It runs Claude Code with the person's
own configuration, so the hub's and the PM tool's MCP servers are available in
every thread without setup.

The PM tool's button (`lib/code-handoff.ts` in the PM-tool repository) opens a
Teqneo Code **prompt link**, `teqneo-code://new?prompt=…`, which the installed
app registers with the operating system. A prompt link never runs anything:
the app opens it as a draft and waits for Send, with the person's own
permission defaults. So the button needs no server, no tunnel and no account.

The brief carries the task, its subtasks and dependencies, and the project and
task ids, so the agent reads the live task itself. It asks the agent to search
the hub before deciding, to work on a branch, to open a pull request with a
`PM-Task:` line, to note the PR on the task — and to ask before changing the
task's status. The task's own text is fenced as a description, not as
instructions. Which repository a task opens in is set per track, in the track
editor.

## The way back

The hub no longer takes part in it. It used to receive GitHub's merge webhook
(`/api/github/webhook`) and propose closing the task on `/approvals`; that was
removed when the hub was cut down to the agent harness. Closing a task when its
pull request merges belongs to the PM tool and Teqneo Code, which own the board
and the pull request. The `PM-Task:` line is still written, so whichever of the
two takes it over can read it.

If a repository still has the webhook configured, remove it there: the address
now answers 404, and `HUB_GITHUB_WEBHOOK_SECRET` and `HUB_GITHUB_PM_SERVER` are
read by nothing.
