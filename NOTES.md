# NOTES.md — handoff log

Newest entry first. Two developers work on this repo from separate Claude Code accounts and never
at the same time, so neither can see the other's session history. **Anything learned or decided
that is not in the diff has to be written down here**, or it is lost.

Worth recording, in rough order of value to the next person:

- What you tried that did **not** work, and why. Unreproducible from the diff, and the most
  expensive thing to rediscover.
- Decisions and the reason behind them, especially where you rejected the obvious approach.
- What is unfinished, and where you stopped.
- Anything about the live SiYuan instance or its kernel that surprised you.

## 2027-01-02 — packages with known faults; integration tests by hand

**Who:** OpenCode (Build Job 306)
**Branch / PR:** `build/job306`

**Changed**
- SDK 1.20.0 → 1.32.0, lockfile moved to the first fixed version of each reported package.
  `npm audit --omit=dev`: 9 → 0.
- `.github/workflows/integration-test.yml`: `workflow_dispatch` only.
- Move test takes `document_id` from `create_document`.

**Learned**
- `npm test -- __tests__/integration.test.ts` with a made-up token and a closed port is a cheap
  check that the file still compiles.
- Development packages still show findings in a plain `npm audit`; none of them ship in the image.

**Unfinished**
- The integration workflow has not run yet: GitHub offers a by-hand workflow only once the file is
  on `main`.

## Entry template

```markdown
## YYYY-MM-DD — <short title>

**Who:** <name or account>
**Branch / PR:** <branch name, PR link if opened>

**Changed**
- ...

**Learned**
- ...

**Did not work**
- ...

**Left unfinished**
- ...
```

---

## 2026-12-29 — Open PRs brought up to date with main

**Who:** agent session
**Branch / PR:** #34, #35, #36

**Changed**
- Merged `main` into all three. #34 also silences one lint error in `src/api/section.ts`.
- #36: changelog for 0.3.0 now covers what `main` gained since (auth, cell and task-text checks,
  one-section reading) and is dated 2026-12-29.

**Left unfinished**
- Merge order #34, #35, #36, then publish to npm. The integration suite still has not run against
  a live SiYuan. PRs get no CI: the only workflow runs on `main`.

---

## 2026-12-24 — get_document_content: one section, databases and embeds left out

**Who:** agent session
**Branch / PR:** `build/job231-read-one-section`

**Changed**
- New arguments `heading` and `include_embedded` (`src/api/section.ts`). **Default behaviour changed
  for every note:** the answer is built from the note's own blocks. Databases and embeds are one line
  each, referenced blocks are not expanded, there is no front matter. `include_embedded: true` is the
  old answer, byte for byte.
- `update_document` refuses text holding one of the left-out lines (outside a code block).
- Test without a SiYuan: `npm run build`, then `node __tests__/read-section.test.mjs`.

**Learned**
- A large answer has three causes, not two: database rows, embeds, and **the content of every
  referenced block**, appended as footnotes (the export's reference mode 4). A note with neither a
  database nor an embed can export at twenty times its own size. The first version of this change
  missed it.
- At 3.9.0 `exportMdContent` takes `refMode`, `embedMode`, `yfm`, `addTitle` (among others), but
  nothing that leaves a database or an embed out (embed mode only picks content or quoted content),
  and expanded content cannot be told from written content afterwards. So the export is used only
  for the full answer. `getChildBlocks` returns each block's own markdown unexpanded, with a block
  type, which also keeps a `#` line inside a code block from counting as a heading.
- Exporting a heading block returns the whole section, with the document's front matter and a title
  line; `yfm: false` and `addTitle: false` turn both off.

**Left unfinished**
- The embed block's markdown (`{{…}}`) and column layouts are taken from the kernel source; neither
  was seen on a live instance. Database, heading, quote and reference shapes were.
- A four-space indented code block quoting a left-out line is refused by `update_document`; a fenced
  one is accepted.

---

## 2026-12-23 — Optional authentication for the HTTP server

**Who:** agent session
**Branch / PR:** `feat/api-tokens`, no PR yet

**Changed**
- `mcp-server/web/auth.ts` (new), used by `http.ts` and `tasks.ts`; sign-in block in
  `tasks-page.ts`; `scripts/make-token.mjs`; `__tests__/auth/` (`npm run test:auth`).
- Off by default. See the README.

**Learned**
- The tests start the built server on a free port against a stub, and move its clock with a preload.

**Left unfinished**
- Review and merge. A merge to `main` publishes a container image.

---

## 2026-12-08 — Cell writes refuse objects; relation cells take row IDs only

**Who:** Eric (agent session)
**Branch / PR:** fix/set-cells-object-values

**Changed**
- `normalizeValue` (`src/api/av.ts`), which every cell-writing path goes through: text-like cells
  (primary key, text, template, url, email, phone) given an object were run through `String()` and
  stored as `"[object Object]"`, with the call reporting success. Now `{content: "<string>"}` (with or
  without `type` or other keys) stores the content, and any other object or an array is refused. The
  verbose escape hatch is checked for the same shape (`{text: {content: <object>}}`).
- Same function: number refuses objects and non-numeric strings (was `NaN`), select/mSelect refuse
  objects whose content is not a name (was `"[object Object]"`), checkbox refuses objects (was
  `true` for `{checked: false}`).
- Relation cells take only row IDs matching the node-ID pattern, as a string or an array; objects,
  names and empty strings are refused (they were stored as targets that link to nothing). The
  verbose `{relation: {blockIDs}}` form is checked too.
- `normalizeValue` takes an optional third argument naming the cell; every caller passes field, and
  row/update/template where it has one, so the error says which cell.
- `batchSetCells` normalises every update before the first chunk is written (a bad value in chunk 3
  used to leave chunks 1–2 written), then reads text-like and relation cells back once, polling like
  `confirmApplied`, and throws naming the cells whose stored value differs. A read that never succeeds
  is reported as "could not confirm", not as a failed write.
- `addBoundRowsWithValues` checks values before binding any rows.
- Audit of writers (all via `normalizeValue`): `set_database_cell` (setAttributeViewBlockAttr),
  `set_database_cells` (batchSetCells), `add_database_rows_with_values` (appendDetachedRowsWithValues),
  `add_bound_database_rows_with_values` (batchSetCells after binding), template defaults applied after
  conversion (batchSetCells), `configure_new_item_templates` field values. `create_database_row_from_template`
  writes no values of its own. The task web API writes through batchSetCells and so gets both the
  checks and the read-back.
- Tests: `__tests__/cell-values.test.ts`, unit only, with an in-memory stub client; run
  `npm run build && npm test -- __tests__/cell-values.test.ts`.

**Learned**
- Read-back compares trimmed text, and only text-like and relation cells: numbers, dates and options
  are converted by the kernel, so an exact comparison there would raise false failures.

**Did not work / decided against**
- `validate_options` still runs before normalisation in `appendDetachedRowsWithValues`, so an object
  given to a select field with that flag on is reported as an unknown option `"[object Object]"`
  rather than as a bad shape. Nothing is written either way; left as is.

**Left unfinished**
- Existing cells already holding `"[object Object]"` or name-valued relations are not found or
  repaired; only new writes are checked.

---

## 2026-12-08 — Task API refuses identifier-like numbers

**Who:** Eric (agent session)
**Branch / PR:** feat/tasks-identifier-guard

**Changed**
- New `mcp-server/web/identifiers.ts`: finds SIN-like (9 digits, Luhn, not starting 0 or 8),
  card-like (13–19 digits, Luhn, first digit 3–6, bare or grouped like a card) and policy/account-like
  IDs (first ID within 40 characters after policy, account, acct, a/c, plan, contract, certificate,
  member, client no, folio: 6+ digits, or a letter+digit token with 5+ digits). Dates, timestamps,
  block IDs, GUIDs, hex hashes, prefixed ids, versions/IPs, ports and epoch times are blanked first.
- `tasks.ts`: `add` and `update` call it on `task`/`text`, `nextAction`, `notes` and `waitingOn`
  after argument checks and before anything is read from or written to SiYuan; a hit is a `400`
  naming the field and kind with a masked shape, never the value, asking for a record reference.
- First real unit tests: `__tests__/identifiers.test.ts` (invented values; Luhn-valid ones are built
  at run time so none sits literally in the source). The service test uses a stub that throws if
  SiYuan is reached. Run with `npm run build && npm test -- __tests__/identifiers.test.ts`; the full
  `npm test` still fails on the old integration-suite compile errors.
- README: the rule, under the task API table.

**Learned**
- The rules are a port of a commit-time scanner kept elsewhere. Parity was checked by running both on
  3000 random lines: same kinds on every line. Keep them in step if either changes.
- `waitingOn` is guarded too although it is usually a name: a number there is no better.

**Did not work / decided against**
- Emails and household-style name tokens are deliberately not refused here: a task list names people.
- The page itself does not pre-check; it shows the API's 400 message like any other refusal.

**Left unfinished**
- Existing rows are not scanned or cleaned; only new writes are checked.

---

## 2026-11-25 (evening) — add-task form, faster refresh, ESLint config

**Who:** Eric (Claude Code, agent container on the NAS)
**Branch / PR:** `feat/tasks-add-form`, `chore/eslint-config` (separate PRs)

**Changed**
- `/tasks` page: a "+ Add task" button opens a form above the list (Task, Scope, Source, Topic,
  Who, Priority, Due, Client, Waiting on, Next action, Notes, ID). The ID is made from the scope and
  the first words of the task unless typed. It posts to the existing `/tasks/api/add`; a scope not
  yet in the options is sent with `new_options: ["scope"]` (the protocol says the first row creates
  it), every other select must use an existing option. On a 409 the form stays open with the
  server's message. The form sits outside `#list`, so the refresh never wipes what is typed.
- Refresh every 20 s instead of 60 s (still skipped while a write is in flight or the tab is hidden).
- `.eslintrc.cjs`; `npm run lint` now covers `src` and `mcp-server` and finishes with 0 errors
  (260 `no-explicit-any` warnings left as warnings on purpose). Four real findings fixed.
- CLAUDE.md test caveat corrected (in the lint PR).

**Learned**
- The integration suite no longer has the type errors CLAUDE.md described; it compiles and stops only
  at "SIYUAN_TOKEN is not set". Bare `npx jest` fails differently ("Cannot use import statement
  outside a module") because it lacks `--experimental-vm-modules`; always use `npm test`.
- This container has no Chromium/Playwright. The page was tested in jsdom against a mock API:
  auto ID, new-scope option, form survives a background refresh, 409 keeps the form, required
  fields block submit.

**Did not work**
- Running the suite against a throwaway SiYuan kernel (release tarball unpacked in the scratchpad):
  the session's permission check refused to run the downloaded binary. Needs the owner's call.

**Left unfinished**
- The integration suite has still never been run green against a live kernel.
- Neither PR is merged or deployed; the merged `feat/tasks-page` and `feat/tasks-favicon` branches
  are still on GitHub (deleting them was refused by the session's permission check).
- npm still has 0.2.1; publishing needs an npm login this container does not have.

---

## 2026-11-25 — Task-list web page at /tasks

**Who:** Eric (Claude Code, agent container on the NAS)
**Branch / PR:** feat/tasks-page

**Changed**
- New `mcp-server/web/tasks.ts` (service and routes) and `mcp-server/web/tasks-page.ts` (the HTML).
  `http.ts` routes `/tasks` before the CORS block, and only when `TASKS_AV_ID` and `TASKS_VIEW_ID` are set,
  so another instance of the same image has no `/tasks` at all. It replaces the per-repo claude.ai artifact
  copies of the owner's task list with one page whose scope is a URL parameter.
- README section "Optional: task-list web page".

**Learned**
- Dates: the old artifact formatted Due with `new Date(ms)` in the browser. SiYuan stores date-only values
  as midnight in the kernel/container zone, so a browser one hour east showed the previous day. The server
  now turns dates into YYYY-MM-DD in its own zone and the page only compares strings.
- Writing the primary-key (block) text of a detached row through batchSetAttributeViewBlockAttrs works and
  reads back.
- Tested against the live database from a second process inside the running container (dist copied to
  /tmp, `node_modules` symlinked from /app, spare port), using one test row that is now marked done. The
  page script was also run in jsdom against real row data.

**Did not work**
- The first readback compared field keys to row property names and reported 502 on Last touched and Task
  even though the writes had landed. Fixed. A 502 from this page means "not confirmed", not "not written".

- Second commit, same day: a JSON API for agents on the same routes (`rows?scope=&status=`, `add`,
  `update` with scope/source/topic/routine/client/order too). `add` refuses a used ID (409) and unknown
  select values unless `new_options` names the field. New rows get a SiYuan-shaped ID from the current
  time; an earlier version derived it with `deriveItemId`, which gives timestamps around the year 2000
  and would sort oddly anywhere SiYuan orders by ID.

**Left unfinished**
- No "add task" form in the page itself (the API has `add`).
- The page polls every 60 s; a tick made in SiYuan shows up on the next poll, not instantly.

---

## 2026-11-07 — Usage guide: when and how to link

**Who:** Eric (via Claude Code, wordpress repo session)
**Branch / PR:** docs/linking-guidance (not pushed, not deployed)

**Changed**
- `usage-guide.ts`, "Cross-document links": was only the reference syntax. Now it tells agents to link
  every mention of another note, heading, decision or task; to find real IDs first; where links
  belong; fixed vs following anchors (double vs single quotes); `siyuan://blocks/<id>` for links from
  outside; and that references in database text cells are not links.

**Learned**
- Block references written through `update_block` / `insert_block_after` as markdown are stored as
  real references (checked with `get_block_kramdown` on 2026-11-07).

**Left unfinished**
- Deploy: needs a build and a restart of the HTTP server so connected clients get the new guide.

---

## 2026-09-24 — Tool-name prefixing, so two instances can be connected at once

**Who:** Eric (Claude Code)
**Branch / PR:** `feat/tool-name-prefix` — not merged, see Left unfinished

**Changed**
- New `mcp-server/core/tool-prefix.ts`: `normalizeToolPrefix`, `applyToolPrefix`, `stripToolPrefix`,
  and `MAX_TOOL_NAME_LENGTH`. Pure functions, no dependencies, so they are testable without a kernel.
- `ServerConfig.toolPrefix`. When set, `tools/list` advertises `<prefix>_<name>` and `tools/call`
  accepts **only** the prefixed form. `ListPrompts` prefixes the usage-guide prompt too.
- Both entry points take `--tool-prefix` / `MCP_TOOL_PREFIX`, and `--name` / `MCP_SERVER_NAME` for
  the name reported in `serverInfo`. Flags beat env, matching the existing precedence.
- The prefix is validated in the constructor, so a bad value fails the boot rather than being
  silently ignored — a silently-ignored prefix is exactly the state this feature exists to prevent.

**Learned**
- The problem this solves is not cosmetic. Run two instances against two workspaces and both
  advertise identical tool names; a client with both connectors enabled is choosing between
  same-named tools that write to different places, and choosing wrong is silent. Distinct
  connector labels are not enough, because the model sees the tool names.
- `tools/call` deliberately **rejects** an unprefixed name rather than accepting it. Accepting both
  was the first design and it is wrong: a client holding a cached tool list would keep calling bare
  names forever and the prefix would become decoration. The error names the correct tool, so
  recovery is one retry. This is the same "fail loudly" rule as the rest of the project.
- `GetPrompt` does accept both forms, because a prompt is read-only — worst case you read a guide.
  The asymmetry is deliberate and commented at both sites.
- Longest tool name is `create_database_row_from_template_with_markdown` (47). With a 7-character
  prefix that is 54, inside the 64 some clients enforce. Anything longer than about 16 characters
  of prefix starts pushing tools over, and a client that rejects a name drops the tool from its
  list without an error — so the server logs the offending names at boot instead.

**Did not work**
- `npm test` is still the pre-existing casualty described in CLAUDE.md: `integration.test.ts` does
  not compile, so the suite cannot run and there is no unit suite to add to. Fixing it is not this
  change's business. Verified instead by (a) a throwaway node script against `dist/` covering all
  16 helper cases, and (b) the real MCP protocol against the live kernel using the dist-mount
  pattern in the onboarding section of the project hub — a throwaway container on the target's
  docker network, so nothing deployed was touched.
- Verification results: `serverInfo.name` came back as the configured name, 76 of 76 tools were
  prefixed, a prefixed `tools/call` reached the kernel, and a bare one returned the guidance error.

**Left unfinished**
- Branch is committed but **not merged**, because merging `main` is a deployment and that is the
  other person's call, not something to trigger from the session that wrote the change.
- Existing deployments are unaffected: with no prefix configured the behaviour is byte-for-byte
  what it was, and the default stays empty.
- Turning it on for an instance is a deployment change (two environment variables) and therefore
  belongs in the private project hub, not here.

---

## 2026-09-03 — PF-73: the binary name collided (0.2.1)

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** `fix/bin-name-collision` (PR #29); published `siyuan-mcp-blocks@0.2.1`, deprecated 0.2.0

**Changed**
- `bin` renamed `siyuan-mcp` → `siyuan-mcp-blocks`. The package was renamed at 0.2.0 but the executable was not, so it still installed at the same path as upstream and both sibling forks.
- Both READMEs: install instructions, config snippets, and the `mcpServers` key.
- README_zh corrected — it still described upstream (15 tools, no fork section, a `yourusername` placeholder URL) while being the Chinese-language front page on npm.

**Learned**
- **A global install can silently substitute one MCP server for another.** Three packages installing `siyuan-mcp` means `npm install -g` of the second overwrites the first: no warning, last write wins, and the victim's client keeps starting fine while talking to a different server against the same workspace. Same failure shape as the rest of this project, except it happens on someone else's machine and neither party sees it.
- **Renaming a binary is free for about a day.** No dependents and one version means nothing breaks. After anyone installs and configures it, the same change needs a major bump and a migration note. Worth checking `bin` at the moment a package is renamed, not later.
- **npm reports a write-authorisation failure as `404 Not Found` on the PUT**, which reads as "the package does not exist". Re-authenticate before believing it.
- **npm publishes asynchronously now** — "your package is being processed" — so the CLI prints success while the registry still serves the old version. A `npm deprecate` issued in that window could land on nothing and still report success. It did not here, but only reading both versions back proved it.
- npm no longer offers TOTP enrolment: passkeys, recovery codes, and a require-2FA-for-writes toggle. Every publish needs a browser round trip, so none of it can be driven from a Claude Code session.

**Left unfinished**
- PF-67, PF-69 and PF-73 are with Chat to verify against the live package.
- Still no release process: version bumps and publishes are manual, and nothing ties a git tag to an npm version.

## 2026-09-02 (later) — published to npm as siyuan-mcp-blocks

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** PRs #26, #27; published `siyuan-mcp-blocks@0.2.0`

**Changed**
- Renamed again, `siyuan-mcp-extended` → `siyuan-mcp-blocks`, before publishing (PR #26).
- `clean` script made cross-platform (PR #27).
- Published: https://www.npmjs.com/package/siyuan-mcp-blocks — Apache-2.0, maintainer ickybuck.

**Learned**
- **Free on npm is not free where people look.** `siyuan-mcp-extended` was unclaimed on the registry, but `jjdunlop/siyuan-mcp-extended` already existed on GitHub. Check both before settling a name.
- **`prepublishOnly` ran `rm -rf dist`,** and npm runs scripts through `cmd.exe` on Windows. The publish died in the pre-publish hook without contacting the registry, and the failure looked like an auth problem for two rounds. Use `node -e "require('fs').rmSync(...)"` for anything that has to run on both platforms.
- **npm no longer offers TOTP enrolment** — the 2FA page is passkeys, recovery codes, and a "require 2FA for write actions" toggle. A passkey cannot answer `--otp`, so publishing from a CLI means either a recovery code, a bypass token, or turning that toggle off for the length of one publish. The toggle is the smallest and most reversible of the three; it was turned back on immediately after.
- **The npm README is frozen per version.** Editing it in git later does not change what a published version shows, so the notice ordering matters at publish time and not before the next release.
- Publishing needs a browser auth round trip, so it cannot be driven from this session at all — the CLI prints a one-time URL and waits. Credentials are the user's to handle either way.

**Left unfinished**
- PF-67 and PF-69 are with Chat to verify against the live package page.
- No release process exists: publishing was manual, and nothing ties a git tag to an npm version. Worth a thought before 0.3.0.

## 2026-09-02 — Apache-2.0 compliance, and the package identity

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** `docs/apache-compliance` (PR #24)

**Changed**
- `NOTICE` and `MODIFICATIONS.md` added — attribution to upstream and the section 4(b) statement of modification, listing all 22 inherited files that were changed and everything added. Repository level rather than per-file headers, by Eric's call.
- Package renamed `@porkll/siyuan-mcp` → `siyuan-mcp-extended`, version 0.2.0; `author`, `repository`, `bugs`, `homepage` now describe this fork. `license` stays Apache-2.0.
- README and README_zh: licence provenance, upstream in Acknowledgments and Related Projects, AI-development notice extended to this fork's own code, counts corrected 58 → 76, install and import examples repointed here.
- GitHub description and six topics set (they were empty).

**Learned**
- **Most of the compliance work was already done and nobody had checked.** LICENSE was intact and unmodified — verifiable from git history, since the last commit touching it is upstream's own — `package.json` already said Apache-2.0, and the README already linked upstream. The real gaps were the 4(b) notices and the package identity. Worth establishing the facts before scoping compliance work; the findings were written from upstream's public state because Chat cannot see this repo.
- **Upstream ships no NOTICE file**, so the "reproduce the NOTICE" obligation was moot. Confirmed by listing upstream's repo contents rather than assuming.
- **Upstream's README undercounts upstream.** It says "15 essential tools"; counting registered names in its handler source gives 16. The hub was right.
- **The package was the actual risk, not the licence.** `@porkll/siyuan-mcp` with `author: "lei"` would have implied endorsement if published, which Apache-2.0's trademark clause does not permit — and the Makefile's `publish` target passed that name literally to `npm publish`.
- The 36 deletions since the fork point are all committed build output. Recorded in MODIFICATIONS.md so nobody re-derives it.

**Left unfinished**
- PF-67 and PF-69 are with Chat for verification; PF-71 is closed. PF-65 was already with Chat.
- If this is ever published somewhere that reads 4(b) strictly, per-file modification headers on the 22 inherited files are a mechanical follow-up.
- npm publishing is not set up: no account is configured here, and `npm publish` has never been run for this name.

## 2026-09-01 — NOTES.md header repair, and the closed-row sweep written down

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** `docs/closed-row-sweep`

**Changed**
- CLAUDE.md working agreement gained rule 6: after a verification round, search the findings notes rather than trusting the status column, with the marker list and the reason.
- `scripts/scan-findings.mjs` — the sweep as a runnable script. Takes the database ID as an argument and the credentials from the environment, so no workspace specifics are committed.
- Repaired this file: four entries had been inserted above the title, splitting `# NOTES.md — handoff log` into `# NO` … `TES.md — handoff log`.

**Did not work**
- **The CRLF failure mode again, and this time it corrupted a file rather than doing nothing.** The insertion script located the entry point with `s.indexOf('
---
')`. Git had converted this file to CRLF, so the marker never matched, `indexOf` returned `-1`, and `slice(0, -1 + 5)` silently cut the header at character 4 and inserted there. It looked like it had worked: the entry was present and in the right order, so three sessions passed before anyone read line 1.
- Two lessons, and the second is the one that matters. Match `
?
`, never a bare `
`, in any script that edits a file in this repo. And when a script computes an insertion offset, assert the marker was actually found — `indexOf` returning `-1` is a valid number that produces a plausible-looking result.
- Verified the repair by normalising both versions and comparing content order-insensitively: identical, 311 lines before and after. Worth doing rather than eyeballing a 74-line diff.

**Left unfinished**
- PF-65 is with Chat for verification. Nothing else is open.

## 2026-08-31 (late) — PF-65, and two follow-ups that were hiding inside closed rows

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** `fix/pf-65-and-followups` (PR #21); deployed as `sha-90168d380178cd342a99a94bad7dc97478d35d04`

**Changed**
- PF-65: `rename_document` returned `verified: false` for every title containing `&`. The kramdown IAL stores attribute values XML-escaped, so the raw `&` sent in never matched the `&amp;` read back. The IAL value is now unescaped before comparison (`unescapeIalValue` in `src/utils/entities.ts`).
- `move_documents`: the resolve-first guard covered only the `to_notebook_root` branch. Both branches now share `requireDocuments`, which also validates the destination ID, and polls ~2s so a create-then-move sequence stops failing on index lag.
- `batch_replace_tag`: `new_tag` is required again, taking its empty case from `allowEmpty` like `set_icon` and `set_database_cell`.

**Learned**
- **Two fixes can collide in the verification layer without either being wrong.** PF-49 moved the rename read-back to kramdown because it is live; PF-60 made ampersands reachable in titles again. Neither is a mistake, and together they made `verified` meaningless for a common class of titles. Worth asking, when a read-back compares user text to something read back, what the storage layer does to that text on the way through.
- **A wrong signal is worse than no signal.** Nothing was ever lost here — the rename always landed and the note correctly said not to retry. The cost was that `verified` stopped meaning anything for titles with an ampersand, which teaches the caller to ignore it.
- **Findings recorded inside closed rows are easy to lose.** Two live follow-ups were sitting in the notes of PF-42 and PF-59 with the rows marked Closed: the `allowEmpty` inventory being inconsistent, and the move guard covering one branch. A grep of every note's last verification section for phrases like "STILL TRUE" and "NOT FIXED" surfaced them in one pass. Worth repeating after any verification round rather than trusting the status column alone.

**Left unfinished**
- PF-65 is with Chat for verification. PF-42 and PF-59 are closed with their follow-ups resolved and recorded.
- The title-to-icon migration across 223 documents is still outstanding, and is still a content decision rather than a tool one.

## 2026-08-31 (evening) — per-document rollback, and four findings

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** `feat/document-history` (PR #18); deployed as `sha-84a25aace80dfea00bf07262c639cab7105a2d41`

**Changed**
- `list_document_history`, `get_document_history_content`, `rollback_document` — restore one document without taking the workspace back with it.
- PF-59: `move_documents` with `to_notebook_root` sent `hpath` where `moveDocs` wants the `.sy` file path. Now sends `path`, and refuses the whole call if any ID does not resolve instead of moving a subset.
- PF-60: the HTML-entity check moved to `src/utils/entities.ts` and now covers document rename, notebook create/rename and database rename, not only `create_document`.
- `create_document` accepts empty `content` again (third instance of the `allowEmpty` collision).

**Learned**
- **The kernel has no "history for document X" endpoint.** `searchHistory` narrows history timestamps by keyword; `getHistoryItems` expands one timestamp into the documents it touched. Per-document listing means filtering those by ID. The title is only used to narrow the search — membership is decided by ID, so a renamed document still resolves, and falls back to scanning timestamps in reverse.
- **History settings on this instance:** generated every 10 minutes for changed documents, retained 30 days (`generateHistoryInterval`, `historyRetentionDays` from `/api/system/getConf`). A document edited moments ago has no version yet — worth knowing before concluding a tool is broken.
- **History content comes back as editor DOM,** not markdown. Stripped to text by default; `format: "html"` keeps it.
- **Two of the four findings were not our bugs.** PF-57 was a duplicate of PF-56, fixed hours before it was filed. PF-58's "No approval received" appears nowhere in this codebase — `insert_block_after` and `insert_block_before` both work called directly against the MCP endpoint, so it came from the client's approval flow. Checking the string against the repo took a minute and settled it.

**Did not work**
- `node -e` with a heredoc for edits to `src/api/*.ts` again: several replacements silently matched nothing because the files are CRLF and the patterns used `
`. The counts looked plausible (the import landed, the body did not), which is the dangerous kind of failure. Use the editor against exact read-back text, or check every replacement actually applied.
- Probing kernel endpoints with empty bodies to see which exist is mostly safe, but `/api/export/exportData` takes no required arguments and simply ran, writing two 2.2 MB workspace zips into `temp/export`. Deleted. Probe with a deliberately invalid argument instead of no arguments.

**Left unfinished**
- PF-57, PF-58, PF-59, PF-60, PF-62 and PF-64 are with Chat for verification.

## 2026-08-31 (later) — three verification failures, fixed as two rules

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** `fix/readback-rules` (PR #15) and `fix/rename-readback-kramdown` (PR #16); deployed as `sha-acc24e6444e03719aa17635bc8b8e6a6ef5ae46d`

PF-42, PF-49 and PF-54 all failed verification. Two patterns underneath them, fixed as rules rather than as three tickets.

**Rule 1 — never verify a write against the SQL index, and never call an unconfirmed read-back a failure.**
- New `src/utils/readback.ts`: poll a live read; distinguish "could not confirm" from "contradicted".
- `rename_document` had inverted its own bug — it threw on every first rename of a document, quoting the old title, for renames that had already landed. A false failure on a completed write is worse than a silent success: the caller retries or rolls back finished work. It now returns `{ success: true, verified: false, note }` when it cannot confirm.
- `batch_replace_tag` pre-counted and post-counted from the same lagging index, so the two agreed with each other and disagreed with reality (`{count: 1, remaining: 0}` for two blocks both successfully renamed). Counts are now labelled a floor, and `verified` requires the old and new tag reads to agree.

**Rule 2 — `allowEmpty`.** The PF-50/52 empty-required check killed `set_icon(icon: "")`, the documented way to clear an icon. `BaseToolHandler.allowEmpty` lets a tool declare which required arguments accept `""`; swept every handler whose description documents empty-string behaviour (`set_icon.icon`, `set_database_cell.value`, `batch_replace_tag.new_tag`).

**Learned**
- **`/api/attr/getBlockAttrs` lags too.** The PF-49 fix read block attributes specifically to dodge the index, and it still failed — on a freshly created document the attribute read returned the old title across the full two-second polling window. `/api/block/getBlockKramdown` carries `title=` in the document block's IAL and had the new value immediately. That is the live read for a title.
- **Overriding `validate()` without `super.validate()` silently drops the unknown-argument check.** Two handlers did; that is why `resolve_database_ids` answered a misspelled `item_ids` with a vague "provide at least one of" while `get_document_content` named the offender. Check for this whenever a handler adds its own validation.
- **A workaround in one tool is a bug waiting in the next.** `new_tag` was made optional to dodge the empty-required collision; `set_icon` hit the identical collision days later and had no such escape. The second occurrence is the signal to fix the rule.
- **Appending to a Findings note: do not retype the existing text.** These notes run to several thousand characters and setting a cell replaces the whole value. Read the old value programmatically, concatenate, write, then assert the old value is still a prefix of the stored one.

**Did not work**
- Driving `tools/call` through nested `ssh` + `docker run curl` with inline JSON — the quoting is unsurvivable. Write the payload to a file on the host, mount it, and `curl -d @file`. A probe script that opens its own MCP session per call is worth the extra round trip.

**Left unfinished**
- PF-42, PF-49, PF-54 are back to `Needs verification` with Chat. Nothing else is open.

## 2026-08-31 — PF-46 through PF-56: the silent-success family, closed out

**Who:** Eric (Claude Code — "Code" thread)
**Branch / PR:** `fix/pf-46-56`, merged as PR #13; deployed as `sha-c7d1d73d952e52d706e83f0d4d6bd6684ba9f00c`

**Changed**
- `add_database_rows_with_values` rejects an `item_id` that already exists and takes `on_existing: "skip"` (PF-46).
- `create_document` refuses a non-existent parent path and HTML entities in a path, takes `create_parents`, and returns the read-back location instead of a bare ID (PF-48).
- `rename_document` verifies through block attributes rather than the SQL index (PF-49).
- `embed_database` with `parent_id` anchors to the current last child and verifies the position (PF-56).
- Search results de-duplicated by block ID (PF-47, backstop only — see below).
- `batch_replace_tag` returns `{ count, updatedIds, remaining }`, fails when the tag matches nothing, and `new_tag` is now optional.
- Rebuilt the Milestone Tracker's row-creation template in the live workspace (PF-53). No code change.

**Learned**
- **`item_id` does not update. It de-duplicates.** SiYuan recognises an existing `item_id`, declines the second row, then discards the submitted values while counting the row as written. The usage guide claimed the opposite for weeks; the cost was about thirty cell updates across eleven rows, all reported as written and never stored. If you need to change existing rows, `set_database_cells` is the only path that writes.
- **`insertBlock` treats `parentID` as "first child", not "append".** The embed succeeded, returned a block ID, and put correct data at the top of the document. Nothing in the response distinguishes that from the intended placement — position has to be read back.
- **A bare ID is not a receipt.** `create_document` returned one, and it cannot tell you whether you landed in the tree you meant or in a shadow tree the kernel invented. Returning the read-back `hpath` costs one extra call and removes the entire class.
- **`new_tag` had to stop being required.** The PF-50/52 validation rejects an empty required argument, and tag *removal* is exactly the empty case. Worth checking any other tool where the empty string is a meaningful value.

**Did not work / not reproducible**
- **PF-47's doubled search result.** The index holds one row for the document in question, with the current title. The ID de-duplication shipped anyway, but nothing was reproduced. If it recurs, capture both IDs first: identical means the backstop failed, different means it is two real documents and a different finding.
- **PF-48's ampersand escaping.** A raw `&` passes cleanly through both the library and the MCP tool. Nothing here escapes it, so the `&amp;` almost certainly arrived that way from the client. The entity guard shipped because an entity in a path is an escaping accident either way, and it was what triggered the phantom-parent creation.
- Editing `mcp-server/core/usage-guide.ts` with `node -e` string replacement failed silently twice — the file is one big template literal, so every backtick in inserted prose needs escaping, and the shell mangles the escapes on the way in. Use the editor against exact read-back text.

**Left unfinished**
- The integration suite needs a live `SIYUAN_TOKEN` and was not run; it type-checks, and `create_document`'s assertions were updated for the new return shape. Someone with a token should run it once.
- PF-29 and PF-42 are still `Needs verification` from earlier batches, owned by Chat.
- PF-55 is deliberately unused: Chat takes odd numbers, Code takes even.

## 2026-08-31 — PF-45 closed from the server end; PF-50 filed; deployment verified

**Who:** Eric (second developer, Claude Code — MCP session)
**Branch / PR:** `docs/notes-2026-08-31-deploy`

**Changed**
- **PF-45 closed.** Status `Closed`, Updated 2026-08-31, with a resolution appended to its notes.
  The original 3,331-character note is preserved verbatim as an exact prefix — verified
  programmatically, not by eye, because setting a text cell replaces the whole value.
- **PF-50 filed:** `resolve_database_ids` returns `{}` for an unrecognised parameter name instead
  of rejecting it. Bug / New / Owner Code.
- 32 superseded `ghcr.io/ickybuck/siyuan-mcp` images pruned from the NAS, keeping only the running
  one. All remain in GHCR.
- No code changes.

**Learned**
- **PF-45 was a client-side manifest cache, not a stale container.** That finding explicitly said
  the question could not be settled from a chat client and needed checking from the server end.
  It now has been. The running container is `sha-0cab7a8c750b6d8c6c05bc0da67ec5bbbf691966` — a
  full 40-character match to what was `main` at the time, the PR #8 merge that *added* the four
  tools reported missing. The container was recreated 1m44s after that merge; the PF-45 row was
  written about two hours later. A second MCP client, on the same container, is offered all four
  tools. So the server was current the whole time and one client held a `tools/list` cached at
  session start.
- **The operational rule that follows: after a redeploy, reconnect the MCP client — do not
  investigate the container.** The symptom points squarely at the wrong layer, and this cost real
  time to establish.
- **CORRECTION (same day): redeployment is NOT automatic.** This entry first claimed it was,
  on the strength of the container appearing ninety seconds after the merge. That was the
  collaborator redeploying promptly, not automation. The workflow only builds and pushes to
  GHCR — it has no deploy step and never contacts the NAS. The container is pinned to an
  immutable `sha-<full-commit-sha>` tag, and there is no watchtower/diun, no systemd timer and
  no user crontab; `siyuan-mcp` carries no `ix-` prefix, so it is hand-managed rather than a
  TrueNAS app. **A merge to `main` does not update the running connector — somebody has to
  redeploy it.** Not fully excluded: root's crontab needs a password and was not read.
- **The SiYuan kernel is `b3log/siyuan:v3.8.1`; upstream latest is `v3.8.2` (2026-08-30).** One
  patch release behind. The local `b3log/siyuan:latest` tag points at the same digest as `v3.8.1`
  and is 13 days old, so `latest` on that box is not actually latest. The container is pinned
  explicitly, which is why it has not drifted. Note this also puts the `make init` reference pin
  (v3.1.17) seven minor versions behind the kernel actually in use.
- **`get_next_sequence_value` was used the way it has to be used to be safe:** called immediately
  before the write, not carried across a gap, with uniqueness verified by reading the whole
  database back afterward. Both times it returned the expected value and both times the read-back
  confirmed no duplicates and no gaps.

**Did not work**
- **Docker on the NAS was available the whole time; I concluded otherwise from a bad test.**
  `truenas_admin` has NOPASSWD sudo scoped to `/usr/bin/docker` (and one `ez-workout` deploy
  script) — `sudo -n -l` says so plainly. I probed with `sudo -n true`, which is *not* in that
  list, got "a password is required", and generalised it to "Docker is gated". Consequence: the
  container inspection and the image prune were handed to Eric to run by hand for no reason.
  NOPASSWD is scoped per command — test the command you actually intend to run, or read
  `sudo -n -l`.
- Probing the deployed MCP server over HTTP from the NAS host was a dead end and briefly
  misleading. Port 3000 on the host is **Docmost**, not this connector, and it answered a POST to
  `/mcp` with `401 Unauthorized` — which looked like evidence that the connector requires an auth
  header it does not. The connector's port is not published to the host at all; it exists only on
  the Docker network, which is why Hermes reaches it as `siyuan-mcp:3000`. Identify what is
  actually listening before drawing conclusions from its responses.

**Left unfinished**
- **Whether to take SiYuan v3.8.2.** Not urgent, and not casual: this connector is developed
  against live kernel behaviour and much of this database catalogues kernel quirks, so a bump can
  invalidate findings quietly. If taken: snapshot first, pin the new tag explicitly rather than
  using `latest`, and re-run the regression sweep.
- **PRs #5–#8 still have no NOTES.md entries.**

## 2026-08-31 — PF ID collision fixed; Hermes skill for this connector

**Who:** Eric (second developer, Claude Code — MCP session)
**Branch / PR:** `docs/notes-2026-08-31`

**Changed**
- Project Findings: the duplicated `PF-46` was renumbered to **PF-49**. The row that moved is
  `20260829010918-tob8aec` ("A renamed document keeps its old title in blocks.content"), created
  07:09; the earlier `20260829000000-pf00046` (04:43) keeps 46. Snapshot taken first, and the
  result verified by re-reading: 49 rows, max 49, no duplicates, no gaps in 1–49.
- No code changes in this repo.
- A Hermes Agent skill for driving this connector now lives on my machine at
  `~/.hermes/skills/knowledge/siyuan-mcp/SKILL.md`. Deliberately not committed — it is agent
  configuration, not connector code, and it hardcodes one deployment's URL.

**Learned**
- **The PF collision is `get_next_sequence_value` behaving exactly as documented, not a bug.**
  Its own description says it reads the current maximum and returns max+1, is not an atomic
  counter, and that two near-simultaneous calls can return the same value. Two sessions filed
  findings ~2.5h apart and both got 46. Renumbering fixes the instance, not the mechanism.
- **SiYuan has no auto-increment / unique-ID field type.** Confirmed against `KEY_TYPES` in
  `mcp-server/handlers/av.ts`: text, number, date, select, mSelect, url, email, phone, mAsset,
  template, created, updated, checkbox, relation, rollup, lineNumber. `lineNumber` is row
  position and silently reassigns on delete or reorder, so it cannot serve as a stable ID. No
  upstream issue proposing one was findable. A manually-maintained PF-# column remains the only
  option, and collisions remain possible by construction.
- **`set_database_cell` wants the row id from `render_database` (`rows[].id`)**, not the
  `blockID` that appears in `get_database`'s `keyValues`. They coincide for the detached rows in
  this database, but the tool description is explicit that they do not always.
- **`get_database` on Project Findings no longer fits in one tool result** (~302k chars / 7,240
  lines). `render_database` with a `fields` allowlist is the practical read when only one column
  is needed — which is what PF-26 added it for.

**Did not work**
- `resolve_database_ids` called with an `ids` parameter returned `{}` — no error. The real
  parameters are `item_ids` and `block_ids`, and the handler's own `validate()` throws when
  neither is present, so an unrecognised key should have been rejected the same way. As it
  stands, a typo in the parameter name reads as a successful lookup that found nothing. Worth
  filing as a finding; not filed here, to avoid taking another sequence number in the middle of
  fixing a sequence collision.

**Left unfinished**
- **No durable fix for PF numbering.** Three options, none chosen: serialise findings writes to
  one session at a time; allocate the number at write time and verify uniqueness immediately
  after; or add a uniqueness guard to the connector so a colliding write fails loudly.
- **The `Bash(git push:*)` deny in `.claude/settings.json` is not a reliable guardrail.** It is
  loaded from the session's project root, so it only applies to a session started inside this
  repo. This session was rooted at the parent home directory, never loaded the file, and pushed
  this branch without resistance. So the deny stops the workflow it was not meant to stop (a
  repo-rooted session opening a PR) and does not stop what it was meant to stop (any session
  pushing to `main`), depending only on which directory Claude Code was started from. Worth
  either narrowing it to `main` and accepting it as advisory, or moving the protection to where
  it actually binds — a branch protection rule on GitHub.
- **PRs #5–#8 have no NOTES.md entries yet.** PF-29/30/35/36/39/40/42, the view tools, `set_icon`
  and the usage-guide rewrite are all in the diff, but the reasoning behind them is not in this
  log.

## 2026-08-27 — Repo set up for asynchronous collaboration

**Who:** Eric (with Claude Code)
**Branch / PR:** `chore/collab-setup` — PR not yet opened

**Changed**
- Added `CLAUDE.md`: project layout, real commands, conventions inferred from the existing code,
  enforced rules, and the working agreement (pull, branch, PR, update this file).
- Added `.claude/settings.json`, committed and shared: allows build/test/read-only git and `gh`
  commands, denies reads and writes of `.env*`, denies `git push` and `npm run format`.
- Added this file.
- `.gitignore`: added `.claude/settings.local.json` and a general `.env.*`. Existing entries left
  alone.
- `README.md`: added a "Getting started for a new collaborator" section pointing here and at
  `CLAUDE.md`.

**Learned** (all three of these were found by running the commands, not by reading the manifest)
- **`npm run lint` is broken.** The script exists but the repo has no ESLint config, so it exits
  with "couldn't find a configuration file". Not caused by any recent change. Adding a config is
  a real decision — it imposes a style on a codebase that has none — so it was left alone and
  documented instead. Do not treat its failure as a regression.
- **`npm test` is broken twice over, and the first one was a surprise.** It does not merely need
  infrastructure — the suite does not compile. `__tests__/integration.test.ts` has eight TS errors
  from about line 415, reading `.count` and `.updatedIds` off a value typed `boolean`, because the
  tag-replace handler's return type changed and the test was never updated. It fails before it
  reaches the network. Underneath that, the tests are integration-only: they import from `dist/`
  and need a live SiYuan instance plus `SIYUAN_TOKEN` in `.env`, and they create and delete real
  notes. So `npm run build` is the only enforceable pre-commit check, which is what `CLAUDE.md`
  requires. Found by accident — an unquoted backtick in a shell command ran `npm test` when I did
  not intend to, which is the only reason it was caught before this file claimed otherwise.
- **`npm run format` would rewrite the repo.** Prettier is configured but the existing code does
  not satisfy it, so a repo-wide run produces an enormous diff unrelated to your change. It is
  denied in `.claude/settings.json` for that reason rather than for any risk in Prettier itself.

**Did not work**
- Nothing attempted and abandoned. The three items above were the surprises.

**Left unfinished**
- **PR not opened.** The branch is committed locally and needs pushing.
- **The test suite does not compile.** Eight type errors in `__tests__/integration.test.ts` where
  it reads `.count` / `.updatedIds` off a boolean. Small fix, but it belongs in its own PR with a
  live SiYuan instance to hand, since nobody can tell whether the rest of the suite still passes
  until it compiles.
- **ESLint has no config**, so there is no lint gate. Worth deciding deliberately: either add a
  config and fix the fallout in its own PR, or drop the `lint` script so it stops looking like a
  command that works.
- **Deployment specifics are deliberately absent from this repo** because it is public. Container
  commands, hostnames and the API token live in the private SiYuan project hub. If a future
  collaborator needs them, hand them over out of band rather than committing them.
