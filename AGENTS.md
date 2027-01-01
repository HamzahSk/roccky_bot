# Working on ROCCKY BOT

Panduan tambahan khusus agen Arena: [ARENA_AGENTS.md](ARENA_AGENTS.md). Baca
keduanya sebelum mengubah bot; aturan di bawah berlaku juga di luar Arena.

## Project and runtime

ROCCKY BOT is an ESM WhatsApp bot using the pinned `baileys` alias
(`@rexxhayanasidev/elaina-baileys@1.5.1`, GitHub pin `10c6b588643fa326bc01647ef44e34e431d799ca`;
panel must reinstall dependencies after pull). It provides moderation, downloaders,
media/sticker tools, quizzes, and AI/agent plugins. Node.js >=22.12 is required;
Node 24 LTS is recommended. Bun >=1.4.4 is supported; use Bun 1.4.4 for the lockfile.
FFmpeg and ffprobe are external executables, not npm packages.

Run from the repository root. `index.js` supervises one `socket.js` worker using
the current runtime. The worker loads configuration and helper namespaces, opens
persistence, validates plugins, then creates the Baileys socket and maintenance
services. There is no bundled HTTP AI server, coding-agent service, or `src/` tree.

## Layout and ownership

```text
index.js / socket.js       launcher / WhatsApp worker
config.js.example          tracked template; copy privately to config.js
lib/
  plugins.js               discovery, metadata validation, command/event indexes
  listener.js              permissions, command/event dispatch, user/group state
  serialize.js             normalized messages, quoted messages, command parsing
  socket-client.js         send/download helpers added to a Baileys socket
  event.js                 Baileys subscriptions, deduplication, bounded chat queue
  connection-manager.js    reconnect policy and socket disposal
  supervisor.js            worker restart and shutdown policy
  database.js              user/group/settings database and bounded message store
  persistence.js           serialization, atomic writes, coalesced flushes
  snapshot-file.js          local snapshots and pending cloud-upload markers
  cloud-database.js         lazy MongoDB/PostgreSQL connection and retry cooldown
  http.js / request.js      bounded HTTP transport (public-URL + redirect validation by default) / external API helpers
  ai-gateway.js             agent AI provider client (HTTPS, config aiGateway + owner overrides, native tool-calling, SSE streamThinking realtime provider reasoning)
  feature-sessions.js       generic active session/task registry for ALL features (provider contract, DB/job detection, button-tap events, consumes, duplicate-start guard)
  agent-chatgpt.js          agent ChatGPT backend: per-user own session, owner backend choice, JSON tool protocol, per-chat conversation
  agent.js                  agent mode loop + allowlisted tools + AGENT.md rules loader + throttled thinking editor (run_command as requesting user inheriting quoted/direct media, synthetic dispatch flagged internal so it never re-enters passive handlers/busy reply, interactive list/button results summarized back to the model, quoted-media context + capped vision prep, blocked dangerous commands)
  owner-settings.js         owner chat overrides: AI gateway fields + whitelisted config globals
  pintarnya-session.js      per-user Pintarnya cookie sessions, AES-256-GCM at rest (sessionSecret)
  busuu-session.js          per-user Busuu cookie sessions, AES-256-GCM at rest (sessionSecret)
  duolingo-session.js       per-user Duolingo cookie sessions, AES-256-GCM at rest (sessionSecret)
  chatgpt-session.js        per-user ChatGPT cookie jar + state, AES-256-GCM at rest (sessionSecret)
  capcut-session.js         per-user CapCut account session, AES-256-GCM at rest (sessionSecret)
  deeparena-session.js      per-user DeepArena account session, AES-256-GCM at rest (sessionSecret)
  manus-session.js          per-user Manus account session, AES-256-GCM at rest (sessionSecret)
  xpt-session.js            per-user XPT account session, AES-256-GCM at rest (sessionSecret)
  temp-mail.js              temp-mail provider fallback for OTP login (TempMail.id, then generator.email; DeepArena + CapCut)
  amrender.js               Alight Motion render client: GitHub Actions dispatch/poll/artifact (config amrender)
  photo-fit.js              photo fit modes for renders (normal/crop/fit/blur via sharp, ratio parsing, maxBytes)
  album-cache.js            bounded in-memory album-child metadata cache (quote album + add for renders)
  job-recovery.js           persistent long-running task jobs + restart recovery registry (db.jobs)
  premium.js                premium packages/status/grant/revoke, buyprem pending + prices (setting.premiumStore)
  mcp-server.js             optional in-process MCP endpoint for AI agents (config mcp, bearer token)
  form-app.js               registration form: native a2ui_form payload/answers/validation + legacy aiRich HTML/HMAC tokens
  form-relay-client.js      persistent WebSocket client to the Cloudflare form relay (config formApp)
workers/form-relay/         legacy Cloudflare Worker relay for the old .daftar mini app (not required anymore)
  config-validation.js      start-time ownerNumber validation (socket.js only)
  runtime.js               safe error reporting, timeouts, and keyed task queue
  instance-lock.js         single-instance lock for one session/database pair
  file-guard.js            local file inputs confined to media/temp trees
  owner-updates.js         updatesc staging/verify/rollback + saveplugin path guard
  constants.js             schemas, protocol constants, menu metadata, media args
  directory-loader.js      helper discovery and optional development watchers
  media-process.js         bounded, timed external process runner
  functions/               named ESM helpers, assembled into #func's Func namespace
    image-tools.js         bounded local image operations (Sharp + pixel helpers)
    downloader.js          shared social media delivery and album handling
  scrapers/                external provider implementations, assembled into #scrap
    downloader.js          YouTube/social provider orchestration and fallbacks
    facebook.js, instagram.js, twitter.js, pinterest.js, reddit.js, tiktok.js
                           primary social sources, one self-contained file each
    douyin.js, google-drive.js, mediafire.js, videy.js
                           single-command sources, one self-contained file each
    capcut.js              CapCut template search/detail/stalk, free-template download, account + cloud render (legacy capcut() keeps DOWNLOADER_* codes)
    temp-mail-id.js        TempMail.id temp-mail inbox + OTP polling via Livewire v3 HTTP-only (POST _method=GET page + /livewire/update, cookie-bound session, no browser; Cloudflare challenge fails honestly)
    generator-email.js     generator.email temp-mail domains/inbox/read/OTP (api-token meta + /api/domains.php + cookie-context /inbox1/, public inbox per address, generator.email host allowlist)
    real-y2mate.js, vidsave.js, y2mate.js
                           YouTube providers, in fallback order
    ytdownloaderhub.js     YouTube/social job API, last fallback (no TikTok)
    fdownloader.js, fdown.js
                           Facebook fallbacks: FDownloader.net, then fdown.vn
    savetik.js, snaptik.js TikTok fallbacks (in that order, after TikWM)
    savefrom.js            YouTube MP4/MP3 last fallback
    imagetools.js          ImageTools.org catalog, gallery API and YouTube thumbnails
    mindgrasp.js           Mindgrasp guest study tools (summarize/notes/quiz/writing; quota per bot IP)
    pintarnya.js           Pintarnya job search/similar/filters/categories/locations (guest + optional per-user cookie)
    pinterest.js           Pinterest pin download + search/stalk/board/visual (anon resource API, pinimg-only media)
    chatgpt.js             ChatGPT web per-user cookie session (sentinel PoW, SSE chat, upload, picture_v2 images)
    deeparena.js           DeepArena image arena (public model list, per-user email-OTP/cookie session, battle session/turn polling, deeparena.ai host allowlist, captcha fail-closed)
    xpt.js                 XPT multi-model chat (email-code/password/token login, profile credits+models, topics/history, websocket streaming reasoning.available+message.delta, xpt.chat host allowlist; temp-mail domains rejected + reCAPTCHA on code send, honest errors)
    manus.js               Manus account/task reader (cookie session_id + Bearer, credits/model candidates/session list/task summary, api.manus.im host allowlist; temp-mail login captcha+phone gated, task creation websocket undocumented)
    mlbb.js                Mobile Legends stalk via Moonton game protocol (guest TCP/SDP/zstd, serialized guest mutex)
    busuu.js               Busuu dashboard/courses/progress/next lesson + submit user answers (per-user cookie, api.busuu.com only)
    duolingo-v2.js         Duolingo profile/dashboard/courses/achievements + learn/auto sessions (per-user cookie; www.duolingo.com cookie + android-api-cf.duolingo.com Bearer-only fallback for path sessions, core-field fallback; default learn/auto = active pathSectioned node (minimal fields incl. level-level pathLevelClientData, pathLevelMetadata whole for submit pathLevelSpecifics, bounded 16 MiB cap for that request only vs 2 MiB general, only active node kept; start POST exactly duobot — android-api-cf first, Duodroid/trace/Bearer headers, sessions?fields= duobot, 50 challengeTypes, zhTw/isResurrectedShorterLesson false, levelIndex = index within unit first, then crownLevelIndex + pathLevelClientData skillId variant, web shape, pathLevel variant (all only on HTTP 400), raw numeric/string skill ids preserved, fallback diagnostics (attempts+status+sanitized body) shown in UI, language pair from currentCourse owning the path (stale stored choice ignored), practice nodes then GLOBAL_PRACTICE with node skillIds then LESSON anchorSkillId then plain GLOBAL_PRACTICE labelled node-not-advancing in UI, sanitized server-body snippet in final error) LESSON/LEVEL_REVIEW/LEXEME_PRACTICE/UNIT_REVIEW, story/chest/etc. honest app direction, explicit practice = GLOBAL_PRACTICE repetition; lesson submit duobot marking + pathLevelId/Specifics with batch fallback, practice submit echoes session unchanged + heartsLeft:0, XP reads xpGain, node+totalXp re-fetched after submit for verification; auto solver payload-first then bot AI gateway, 3-7s delay per answer, listening skipped can't-listen-now style, match pairs supported)
    chatgpt-v2.js          standalone ChatGPT v2 scraper (not wired to a plugin; generic export names)
    templateviral.js       Template Viral catalog (templateviral.web.id public SSR pages only, AM preset + CapCut template metadata, cover/preview assets)
  components/              scheduler, maintenance, quizzes, reminders, moderation
plugins/                   bot commands and passive events, grouped by responsibility
media/{Image,Audio,Text}/   bundled assets and quiz datasets (case-sensitive paths)
scripts/                   offline source and plugin validation
test/                      architecture/regression tests (no browser dependency)
.github/chromium/          isolated CI-only browser package, lockfile and tests
.github/workflows/         Chromium validation/scraping, manual runtime, agent automation
```

Plugin folders are `admin-tools`, `ai`, `download`, `explore`, `group`, `maker`,
`other`, `owner`, `partner`, `tools`, and `user-info`. Display metadata may use
spaces (`admin tools`, `user info`, `sound effect`) and additional categories such
as `games` and `reaction`; do not rename command/category strings just to match
paths. `plugins/menu.js` and `plugins/_quiz-registry.js` are also plugins. Downloader
commands belong to `download`; `ytmp3` and `ytmp4` share `plugins/download/youtube-audio.js`.
The existing `yta`/`ytaudio` aliases stay there. Use the shared scraper fallback
chain instead of calling an expired provider directly. Each downloader scraper is
one self-contained file: keep its helpers inside it and do not import sibling scrapers.

## Aturan fitur bot (wajib)

- Tempatkan plugin di folder kategori yang sesuai dan isi `category` yang tepat
  untuk perintah terlihat: misalnya unduhan di `plugins/download/` dengan
  `category: 'download'`, pencarian/eksplorasi di `explore`, dan utilitas di
  `tools`. Jangan mengubah kategori atau alias lama yang sudah benar tanpa
  permintaan; pertahankan nama kategori tampilan yang sudah ada dan jangan
  mengubah folder plugin lain hanya demi merapikan struktur.
- Satu file plugin boleh memuat beberapa command. Gunakan `command: ['a', 'b']`
  untuk perintah dengan handler yang sama, `hidden` untuk alias, dan default
  array untuk handler terkait yang logikanya berbeda. Jika kategori dan fiturnya
  sama, gabungkan ke file plugin yang sudah ada; jangan membuat satu file per
  command, alias, atau provider yang tumpang tindih. File plugin baru boleh jika
  memang fitur/kategori baru atau ada alasan pemisahan yang jelas.
- Utamakan perubahan kecil. Periksa implementasi dan pemanggilnya terlebih dahulu;
  pakai kembali helper, scraper, dan tes yang sudah ada. Jangan membuat banyak
  file, wrapper, registri, atau folder baru tanpa kebutuhan nyata. Jangan
  menghapus, mengganti, atau merombak fitur lain yang tidak diminta.
- Untuk provider eksternal, pertahankan provider yang masih berfungsi dan gunakan
  fallback bila memungkinkan (misalnya scraper lama yang tumpang tindih). Jangan
  mengganti provider lama secara diam-diam atau mengabaikan batasan yang diminta
  pengguna. Jika tidak ada fallback yang layak, jelaskan keterbatasannya; jangan
  menyembunyikan kegagalan dengan hasil palsu atau pesan sukses.
- Pastikan respons fitur yang relevan menggunakan pesan interaktif: thumbnail/
  pratinjau, tombol, daftar, kartu, atau reaksi/quoted reply sesuai konteks.
  Gunakan helper yang sudah ada (`sock.sendButton`, `sock.sendList`, `sock.sendCard`,
  `sock.sendInteractiveMessage`); beri `fallbackText` yang tetap berguna dan
  siapkan teks biasa jika interaksi tidak didukung. Jangan memaksa tombol untuk
  respons teknis singkat; jangan menghapus interaksi yang sudah berfungsi.

Use `lib/` for shared runtime code; do not add a parallel `src/` implementation.
Put general helpers in `functions/common.js`, media helpers in the existing media
modules, provider code in `scrapers/`, and feature-specific logic in its plugin.
Runtime session keys, snapshots, `storage/`, and `temp/` are data, not source.

## Coding conventions

- Use ESM `import`/`export` with explicit `.js` extensions for relative imports.
  `.cjs` is reserved for the PM2 configuration. Use `node:` for new builtin imports.
- Use lowercase kebab-case source filenames/directories, camelCase functions and
  variables, PascalCase classes, and UPPER_SNAKE_CASE constants. Keep established
  public command names and namespace exports intact.
- Prefer named helper exports from their canonical module. The worker loads
  `#func` and `#scrap` once before executing plugins. Helper indexes aggregate named
  exports; do not mutate namespaces to register new helpers. Some existing helpers
  call other `Func` helpers and therefore require namespace initialization.
- Configuration installs globals. Import it before dynamically importing modules
  that evaluate configuration-dependent constants; do not import the worker as a
  library, because importing it starts authentication and network activity.
- Await work at asynchronous boundaries. Use `reportError(scope, error)` from
  `lib/runtime.js` for unexpected errors; avoid printing request objects, headers,
  API keys, credentials, or complete error objects. `error-handler.js` installs
  fatal shutdown handlers and filters sensitive libsignal diagnostics.
- Let the listener report unexpected plugin failures. Catch errors locally when
  implementing a real fallback or a useful user validation message; do not hide
  broken imports or replace functionality with a successful placeholder.
- Mutating database records requires `db.requestWrite()`; use `store.requestWrite()`
  for direct store mutations. Plugin dispatch marks the database dirty in `finally`.
  Preserve atomic writes, pending markers, binary serialization, and close/flush.
- Enforce store limits during insertion and restore, not only maintenance. Keep
  the global message eviction index synchronized on replacement, deletion and
  expiry. Normal flushes debounce changes arriving during a save; forced flushes
  and shutdown must persist their requested revisions. Persist AFK quote keys and
  message payloads, never socket-bound serialized message methods.

## Exact plugin contract

```js
export default {
   command: ['example'],
   hidden: ['examplealias'],
   category: 'tools',
   async run(m, { sock, text, Func }) {
      if (!text) return m.reply('Provide some text.')
      await sock.sendText(m.chat, Func.toTitleCase(text), m)
   }
}
```

`command` and `hidden` accept a nonempty string or array of nonempty strings.
Names are trimmed and lowercased; embedded whitespace is rejected. Use `command`
for visible names and `hidden` for aliases omitted from menus. Omit `hidden` when
unused. `category` is an optional nonempty string; include it for visible commands.
A passive event has the same object shape with `run` and no `command` or `hidden`.
A default array of these objects is supported for tightly related handlers (quizzes).
Do not introduce handler functions with attached properties or another registry.

`lib/plugins.js` recursively loads **every `.js` file**, including `_`-prefixed
files, in sorted order. Keep helper-only modules outside `plugins/`, or use named
exports alongside a valid default plugin as the moderation plugins already do.
No unrelated module needs editing to add a plugin. All metadata is validated before
a file replaces its registered handlers. Import/validation failure retains the
previous working file during reload; any initial load failure aborts worker startup.
Duplicate commands warn and keep the first registration; validation must expose
collisions rather than treating that fallback as permission to add duplicates.

Permission flags are booleans: `owner`, `partner`, `premium`, `group`, `private`,
`admin`, `botAdmin`. Enforcement is centralized in `listener.js`: commands receive
a denial reply; passive events are skipped. Owner includes messages sent by the
bot account and the configured owner number; partner includes owner; premium
includes partner. Keep this existing trust model. Never rely on the plugin folder
name for authorization. Add `owner: true` to privileged operations.

`limit` and `energy` accept booleans or finite nonnegative numbers; `true` costs 1.
Partners bypass costs. `lib/user-progression.js` owns daily allowances, local-date
resets, claim cooldowns, EXP/level rewards, and main-group invite resolution.
Commands in download/maker/explore/ai default to one limit when metadata is absent;
explicit `limit: false`/`0` stays free. Refund policy: the listener reserves
limit/energy before a command handler runs and refunds both in full when the
handler throws or times out (`pluginTimeoutMs`); a completed handler that
replies "wrong format" still costs. Passive events are not charged by the
listener; the agent and auto-download charge 1 limit themselves for
non-partners (both refund on failure; auto-download detects the platform by
hostname and charges only once a supported download starts). Disabling a
command disables its whole handler, including hidden aliases. Group metadata
used for admin permission refreshes after `groupMetadataTtlMs` and on
reconnect; participant events in the first 15s after connect are delayed,
not dropped. Dispose/shutdown steps are independent and time-bounded so
reconnect and the persistence flush are always reached; one worker per
session/database is enforced by `lib/instance-lock.js`. Snapshots carry
monotonic revisions (`.rev` sidecar), cloud uploads compare-and-swap on
revision, and corrupt snapshots are quarantined as `*.corrupt-<ts>` while
the other copy is tried. Local file paths handed to helpers must stay inside
`media/`/temp (realpath-checked in `lib/file-guard.js`). Premium allowances are four times regular
allowances at the same level. Keep transfer balance mutations synchronous and
mark writes before awaiting replies. Preserve the partner `+limit`/`-limit` aliases
and use owner gates for `setlimit`/`addlimit`/`dellimit`. Optional `onConnect(sock)`
and `onDisconnect(sock)` hooks
must be functions; release plugin-owned timers/resources on disconnect.

`m` comes from `serialize.js`: chat/sender IDs, type/body, command/text/args,
mentions, group/private flags, `reply`, `react`, `download`, and optional `quoted`.
Use `m.quoted || m` (or require quoted media when the operation needs it), check
its MIME/type, and await its download method. Preserve LID identities; never invent
a phone JID by changing a suffix. Quote with the normalized message/key helpers.

The shared command/event context contains `sock`, `db`, `store`, `user`, `group`,
`setting`, `body`, `groupMetadata`, permission flags, `isPrefix` (the prefix string),
`command`, `text`, `args`, `Func`, `Scrap`, and the existing lowercase `func`/`scrap`
aliases. It also provides interactive send helpers. Use `Func`/`Scrap` for new code;
there is no separate `Utils` namespace. Group state can be absent in private chats.
Passive events run only when no command was matched, after suggestion handling.

Production code changes require a worker restart. `global.hotReload = true` is an
optional development mode; ESM reloads retain modules in memory and do not reload
all transitive dependencies. Owner plugin file edits also require restart when
watching is disabled. Do not enable production watching to work around architecture.

## Required architecture safeguards

1. Inspect the existing implementation and its callers before creating another.
2. Reuse canonical utilities rather than copying implementations.
3. Create directories only for a clear architectural responsibility.
4. Keep simple, closely related code together; avoid unnecessary module splitting.
5. Update all imports, aliases, dynamic discovery, assets, scripts, tests, workflows,
   and documentation when moving or renaming files.
6. Verify runtime and dynamic usage before deleting anything; preserve commands.
7. Justify dependencies and update `package.json` and `bun.lock` together. Baileys
   dynamically imports `sharp` and `fluent-ffmpeg`; lack of a local import is not
   evidence they are unused. Pin changes to Baileys deliberately.
8. Make targeted edits instead of rewriting whole modules for a small change.
9. Do not create alternative loaders, dispatchers, database layers, or helper shims
   without a demonstrated need.
10. Synchronize README, this guide, and ARCHITECTURE.md with architecture changes.

Never prune authentication keys by age, delete a session during reconnect, or run
multiple workers against one session/database. Preserve serialized credential
writes, socket disposal, bounded queues, caches, media limits, and shutdown drains.

## Development and validation

```sh
bun install --frozen-lockfile
cp -n config.js.example config.js # ignored local config; required by offline checks/tests
npm run start:node               # Node production launcher
bun start                       # Bun production launcher
npm run dev                     # Bun watch mode; development only
npm run check                   # syntax, literal import paths, declared dependencies
npm run check:plugins            # offline full plugin loading; does not connect
npm test                        # Node regression tests (test/*.test.js), no Chromium
bun scripts/check-plugins.mjs    # execute registry validation under Bun itself
bun test test/architecture.test.js test/media.test.js test/persistence.test.js test/memory.test.js
```

`config.js` is gitignored and absent from a fresh checkout; copy the tracked
example for offline checks, then configure it privately before running the bot.
Do not commit operator secrets or state. The example contains only
placeholders: the worker refuses to start (exit 78) while `ownerNumber` is
empty/placeholder/invalid, but importing the config must not throw so offline
checks keep working; the startup test sets an explicit test owner override in
its preload instead of any production bypass. agent AI goes through
`lib/ai-gateway.js` using the `aiGateway` config block (`apiKey` only in the
local gitignored `config.js`; empty `apiKey`/`model` disables the agent;
`endpoint` is an HTTPS base URL or full Chat Completions/Responses URL
(never duplicated), `apiType` is `auto` (infer + one 404 fallback to the
other shape, remembered per process) or explicit `chat`/`chat-completions`/
`responses` honored exactly and never silently switched; HTTP errors name
host+path/status plus a sanitized provider snippet, never the apiKey). Owner commands may override model/endpoint/apiType and a
whitelist of safe config globals at runtime (`lib/owner-settings.js`,
persisted in the database setting, applied in `socket.js` after the
database read); never make secrets, numbers, paths, or `databaseUrl`
chat-settable, and never print the apiKey value in chat. Per-user cookie
sessions (Pintarnya `.loker login`, private chat only) are encrypted at rest
by `lib/pintarnya-session.js` under `global.sessionSecret` (random string,
min. 32 chars, local `config.js` only, never chat-settable; missing/short/
placeholder refuses storage, no plaintext fallback, changing it invalidates
stored sessions). Never echo or log a user cookie. ChatGPT web (`.chatgpt`)
uses the same per-user encrypted cookie pattern (`lib/chatgpt-session.js`,
login private-chat only, cookie string or Netscape file, foreign domains
dropped, verified before storing, rotated cookies saved back encrypted);
chat/image work runs in the background with manual limit reserve/refund,
conversation auto-resets after 6h idle. Agent backend: ordinary users
automatically use their OWN ChatGPT session (`lib/agent-chatgpt.js`,
never owner/another user's; not logged in = login guidance, no limit
charged, unless owner enables `setting.agentGatewayFallback`, default
off); owner selects own backend `.agent backend chatgpt/gateway/auto`
(persisted `user.agentBackend`, auto = ChatGPT when logged in else
gateway). ChatGPT backend streams real thinking (analysis/thoughts
SSE, `onDelta`, abortable; no reasoning = honest status + streamed
answer text, tool JSON never shown — stream gated by
`classifyToolJsonPrefix`, truncated tool JSON re-requested once,
final answer never raw tool JSON; generated images downloaded and
forwarded, picture_v2 hint on image requests), tools via strict
one-tool-per-turn JSON protocol (all agent tools, results returned in
the same conversation), quoted image/sticker uploaded as attachment
to the user's account (failure keeps tool-convert), conversations
per chat+user in `user.agentChatgptConversations` separate from
`.chatgpt`/auto, `.agent new` clears both, and `run_command` blocks
`.chatgpt` itself. Agent mode replies without command/prefix when on (private: every message; groups mention/quote only to avoid spam), with a persistent per-chat session in `setting.agentSessions` (side-chat concept: history per chat, sender attribution in groups, max 40 messages then summary, 6h idle reset, `.agent session/new`), and the gateway
agent must skip senders whose ChatGPT mode owns that chat. Agent and real features share active-session state via `lib/feature-sessions.js` (capcut/amrender render collecting/queued/rendering + photo slots, busuu/duolingo learn, daftar form, quiz): the summary enters the agent context every turn with the user's real prefix (natural messages carry no prefix — resolve from setting, never the message's first letter), run_command refuses duplicate session/render/search starts and returns the real status + status/gas/batal direction instead (a running render is never suggested for cancellation; suggestions use the real prefix), feature passive handlers answer bare gas/batal/status in every session state, and messages consumed by a feature session (gas/batal/status/mode/add/photo/learn answer/form answer) are skipped by the passive agent — one message, one handler. Button-tap guard applies only while that feature's session/job is still active (stale/search/answer taps never block; gas/render confirm while collecting is allowed), jobs surface only for their own sender, generic passives loaded earlier (ChatGPT auto, auto-download, auto-sticker) yield to a consuming session via `messageOwnedByFeatureSession`, and dual CapCut+AM sessions ask clarification for bare session words/photos instead of guessing. Alight Motion rendering
(`.amrender`/`.jjam`) runs on GitHub Actions in the owner's separate render
repo via `lib/amrender.js` + `.github/workflows/amrender.yml` (copy that
workflow into the render repo); `global.amrender.githubToken` is a
fine-grained PAT (Actions read/write + Contents read on the render repo)
that lives only in local `config.js`, is never chat-settable or logged, and
is sent only to `api.github.com`. Preset metadata is cached in the database
setting (workflow enriches it from the preset XML when locatable: XML
name, ratios, CC heuristic, audio presence, creator, slot start times —
all optional, never fabricate; old cache entries stay valid); sessions
carry a manually reserved/refunded limit and are recorded as persistent
jobs (payload includes tier, res/fps, uploaded audio URL, photo mode);
media is collected directly or by quoting older media + `add` (passive,
active session only; `.add` is admin-tools; quoting an album container
takes its children from the bounded in-memory `lib/album-cache.js`
that serialize fills from MEDIA_ALBUM-associated child messages —
albums sent before the bot was online honestly cannot be read),
audio/VN/MP3 replaces the preset
track via the workflow `audio_url` ffmpeg swap with honest fallback;
confirmation is tiered (free locked 480p immediate, premium picks up to
maxRes, owner gets fps-60 options, `--res` is a within-tier preselect);
the render queue is global (`maxConcurrentRenders` slots shared by all
users) with effective positions shown/updated in the progress message,
premium/partner ahead of queued free renders (FIFO within tier), owner
bypassing without consuming a slot, queued cancel refunding, and queue
tier/queued-at persisted for ordered recovery;
user media goes to a public temporary uploader for the runner, which the
command help must keep stating. Inspect/render progress is reported by
editing one WhatsApp message in place (throttled, change-only, edit
failure falls back to a final new message) from the client's onProgress
jobs/steps polling; the workflow runs headless under xvfb-run. Both
render features share photo fit modes (`lib/photo-fit.js`, sharp):
`mode crop|fit|blur|normal` (passive in an active session, or
`.amrender mode …` / `.capcut mode …`, button + interactive list,
default normal = untouched) adjusts photos to the template ratio at
render start from the original photo (amrender video untouched; CapCut
output ≤2 MiB); unknown template ratio rejects crop/fit/blur honestly,
per-photo failure falls back to the original with a note, and the mode
string rides the job payload so recovery keeps it without
double-processing. CapCut (`.capcut`/`.ccrender`, alias `.cc`,
`plugins/maker/capcut.js`, category `maker`, `limit: false` manual costs):
search/detail/download/stalk/legacy-URL for everyone (1 limit manual
refund-on-failure, detail free), render + login premium-only (free sent
to `.buyprem`). Only `biz_vip_pay` exactly `0`/`'0'` templates download
without watermark or render; Pro/unknown (`free`/`premium` null shown
honestly) fails closed before origin/upload, captcha is never bypassed,
and render needs an SG-stack session (US ret 1015). Login per user via
temp-mail register OTP via the shared `lib/temp-mail.js` provider
fallback (TempMail.id, then generator.email whose public inbox makes
the created account render-only; progress names the provider tried,
captcha/rate-limit never retried through the next provider, 1
successful create/hour/user incl. recreate (failed attempts only a 1-minute anti-spam gap, owner/partner exempt, legacy pre-stamped lastCreateAt ignored), cooldown survives logout, OTP/password/
full email never echoed) or own cookie in private chat only; sessions
encrypted in `lib/capcut-session.js` under `sessionSecret` (preflight
before external account work, no plaintext fallback, masked-email
metadata only). Render sessions collect JPEG/PNG ≤2 MiB photos (direct
or quote + `add`, bounded auto-compress), reserve 3 limit manually
(partner/owner free, refund cancel/expiry/failure), queue globally
(`global.capcut.maxConcurrentRenders`, partner ahead of premium, owner
bypass without a slot, positions in the edited progress message), and
record `capcut-render` jobs whose payload holds photo URLs/tier/taskId/
photo mode only — recovery resumes the same taskId polling. Session photos go to a
public temporary uploader for restart recovery; help text must keep
stating that. The legacy `capcut()` export keeps the old `DOWNLOADER_*`
error codes for auto-download. Template Viral (`.tviral`/`.templateviral`, `plugins/maker/templateviral.js`,
category `maker`, `limit: false` manual costs) browses the
templateviral.web.id catalog (Alight Motion presets + CapCut templates)
from public SSR pages only via `lib/scrapers/templateviral.js`
(single-host allowlist, 30-minute page cache; the closed `/api/t/{id}`
JSON endpoint is never used or bypassed). Browse/search/preview/random
reserve 1 limit manually with refund on failure (partner/owner free);
menu/detail/related/render-step are free. Public pages expose neither
alight.link preset URLs nor CapCut template_ids, so render integration
must stay honest: CapCut titles are matched against `capcutSearch`
(strong non-Pro match buttons into the real `.capcut render` handler —
premium/limit/queue gates unchanged — otherwise `.capcut cari`), and AM
presets route to the real `.jjam <preset link>` session; never fabricate
a preset link or template_id. Buttons are quick-reply only (native-flow
cannot mix them with CTA URLs), so the editor link stays in card text.
The optional MCP server
(`lib/mcp-server.js`, `global.mcp`) is an in-process stateless
streamable-HTTP JSON-RPC endpoint for AI agents, disabled unless enabled
with a ≥24-char token in local `config.js` (never chat-settable, never
logged; bind failure must not crash the bot). Its `run_command` tool goes
through the real listener and shared per-chat queue as the owner; plugin
read/write, backup/restore/update, and restart commands stay blocked over
MCP, and `set_setting` reuses the owner-settings whitelist so secrets
stay locked. Do not add eval/arbitrary-call tools or a second WhatsApp
session for MCP. Premium is centralized in `lib/premium.js`: permanent premium is a far-future
`premiumExpiry` (9999) so legacy `premiumExpiry > now` checks keep working,
while display/scheduler treat it as permanent; extensions stack from the
remaining expiry and only first activation adds the daily-limit difference.
`.buyprem` records a pending purchase in `setting.premiumStore` (prices and
payment info are owner-set there, never hardcoded) and the owner activates
manually (`.addprem`); partner `+premium`/`-premium` share the same grant/
revoke path and close pending requests. `.profile` shows safe metadata only
(mention for others, own number masked, no raw JID/LID/session data) with
interactive buttons + text fallback; `createdAt` is set only for new user
records (legacy users show `-`), `lastActiveAt` is maintained by the listener.
Registration form (`.daftar`) is a native WhatsApp a2ui_form
(`form_message` native flow; payload built in `lib/form-app.js`,
sent via `sendFormMessage` in `lib/functions/message.js` — same wire
as the fork's `MB.sendA2UIForm` but with the complete 1.4.7-shaped biz
node (attrs + quality_control, native_flow v2 `form_message`); the fork
helper's stripped biz node did not render live, same as buttons).
Three steps (InputFields identity, ChoicePicker interest, InputFields
note; 3-step/5-field/128-char limits), answers arrive as
`interactiveResponseMessage.nativeFlowResponseMessage.paramsJson`
(Android `{response:"<json>"}` wrapper unwrapped) to a passive handler
in the same plugin: in-memory chat+sender session, 15-minute expiry,
single use, unknown/expired/replay honest replies, loose birth-date
parsing normalized to ISO, records in `setting.registrations`
(cap 500), confirmation summary in chat, owner `.daftar list`,
1/minute cooldown, manual fallback `.daftar Nama|Kota|2000-01-31|Minat|Catatan`.
No `formApp` config/Worker required. The aiRich HTML mini app +
Cloudflare relay (`workers/form-relay/`, `lib/form-relay-client.js`)
is legacy only — live 2026-12-26 the WhatsApp WebView could not open
the form WebSocket in any payload shape (opaque origin, trusted
origin, community-proven embedded wire all failed at handshake) — do
not make `.daftar` depend on it again; the relay client still starts
when `global.formApp` is configured for old forms in flight.
Mobile Legends stalk (`.mlstalk`) speaks Moonton's raw TCP game protocol
via `lib/scrapers/mlbb.js` (guest login, no account): keep the global
guest mutex (parallel guest logins cancel each other), the 20s deadline
and frame/SDP caps, public zone-host validation, and the allowlist
output (never send raw tags); the plugin cache (5 minutes) backs the
stats/hero/match buttons so they do not re-login.
Long-running features (background work, provider polling, anything that
can outlive a restart) must record a persistent job via
`lib/job-recovery.js` before external work starts and register a resume
handler: payload is serializable and secret-free (no cookies/tokens/
buffers), reserved limit is refunded on expiry/failed recovery, and
recovery resumes the same provider task when an id exists instead of
repeating side effects. Integrated: amrender sessions, social/auto
download, ChatGPT chat/image, Mindgrasp tasks, CapCut render. Short synchronous
commands inside `pluginTimeoutMs` do not need jobs. Do not reintroduce a plaintext proxy or automatic media upload
in the agent path. FFmpeg/ffprobe must be on PATH for media
integration tests. Chromium belongs only to GitHub Actions: its package and
lockfile live under `.github/chromium/`, separate from the bot manifest and
lockfile. Do not import browser tooling from `lib/`, `plugins/`, or root scripts;
the workflow installs it only after the bot checks pass. CI-only equivalents are
`bun install --cwd .github/chromium --frozen-lockfile`,
`npm --prefix .github/chromium run test` and `npm --prefix .github/chromium run smoke`.
The existing manual bot
workflow references `../codex-output/roccky-bot/run-bot.sh`, outside this checkout
and not supplied by that workflow; the direct launcher remains `index.js`.

### Emulator dan pengujian di GitHub Actions

- Jika perlu browser/emulator untuk menguji scraping atau perilaku visual, gunakan
  workflow GitHub Actions, bukan menambah Playwright/Chromium ke runtime bot.
  Workflow utama: [Chromium scraping and testing](.github/workflows/chromium.yml).
  Untuk target publik, jalankan manual dengan input `url` dan opsional `selector`;
  `result.json` dan `screenshot.png` tersedia sebagai artefak jika berhasil.
- Chromium CI menguji browser/scraping, bukan sesi WhatsApp atau hosting produksi.
  IP GitHub Actions kadang diblokir situs/provider (misalnya 403/429, CAPTCHA, atau
  batas geo). Kegagalan demikian bukan bukti fitur pasti rusak: fitur bisa bekerja
  di hosting normal, tetapi itu hanya kemungkinan sampai diuji di sana. Pisahkan
  hasil tes offline/mock dari tes live, dan laporkan pembatasan tersebut secara jujur.
  Jangan menonaktifkan proteksi, menambahkan proxy, atau menyimpan kredensial untuk
  mengakali blokir tanpa persetujuan.

Tests use local temporary state and fake sockets. The startup test runs the real
launcher and worker with a fake Baileys transport; it is skipped on Bun because
it uses Node module-loader hooks. No standalone ESLint configuration is installed:
use `check`, not an invented lint command.

Before finishing, run the relevant commands above, check new aliases/permissions,
search for old paths, check frozen-lockfile consistency, and review `git diff
--check` plus the full diff (including new files). Preserve all existing aliases.
Report exactly what ran. Offline success does not verify live WhatsApp pairing,
remote database services, downloader sites, or AI provider responses. See
`DOCS_BAILEYS.md` for the upstream protocol reference, not project setup commands.
