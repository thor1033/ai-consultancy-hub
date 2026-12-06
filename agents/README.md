# Agents, as files

Teqneo's own agents: one JSON file each, holding the agent, its skills, the
memories it starts with and the hand-offs into it. They are content, not code.
The hub's code names none of them, and a release installs none of them.

```
npm run agents:check   -w @teqneo-hub/db -- ../../agents/*.json          # no database
npm run agents:install -w @teqneo-hub/db -- ../../agents/secretary.json  # needs DATABASE_URL
```

Installing is safe to repeat (`packages/db/src/seeds/apply.ts`): a field
nobody changed since the last install takes the file's value, a field changed
on the agent's page keeps the page's, an agent that was deleted stays deleted,
and none is ever switched back on. `--skills-only` refreshes the skills alone.

An agent that hands to another needs the other installed first: name both
files in one command, the sender first (`secretary.json context-steward.json`).

| File | Agent | Notes |
|---|---|---|
| `secretary.json` | Secretary | [docs/secretary-agent.md](../docs/secretary-agent.md) |
| `project-manager.json` | Project Manager | [docs/project-manager.md](../docs/project-manager.md) |
| `product-owner-hub.json`, `-atlas.json`, `-code.json` | Product owners | [docs/product-owner.md](../docs/product-owner.md) |
| `context-steward.json` | Context Steward | [docs/context-steward.md](../docs/context-steward.md) |

These files are a snapshot of what the code defined when they were written.
The live agents are the rows in each hub's database, where people edit them on
their pages; a file is how one is carried to another hub or put back.
