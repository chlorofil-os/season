# Season — Backend Design (L0–L5 + Provisions)

**App Name:** Season  
**Contract:** ChloroFilOS OpenAPI 3.1 + AsyncAPI 3.0 (`contract/openapi.yaml`, `contract/asyncapi.yaml`)  
**Stack (built, `server/`):** Node.js 24 (TypeScript run by Node, no build step) + `node:http` + PostgreSQL 17 (`pg`) + `openid-client`; blobs on local disk. Single node.  
**Date:** 2026-12-02  

---

## 1. Overview & Goals

Season's backend implements the **ChloroFilOS Backend Contract** across **all capability levels (L0–L5)** plus the optional features **`activity`**, **`history`**, **`notifications`**, and **`assistant`**.

Because ChloroFilOS's `HttpStorageAdapter` discovers capabilities dynamically via `GET /capabilities`, the Season frontend works seamlessly whether pointed at `localStorage` (offline) or this backend (`MountOptions.backend`).

Third-party integrations (Todoist, Microsoft To Do, CalDAV, an iCalendar feed, API tokens) are designed in §4.6 and **not built**. They are one subsystem: a separate process that writes only through a headless Season runtime (the command registry, caller `external`), with one adapter per provider.

### Capability Profile Advertised by `GET /capabilities`

```json
{
  "levels": ["L0", "L1", "L2", "L3", "L4", "L5"],
  "features": {
    "schemasWrite": true,
    "export": true,
    "import": true,
    "importAsync": false,
    "streamTicket": true,
    "assistant": true,
    "activity": true,
    "notifications": true,
    "history": true
  },
  "auth": [{ "type": "bearer" }, { "type": "cookie" }],
  "conflictPolicy": "client",
  "limits": {
    "maxDocumentBytes": 4194304,
    "maxBlobBytes": 10485760,
    "pollMinSeconds": 30,
    "streamMaxSeconds": 300,
    "mutationIdRetentionSeconds": 86400,
    "historyRetentionSeconds": 2592000
  }
}
```

---

## 2. High-Level Backend Architecture

```mermaid
flowchart LR
    Client["Season Web Client (@chlorofil-os/react + HttpStorageAdapter)"]

    subgraph API["Season Backend (Node.js + TypeScript)"]
        Auth["Auth Middleware (JWT / Session Cookie)"]
        Caps["Capabilities & Schemas"]
        TreeSync["L0-L3 Card Tree, Sync & SSE Stream"]
        Share["L4 Grants, Link Tokens & People Directory"]
        Blobs["L5 Blob Proxy"]
        NotifAPI["Notifications, Watches & Web Push API"]
        Assist["Assistant SSE Proxy (/assistant/turns)"]
        Worker["Scheduled Reminder & Digest Worker"]
        Integr["Integrations surface + API tokens (designed, §4.6)"]
    end

    subgraph Data["Storage Layer"]
        PG["PostgreSQL (Cards, Sync, Activity, History, Grants, Notifications)"]
        S3["Object Store / Disk (L5 Blobs)"]
        LLM["LLM Provider API (OpenAI / Anthropic / Gemini)"]
        Ext["Third-party APIs (Todoist, Microsoft Graph, CalDAV)"]
    end

    Client <-->|HTTPS + SSE| Auth
    Auth --> Caps
    Auth --> TreeSync
    Auth --> Share
    Auth --> Blobs
    Auth --> NotifAPI
    Auth --> Assist

    TreeSync <--> PG
    Share <--> PG
    NotifAPI <--> PG
    Worker <--> PG
    Blobs <--> S3
    Assist <--> LLM
    Integr <--> PG
    IntSvc["season-integrations process: headless Season runtime + sync engine (designed, §4.6)"] -->|"HttpStorageAdapter, caller external"| TreeSync
    IntSvc <--> Ext
```

---

## 3. PostgreSQL Data Model

### Critical Contract Constraints

1. **Sibling Order:** Siblings MUST sort by `(order_key, id)` using byte comparison (`COLLATE "C"` in PostgreSQL).
2. **Monotonic Checkpoints:** `checkpoint` MUST be a per-workspace monotonic sequence (`BIGINT`) incremented on every write.
3. **Revision (`rev`):** Every write to a card MUST produce a new `rev` (e.g., UUID or monotonic version string) so `If-Match` / `ETag` and L2 conflict detection work reliably.
4. **Idempotent Mutation Replay:** Store processed `mutation_id`s for `mutationIdRetentionSeconds` (24h) and return the original outcome on replay.

### Implementation: write-through cache (`server/src/persist.ts`)

The server keeps every workspace in memory and writes each change through to PostgreSQL before it answers:

- **Engine (`server/src/engine.mjs`):** the contract's rules, derived from the ChloroFilOS contract fake (`contract/fake/server.mjs`), with Season's identity, configuration and persistence hooks. Every write marks what it changed (`dirty`: card ids per workspace, workspaces, deleted workspaces, push mutation ids).
- **Flush:** after each request (and after a scheduled notification's timer fires), one transaction upserts the dirty card rows and workspace rows, appends new versions and activity entries, records push mutations, and saves the counters. Flushes run one at a time, in order. A failed flush answers 500 and exits the process, so the service restarts from the database rather than serve state it could not save.
- **Boot:** loads every workspace (cards, versions, activity), the push mutations inside the replay window and the counters, and re-arms pending scheduled notifications.
- **Stable identifiers:** revisions are `s-<n>` and checkpoints `s.<n>` from persisted counters, so ETags and checkpoints stay valid across restarts.
- **Consequence:** one server process per database; the whole workspace set must fit in memory (documents are capped at `maxDocumentBytes`).

Tables actually used:

| Table | Holds |
| --- | --- |
| `server_state` | One row: revision / activity / notification / user-stream / watch counters, revoked link tokens |
| `workspaces` | `id`, `meta` jsonb: `docRev`, `ui`, timestamps, published `schemas`, `seq`, grants, links, redeemed links, pending scheduled notifications |
| `cards` | `(workspace_id, id)`, `seq` (last change), `parent_id` (last parent, kept for tombstones), `record` jsonb (a live record or a tombstone) |
| `card_versions` | Feature `history`, append-only, at most 10000 per workspace |
| `activity` | Feature `activity`, append-only |
| `push_mutations` | `mutationId` → outcome, for replay within `mutationIdRetentionSeconds` (pruned hourly) |
| `user_inboxes` | Feature `notifications`: one row per user, their inbox (newest 500) |
| `notification_state` | One row: channels (with secrets), preferences, Web Push subscriptions, watches, deliveries held for digests or quiet hours |
| `blobs` | L5 metadata (`mime`, `size`); the bytes are files under `SEASON_BLOB_DIR/<workspace>/<blob>`, written before the row commits |
| `users`, `sessions` | Accounts and session token hashes (`server/src/auth.ts`) |

Sibling order, checkpoints and `rev` are enforced in the engine, so the constraints above hold without SQL collations. The design tables below remain the target for a multi-node backend.

### Core Tables (multi-node design)

- **`users`**: `id (uuid PK)`, `name`, `email`, `avatar_url`, `password_hash` / `oidc_sub`, `created_at`.
- **`workspaces`**: `id (uuid PK)`, `title`, `etag`, `checkpoint (bigint)`, `deleted_at`, `created_at`.
- **`cards`**:
  - `workspace_id (uuid)`, `id (text)`, `parent_id (text nullable)`
  - `order_key (text COLLATE "C")`, `type (text)`, `title (text)`
  - `data (jsonb)`, `binned (jsonb nullable)`, `rev (text)`
  - `created_at`, `created_by`, `updated_at`, `updated_by`
  - `deleted_at (timestamptz nullable)` (tombstone for L2 `sync/pull`)
  - `checkpoint (bigint)` (last change checkpoint for this card)
  - `PRIMARY KEY (workspace_id, id)`
  - Index: `(workspace_id, parent_id, order_key COLLATE "C", id COLLATE "C")`
  - Index: `(workspace_id, checkpoint)`
- **`schemas`**: `workspace_id`, `type`, `schema_json (jsonb)` (stores `actions` metadata & `privatePaths`).
- **`mutation_log`**: `workspace_id`, `mutation_id`, `outcome (jsonb)`, `created_at` (for L2 idempotency).
- **`card_history`**: `id (bigserial)`, `workspace_id`, `card_id`, `rev`, `at`, `actor (jsonb)`, `operation`, `fields (text[])`, `record (jsonb)`.
- **`activity_entries`**: `id (bigserial)`, `workspace_id`, `audit_id`, `at`, `actor (jsonb)`, `operation`, `card_ids (text[])`, `meta (jsonb)`.
- **`grants` & `share_links`**: `id`, `workspace_id`, `card_id`, `principal_id` (user or group), `role ("viewer" | "editor" | "owner")`, `token` (for share links).
- **`blobs`**: `id (uuid PK)`, `workspace_id`, `mime`, `size (bigint)`, `storage_key`, `etag`, `created_at`.
- **`scheduled_notifications`**: `id (uuid PK)`, `workspace_id`, `card_id`, `key`, `recipients (jsonb)`, `kind`, `level`, `text`, `action (jsonb)`, `deliver_at (timestamptz)`, `status ("pending" | "delivered" | "cancelled")`, `UNIQUE (workspace_id, key)` (one row per key; see §4.4 for the upsert).
- **`notifications` & `watches` & `push_subscriptions` & `notification_preferences`**: Per-user inbox items, card/subtree watches, Web Push endpoints, and quiet-hours/digest settings.
- **`api_tokens`, `integration_accounts`, `external_links`**: designed in §4.6, not built; the last two are owned by the `season-integrations` process.

---

## 4. API & Feature Implementation Details

### 4.1 L0–L3: Document, Tree, Sync & Live Stream

- **L0 (`GET/PUT /workspaces/{ws}/document`):** Serializes all live cards in `(parent_id, order_key, id)` order; enforces `If-Match` against `workspaces.etag` (`412 Precondition Failed` on mismatch).
- **L1 (`workspaces`, `cards` CRUD, `move`, `schemas`):**
  - `PATCH /workspaces/{ws}/cards/{id}` accepts `application/merge-patch+json`. Setting `binned: null` restores from trash/archive.
  - Server assigns `createdAt`/`createdBy` on create and `updatedAt`/`updatedBy` on every write (ignoring client-supplied values).
- **L2 (`GET /workspaces/{ws}/sync/pull`, `POST /workspaces/{ws}/sync/push`):**
  - `pull?checkpoint=<n>` returns all changed & tombstoned cards with `checkpoint > n` up to current workspace checkpoint.
  - `push` processes an array of mutations atomically per mutation, checking `baseRev` against current `rev` (returning conflict details on mismatch) and recording `mutation_id`.
- **L3 (`GET /workspaces/{ws}/sync/stream`, `POST /workspaces/{ws}/sync/stream-ticket`):**
  - Short-lived single-use stream ticket avoids putting Bearer tokens in SSE query strings.
  - Emits CloudEvents 1.0 SSE frames (`card.changed`, `card.deleted`, `activity.appended`). Supports `Last-Event-ID` resume.

### 4.2 Auth, Workspace Bootstrap & L4 Sharing

- **Authentication (`bearer` & `cookie`, `server/src/auth.ts`):**
  - `GET /auth/config` (`{ signup, oidc: { enabled, name } }`), `POST /auth/signup` (`{ email, password, name }`; open when `SEASON_SIGNUP=open`, otherwise only for the first user), `POST /auth/login` (`{ email, password, bearer? }`), `POST /auth/logout`. The app calls `POST /auth/logout` from its **Sign out** command (palette, the root's menu and the Me card's toolbar, [LLD.md](LLD.md) §7.4).
  - Sessions: a random 32-byte token in an HTTP-only `SameSite=Lax` cookie (`season_session`, `Secure` with `SEASON_COOKIE_SECURE=true`), or returned as a bearer token when the login asks (`bearer: true`). Only the token's SHA-256 is stored. Passwords: scrypt, at least 10 characters.
  - OIDC: `GET /auth/oidc/authorize?returnTo=/` and `GET /auth/oidc/callback` (authorization code + PKCE + nonce), enabled by `SEASON_OIDC_ISSUER`, `SEASON_OIDC_CLIENT_ID`, `SEASON_OIDC_CLIENT_SECRET`, `SEASON_OIDC_REDIRECT_URI` (`SEASON_OIDC_NAME` for the button). A user is matched by (issuer, `sub`), then linked by verified email; `returnTo` must be a same-site path.
  - CORS: only origins in `SEASON_ALLOWED_ORIGINS` get `Access-Control-Allow-Origin` with credentials. The web client calls the API same-origin (a `/api` proxy), so it needs none.
  - `GET /me` returns `{ id, name, email?, avatarUrl? }` for the authenticated principal.
- **Workspace Bootstrap (New Users):**
  - On first sign-in, the server provisions an empty workspace (`root` only) with an `owner` grant for the user on `root`, so `GET /workspaces` is never empty for a signed-in user. The server never seeds content. The Season client mounts the first workspace from `GET /workspaces` and, when `root` has no children, runs `seedSeasonWorkspace` through its command registry ([LLD.md](LLD.md) §7.1), whose writes sync like any other, so every new user starts with `Focus`, `Inbox` (`inbox: true`), a starter `Season`, and a `Me` account card (a workspace that already has cards but no Me card gets one at its next boot).
- **L4 Sharing, Roles & People Directory:**
  - Effective role on a card is inherited from the nearest grant along `root -> ... -> card`.
  - **`GET /workspaces/{ws}/people?cardId=...`**: Expands user & group grants on the card and its ancestors so `season-task` can pick assignees and `workspace.notify` targets.
  - **Private Paths:** Strips any JSON Pointer listed in `schemas.privatePaths` when the caller's effective role is below the required level (`editor` or `owner`), and preserves existing private values on write.

### 4.3 L5: Blobs (`file` cards)

- Bytes are stored as files (`SEASON_BLOB_DIR`), metadata in the `blobs` table; a new upload is held in memory only until its flush writes the file, and reads stream from disk.
- `POST /workspaces/{ws}/blobs` validates `Content-Type` (`400` if missing) and `Content-Length <= maxBlobBytes` (`413` if exceeded), streams to S3/disk, and returns `201 { id, mime, size }`.
- `GET /workspaces/{ws}/blobs/{blobId}` returns bytes with `ETag` and `Cache-Control: public, max-age=31536000, immutable`.

### 4.4 Notifications, Reminders & Watches

- **Due-Date Reminders (`workspace.notify` & `workspace.notify.cancel`):**
  - Because `reschedule` and `complete` are pure `cardAction`s, the client's **app-level reminder-sync effect** ([LLD.md](LLD.md) §6.4) calls `workspace.notify` (`{ deliverAt, key: "due:" + cardId, recipients, ... }`) when `dueAt` is set/updated, and `workspace.notify.cancel` (`{ key: "due:" + cardId }`, `DELETE /workspaces/{ws}/notifications/scheduled/{key}?cardId=...`) when `dueAt` is cleared or the task is completed/cancelled.
  - **Same key replaces (upsert):** Inserting a scheduled notification is `INSERT … ON CONFLICT (workspace_id, key) DO UPDATE SET deliver_at = EXCLUDED.deliver_at, recipients = EXCLUDED.recipients, text = EXCLUDED.text, kind = EXCLUDED.kind, level = EXCLUDED.level, action = EXCLUDED.action, card_id = EXCLUDED.card_id, status = 'pending'`. A key that already has a row (pending, delivered or cancelled) is replaced and becomes pending again, so a client re-sending a key (a browser whose reminder memory and server list both missed it, LLD §6.4) never violates the unique index, and a task rescheduled after its reminder fired gets a new reminder. The response reports `replaced: true` when a pending row was replaced.
  - **Server-Side Auto-Cancellation:** When a card is moved to a bin (`binned !== null`) or permanently deleted via L1 `DELETE` / L2 `sync/push`, the backend automatically marks any `pending` rows in `scheduled_notifications` for that `(workspace_id, card_id)` as `cancelled`. The same cancellation runs on any write to a `season-task` card whose new `data.status` is `"done"` or `"cancelled"`, or whose new `data.dueAt` is `null`, so a reminder cannot outlive its task even when the write came from another device, the assistant, or an MCP client that never ran the client effect.
  - **Delivery (built):** each pending scheduled notification has a timer, re-armed at boot from the `workspaces` meta. When it fires the engine fans out by the recipient's preferences (digests and quiet hours hold channel and push deliveries) to the inbox and `GET /me/stream`, then `server/src/delivery.ts` sends the rest. Web Push uses `web-push` with VAPID and drops subscriptions the push service reports gone. Webhooks are an HTTPS POST of the signed body (`X-Chlorofil-Signature: sha256=<hmac>`); private, loopback, link-local and CGNAT targets are refused. Email goes over SMTP. Sends are fire-and-forget: logged on failure, never retried.
  - **Connectors advertised:** `inApp` always, `webhook` always, `webPush` only with `SEASON_VAPID_PUBLIC_KEY` and `SEASON_VAPID_PRIVATE_KEY`, `email` only with `SEASON_SMTP_URL`.
  - **Auto-cancel (built):** in the engine's write path (`cancelRemindersFor`), for every write from any source.
- **Card Watches:** Every card write matches active `watches` (including `subtree: true` ancestors) and notifies watchers (excluding the writer) of `card.changed` / `card.deleted`.

### 4.5 AI Assistant Proxy (`POST /workspaces/{ws}/assistant/turns`)

- **Built: a relay and a stub.** `features.assistant` is advertised when `SEASON_ASSISTANT_UPSTREAM` or `SEASON_ASSISTANT_SCRIPT` is set; without either the feature is off and the endpoint answers 501.
  - **Relay (`SEASON_ASSISTANT_UPSTREAM`):** after the session, workspace role and request-shape checks, the turn is POSTed unchanged to `<upstream>/workspaces/{ws}/assistant/turns` and the upstream's answer (AssistantEvent SSE or a problem) is streamed back as is; unreachable → 502. The upstream speaks the same contract and has no auth of its own, so it must listen on loopback only. The framework's `contract/dev/assistant.mjs` is such a server: it calls a provider API with a server-held key (`ASSISTANT_PROVIDER`, `OPENAI_BASE_URL` for Gemini's OpenAI-compatible endpoint, `ASSISTANT_MODEL`, `OPENAI_API_KEY`), run as its own user on `127.0.0.1:4013` (LLD §7.9). Season deploys it with `ASSISTANT_INSTRUCTIONS_FILE=/opt/season/deploy/assistant-instructions.md` (what Calendar and Timeline dates are, which tool dates one task or a range, that "N without a date" never means clearing) and `ASSISTANT_TIMEZONE`, so a weaker model picks the right tool; the server also retries a busy provider (`ASSISTANT_RETRIES`, `ASSISTANT_FALLBACK_MODEL`) and answers `503` "The model is busy, try again in a moment" when that runs out.
  - **Stub (`SEASON_ASSISTANT_SCRIPT`):** a JSON array of scripted turns (`{ text?, toolCalls?: [{ name, arguments }], outcome? }`, one per turn, shared by all users); each turn is streamed as `AssistantEvent` SSE. Used by tests.
- **Client:** in backend mode Season leaves the mount's `assistant` unset, so the framework offers the assistant exactly when the server advertises `features.assistant` (local mode keeps `assistant: false`).
- Stateless per-request endpoint: receives conversation messages, path context, and the client's tool definitions (`workspace.*` and `card.season-*`).
- Calls the configured LLM provider (Gemini / Anthropic / OpenAI) with server-held API keys and streams `AssistantEvent` SSE frames back to the browser.
- **Security:** Never executes tools on the server; tool calls are proposed to the client, which validates, confirms, and executes them through the user's permission-scoped Command Registry.

### 4.6 Third-party integrations (designed, not built)

**Targets, in build order:**
1. API tokens and an iCalendar feed.
2. Todoist and Microsoft To Do, one-way import.
3. The same two, two-way.
4. CalDAV VTODO (Apple Reminders over iCloud, Nextcloud Tasks, Thunderbird, Tasks.org).

Google Tasks is one more adapter (§4.6.5); it drops priority, tags and the time of day on `due`. Markdown-folder sync (Obsidian, Logseq) needs local files, so it belongs to Season Desktop ([DESKTOP.md](DESKTOP.md)).

**Integrations are one subsystem, not per-app glue.** It has three fixed layers. A provider is an adapter plugged into them. Adding one changes no route, table, engine code, sync logic or client UI.

#### 4.6.1 Rules (binding)

1. **One write path.** Every write an integration makes is a command-registry tool call with caller kind `external`. The calls go through a headless Season runtime (§4.6.4). Integrations never write engine records, the database, or a second store.
   - ChloroFilOS requires this: every caller, external agents included, "must all take one path" (architecture-patterns §13), and there is no second store and no registry middleware (architecture-patterns §1, §13).
   - As a result, `isValid`, `locked`, card actions, audit, undo history and the reminder effect apply to integration writes exactly as they do to the UI's.
   - The engine itself never runs card rules: `data` is opaque to it, and card actions are "stored and returned, never run" (contract `openapi.yaml`). Bypassing the runtime would therefore bypass the rules.
2. **Contract-shaped surface.** The account API copies ChloroFilOS's notification-connector vocabulary:
   - kinds are declared by the backend, and providers are never named in the client;
   - `connect: form | oauth`;
   - a form kind has a `configSchema`, and its `secretFields` are never returned;
   - the OAuth callback is owned by the backend;
   - status is `active | pending | error`.

   The client renders whatever list the server sends; it has no provider-specific code. The surface is shaped so it could be proposed upstream to ChloroFilOS as a feature unchanged.
3. **Providers are adapters behind one interface (§4.6.5).** Mapping is pure (canonical task ⇄ provider item) and unit-tested like `cardAction`s. The sync engine has no per-provider branches.
4. **Integration state stays out of cards.** No card type gains a field. Links, cursors and credentials live in integration tables, so workspace export and published schemas do not change.
5. **Isolation.** Integrations run in their own process. A third-party outage, rate limit or crash cannot touch the API server, which exits on a failed flush (§3).

#### 4.6.2 Architecture

```mermaid
flowchart LR
    Web["Season web client"] -->|"/api: connect, accounts, tokens"| API
    subgraph API["API server (server/src/main.ts)"]
        Surface["Integrations surface §4.6.3 + API tokens §4.6.6 + iCal feed §4.6.8"]
        Engine["engine.mjs (L0-L5)"]
    end
    subgraph Svc["season-integrations process (server/src/integrations/)"]
        Sched["Scheduler"] --> Sync["Sync engine (provider-agnostic)"]
        Sync --> Adapters["Provider adapters (pure mapping + HTTP client)"]
        Sync --> Runtime["Headless Season runtime: core + Season card types + reminder-sync effect"]
    end
    Runtime -->|"HttpStorageAdapter, bearer = service token (L1/L2, caller external)"| Engine
    Adapters --> Ext["Todoist / Microsoft Graph / CalDAV"]
    Surface <--> PG[(PostgreSQL)]
    Sync <--> PG
```

- **Process:** `season-integrations`, in the same package as the server and with the same database, under its own systemd unit (deploy/).
- **Tables:** it owns `integration_accounts` and `external_links`. It never touches the engine's tables, so "one server process per database" (§3) still holds.

#### 4.6.3 Integrations surface (Season extension, contract-shaped)

| Route | Body → answer | Notes |
| --- | --- | --- |
| `GET /integrations` | → `{ connectors: IntegrationConnector[] }` | Only kinds whose credentials are configured. |
| `POST /me/integrations/connect/{kind}` | `{ returnUrl, title, workspaceId, targetCardId? }` → `{ redirectUrl }` | `oauth` kinds. Same shape as `connect/{kind}` for notification channels. |
| `GET /integrations/callback/{kind}` | (provider redirect) | Backend-owned, as for channels. Creates the account and redirects to `returnUrl`. |
| `POST /me/integrations` | `{ kind, title, workspaceId, targetCardId?, config }` → `IntegrationAccount` | `form` kinds (CalDAV). `config` is checked against `configSchema`. |
| `GET /me/integrations` | → `IntegrationAccount[]` | `secretFields` are never returned. |
| `DELETE /me/integrations/{id}` | | Revokes the remote token where possible, deletes the account's service token and links. Season cards stay. |
| `POST /me/integrations/{id}/run` | → `202` | "Sync now": wakes the scheduler for the account. |

- **`IntegrationConnector`:** `{ kind, title, icon, connect: "form" | "oauth", configSchema?, secretFields?, supports: { pull, push, subtasks, checklist, tags, effort, priorityLevels, startDate } }`
- **`IntegrationAccount`:** `{ id, kind, title, workspaceId, targetCardId, status: "active" | "pending" | "error" | "reauth", lastRunAt, lastError, createdAt }`
- **Discovery:** not advertised in `GET /capabilities`, because that answer is validated against the contract. The client discovers the surface with `GET /integrations`, and a `404` means it is off.

#### 4.6.4 The headless Season runtime

- **Boot:** the integration service boots `@chlorofil-os/core` without a mount, in the order `src/main.tsx` uses: date functions, `registerSeasonBuiltInTypes`, then the Season card types.
  - The repo already runs this headless shape in tests (`src/__tests__/testRuntime.ts`).
  - The card-type modules use extensionless imports, so Node's type stripping cannot load them. They are bundled at build time into `server/dist-runtime/` with the esbuild Vite ships.
- **Storage:** core's `HttpStorageAdapter`, pointed at the API over loopback and authenticated with the account's service token (§4.6.6). L2 `baseRev` conflicts, `mutationId` replay, server-side reminder auto-cancel, history, activity and watches all apply unchanged.
- **Caller and consent:** every call is made as caller `external`. The runtime is created with `confirm: { allow: [{ caller: "external", tools: <the tools the adapter declares> }] }`. Connecting the account is the user's approval of that list.
- **Locks:** a task inside a completed cycle is refused by `locked`, as for any caller. The sync engine records the refusal as skipped and never retries it.
- **Reminders:** `src/effects/reminderSync.ts` runs unchanged on the runtime's store. An imported task with a future `dueAt` gets its `due:` reminder through `workspace.notify` without waiting for a browser to open.
- **Upstream prerequisites** (checked 2026-12-02 against `@chlorofil-os/core` 0.1.0 and upstream `e98bb17`; both still open):
  1. **No Node-capable `StorageAdapter`.** `createHttpStorageAdapter` is a browser adapter. It uses `document.visibilityState`, `document.addEventListener` and `window.addEventListener` without guards (`core/browser/http.ts:72,92-93`), as well as `document.cookie`, `localStorage` (`browser/httpClient`) and `EventSource` (`browser/syncTransport`, `browser/services`). In Node, starting it throws `ReferenceError`.
     - The host-neutral part, `createSyncEngine` in `core/sync/engine`, has no browser globals. However, the package `exports` map exposes only `./sync/cacheKey.js` and `./sync/problem.js`, so it cannot be imported.
     - **Upstream request:** export the sync engine plus a host-agnostic HTTP transport, with `fetch`, the stream (or poll-only), the cache store and the visibility/online signals injected. The spec already expects a backend to run core with the type definitions (07-commands, backend MCP).
     - **Not acceptable as a fix:** DOM polyfills (a new dependency) or deep imports past `exports`. That is the glue §4.6.1 rules out.
  2. **`workspace.card.create` takes no id.** Its input schema is `{ parentId, type, title, data, index }` with `additionalProperties: false` (`core/tools/cardTools.ts:476`). The id comes from `RegistryOptions.newId`, which also mints call ids, so it cannot be steered per card.
     - **Upstream request:** an optional `id` (must match `CARD_ID`; refused if the card exists or existed) so that creates are idempotent.
     - **Season fallback until then:** see §4.6.7.

- **Built so far:** the runtime itself, `src/runtime/headless.ts`, bundled by `npm run runtime:build` into `server/dist-runtime/season-runtime.mjs`. It boots as described above but has no storage adapter: each call is stateless (§4.7). The backend MCP server uses it; the integration service still waits for prerequisite 1, because a sync run needs a live store, checkpoints and the reminder effect.

#### 4.6.5 Provider adapters

Each provider is one directory, `server/src/integrations/providers/<kind>/`, implementing:

```ts
interface ProviderAdapter {
  connector: IntegrationConnector;                 // §4.6.3, incl. what it supports
  oauth?: { authorizationEndpoint: string; tokenEndpoint: string; scopes: string[] };
  tools: string[];                                 // registry tools the sync engine may call for it
  listContainers(acct: AccountCtx): Promise<RemoteContainer[]>;
  pull(acct: AccountCtx, cursor: string | null): Promise<{ items: RemoteItem[]; deleted: string[]; cursor: string }>;
  push(acct: AccountCtx, task: CanonicalTask, link: Link | null): Promise<{ remoteId: string; etag: string }>;
  toCanonical(item: RemoteItem): CanonicalTask;    // pure
  fromCanonical(task: CanonicalTask, prev: RemoteItem | null): RemoteWrite;   // pure
}

type CanonicalTask = {
  remoteId: string | null; parentRemoteId: string | null; containerId: string; etag: string | null;
  title: string; notes: string; status: TaskStatus; priority: TaskPriority | null; tags: string[];
  dueAt: string | null; scheduledAt: string | null; completedAt: string | null; effort: number | null;
  checklist: { title: string; done: boolean }[]; recurrenceText: string | null;
};
```

- **Canonical model:** `CanonicalTask` reuses `TaskStatus` and `TaskPriority` from `src/card-types/shared.ts`. It is the only model the sync engine knows.
- **Tests:** each adapter's pure mapping is unit-tested on fixtures of real provider payloads.
- **Mapping specification:**

  | Season | Todoist | Microsoft To Do | VTODO (CalDAV and the iCal feed) |
  | --- | --- | --- | --- |
  | `status` todo / in_progress / blocked / done / cancelled | open / open + label `in-progress` / open + label `blocked` / completed / completed + label `cancelled` | notStarted / inProgress / waitingOnOthers / completed / completed + category `cancelled` | NEEDS-ACTION / IN-PROCESS / IN-PROCESS + category `blocked` / COMPLETED / CANCELLED |
  | `priority` 1-4 (1 urgent) | 4-1 (inverted) | high, high, normal, low | 1, 3, 5, 9 |
  | `tags` | labels | categories | `CATEGORIES` |
  | `dueAt` / `scheduledAt` | due / *(none)* | dueDateTime / startDateTime | `DUE` / `DTSTART` |
  | `effort` | duration (minutes) | *(none)* | *(none)* |
  | subtasks / `season-checkitem` | `parent_id` / *(as subtasks)* | *(none)* / `checklistItems` | `RELATED-TO` / *(as subtasks)* |

#### 4.6.6 Credentials and tokens

- **`api_tokens(id, user_id, name, kind, workspace_id, token_hash, scopes text[], created_at, last_used_at, expires_at, revoked_at)`**
  - `kind` is `personal` or `service`.
  - The token is `sat_` plus 32 random bytes. It is shown once; only its SHA-256 is stored, like sessions.
  - Routes: `POST /me/tokens`, `GET /me/tokens`, `DELETE /me/tokens/{id}`.
  - `userOfRequest` accepts a token as a bearer. The contract's `bearerAuth` leaves issuance to the backend, so this needs no contract change. OIDC-only users get API access this way.
  - Scopes: `read`, `write`, `feed`.
  - A **service** token is minted when an account connects. It is bound to that account's workspace, listed in the user's tokens under the account's title, and deleted with the account. The headless runtime uses it, so integration writes are attributed to the user with actor kind `external`.
- **`integration_accounts(id, user_id, workspace_id, kind, title, remote_account_id, credentials_enc, service_token_id, target_card_id, cursor, status, last_run_at, last_error, created_at)`**
  - `credentials_enc` holds the OAuth access and refresh tokens, or the CalDAV form secrets. It is encrypted with AES-256-GCM (`node:crypto`) under `SEASON_INTEGRATION_KEY`.
  - OAuth is authorization code + PKCE through `openid-client` (already a dependency). No new package.

#### 4.6.7 Sync engine (provider-agnostic)

- **`external_links(account_id, remote_id, workspace_id, card_id, remote_parent_id, remote_etag, synced_rev, synced_at)`**, with `PRIMARY KEY (account_id, remote_id)` and `UNIQUE (workspace_id, card_id, account_id)`.
- **One run of an account:**
  1. `adapter.pull(cursor)` returns remote changes; `toCanonical` converts them.
  2. Each change is diffed against its link and the card's current `rev`, then applied with registry tools: `workspace.card.create`, `card.season-task.setStatus`, `reschedule`, `setTags`, `setPriority`, and the others.
  3. Season-side changes since the last run come from the runtime's L2 checkpoint. They are converted with the inverse mapping, sent with `adapter.push`, and recorded in the links.
- **Placement:** each remote project or list becomes a `season-list` under the account's `target_card_id`. The default is the Inbox list's parent (`resolveInboxId`). Remote subtasks become `season-task` children.
- **Crash-safe creates:** an imported card's id is a name-based UUID (v5, `node:crypto`) of `(account_id, remote_id)`.
  - The engine's create is idempotent for the same id and content (200).
  - A card the user deleted hits its tombstone and gets `409 id-conflict`. The sync engine reads that as "deleted in Season" and does not recreate the card.
  - Until `workspace.card.create` takes an id (§4.6.4, upstream prerequisite 2), the run writes the link row as `pending` before the create and fills `card_id` after it. A `pending` row found after a crash is resolved by looking for a card under the target list whose canonical form matches the remote item; only if none matches is the item created again. The registry's sync layer mints its own `mutationId`s, so L2 replay cannot be used for this.
- **Conflicts:**
  - Only one side changed since `synced_rev` / `remote_etag`: that side is copied across.
  - Both changed: Season wins, and the remote value is recorded in the activity entry. `history` keeps both, so nothing is lost silently.
  - An L2 `baseRev` conflict re-runs the item on the next pass.
- **Deletes:**
  - A remote delete moves the Season card to the bin (reversible), never a permanent delete.
  - A Season delete or bin marks the remote item completed with label or category `cancelled`. The engine never deletes remote data.
- **Recurrence:** Season has no recurrence field. A recurring remote task comes in as its next occurrence, with the rule's text appended to `description`. Recurrence itself is a card-type change (SPECS), outside this section.
- **Scheduler:**
  - One poll per account every `SEASON_INTEGRATION_POLL_SECONDS` (default `300`) with jitter, at most one run per account at a time.
  - Backoff on 429/5xx, honouring `Retry-After`. After repeated auth failures the account's status becomes `reauth`.
  - Incremental reads: Todoist sync token, Graph delta link, CalDAV `sync-token` (or CTag plus ETags).
  - Inbound provider webhooks come later, and only as wake-ups for a run.

#### 4.6.8 Read-only and automation surfaces

- **Change feed:** with a personal token, L2 `sync/pull?checkpoint=` and the L3 stream are already a complete, resumable change feed for Zapier, Make and n8n. No new webhook is needed first.
  - Watches plus the webhook channel are not a substitute: they skip the actor's own writes, deliver notification text rather than the card, and are fire-and-forget.
  - A `card.changed` webhook subscription with retries is a later phase.
- **Outside writers with a personal token:** these call the contract endpoints like any contract client. Card rules are client-side by contract, and the server enforces only placement and private paths.
  - Season-run integrations do not have this gap, because they write through the runtime (§4.6.4).
  - Rule-checked access for outside agents is the backend MCP server (§4.7, built; stdio and Streamable HTTP). It runs core with the type definitions, which is what lets ChloroFilOS offer `card.<type>.*` tools there (spec 07-commands, backend MCP).
- **iCalendar feed:** `GET /feeds/{token}.ics`, with a personal token of scope `feed`. Calendar apps cannot send headers, so the token goes in the path.
  - It is served by the API server from the records the token's owner can read (L4 `canRead`). Reads need no registry path.
  - It is rendered with the same pure VTODO/VEVENT mapping module as the CalDAV adapter (`server/src/integrations/ical.ts`), not separate code.
  - It emits one `VEVENT` per active task with `dueAt`, because Google Calendar ignores subscribed `VTODO`s. `UID` is `<cardId>@season`. A due *day* (local 23:59:59.999) becomes an all-day `DATE`.

#### 4.6.9 Configuration and phases

- **Configuration:**
  - `SEASON_INTEGRATION_KEY` (32 bytes, base64)
  - `SEASON_INTEGRATION_POLL_SECONDS`
  - `SEASON_TODOIST_CLIENT_ID` / `_SECRET`
  - `SEASON_MSGRAPH_CLIENT_ID` / `_SECRET` / `_TENANT` (default `common`; scope `Tasks.ReadWrite offline_access`)
  - A kind without credentials is not listed. CalDAV needs none.
- **Phases:**
  0. **I0 (upstream, ChloroFilOS):** a Node-capable storage adapter, which blocks the `season-integrations` process; and an optional `id` on `workspace.card.create`, which has a fallback (§4.6.7). API tokens and the iCal feed depend on neither and can ship first.
  1. **I1:** API tokens (personal and service); iCal feed; the integrations surface; `season-integrations` with the headless runtime, scheduler and sync engine; the Todoist adapter, import only.
  2. **I2:** Microsoft To Do adapter; two-way sync for both.
  3. **I3:** CalDAV adapter (`connect: form`).
  4. **I4:** inbound webhook wake-ups; outbound `card.changed` webhooks with retries; propose the integrations surface upstream to ChloroFilOS. (The backend MCP server, first planned here, is built: §4.7.)

### 4.7 Backend MCP server (`server/src/mcp.ts`, `server/src/mcpHttp.ts`, built; OAuth in §4.8)

An MCP server that lets an outside agent (Claude Code, Claude Desktop, any MCP client) read and change one workspace with the card rules applied. It is a client of the API server, not part of it: it writes only through the contract, so §3's "one server process per database" holds. Two transports share one implementation (`server/src/mcp/`): stdio, which the client launches, and Streamable HTTP, a service behind Caddy at `/mcp`.

- **Tools:** whatever the registry lists for caller `external`: `workspace.card.{get,list,query,create,rename,move,delete,setTile}`, `workspace.search`, `workspace.template.{list,use}`, and the card actions (`card.season-task.complete`, `setStatus`, `reschedule`, `card.season-cycle.close`, …). Names, input schemas and the read-only / destructive / idempotent annotations come from the registry unchanged. `src/runtime/headless.ts` `EXCLUDED` also keeps out `ui.*`, navigation, undo/redo, `workspace.card.copy` (spec 07-commands §5.1), export/import and history, in case a later core lists them for `external`.
- **Task notes:** an agent reads a task's notes in `workspace.card.get`'s `describe` (the facts line, an empty line, then the markdown; cut to 2 KB by ChloroFilOS, LLD §3.2) and writes them with `card.season-task.setDescription` (`{ cardId, text }`, the whole markdown, at most 50,000 characters) or ticks one checklist item with `card.season-task.setChecked` (`{ cardId, line, checked }`, `line` 0-based in the notes, which is `describe` line minus 2). Each is one audited, undoable change (LLD §4.1). `workspace.card.setData` stays `ui`-only.
- **One call** (`server/src/mcp/contract.ts`):
  1. L2 `sync/pull` with no checkpoint, which returns every card the token's user can read, with its `rev` (L4 private paths stay hidden).
  2. The records load into a fresh headless store (§4.6.4, built-in and Season types), and the registry runs the tool as caller `external`. `isValid`, `locked`, `canCall` and the card action itself decide, exactly as for the UI. A refusal or an error returns `isError` and writes nothing. A Season card action's refusal text is the same user wording the app toasts (`ACTION_REFUSALS` in `src/strings.ts`, LLD §4), and names the argument it is about (e.g. "Give a completion time (completedAt) to mark a task done.").
  3. The tree diff becomes one L2 `sync/push`:
     - each live write carries its card's `baseRev`;
     - every write in the call shares `meta: { tool, caller: "external", auditId }`, so activity shows one entry with actor kind `external`;
     - a card that is new or changed parent gets an `orderKey` between its neighbours (`src/runtime/orderKey.ts`); the longest run of siblings already in key order keeps its keys, so a reorder writes only the moved card;
     - a removed subtree is one tombstone for its top card.
  4. Conflicts: if nothing was applied (another writer came first), the call re-reads and runs again, up to 3 times. A partial apply or a rejection is reported as an error that says how many writes were stored. L2 push is per mutation, not a transaction.
- **Partial access** (a user shared only some cards, L4):
  - The pull then has no root record. As the ChloroFilOS client does (spec 06-persistence-sync §5.2), the runtime shows a synthetic root holding the topmost readable cards (their parent is not among the records), ordered by `(orderKey, id)`. It is titled with the workspace's title (`GET /workspaces/{ws}`), else "Shared with you". As in the client it cannot be renamed, deleted, resized or moved; it also takes no new cards (`canAddChildren` off), so `workspace.card.get` on it says so and a create or move into it is refused by the registry ("This card takes no new cards").
  - So `workspace.card.list` with `parentId "root"` lists the shared cards, and every tool works inside them.
  - The synthetic root is not stored. A call that would still change it, such as a reorder of the shared cards in it, is refused by the diff with an error that says the top level is not shared, and writes nothing. Its cards may leave it (`canMoveChildren` stays on, since off would also stop leaves).
  - A change to a shared card at the top goes back to its real parent and order key. Moving a card from one shared card to another is an ordinary move.
  - The server's roles decide every write: a viewer's change comes back as "The server refused the change: Not allowed …", and nothing is stored. The runtime does not hold the roles itself.
- **Protocol** (`server/src/mcp/protocol.ts`), both eras on both transports:
  - **2026-07-28:** no handshake. A request is modern when `params._meta` carries `io.modelcontextprotocol/protocolVersion`. `server/discover` answers `supportedVersions`, `capabilities: { tools }`, the instructions and `serverInfo` in `_meta`. Results carry `resultType: "complete"`, and `tools/list` carries `ttlMs` and `cacheScope: "public"`. An unsupported version gets `-32022` with `{ supported, requested }`.
  - **Legacy (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`):** `initialize` negotiates the version (the client's, else `2025-11-25`), and `ping` is answered.
- **Streamable HTTP** (`server/src/mcpHttp.ts`, `season-mcp.service`, `127.0.0.1:4015`, Caddy `/mcp`):
  - One endpoint. `POST` takes one JSON-RPC message (no batches) and is answered with `application/json`, never an event stream. A notification gets `202` with no body. `GET` and other methods get `405`.
  - There are no sessions: every call is stateless, and no `Mcp-Session-Id` is issued in either era.
  - A modern request must send `MCP-Protocol-Version`, `Mcp-Method` and, for `tools/call`, `Mcp-Name`, each equal to the body, else `400` / `-32020`. A modern error is `400`, or `404` for an unknown method; a legacy error is a JSON-RPC error in a `200`. A legacy request's `MCP-Protocol-Version`, when sent, must be a legacy version.
  - `Origin`: a request that sends one must name an origin in `SEASON_MCP_ALLOWED_ORIGINS`, else `403`, which guards against DNS rebinding. Clients outside a browser send none.
  - Workspace: `?workspace=<id>` on the endpoint URL; the default is the user's first.
- **Auth:**
  - stdio reads `SEASON_TOKEN` from the environment, as the MCP authorization spec asks of stdio servers.
  - HTTP with OAuth (`SEASON_OAUTH_ISSUER` set): MCP's authorization spec. The client connects with OAuth (§4.8), and the MCP server takes only access tokens issued for it.
  - HTTP without OAuth (header mode): `Authorization: Bearer <token>` on every request, using the API's own bearer tokens (`POST /auth/login` with `bearer: true`). A missing token, or one `GET /me` refuses (accepted tokens are cached for a minute), gets `401` with `WWW-Authenticate: Bearer`. For clients that send a header (Claude Code `--header`).
  - Either way, the agent acts as that user under L4 grants.
- **Not done:**
  - The reminder effect does not run per call. A `dueAt` an agent sets gets its reminder when a browser next opens the workspace, because `reminderSync` reconciles against `GET …/notifications/scheduled` on start.
  - There are no MCP resources, prompts or subscriptions.
  - Each call reads the whole workspace. That is fine at Season's sizes (`limits.maxDocumentBytes` 4 MiB).
- **Run:**

  ```sh
  npm run runtime:build                     # at the repo root; the release bundle includes it
  cd server && SEASON_TOKEN=… SEASON_API_URL=http://127.0.0.1:4011 npm run mcp      # stdio
  cd server && SEASON_API_URL=http://127.0.0.1:4011 npm run mcp:http                # HTTP on :4015
  claude mcp add season -e SEASON_TOKEN=… -e SEASON_API_URL=https://season.example/api -- node /opt/season/server/src/mcp.ts
  claude mcp add --transport http season https://season.example/mcp --header "Authorization: Bearer …"
  ```

  | Variable | Default | Meaning |
  | --- | --- | --- |
  | `SEASON_TOKEN` | required (stdio) | Bearer token of the user the agent acts as |
  | `SEASON_API_URL` | `http://127.0.0.1:4011` | The API server (behind Caddy: the `/api` prefix included) |
  | `SEASON_WORKSPACE` | the user's first | Workspace id (stdio; HTTP uses `?workspace=`) |
  | `SEASON_MCP_PORT`, `SEASON_MCP_HOST` | `4015`, `127.0.0.1` | HTTP listen address |
  | `SEASON_MCP_PATH` | `/mcp` | HTTP endpoint path |
  | `SEASON_MCP_ALLOWED_ORIGINS` | none | Comma-separated origins a browser-based client may send |
- **Tests:**
  - `src/runtime/__tests__/headless.test.ts` covers rules, the diff, the order keys, partial access (the synthetic root, real parents kept, the root's refusals) and the notes actions (write, tick, a refused line).
  - `server/test/mcp.test.ts` runs both transports against the real server:
    - stdio: create, a card action with an `external` activity entry, a refusal that stores nothing, reading another writer's change, and the 2026-07-28 era;
    - HTTP: `405` / `401` / `403`, `202` for a notification, a legacy `initialize` plus a call, a modern discover plus a write, `-32020` / `-32022` / `404`, and `?workspace=`;
    - partial access: a second user granted editor on one card and viewer on another lists both under the root, creates and renames inside the editor card, and is refused at the root and on the viewer card.

### 4.8 OAuth for MCP clients (`server/src/oauth.ts`, built)

With `SEASON_OAUTH_ISSUER` set, Season implements MCP's authorization spec, so remote connectors (claude.ai, Claude Desktop, Claude Code's `/mcp` sign-in) can connect without the user handling tokens. The API process is the OAuth 2.1 authorization server, because it owns accounts and sessions; the MCP server is the protected resource.

- **Discovery:**
  1. An MCP request without a valid token gets `401` with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="season"`.
  2. That Protected Resource Metadata document (RFC 9728, served by the MCP server) names `resource` (`SEASON_MCP_RESOURCE`) and `authorization_servers: [SEASON_OAUTH_ISSUER]`.
  3. `<issuer>/.well-known/oauth-authorization-server` (RFC 8414, served by the API) lists the endpoints under `SEASON_OAUTH_BASE` (default `<issuer>/api`), `S256` only, `token_endpoint_auth_methods_supported: ["none"]`, `client_id_metadata_document_supported: true` and `authorization_response_iss_parameter_supported: true`.
- **Clients** are public (no secret):
  - **Client ID Metadata Document:** a `client_id` that is an https URL is fetched. It must be a public address, the document's `client_id` must equal the URL, and its `redirect_uris` must be https or http loopback. Documents are cached for an hour.
  - **Dynamic registration** (`POST /oauth/register`, RFC 7591): MCP 2026-07-28 deprecates it, but clients still use it. Clients are stored in `oauth_clients`.
  - A loopback redirect URI matches on any port (RFC 8252 §7.3).
- **Authorization:**
  - `GET /oauth/authorize` takes the authorization code flow only, with PKCE `S256` required. A `resource` other than `SEASON_MCP_RESOURCE` is `invalid_target`.
  - An unknown client or an unregistered redirect URI gets an error page, never a redirect.
  - The page is Season's own sign-in (password, or the OIDC provider with `returnTo` back here), then a consent page naming the client, the account and where it returns to. Both forms carry a one-time CSRF value, and the pages send a strict CSP and `frame-ancestors 'none'`.
  - Allow redirects with `code`, `state` and `iss` (RFC 9207); Deny with `access_denied`.
- **Tokens** (`POST /oauth/token`):
  - A code is redeemed once within a minute, for the same client and redirect URI and the matching `code_verifier`.
  - Redeeming creates the grant (`oauth_grants`), so an abandoned code leaves no connected app.
  - The access token (`mat_…`) lasts one hour and the refresh token (`mrt_…`) 30 days. Only their SHA-256 is stored (`oauth_tokens`).
  - Refresh tokens rotate. A reused refresh token revokes the whole grant (OAuth 2.1 §4.3.1).
  - One scope, `season`: whatever the user can do, through the card rules.
- **No token passthrough:**
  - The MCP server checks each access token with `POST /oauth/introspect` (RFC 7662). Only it may call that, with `SEASON_MCP_SECRET`, and Caddy answers `404` for it from outside. The answer must be active with `aud` = this resource; it is cached for at most five minutes.
  - The answer carries a service token (`sst_…`, `serviceTokens.ts`) bound to the grant. The MCP server calls the API with that service token, never the client's access token, and the API refuses access tokens itself.
  - Service tokens live only in the API's memory and last an hour. After an API restart the MCP server gets a `401`, introspects again and retries the call once. This replaces the persisted service tokens of §4.6.6 for this use.
- **Revoking:**
  - `GET /me/oauth-grants` lists the user's connected apps. `DELETE /me/oauth-grants/{id}` revokes one: its tokens and its service token are dropped at once, so its next tool call is `401`.
  - `POST /oauth/revoke` (RFC 7009) lets a client drop its own tokens; a refresh token revokes the grant.
  - The app lists them on the Me card (**Connected apps**, [LLD.md](LLD.md) §7.4): name, the host of a metadata-document client, when it was connected and last used (a token issued or checked), and Disconnect behind a confirmation. The section is hidden when the server has no OAuth (the list is `404`). These two routes take the session cookie like the rest of the API, with the same cross-site protection: the cookie is `SameSite=Lax`, and a cross-origin `DELETE` needs a CORS preflight, which these routes never answer (only the public OAuth endpoints send CORS headers), so only the app's own origin can revoke. Service tokens are refused there, so an MCP client cannot list or revoke grants.
- **Header mode is off** while OAuth is on. The MCP server then accepts only its own access tokens (the spec's "MUST NOT accept or transit any other tokens"). stdio is unaffected (`SEASON_TOKEN`).
- **Configuration:**

  | Variable | Default | Meaning |
  | --- | --- | --- |
  | `SEASON_OAUTH_ISSUER` | unset (off) | Public origin, e.g. `https://season.test`; set for the API and the MCP server |
  | `SEASON_OAUTH_BASE` | `<issuer>/api` | Public URL of the API, where the OAuth endpoints are |
  | `SEASON_MCP_RESOURCE` | `<issuer>/mcp` | The MCP server's public URL (token audience) |
  | `SEASON_MCP_SECRET` | required with OAuth | Shared by the API and the MCP server for introspection (`install.sh` generates it) |
  | `SEASON_OAUTH_ALLOW_PRIVATE_CLIENTS` | `false` | `true` lets metadata-document clients sit on private addresses or plain http (tests) |
- **Tests:** `server/test/oauth.test.ts` covers:
  - discovery (the `401` challenge, both metadata documents);
  - registration, and a refused non-loopback http redirect;
  - sign-in and consent through the real pages;
  - a wrong verifier and a reused code;
  - a tool call as the user;
  - no passthrough, in both directions;
  - refresh rotation and reuse revocation;
  - revoking a grant;
  - a metadata-document client;
  - an unregistered redirect URI and a denial;
  - introspection refused without the secret.

---

## 5. Conformance & Verification

1. **Contract Lint & Type Check:** Validate against ChloroFilOS's `openapi.yaml` and `asyncapi.yaml`.
2. **Property-Based Fuzzing (Schemathesis):**

   ```sh
   schemathesis run contract/openapi.yaml --url http://localhost:4011 \
     --checks all --header "Authorization: Bearer $TOKEN"
   ```

3. **Sync & Conformance Criteria:** Run ChloroFilOS's `backend-*-criteria` and `sync-criteria` e2e suites against the Season backend to verify `ETag`/`If-Match`, `rev`/`checkpoint` monotonicity, `mutationId` replay, L4 private paths, and SSE stream resume.

## 6. The web client in backend mode

- Build or serve the app with `VITE_SEASON_BACKEND_URL` (e.g. `/api`): `src/main.tsx` checks `GET /me`, shows the sign-in screen without a session (server failures there and at boot in the user's words, LLD §7.5), and otherwise calls `setAccount` and mounts the first workspace through `HttpStorageAdapter` with the cookie (`credentials: "include"`), then `seedIfEmpty` (which also adds a missing Me card) and reminder sync with `hasBackend` (LLD §7).
- Same origin: in dev Vite proxies `/api` to the server (`SEASON_API_PROXY`, default `http://127.0.0.1:4011`); in production put the app and `/api` behind one reverse proxy. Then `SEASON_ALLOWED_ORIGINS` can stay empty.
- E2E: `npx playwright test -c playwright.backend.config.ts` starts its own server and Vite.

## 7. Running (`server/`)

Production: [deploy/README.md](../deploy/README.md) (release bundle, `install.sh`, Caddy with HTTPS, hardened systemd unit, nightly backups).


```sh
cd server && npm ci
DATABASE_URL="postgres:///season?host=/var/run/postgresql" PORT=4011 npm start
npm test        # spawns the server against the season_test database (SEASON_TEST_DATABASE_URL)
npm run typecheck
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | `postgres:///season?host=/var/run/postgresql` | PostgreSQL (peer auth over the local socket) |
| `PORT`, `HOST` | `4011`, `127.0.0.1` | Listen address |
| `SEASON_LEVELS` | `L0,L1,L2,L3,L4,L5` | Advertised levels |
| `SEASON_FEATURES` | `import,export,activity,notifications,history` (+ `assistant` with an upstream or a script) | Advertised features |
| `SEASON_SIGNUP` | closed | `open` lets anyone sign up; otherwise only the first user |
| `SEASON_ALLOWED_ORIGINS` | none | Comma-separated origins allowed to call with credentials |
| `SEASON_COOKIE_SECURE` | `false` | `true` behind HTTPS |
| `SEASON_SESSION_DAYS` | `30` | Session lifetime |
| `SEASON_BLOB_DIR` | `data/blobs` | L5 blob files |
| `SEASON_VAPID_PUBLIC_KEY`, `_PRIVATE_KEY`, `_SUBJECT` | unset | Web Push (`npx web-push generate-vapid-keys`) |
| `SEASON_SMTP_URL`, `SEASON_SMTP_FROM` | unset | Email channels |
| `SEASON_WEBHOOK_ALLOW_PRIVATE` | `false` | `true` lets webhooks reach private addresses |
| `SEASON_ASSISTANT_UPSTREAM` | unset | Turns on the assistant, relaying turns to this loopback `createAssistantTurn` server (§4.5) |
| `SEASON_ASSISTANT_SCRIPT` | unset | Turns on the assistant stub with this script |
| `SEASON_OIDC_*` | unset | OIDC sign-in (above) |
