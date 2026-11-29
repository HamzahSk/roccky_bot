# ROCCKY BOT

An ESM WhatsApp bot with group moderation, downloaders, media/sticker tools,
interactive menus, quizzes, and AI conversations. Based on Starseed by Lia Wynn /
Starfall Co. Ltd.; see [LICENSE](LICENSE).

Use **Node.js >=22.12** (Node 24 LTS recommended), **Bun 1.4.4** for the committed
lockfile, and **FFmpeg/ffprobe** on PATH.

```sh
bun install --frozen-lockfile
# Edit config.js privately: owner/bot numbers, pairing mode, provider credentials.
npm run start:node
```

`bun start` runs the launcher under Bun. `npm run dev` uses Bun watch mode.
Authenticate in a private interactive terminal: QR mode is the default;
`pairingCode: true` uses the configured international `botNumber`. Keep the session
folder and database snapshots on persistent storage. Run one bot worker per
session/database. Do not delete auth keys to resolve a reconnect error.

Run from the repository root. Most settings live in `config.js`; chat/group
preferences and prefixes persist in the database. The default command prefix is
`.`. Provider features require their configured credentials and remote services.
`ROCCKY_DATABASE_URL` overrides `databaseUrl`; unset both for local JSON storage.
MongoDB and PostgreSQL are supported cloud backends. Keep configuration, session
files, and database snapshots private. The Docker image excludes `config.js`;
mount it and the configured state paths when deploying. PM2 uses
`ecosystem.config.cjs`; the manual runtime workflow starts the same `index.js`.

Message and contact caches enforce the configured `storeMaxTotalMessages`,
`storeMaxMessagesPerChat`, and `storeMaxContacts` as entries arrive. The oldest
cached messages are evicted individually; live media payloads remain usable for
retry and anti-delete within that cache window. Database writes use
`dbFlushDebounce` to combine mutations, including mutations during an active save.
Forced saves and shutdown drain the requested revisions. Existing snapshot
formats and cloud pending-upload markers remain compatible. Restart the worker
after updating source. See the memory/latency audit in [ARCHITECTURE.md](ARCHITECTURE.md)
for measured synthetic results and their limits.

```text
index.js / socket.js     supervised launcher / WhatsApp worker
config.js                operator configuration
lib/                     events, dispatch, serialization, persistence, transport
  functions/             shared helpers (#func)
  scrapers/              downloader and AI providers (#scrap)
  components/            quizzes, scheduler, maintenance, reminders, moderation
plugins/                 commands and passive events, grouped by responsibility
media/                   images, audio, quiz data
scripts/ / test/         offline validation / regression tests
.github/workflows/       validation and manual automation
```

Read [AGENTS.md](AGENTS.md) before changing code. It defines the plugin format,
permissions, module ownership, and validation rules. [ARCHITECTURE.md](ARCHITECTURE.md)
records the audit, migration, and verification limits. [DOCS_BAILEYS.md](DOCS_BAILEYS.md)
is the retained upstream reference for the pinned
`baileys` alias, `@rexxhayanasi/elaina-baileys@1.4.7`.

```sh
npm run check
npm run check:plugins
npm test
# Additional Bun runtime verification:
bun scripts/check-plugins.mjs
bun test test/architecture.test.js test/media.test.js test/persistence.test.js test/memory.test.js
```

These checks load plugins without connecting to WhatsApp or calling providers.
Media tests use local files and require FFmpeg/ffprobe. Live pairing, external
APIs, and remote database operation need separate integration verification.
