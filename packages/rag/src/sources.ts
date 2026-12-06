import { builtinServerConfig, connectMcpServers, type ConnectedMcp } from "@teqneo-hub/mcp";
import { ensureCollection, getSql } from "@teqneo-hub/db";
import { ingestDocument, deleteDocumentsBySource } from "./ingest";

// Pluggable knowledge sources (docs/knowledge-rag.md, Phase 3). A source fetches
// documents from some external system and yields them in a normalized shape; the
// registry maps a document's source_type to the connector that produced it. New
// connectors (SharePoint, Office files) register here without touching the core —
// and are added demand-driven, with each source's permission model designed then.

export interface SourceDocument {
  externalId: string; // stable id within the source, e.g. "confluence:12345"
  title: string;
  content: string;
  metadata?: Record<string, unknown>;
}

export interface KnowledgeSource {
  readonly type: string; // matches documents.source_type
  readonly label: string;
  readonly configured: boolean; // whether the required env/credentials are present
  /**
   * Where this source's documents are filed when the sync names no
   * collection. A source that is one repository or one space knows which
   * drawer it belongs in; a person syncing it from /knowledge should not have
   * to remember.
   */
  readonly defaultCollection?: string;
  /**
   * Everything, every time: each sync re-reads and re-embeds every document.
   * Right for a handful of project documents; a source with many files that
   * rarely change implements `listing` instead.
   */
  fetch?(): Promise<SourceDocument[]>;
  /** Incremental: say what exists and its version; only what changed is read. */
  listing?(): Promise<SourceListing>;
}

/**
 * One item of an incremental source. Nothing is read until the sync has
 * decided the item changed: the listing is cheap, the read and the embedding
 * are not.
 */
export interface SourceItem {
  externalId: string;
  title: string;
  /** Changes whenever the content does. Same version and collection ⇒ not read again. */
  version: string;
  /** Each item names its own: one folder of a source can be one client's drawer. */
  collection: string;
  metadata?: Record<string, unknown>;
  /** The text to index, or why there is none (a scanned PDF, a file too large). */
  read(): Promise<{ content: string } | { skipped: string }>;
}

export interface SourceListing {
  /**
   * Every item the source holds right now. It must be complete: whatever is
   * indexed from this source and missing here is deleted, so a listing that
   * could not see everything has to throw rather than return part of it.
   */
  items: SourceItem[];
  /**
   * The collections the items file into, with the visibility each is created
   * with if it has no row yet. Created before anything is filed in them.
   */
  collections: { name: string; visibility: "open" | "restricted"; label?: string }[];
  /** Seen and deliberately not indexed, with why — reported, never silent. */
  skipped: { path: string; reason: string }[];
  /** Closes whatever the reads share (an MCP connection). */
  close?(): Promise<void>;
}

export interface SourceInfo {
  type: string;
  label: string;
  configured: boolean;
  defaultCollection?: string;
}

// Factories so `configured` is re-evaluated (env may change) on every read.
const factories = new Map<string, () => KnowledgeSource>();

// A family is several sources declared by one env var — one per repository,
// say — whose number and names are not known until the env is read. Evaluated
// on every read for the same reason the factories are: a cached parse makes a
// config change in dev look ignored.
const families: (() => KnowledgeSource[])[] = [];

export function registerSource(type: string, factory: () => KnowledgeSource): void {
  factories.set(type, factory);
}

export function registerSourceFamily(factory: () => KnowledgeSource[]): void {
  families.push(factory);
}

function allSources(): KnowledgeSource[] {
  return [...[...factories.values()].map((f) => f()), ...families.flatMap((f) => f())];
}

export function getSource(type: string): KnowledgeSource | undefined {
  const direct = factories.get(type)?.();
  if (direct) return direct;
  return families.flatMap((f) => f()).find((s) => s.type === type);
}

export function listSources(): SourceInfo[] {
  return allSources().map((s) => ({
    type: s.type,
    label: s.label,
    configured: s.configured,
    ...(s.defaultCollection ? { defaultCollection: s.defaultCollection } : {}),
  }));
}

export interface SyncResult {
  type: string;
  fetched: number;
  /** Documents (re-)ingested by this sync. */
  documents: number;
  chunks: number;
  /** Incremental sources only: items whose version had not changed, so were not read. */
  unchanged?: number;
  /** Incremental sources only: documents deleted because their item is gone. */
  removed?: number;
  skipped?: { path: string; reason: string }[];
  /** Collections this sync created, with the visibility it gave them. */
  createdCollections?: { name: string; visibility: "open" | "restricted" }[];
  /** Things a person should know: a folder declared restricted that someone opened. */
  warnings?: string[];
}

/** One line for a log or a page: what a sync did, including what it left out. */
export function describeSync(r: SyncResult): string {
  const parts = [`${r.documents} indexed`];
  if (r.unchanged !== undefined) parts.push(`${r.unchanged} unchanged`);
  if (r.removed) parts.push(`${r.removed} removed`);
  if (r.skipped?.length) parts.push(`${r.skipped.length} skipped`);
  let line = parts.join(", ") + ".";
  if (r.createdCollections?.length) {
    line += ` New collection${r.createdCollections.length > 1 ? "s" : ""}: ${r.createdCollections.map((c) => `${c.name} (${c.visibility})`).join(", ")}.`;
  }
  if (r.warnings?.length) line += ` ${r.warnings.join(" ")}`;
  return line;
}

// Pulls every document from a source and upserts it (replace-by-source, so a
// re-sync doesn't duplicate). Optionally files everything under a collection.
export async function syncSource(
  type: string,
  opts: { collection?: string } = {},
): Promise<SyncResult> {
  const source = getSource(type);
  if (!source) throw new Error(`Unknown source: ${type}`);
  if (!source.configured) throw new Error(`${source.label} is not configured.`);
  if (source.listing) {
    // Refused rather than ignored: each item's collection carries its
    // visibility, and filing a restricted folder somewhere a person typed
    // would be the one way around it.
    if (opts.collection) throw new Error(`${source.label} files each folder into its own collection; leave the collection empty.`);
    return syncListing(source);
  }
  if (!source.fetch) throw new Error(`${source.label} has nothing to sync.`);

  const docs = await source.fetch();
  const collection = opts.collection ?? source.defaultCollection;
  let chunks = 0;
  for (const d of docs) {
    await deleteDocumentsBySource(type, d.externalId);
    const r = await ingestDocument({
      title: d.title,
      content: d.content,
      source: d.externalId,
      sourceType: type,
      collection,
      metadata: d.metadata,
    });
    chunks += r.chunks;
  }
  return { type, fetched: docs.length, documents: docs.length, chunks };
}

/**
 * The incremental sync: make the index match the listing.
 *
 * Changed or new items are read and re-ingested; unchanged ones are not
 * touched (no download, no embedding bill); items gone from the source are
 * deleted from the index, so a file deleted or moved out of a folder stops
 * being retrieved. That last step is why a listing must be complete or throw.
 *
 * An item that cannot be read this time (a file locked, a scan with no text)
 * is skipped and reported; whatever was indexed for it before stays, since the
 * file still exists and was readable then.
 */
async function syncListing(source: KnowledgeSource): Promise<SyncResult> {
  const type = source.type;
  const listing = await source.listing!();
  try {
    const createdCollections: { name: string; visibility: "open" | "restricted" }[] = [];
    const warnings: string[] = [];
    for (const c of listing.collections) {
      const row = await ensureCollection(c.name, { visibility: c.visibility, label: c.label });
      if (row.created) createdCollections.push({ name: c.name, visibility: row.visibility });
      else if (c.visibility === "restricted" && row.visibility === "open") {
        warnings.push(`${c.name} is declared restricted but someone set it to open on /admin; it was left open.`);
      }
    }

    const sql = getSql();
    const indexed = await sql<{ source: string; collection: string | null; version: string | null }[]>`
      select source, collection, metadata->>'version' as version
        from documents where source_type = ${type}
    `;
    const known = new Map(indexed.map((d) => [d.source, d]));

    let documents = 0;
    let unchanged = 0;
    let chunks = 0;
    const skipped = [...listing.skipped];
    const seen = new Set<string>();
    for (const item of listing.items) {
      seen.add(item.externalId);
      const was = known.get(item.externalId);
      if (was && was.version === item.version && was.collection === item.collection) {
        unchanged++;
        continue;
      }
      const read = await item.read();
      if ("skipped" in read) {
        skipped.push({ path: String(item.metadata?.path ?? item.title), reason: read.skipped });
        continue;
      }
      await deleteDocumentsBySource(type, item.externalId);
      const r = await ingestDocument({
        title: item.title,
        content: read.content,
        source: item.externalId,
        sourceType: type,
        collection: item.collection,
        metadata: { ...item.metadata, version: item.version },
      });
      documents++;
      chunks += r.chunks;
    }

    let removed = 0;
    for (const d of indexed) {
      if (!seen.has(d.source)) removed += await deleteDocumentsBySource(type, d.source);
    }

    return {
      type,
      fetched: listing.items.length,
      documents,
      chunks,
      unchanged,
      removed,
      skipped,
      createdCollections,
      warnings,
    };
  } finally {
    await listing.close?.();
  }
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const asString = (v: unknown): string => (typeof v === "string" ? v : "");

// ── Teams meeting notes ─────────────────────────────────────────────────────
//
// The notes an agent saved with teams_notes_save, indexed so any agent scoped
// to the collection can answer "when did we decide X?" across every meeting.
// SharePoint is the record and this is its index: the files are read back
// through the read-only `teams` server — the same Graph code and the same
// Sites.Selected fence the agents use — rather than a second Graph client.

/** Where filed meeting notes go. Agents read them by being scoped to it. */
export const TEAMS_NOTES_COLLECTION = "meetings";

/** teams_file_read answers with a few header lines, a blank line, then the text. */
function fileBody(answer: string): string {
  const at = answer.indexOf("\n\n");
  return at < 0 ? "" : answer.slice(at + 2);
}

export function teamsNotesSource(): KnowledgeSource {
  const folder = process.env.M365_TEAMS_NOTES_FOLDER?.trim() ?? "";
  const configured = Boolean(
    folder &&
      process.env.M365_TEAMS_SITE_URL &&
      process.env.M365_TENANT_ID &&
      process.env.M365_CLIENT_ID &&
      process.env.M365_CLIENT_SECRET,
  );

  return {
    type: "teams-notes",
    label: "Teams meeting notes",
    configured,
    async fetch(): Promise<SourceDocument[]> {
      if (!configured) {
        throw new Error(
          "Teams meeting notes are not configured. Set M365_TEAMS_SITE_URL and M365_TEAMS_NOTES_FOLDER (docs/teams.md).",
        );
      }
      const mcp = await connectMcpServers([builtinServerConfig("teams")!]);
      try {
        const listing = await mcp.execute("teams_files_list", { path: folder });
        // No folder yet means no notes yet: the first save creates it.
        if (listing.startsWith("Nothing in") || (listing.startsWith("Tool error:") && /itemNotFound|404/.test(listing))) {
          return [];
        }
        if (listing.startsWith("Tool error:")) throw new Error(`Could not list ${folder}: ${listing}`);
        const items = (JSON.parse(listing) as { items?: { itemId: string; name: string; kind: string; path?: string; webUrl?: string; modified?: string }[] }).items ?? [];

        const docs: SourceDocument[] = [];
        for (const item of items.filter((i) => i.kind === "file" && /\.md$/i.test(i.name))) {
          // Read every page: a note is short, but a cut-off one would be indexed
          // as if it were the whole meeting.
          let content = "";
          let offset = 0;
          for (let page = 0; page < 20; page++) {
            const answer = await mcp.execute("teams_file_read", { itemId: item.itemId, ...(offset ? { offset } : {}) });
            if (answer.startsWith("Tool error:")) throw new Error(`Could not read ${item.name}: ${answer}`);
            content += fileBody(answer);
            const next = answer.match(/call again with offset=(\d+)/);
            if (!next) break;
            offset = Number(next[1]);
          }
          if (!content.trim()) continue;
          docs.push({
            externalId: `teams-notes:${item.itemId}`,
            title: item.name.replace(/\.md$/i, ""),
            content,
            metadata: { path: item.path, url: item.webUrl, modified: item.modified },
          });
        }
        return docs;
      } finally {
        await mcp.close();
      }
    },
  };
}

registerSource("teams-notes", teamsNotesSource);

// ── GitHub repository docs ──────────────────────────────────────────────────
//
// The design record of a product we build lives in its repository: docs/,
// README, CLAUDE.md. An agent that owns a product has to know that record, and
// the only honest way is to index it from the repository itself — a copy
// pasted into /knowledge is wrong by the next merge.
//
// Configured per repository, so each one files into its own collection and a
// product owner is scoped to exactly its product:
//
//   HUB_GITHUB_SOURCES='{
//     "hub":   { "repo": "thor1033/ai-consultancy-hub", "ref": "master",
//                "paths": ["docs", "README.md", "CLAUDE.md"], "collection": "hub-product" },
//     "atlas": { "repo": "thor1033/pm-tool", "paths": ["README.md", "AGENTS.md"], "collection": "atlas-product" }
//   }'
//   GITHUB_TOKEN=…   a fine-grained token, Contents: read, on those repositories only
//
// Each entry is a source of type `github:<key>`. Fails closed like every other
// env-declared registry: malformed JSON ⇒ no sources at all, and a missing token
// ⇒ declared but not connected, never an unauthenticated read that happens to
// work on a public repository and stops the day it goes private.
//
// What is indexed is a snapshot, and it says so: every document carries the
// commit it was read at. The agent reads the current file through the GitHub
// MCP server when exactness matters; retrieval is for finding, not for quoting
// the latest line.

interface GithubSourceEntry {
  repo: string;
  ref?: string;
  paths?: string[];
  collection?: string;
}

/** Fine-grained personal access token: Contents (read) on the listed repositories. */
export const GITHUB_TOKEN_ENV = "GITHUB_TOKEN";

const GITHUB_API = () => (process.env.GITHUB_API_BASE_URL?.replace(/\/+$/, "") || "https://api.github.com");

/** Only prose. Code and configuration are read live, never embedded. */
const GITHUB_DOC_EXTENSIONS = /\.(md|mdx|markdown|txt)$/i;

/** A file this large is a log or a dump, not a document anyone wrote. */
const GITHUB_MAX_FILE_BYTES = 256 * 1024;

/** Enough for a docs/ folder; a repository with more is a wiki, and a sync cap keeps the embedder bill bounded. */
const GITHUB_MAX_FILES = 300;

function loadGithubEntries(): Record<string, GithubSourceEntry> {
  const raw = process.env.HUB_GITHUB_SOURCES;
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn("[rag] HUB_GITHUB_SOURCES is not valid JSON — no GitHub sources configured.");
    return {};
  }
  const out: Record<string, GithubSourceEntry> = {};
  if (!parsed || typeof parsed !== "object") return out;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const e = asRecord(value);
    // owner/name, nothing else: the value is spliced into an API path.
    if (!/^[a-z0-9_.-]+$/i.test(key) || !/^[\w.-]+\/[\w.-]+$/.test(asString(e.repo))) continue;
    out[key] = {
      repo: asString(e.repo),
      ref: asString(e.ref) || undefined,
      paths: Array.isArray(e.paths) ? e.paths.filter((p): p is string => typeof p === "string" && p.trim() !== "") : undefined,
      collection: asString(e.collection) || undefined,
    };
  }
  return out;
}

/** Is `file` one of the configured paths, or inside one of them? */
function underPaths(file: string, paths: string[]): boolean {
  return paths.some((p) => {
    const clean = p.replace(/^\/+|\/+$/g, "");
    return file === clean || file.startsWith(`${clean}/`);
  });
}

/** The document's title: its first heading, else the file name. */
function markdownTitle(path: string, content: string): string {
  const heading = content.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim();
  return heading || path.split("/").pop()!.replace(GITHUB_DOC_EXTENSIONS, "");
}

async function githubJson(token: string, path: string, accept = "application/vnd.github+json"): Promise<Response> {
  const res = await fetch(`${GITHUB_API()}${path}`, {
    headers: { authorization: `Bearer ${token}`, accept, "x-github-api-version": "2022-11-28" },
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    throw new Error(
      `GitHub ${res.status} on ${path}: ${text}` +
        (res.status === 404 ? " (a private repository the token cannot see answers 404, not 403)" : ""),
    );
  }
  return res;
}

export function githubDocsSource(key: string, entry: GithubSourceEntry): KnowledgeSource {
  const token = process.env[GITHUB_TOKEN_ENV] || "";
  const ref = entry.ref || "HEAD";
  const paths = entry.paths?.length ? entry.paths : ["docs", "README.md"];

  return {
    type: `github:${key}`,
    label: `GitHub — ${entry.repo}`,
    configured: Boolean(token),
    defaultCollection: entry.collection,
    async fetch(): Promise<SourceDocument[]> {
      if (!token) {
        throw new Error(`GitHub is not connected: set ${GITHUB_TOKEN_ENV} (a fine-grained token with Contents: read on ${entry.repo}).`);
      }
      // Pin the whole read to one commit, so a push in the middle of a sync
      // cannot produce an index that is half one version and half another.
      const head = (await (await githubJson(token, `/repos/${entry.repo}/commits/${encodeURIComponent(ref)}`)).json()) as {
        sha?: string;
        commit?: { committer?: { date?: string } };
      };
      const sha = asString(head.sha);
      if (!sha) throw new Error(`GitHub returned no commit for ${entry.repo}@${ref}.`);

      const tree = (await (await githubJson(token, `/repos/${entry.repo}/git/trees/${sha}?recursive=1`)).json()) as {
        truncated?: boolean;
        tree?: { path?: string; type?: string; size?: number }[];
      };
      // A truncated tree would index some of the docs and present them as all
      // of them, which is the one failure a reader cannot see.
      if (tree.truncated) throw new Error(`${entry.repo} is too large to list in one call; narrow "paths" or index a smaller repository.`);

      const files = (tree.tree ?? []).filter(
        (t) => t.type === "blob" && typeof t.path === "string" && GITHUB_DOC_EXTENSIONS.test(t.path) && underPaths(t.path, paths),
      );
      if (files.length > GITHUB_MAX_FILES) {
        throw new Error(`${entry.repo} has ${files.length} documents under ${paths.join(", ")}; the cap is ${GITHUB_MAX_FILES}. Narrow "paths".`);
      }

      const docs: SourceDocument[] = [];
      for (const f of files) {
        const path = f.path!;
        if ((f.size ?? 0) > GITHUB_MAX_FILE_BYTES) continue;
        const content = (
          await (await githubJson(token, `/repos/${entry.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`, "application/vnd.github.raw+json")).text()
        ).trim();
        if (!content) continue;
        const title = markdownTitle(path, content);
        // The commit rides in the title because retrieval prefixes every chunk
        // with it: an agent can then cite "docs/agents.md @ 5a38488" and a
        // reader knows how old the passage is. The body repeats path and
        // commit for a chunk read on its own.
        const at = `${path} @ ${sha.slice(0, 7)}`;
        docs.push({
          externalId: `github:${entry.repo}:${path}`,
          title: `${title} (${at})`,
          content: `${title} — ${entry.repo}/${at}\n\n${content}`,
          metadata: {
            repo: entry.repo,
            path,
            ref,
            sha,
            committedAt: head.commit?.committer?.date,
            url: `https://github.com/${entry.repo}/blob/${sha}/${path}`,
          },
        });
      }
      return docs;
    },
  };
}

export function githubDocsSources(): KnowledgeSource[] {
  return Object.entries(loadGithubEntries()).map(([key, entry]) => githubDocsSource(key, entry));
}

registerSourceFamily(githubDocsSources);
