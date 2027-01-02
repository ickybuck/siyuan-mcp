# Changelog

Entries from 0.1.6 down are upstream's ([porkll/siyuan-mcp](https://github.com/porkll/siyuan-mcp)),
kept as they were written. Entries from 0.2.0 up are this fork's.

## [Unreleased]

### Changed
- `@modelcontextprotocol/sdk` 1.20.0 → 1.32.0, and with it the running packages that `npm audit`
  reported. `zod`, used only inside the SDK, moves from 3 to 4.
- A workflow started by hand runs the integration tests against a throwaway SiYuan 3.9.1.

### Fixed
- The move-documents integration test passes document IDs, as `create_document` returns an object.

## [0.3.0] - 2026-12-29

### Added
- Optional tool-name prefix (`--tool-prefix` / `MCP_TOOL_PREFIX`) and server name
  (`--name` / `MCP_SERVER_NAME`), so two instances against two workspaces can be connected to one
  client without identical tool names. Once set, unprefixed calls are rejected, naming the right tool.
- Optional task-list web page at `/tasks` on the HTTP server, with a JSON API (`rows`, `add`,
  `update`) and an add-task form. Off unless `TASKS_AV_ID` and `TASKS_VIEW_ID` are set. Every write
  is read back from SiYuan before it is reported. The page has its own favicon and refreshes every
  20 seconds.
- ESLint configuration; `npm run lint` now works.
- `get_document_content`: `heading` reads one section, `include_embedded` returns the full export.
- Optional authentication for the HTTP server (`/mcp` and the task API), off by default:
  `MCP_AUTH_MODE` = `off` | `log` | `enforce`, per-client bearer tokens stored as hashes, sign-in for
  the task page, and an optional identity-proxy assertion. `scripts/make-token.mjs` makes a token.
  `npm run test:auth` tests it against a stub, with no SiYuan instance.

### Changed
- **`get_document_content` answers differently by default:** it is built from the note's own blocks.
  A database or embed block is one line naming it, referenced blocks are not appended, and there is
  no front matter. `include_embedded: true` gives the earlier answer. `update_document` refuses text
  that still holds one of the left-out lines.
- The task API refuses text that looks like an identity, card, policy or account number.
- Usage guide: when and how to link notes with block references.
- Container image: Node 26, base pinned by digest.

### Fixed
- Input handling in the HTTP server and task API.
- Cell writes (`set_database_cell`, `set_database_cells`, `add_database_rows_with_values`,
  `add_bound_database_rows_with_values`, row-creation template defaults) stored the literal text
  `"[object Object]"` when a text-like cell was given an object, and reported success. They now take
  `content` from `{content}` / `{type, content}` and refuse any other object or array, naming the
  field. Numbers, select options and checkboxes refuse objects too instead of storing `NaN`,
  `"[object Object]"` or `true`.
- Relation cells stored whatever they were given as target IDs, so an object became
  `"[object Object]"` and a name became a link to nothing. They now accept only row IDs.
- `set_database_cells` (and everything built on it) reads text-like and relation cells back after
  writing and fails loudly, naming the cells, when the stored value differs. Values are now all
  checked before the first chunk is written, so a bad value no longer leaves a half-applied batch.

## [0.2.1] - 2026-09-03

### Fixed
- The installed executable is now `siyuan-mcp-blocks`, matching the package name. It was still
  `siyuan-mcp` — the same name upstream and both sibling forks install, so a global install of a
  second one silently overwrote the first and the MCP client then talked to a different server
  against the same workspace, with no warning at any point.
- README config snippets and the `mcpServers` key updated to match, in both languages.
- README_zh still described upstream: 15 tools, no fork section, and a placeholder clone URL. It is
  the Chinese-language front page on npm, so the corrections matter there.

## [0.2.0] - 2026-09-02

### Changed
- Package renamed to `siyuan-mcp-blocks`. Publishing under upstream's `@porkll` scope would imply
  an endorsement that does not exist, which Apache-2.0's trademark clause does not permit.
- `author`, `repository`, `bugs` and `homepage` now describe this fork. `license` stays
  `Apache-2.0`; upstream's author is credited in `contributors` and in `NOTICE`.

### Added
- `NOTICE` — attribution to upstream and the statement of modification.
- `MODIFICATIONS.md` — every inherited file that was changed, and everything added, as section 4(b)
  of the Apache License requires.
- README and README_zh: upstream attribution and licence provenance, and the AI-development notice
  extended to cover this fork's own code rather than only the code it inherits.

### Fixed
- The README's tool counts were stale (58); the server registers 76.

## [0.1.6] - 2025-10-27

### Improved
- 改进 `create_snapshot` 工具，现在返回有意义的成功信息（包括 success、memo、message 字段）
- 改进 `rollback_to_snapshot` 工具，现在返回有意义的成功信息（包括 success、snapshot_id、message 字段）

### Changed
- API 设计改进：所有工具现在都返回有意义的结果，而不是 void

## [0.1.5] - 2025-10-27

### Fixed
- 修复 MCP 服务器在处理返回 void 的工具时的响应格式错误
- 修复 snapshot 相关工具（create_snapshot, rollback_to_snapshot）在 MCP 客户端中报错的问题

## [0.1.4] - 2025-10-19

### Fixed
- 修复 snapshot API 的返回数据结构问题，确保 `getSnapshots` 返回完整的数据结构

### Added
- 新增标签（Tag）管理功能
  - `listAllTags()` - 列出所有文档标签
  - `searchByTag(tag, limit)` - 根据标签搜索文档
  - `replaceTag(oldTag, newTag)` - 批量替换标签
  - `removeTag(tag)` - 删除指定标签

- 新增统一搜索接口 `search(options)`
  - 支持按内容、标签、文件名等多种条件组合搜索
  - 可同时使用多个过滤条件

- 新增 MCP Server 工具
  - `siyuan_list_all_tags` - 列出所有标签
  - `siyuan_search_by_tag` - 根据标签搜索文档
  - `siyuan_replace_tag` - 批量替换标签
  - `siyuan_search` - 统一搜索工具（推荐使用）

### Changed
- 优化搜索功能，提供更灵活的查询选项
