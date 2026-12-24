Project tier:

# COIN-wizard: agent operating manual

## Purpose

COIN-wizard is a guided tool for designing a COIN-series board game with 2 to 4 factions. It takes a designer from a conflict to a print-and-play kit and one machine-readable game file (`coin-game/1.12.0`, frozen). The tool ships as one HTML page, published by hand as the Claude artifact "COIN Game Design Wizard". Project context lives in this file; docs/project-context.md does not exist.

## Stack

- **Language:** JavaScript ES modules (`.mjs`, `"type": "module"` in `package.json`). No TypeScript.
- **Runtime:** Node.js 22 (CI `actions/setup-node@v5`, `node-version: 22`).
- **Dependencies:** `ajv` 8 (JSON Schema 2020-12 validation), `yaml` 2 (bot policy export).
- **Dev dependencies:** `esbuild` 0.28 (page bundle), `playwright-core` 1.65 (browser tests), `axe-core` 4 (accessibility tests).
- **Test runner:** the built-in `node --test`. No test framework package.
- **CI:** `.github/workflows/test.yml`, job `test` on `ubuntu-latest`. Steps: `npm ci`, `npm test`, `npm run test:ui` with `CHROME_PATH=/usr/bin/google-chrome`.
- **Platform constraints:**
  - The page is a single file. The build fails above 950 KiB (`LIMIT_KIB` in `scripts/build.mjs`).
  - The page runs inside a Claude artifact and uses `window.claude` (`test/ui/harness.mjs` mocks it).
  - The artifact page cannot fetch live URLs (content security policy, `docs/ACCEPTANCE.md`, "Platform limits").
  - Browser tests need a Chrome binary. `playwright-core` downloads no browser.
  - `test/zip.test.mjs` calls `python3`.
  - Code and tests must work on Windows and Linux. Tests normalize CRLF (`test/engine.test.mjs`, `test/zip.test.mjs`).

## Commands

Run `npm ci` once after a clone or a change to `package-lock.json`.

- `make test` (`npm test`): node tests for schema, validator, bots, kit and examples. Run after every change and before every commit.
- `make test-ui` (`npm run test:ui`): builds the page, then runs the browser tests one at a time (`--test-concurrency=1`). Run after a change in `ui/`, `src/` or `scripts/build.mjs`, and before every commit. Set `CHROME_PATH` if Chrome is not at `/usr/bin/google-chrome`.
- `make build` (`npm run build`): writes `dist/index.html`. Run after a change in `ui/` or `src/` when you need the page.
- `make publish-check`: both test suites and the build, then prints the page path and the commit. Run before a person publishes the artifact (`README.md`, "Publish").
- `npm run validate`: validates `examples/tan-war.game.json`. For another file: `node src/cli.mjs validate <game.json>`.
- `npm run export`: writes the Tan War kit to `out/`. `npm run zip` writes `out/tan-war.zip`. For another file: `node src/cli.mjs zip <game.json> <out.zip>`.
- One node test file: `node --test test/zip.test.mjs`.
- One browser test file: `npm run build`, then `node --test test/ui/deck.test.mjs`. A direct call skips the `pretest:ui` build, so a stale page gives stale results.

### Generators and their checks

- `scripts/build.mjs` writes `dist/index.html` from `ui/index.template.html` and `ui/main.mjs`. `BUILD_OUT` and `BUILD_LIMIT_KIB` override the path and the limit. `test/build.test.mjs` checks the limit and the commit and schema in the page. `npm run test:ui` rebuilds first, so no test reads a stale page.
- `src/cli.mjs export` and `zip` write the kit to `out/`. `test/examples.test.mjs` checks the kit for each example.
- `stepSchema()` in `src/ops.mjs` defines `$defs.step` in `schema/coin-game.schema.json`. No script writes it. `test/ops.test.mjs` fails when the two differ.
- `test/engine.test.mjs` holds a SHA-256 fingerprint of `schema/coin-game.schema.json`. It fails on any change to the schema file.

## Map

- `ui/`: wizard screens (`ui/steps/`), components (`ui/components/`) and the page template.
- `src/`: validator, migration, expressions, effects, bot dry runs, templates, deck, kit export, zip writer and CLI (`src/cli.mjs`).
- `schema/coin-game.schema.json`: the JSON Schema. Guide: `docs/SCHEMA.md`.
- `examples/`: Tan War (2 factions), Harbor Strike (3), Four Valleys (4) as `*.game.json`. GMT sheet photos in `examples/player-faction-sheets/` and `examples/non-player-bot-sheets/`.
- `test/`: node tests. `test/ui/`: browser tests and `harness.mjs`. `test/fixtures/`: frozen samples of past schema versions.
- `scripts/build.mjs`: the page build.
- `docs/research/`: COIN series analysis and GMT Non-Player sheet research. Each folder has a `README.md`.

### Sources of truth

- **Game data:** one JSON game file per game. Printed text, diagrams and bot aids come from it (`docs/SCHEMA.md`).
- **Schema version and migration:** `LATEST` and `migrate()` in `src/migrate.mjs`.
- **Effect steps:** the `OPS` catalogue in `src/ops.mjs`.
- **Engine contract:** `docs/SCHEMA.md`, "Engine contract (frozen)".

### Decision log

- `docs/PLAN.md`: open work, owners and known limits. Update it in the same PR that opens or closes an item.
- `docs/ACCEPTANCE.md`: finished work with evidence, known issues and the human checklist. Move a done item here from `docs/PLAN.md`.
- `docs/proposals/*.md`: design proposals with dated owner decisions.

### Spec citation in code comments

Cite the schema guide section and the schema version, for example `(docs/SCHEMA.md, "Action node parts", rules 1 to 8)` in `src/dryrun.mjs` or `(schema 1.5.0, docs/SCHEMA.md "Action node parts")` in `src/botaid.mjs`.

## Boundaries

### Always

- Run `make test` and `make test-ui` before a commit.
- Run `make build` after a change in `ui/` or `src/` before you use or hand over `dist/index.html`.
- Keep `$defs.step` in the schema equal to `stepSchema()` in `src/ops.mjs`.
- Update `docs/PLAN.md` and `docs/ACCEPTANCE.md` in the PR that opens or closes a plan item.

### Ask first

- Design or product decisions. `docs/PLAN.md` marks them "Owner decides".
- New dependencies, or a change to `package.json` or `package-lock.json`.
- Changes to `.github/workflows/` or the `Makefile`.
- Module-boundary changes between `ui/`, `src/`, `schema/` and `scripts/`.
- Any schema change. The schema is frozen: a change needs a new version and a `migrate` step (`docs/SCHEMA.md`, "Engine contract (frozen)").
- Golden data rewrites: the fingerprint in `test/engine.test.mjs`, files in `test/fixtures/`, dry-run `expect` values in `examples/*.game.json`.
- A higher `LIMIT_KIB` in `scripts/build.mjs`.

### Never

- Hand-edit generated output: `dist/index.html`, files in `out/`.
- Edit or remove GMT material: `examples/player-faction-sheets/`, `examples/non-player-bot-sheets/`, `docs/research/bot-patterns/source/` (owner decision R1, `docs/PLAN.md`).
- Use the `docs/research/bot-patterns/source/` transcripts in the build, the kit or the artifact.
- Commit `node_modules/`, `out/`, `dist/` or `*.zip` (`.gitignore`).
- Commit secrets or local database files.
- Copy rulebook text from the private repo `Penguin-Pants/COIN_Research` (`docs/research/coin-analysis/README.md`).

## Required shared instructions

Before any work, read and follow `.agents/shared/instructions.md`. It defines process, edits, testing, two-pass review (F1 to F4), Git, security and subagent rules. It takes precedence on conflict. The sync bot manages that file, so do not edit it here.

@.agents/shared/instructions.md

## Project additions to shared rules

These rules add to the shared instructions. They do not repeat them.

User has diagnosed ADHD. Optimize every reply for scannability, brevity and single-threaded focus.

#### Output (chat, commits, code comments, docs)

1. ASD-STE100 limits: one idea per sentence, 25 words or fewer, active voice, one word for one meaning, no noun clusters of more than three words.
2. Multi-turn tasks: line 1 is `Step X/Y: <summary>`, then a blank line, then the body.
3. Lists: max 5 items; group longer lists by priority. Number ordered steps sequentially (1., 2., 3.), never repeated 1.
4. One issue at a time. End actionable replies with one next step (file or command).
5. Never ask the user to remember anything across turns.
6. State results and changes in concrete terms. On error: fix, then state what changed.
7. Status markers: only ✅ ❌ ⚠️. Max one per line.

#### Edits

1. Out-of-task diff of more than 40 lines: give a 1-line summary first; user chooses view or proceed.
2. New pattern replaces old: migrate all call sites and delete the old implementation in the same change.

#### Review and testing

1. Pass 1 also checks conformance to the cited spec section.
2. Record F3 findings in `docs/PLAN.md`.
3. Unit test every public function and error branch.
4. Delete assertions that survive an inverted requirement.

#### Tooling

- Instruction files (SKILL.md, **/prompts/**, AGENTS.md, CLAUDE.md): format only with `mdformat --number --end-of-line keep` (keeps CRLF line endings).
