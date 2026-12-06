-- Teardown for the tables removed when the hub was stripped to agents, knowledge
-- and MCP. Run this by hand, once, per database:
--
--   psql "$DATABASE_URL" -f packages/db/drop-legacy.sql
--
-- Deliberately NOT part of schema.sql, because migrate.mjs applies that file on
-- every deploy and this one DESTROYS DATA that cannot be recovered: every skill
-- and its versions, the whole skill_runs history the ROI figures were computed
-- from, scheduled automations, saved PowerPoint templates, and every AI Readiness
-- Assessment lead a prospect ever submitted. Export anything you still want
-- before running it. Leaving these tables in place is harmless — nothing reads
-- them any more.

begin;

-- skill_versions, skill_runs, skill_schedules and skill_grants all reference
-- skills; cascade takes them with it rather than requiring a drop order.
drop table if exists skill_grants    cascade;
drop table if exists skill_schedules cascade;
drop table if exists skill_runs      cascade;
drop table if exists skill_versions  cascade;
drop table if exists skills          cascade;

drop table if exists templates       cascade;
drop table if exists assessments     cascade;

-- Superseded by agents.knowledge_collections; migrate copies the value across
-- and nulls this column, so by the time this runs it holds nothing.
alter table agents drop column if exists knowledge_collection;

-- Removed when the hub was cut down to the agent harness: decks (presentations)
-- and the clock's record of knowledge-source syncs. Dropping decks DESTROYS
-- every presentation built in the hub. Until it is dropped, a deck's content
-- stays in the database where neither a person's export nor "find everything
-- about a name" (packages/db/src/personalData.ts) looks any more — so run this
-- before answering a data request, not after.
drop table if exists decks        cascade;
drop table if exists source_syncs cascade;

-- Which premade pattern an agent was made from: a label nothing reads now
-- that patterns are gone. The agents themselves are untouched.
alter table agents drop column if exists pattern;

commit;
