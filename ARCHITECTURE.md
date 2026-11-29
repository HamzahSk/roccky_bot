# Architecture audit and migration

The checkout had a working architectural outline obscured by partial migrations.
There was no `src/` directory, so `lib/` remains the single implementation root.
No framework or additional runtime abstraction was introduced.

## Runtime and dependencies

`index.js` starts one supervised `socket.js` worker. The worker installs global
configuration, initializes `Func` and `Scrap`, reads the database/store, validates
plugins, and opens a Baileys socket. Authentication state and cached Signal keys
are reused across reconnects. Credentials are written serially. Connection disposal
removes event listeners, stops quizzes/reminders, drains queued work, and unbinds
the listener. Shutdown flushes persistence before exiting.

`event.js` owns Baileys subscriptions and bounded queues, `serialize.js` normalizes
incoming and quoted messages, `listener.js` applies permissions and dispatches
plugins, and `socket-client.js` supplies send/media helpers. MongoDB and PostgreSQL
remain optional backends behind local atomic snapshots and pending-upload markers.
Downloader and AI providers remain in `lib/scrapers/` and their existing plugins.

The previous launcher unconditionally imported a nonexistent HTTP AI server unless
an environment flag disabled it. Its scripts and Hono dependencies were stale;
the existing AI plugins call providers directly and do not depend on that server.
The launcher now starts the WhatsApp worker directly. Claims about an owner coding
agent and language tutor were removed from README because those implementations
are absent from this checkout. They were not removed from a working runtime.

## Source migration

| Previous path | Result |
| --- | --- |
| `lib/Function/` | `lib/functions/`, consistent named ESM exports |
| `lib/Scraper/` | `lib/scrapers/`, named provider exports |
| `lib/Components/` | `lib/components/`, existing runtime services |
| `lib/Watcher.js` | `lib/plugins.js`, discovery plus metadata validation |
| PascalCase `lib/*.js` | kebab-case equivalents, e.g. `SocketClient.js` → `socket-client.js` |
| `plugins/admin tools/` | `plugins/admin-tools/` |
| `plugins/user info/` | `plugins/user-info/` |
| `lib/Utilities.js`, `lib/Scraper.js` | removed shims; callers import canonical modules |
| missing `lib/Utils/` / `#utils` | removed dangling alias; common helpers live in `functions/common.js` |
| `lib/Scraper/_chatbot.js` | removed duplicate; active `plugins/ai/_chatbot.js` retained |
| `lib/Components/Gemini.js` | removed unreferenced implementation; active AI plugins retained |
| `lib/SessionBackup.js` | removed unreferenced backup implementation; active owner ZIP operations retained |
| `script_reference/` | removed separate, unreferenced 117-file example bot and its contradictory setup docs |
| `app.config.cjs` | removed duplicate PM2 configuration; `ecosystem.config.cjs` is canonical |

All static imports, package aliases, and active dynamic-discovery roots were checked
before removal. The reference application had its own entry points, plugins, and
package manifest; no ROCCKY runtime, workflow, or script referenced it. Existing
agent workflows still use `prompt.md`, so that file and those workflows remain.
The manual bot workflow now invokes the real repository entry point instead of a
missing script outside the checkout. Bundled media paths and data remain intact.

## Helpers and plugins

Common formatting, collection, random, mention, and schema helpers were missing
entirely. They are now implemented in `functions/common.js`. Helper/provider indexes
aggregate named exports instead of requiring each module to mutate a namespace.
This also exposes the existing exported TikTok helper through `Scrap`, which the
old no-op export consumer missed. Existing `Func`/`Scrap` and lowercase context
aliases remain available. The nonexistent separate `Utils` system was eliminated. MIME predicates were merged
into `common.js`; related JID/WhatsApp helpers were merged into `whatsapp.js`.

Plugins retain ROCCKY's default-object contract: `command`, `hidden` aliases,
`category`, `run(m, context)`, permission flags, and optional costs/lifecycle hooks.
Default arrays support related quiz handlers. Metadata validation normalizes names
and rejects malformed handlers, aliases, flags, and costs before registration.
Failed reloads preserve the working file. Initial load failures abort startup;
the offline validator also rejects command collisions. Command and event execution
now share one context and one permission table. Uncached quoted-message sender IDs
are preserved, including LIDs, instead of becoming undefined.

All original command/alias declaration lines were compared after renaming: every
one is unchanged across all 146 active plugin files. Discovery currently yields
217 handlers, 472 commands/aliases, and 34 passive events. No new commands were added.

## Dependencies and deployment

Removed direct dependencies: `@hono/node-server`, `hono`, `awesome-phonenumber`, and
`chalk`, after checking runtime source and dynamic loading. `sharp` and
`fluent-ffmpeg` remain because Baileys loads them dynamically for image/video
previews. `fluent-ffmpeg` is deprecated upstream, but replacing it is outside this
maintenance change. Baileys is explicitly pinned to the already documented 1.4.7.
A missing `bun.lock` was generated and a frozen reinstall verified. No new direct
packages were added. There is one PM2 configuration using the Node launcher.

## Validation and limits

The regression suite covers full plugin loading and aliases, metadata rejection,
failed-reload recovery, command/event permissions, persistence on handler errors,
local database defaults and binary-message round trips, event deduplication and
append storage, interactive reply parsing, quoted sender identity, listener dispatch,
offline launcher/worker startup and shutdown, and local image/sticker/audio/probe processing.

Validated with Node 22.12.0 (the minimum), Node 22.23.5, and Bun 1.4.4. Node runs all 11 tests; Bun runs 10 and
skips the Node-specific loader-hook startup test. Both runtimes load all production
plugins offline. Syntax/literal import/dependency checks, frozen-lockfile install,
old-path searches, and diff whitespace checks are also available via the README
commands. No standalone lint configuration existed in the runtime application;
`npm run check` provides syntax and reference validation without a new dependency.

Live WhatsApp login/reconnect, remote MongoDB/PostgreSQL services, and third-party
AI/downloader API responses were not integration-tested. The startup test executes the real launcher and worker with fake Baileys
transport/authentication; it does not certify a live connection. Provider endpoints, credentials,
and upstream availability can still cause individual commands to fail. The large
`DOCS_BAILEYS.md` reference is unchanged; its upstream setup examples do not override
ROCCKY's configuration or runtime requirements. Node 24 remains the recommended
production runtime; the actual tested versions above are stated explicitly.
