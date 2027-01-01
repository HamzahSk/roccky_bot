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
remain optional backends behind local atomic snapshots (fsync + unique temp
names) and pending-upload markers. Snapshots carry monotonic revisions,
cloud uploads compare-and-swap on revision, corrupt snapshots are
quarantined while the other copy is tried, and a single-instance lock
refuses a second worker on the same session/database. Dispose/shutdown
steps are independent and time-bounded, group metadata refreshes on a TTL
and after reconnect, and early participant events are delayed rather than
dropped.
The worker refuses to start (exit 78, so the supervisor does not restart it
in a loop) when `ownerNumber` is empty, still the `config.js.example`
placeholder, or not a valid international number; importing the config for
offline checks/tests does not throw (`lib/config-validation.js`, called from
`socket.js` before any connection). The agent calls its AI provider
directly over HTTPS through `lib/ai-gateway.js`, configured by the
`aiGateway` block in `config.js` (`apiKey`/`model` empty disables the agent
safely; `endpoint` may be a base URL or a full Chat Completions/Responses URL
(never duplicated) and `apiType` is `auto` (infer full path, one 404
fallback to the other shape, remembered per process) or explicit
`chat`/`chat-completions`/`responses` (honored exactly, never silently
switched); HTTPS only except localhost development). There is no plaintext
HTTP proxy in that path and user media is not uploaded automatically. The
agent turns stream SSE by default (`aiGateway.streamThinking`, owner
toggle `.agent thinking on/off`) and edit the progress message with the
provider's own realtime reasoning deltas (Chat Completions
`reasoning_content`/`reasoning`/`thinking`, Responses reasoning summary
deltas; throttled edits, ~1500-char tail, no fabricated thinking when the
provider sends none, one non-streaming fallback on stream 400/404, cancel
aborts the stream). The owner may override model/endpoint/apiType from chat (`setmodel`,
`setendpoint`, `setapitype`, status `aisetting`); overrides persist in the
database setting and are registered into `lib/ai-gateway.js` at startup by
`lib/owner-settings.js`, which also applies a whitelist of safe config
globals (`setting`/`setconfig`/`resetconfig`). The apiKey and other secrets,
owner/bot numbers, file paths, and `databaseUrl` are never chat-settable,
and status output never shows the apiKey value.
All outbound HTTP goes through the bounded transport in `lib/http.js`:
`fetchResource`/`fetchBuffer` validate the initial URL and every redirect hop
as public HTTP(S) (no userinfo, no private/loopback/link-local/metadata hosts)
by default, follow at most 5 redirects manually (stripping credential headers
cross-origin), and enforce timeouts and byte caps while streaming. Hostname
validation is string-based; DNS rebinding is not yet closed. Message bodies
are not logged by default, and production errors go through
`reportError(scope, error)` instead of raw `console.error` dumps: only the
error name, code, and sanitized source location (`file:line:column`, relative
to the working directory) are printed, never the message, so a Bun
`BuildMessage` startup failure still points at the offending file and line. The passive agent (on = replies without command/prefix; private chats every
message, groups mention/quote only) keeps a persistent per-chat session in
`setting.agentSessions` — side-chat concept: one history per chat surviving
restarts, sender attribution in groups, max 40 messages with older turns
folded into a summary, 6h idle reset, `.agent session/new` — dispatches run_command directly through the real listener (never the per-chat queue it already runs inside — that self-deadlocked), reports limit delta + sent media/interactive-list rows (titles + ids) to the model; synthetic run_command messages are flagged internal so they never re-enter passive handlers or trigger the agent's own busy reply, inspects feature code read-only, owner-only create_feature with confirm/validate/hot-reload, reads quoted/direct media as context (type/caption/sender; image/sticker attached as capped multimodal vision — chat `image_url`, responses `input_image`, webp→PNG, non-vision rejection retries text-only once; vision is only for seeing content — media context carries deterministic per-type action hints so non-vision models still convert/process via tools) and run_command inherits that quoted media so e.g. quoted sticker + "to image" runs `.toimage` as the user; sessions store text summaries only, never base64. Agent and real features share active-session state for ALL features via the generic registry in `lib/feature-sessions.js`: plugins register one provider (`registerFeatureSessionProvider(id, ctx => info|info[]|null)` with state/title/detail/commands/consumes/startCommands), DB state is detected generically (busuu/duolingo learn+auto, ChatGPT auto, AFK, agent reminders, premium pending, relevant group/auto-download modes, and every `db.jobs` job type present or future, deduped against live providers, secret-free), and button/list/form taps recorded by the listener surface next turn — a tap that starts a task (e.g. Gas render) guards run_command from re-executing it only while that feature's session/job is still active (stale taps after finish/failure/cancel/rejection, search taps, and learn-answer taps never block; gas/render confirm while collecting is allowed). Jobs surface only for their own sender, never for another group member. Generic passive handlers loaded before session owners (ChatGPT auto, auto-download, auto-sticker) yield via `messageOwnedByFeatureSession` when an active render/learn/form session consumes the message, and bare gas/status/batal/photo with both CapCut and Alight Motion sessions active asks for clarification instead of guessing. The summary enters the agent context every turn with the user's real prefix, run_command refuses duplicate starts via provider/job/button start rules and returns the real status + status/gas/batal direction (a running render is never suggested for cancellation), and passive dispatch is one-message-one-handler: features run before the agent (agentPassive last) and returning true/'handled' or setting context.handled consumes the message. Agent reserves
1 limit per answered request (partners bypass; refunded when the gateway
fails) with a short per-sender cooldown.
Downloader and other AI providers remain in `lib/scrapers/` and their existing plugins.
Each downloader scraper is one self-contained file that imports only the shared HTTP
and runtime modules; `downloader.js` alone knows the fallback order and the queue.
Social links are read from the platform first (`facebook.js`, `instagram.js`,
`pinterest.js`, `reddit.js`, `twitter.js` through FxTwitter, `tiktok.js` through TikWM)
and fall back to `ytdownloaderhub.js`. Facebook instead falls back to `fdownloader.js`,
then `fdown.js` for public links, and TikTok to `savetik.js`, then `snaptik.js`
(album/slideshow posts return `images[]` and are sent as one WhatsApp album
message, split at 30 items, with per-image fallback). YouTube tries
`real-y2mate.js`, `vidsave.js`, `y2mate.js`, `ytdownloaderhub.js`, and finally
`savefrom.js` for MP4/MP3; Y2Mate has no
quality choice, so a video quality other than 720p asks YTDownloaderHub before it.
`douyin.js`, `google-drive.js`, `mediafire.js` and `videy.js` serve their own
commands; `capcut.js` (template search/detail/stalk, free-template
no-watermark download, account register/login, workspace and cloud render)
backs the maker plugin below, while `temp-mail-id.js` (TempMail.id
Livewire v3 HTTP-only, no browser) and `generator-email.js`
(generator.email domains/inbox/read/OTP, public inbox per address)
back the shared temp-mail fallback in `lib/temp-mail.js`
(TempMail.id, then generator.email; DeepArena + CapCut login) and the `.tempmail`
tools plugin (free for everyone, limit 1 manual refund-on-failure
for create/inbox/read/otp, menu/domain free, last address stored per
user in `user.tempMail` — address only, not a credential), while the legacy `capcut()` preview export keeps its old
`DOWNLOADER_*` error contract for auto-download and `.capcut <url>`. `lib/functions/downloader.js` sends media, albums and files.
ImageTools adds `lib/scrapers/imagetools.js` for its
static catalog, bounded gallery API and YouTube thumbnails, and
`lib/functions/image-tools.js` for 40 local image operations using the existing
Sharp dependency, loaded lazily and serialized to one active edit.
Mindgrasp study tools live in `lib/scrapers/mindgrasp.js` behind one AI plugin
(`plugins/ai/mindgrasp.js`, `.mindgrasp` menu plus `.ringkas`, `.catatan`,
`.flashcard`, `.quizmaker`, `.parafrase`, `.grammar`, `.plagiat`, `.pr`,
`.math`, `.soal`, `.latihan`, `.esai`, `.tesis`, `.akademik`, `.transkripyt`,
1 limit each). Text, article/YouTube/Vimeo URLs, or a quoted/current file
(document/image/audio/video, at most 20 MB and the bot download limit) are sent
to Mindgrasp's guest API; `--lang` selects the output language and `--jumlah`
the question count for quiz/question/practice tools. The guest quota is 2 uses
per tool per 24 hours tied to the bot's shared IP, so it can be exhausted by
other users; quota and provider failures are reported honestly, long results
are split into marked parts instead of truncated, and `.plagiat` is an AI
originality review, not a plagiarism-database check.
Pintarnya job search (`.loker`, `plugins/explore/pintarnya.js`) uses
`lib/scrapers/pintarnya.js` guest endpoints (search, similar, filters,
categories, locations) through the bounded transport with an output
allowlist; job detail/apply/bookmark are deliberately absent until verified
logged-in account endpoints exist. A user may store their own Pintarnya
cookie via `.loker login` in a private chat only (account subcommands are
refused in groups); `lib/pintarnya-session.js` encrypts it on the user
record with AES-256-GCM (HKDF key from `global.sessionSecret`, sender-bound
AAD, no plaintext fallback when the secret is missing/short/placeholder).
The decrypted cookie is sent only to `api.pintarnya.com` for that user's
search/similar requests, never echoed or logged; public reference data is
fetched without a cookie and cached in memory (1h TTL), so the shared cache
holds no per-user data. A 401/403 with a cookie (`SESSION_EXPIRED`) or a
corrupt record clears the stored session and asks the user to log in again.
Busuu (`.busuu`, `plugins/explore/busuu.js`) uses `lib/scrapers/busuu.js`
against `api.busuu.com` only, through the bounded transport, with the
user's own cookie stored encrypted by `lib/busuu-session.js` (same
AES-256-GCM/sessionSecret pattern as Pintarnya; login is private-chat only
and verified before storing). Dashboard/courses/progress are reads;
`.busuu learn` fetches the next incomplete objective in the active level
(skipping speaking/roleplay/checkpoint units), presents exercises one by
one as WhatsApp buttons/text (typed answers via a passive handler, with
the passive agent suppressed while a learn session is active in that
chat), grades the answer the user picked, and submits that answer with
the same progress events as Busuu web (`POST /progress` viewed/graded/
finished, `POST /v3/progress` exercise completion, GraphQL `me.id` for
the v3 user UUID) — verified live 2026-12-25 via the scrape-agent probe.
Unsupported exercise types are skipped honestly, never submitted as
correct. Learn state lives on the user record with a 30-minute expiry.
Duolingo (`.duolingo`, `plugins/tools/duolingo.js`, category `tools`,
`limit: false` manual) reads the user's own profile from
`www.duolingo.com/2017-06-30/users/{id}?fields=...` (id from the
`jwt_token` cookie's JWT `sub` claim) via `lib/scrapers/duolingo-v2.js`
through the bounded transport: hosts locked to `www.duolingo.com`
(cookie) and `android-api-cf.duolingo.com` (path sessions start
there exactly as duobot: Duodroid UA + X-Amzn-Trace-Id + Bearer
jwt only, never the cookie; www/minimal-challengeTypes variants
only on HTTP 400; skill nodes then try crownLevelIndex +
pathLevelClientData skillId, web shape, and pathLevel variants,
raw numeric/string skill ids preserved, fallback practice carries
attempt diagnostics; first levelIndex is the active level's index
within its unit),
redirects only to the same host, 2 MiB/25 s caps, named Indonesian
errors, cookie never echoed. Live web-session mapping on 2026-12-27
(read-only) verified all 15 extended fields accepted together —
`id,username,name,streak,totalXp,learningLanguage,fromLanguage,
courses,achievements,streakData,currentCourseId,creationDate,hasPlus,
lingots,gems` — with courses as `{title,xp,crowns,...}` objects,
achievements possibly an empty array, and `streakData.currentStreak.
length`/`longestStreak` backing the streak display; `/users/me` is
invalid, the integer JWT-sub id is required. Extended is tried first
and a 400/404 retries a core subset of the verified fields so the
dashboard still works. Leaderboard/stories have no verified endpoint
(web league participants only appear after joining the running week;
stories are absent from web navigation): they render only if the
profile payload happens to carry them, otherwise an honest unavailable
reply with limit refunded — never a guessed 404 endpoint.
Sessions are per-user AES-256-GCM records (`lib/duolingo-session.js`,
same sessionSecret pattern; login private-chat only, verified before
storing, `jwt_token` required). Login accepts a browser cookie
(normalized tolerantly — malformed extra pairs such as a spaced
`g_state` JSON are dropped, matching the loose verifier; a strict
validator previously rejected cookies the verifier accepted, so status
showed logged in while the dashboard errored) or email/username +
password (`POST /2023-05-23/login` `{identifier,password,distinctId}`,
falling back to documented `POST /login` `{login,password}` only on
404/405; JWT captured from the `jwt` header/Set-Cookie/body, failure
field and captcha/2FA/rate-limit mapped to honest Indonesian errors
with cookie-login fallback; the password is never stored or logged).
Legacy plaintext `user.duolingoAuth` records migrate to the encrypted
record on first use and are deleted.
Data commands reserve 1 limit manually (refund on failure/unavailable,
partner/owner free, 5 s per-user cooldown); menu/login/status/logout
are free. Scraper exports are duolingo-prefixed so the #scrap namespace
merge cannot overwrite them (chatgpt-v2.js owns the generic names).
Learn (`.duolingo learn`, user-approved submit like Busuu) targets
the latest unfinished path lesson by default: the single
`state:'active'` level from
`currentCourse{pathSectioned{units{levels{
id,state,finishedSessions,totalSessions,debugName,type,subtype,
hasLevelReview,pathLevelMetadata}}}}` (live evidence 2026-12-28;
`path` empty, legacy `skills` stale; fields kept minimal but
`pathLevelMetadata` stays whole because submit echoes it as
`pathLevelSpecifics`, and this one request gets a bounded 16 MiB
response cap — a large course's path exceeds the general 2 MiB cap,
live 2026-12-28 — while every other Duolingo request stays 2 MiB
and only the active node is kept, never the whole path), labelled in the UI as
debugName + next session/total + unit. Session type follows the
node (duobot shapes): skill -> `LESSON`
`{skillId,levelIndex,levelSessionIndex:finishedSessions,
challengeTypes,isV2,smartTipsVersion:2,forceChallengeTypes:false,
isHarderPractice:false,isFirstLesson:false}` or `LEVEL_REVIEW`
(last session + hasLevelReview, `generatorIdentifiersOfRecentMistakes:[]`),
pasangan bahasa dari currentCourse pemilik path; practice -> `LEXEME_PRACTICE` `{skillIds,levelSessionIndex,
lexemePracticeType:'practice_level'}` (live 2026-12-29 node
Personalised Practice `practiceType:null` tetap 400 kedua host, so
on HTTP 400 only it then tries `GLOBAL_PRACTICE` carrying the
node's skillIds, then `LESSON` on `anchorSkillId`, labelled in the
UI as a practice node with the accepted session type), unit_review ->
`UNIT_REVIEW` `{skillIds:[anchorSkillId]}`; story/chest/duo_radio/
checkpoint nodes are never fired at LESSON — honest app direction
plus a practice offer, limit refunded. POST tries www (cookie)
first, a 4xx falls back to android-api-cf with Bearer jwt only;
final errors name host+status. Lesson submit is the duobot shape:
challenges marked `correct` (actual local grading; wrong stays
wrong, AI answers without a payload key are not claimed correct)/
`timeTaken` 800-1500/`numHintsTapped:0`/`highlights:[]`/`guess`,
`progressUpdates` dropped, `pathLevelId` + `pathLevelSpecifics`
added, `enableBonusPoints:true`, start/end epoch seconds,
`failed:false`, `maxInLessonStreak`, `shouldLearnThings:true`; PUT
www first, 4xx falls back to `POST /2017-06-30/batch` on
android-api-cf (inner `PUT sessions/{id}?fields=trackingProperties`).
After submit the active node + totalXp are re-fetched and the
report states only what that verification proves (node advanced /
XP delta). Explicit `.duolingo learn practice` / `auto practice`
keep `GLOBAL_PRACTICE` (labelled repetition practice) submitted
echoing the POST session unchanged plus `heartsLeft:0` — the shape
verified from community XP tools (rfoel gist, kenzn2/Duolingo-Lazy);
mutating challenges and omitting heartsLeft made live practice XP
not credit (2026-12-28). `enableBonusPoints` dipertahankan `true`
 dari POST agar boost double XP yang aktif di aplikasi
 (Streak Society / Happy Hour / XP Boost / Plus) tetap diterapkan
 server; server mengabaikan bila akun tidak punya boost aktif, jadi
 XP normal tidak berubah. XP is reported only from the server response
(`xpGain`, not `xpGained`), submit failure refunds the limit, keeps the finished
state for `.duolingo submit` retry, and never claims XP rose. Only
chat-answerable challenge types are requested (select/assist/form/
judge/characterSelect/readComprehension/selectTranscription choice;
translate/listenTap/listen/name/completeReverseTranslation/
listenComplete typing with loose normalization and word bank);
match/extendedMatch/characterMatch pairs (`pairs[{learningToken,
fromToken}]`, Cerolingo solveMatch) are typed as pairs in learn and
solved from payload in auto; unsupported types (speak, …) are skipped honestly, wrong
answers repeat once at the end like the real lesson, and hearts are
reported only when the submit response carries them. Question media
is allowlisted to Duolingo/CloudFront HTTPS hosts, bounded, and
magic-byte checked: audio as a separate voice note, image as the
button header. Course choice (`.duolingo kursus <n|kode|default>`)
stores `user.duolingoCourse` for the next learn session only — the
account's active course is never switched by the bot, default is the
profile's active course, and a non-active session the server rejects
fails honestly. Learn state lives on the user record
(`user.duolingoLearn`, chat+sender bound, 30-minute expiry, passive
typed-answer handler) like Busuu, so it survives bot restarts without
a job-recovery record; learn reserves 1 limit manually (refund on
start failure, cancel before answering, or total submit failure).
pathSectioned exists only for the account's active course, so a
chosen non-active course honestly falls back to labelled practice
(switch the active course in the app for its latest lesson). Auto learn
(`.duolingo auto [1-3]`, user-requested streak chasing; node
re-fetched per session so consecutive sessions advance) solves each
challenge layered: certain payload answers
(correctIndex/correctSolutions/correctTokens) first, otherwise the
bot AI gateway (`lib/ai-gateway.js`, never another user's `.chatgpt`
cookie session) with a strict reply parser validated against the
options/word bank; unconfigured/failing gateway or an invalid AI
answer stops honestly, refunds unfinished sessions, and points to
manual learn. Listening challenges without a transcript are skipped
like the app's can't-listen-now button (`skipped` + empty answer in
the submit payload; no verified `cantListen` field exists in
community sources) and the session still submits, with the skipped
count in the summary. It runs detached in the background (per-chat
queue stays free) with a random 3-7 s human-like delay before each
answer (progress shows thinking; cancel is re-checked after the
delay), one edited progress message, `user.duolingoAuto`
state, typed `batal` cancelling before submit, course choice shared
with learn, and 1 limit per session (partner/owner free, 5 s
cooldown, max 3 sessions per command); XP is summed only from submit
responses.
Pinterest is split by responsibility: downloader `.pin`
(`plugins/download/pin.js`, ID/URL, carousel/story albums, HLS-only pins
reported honestly instead of sending `.m3u8`) and search
(`plugins/explore/pinterest.js`: `.pinimg`/`.pinvid`/`.pingif`,
`.pinstalk`, `.pinboard`, `.pinmirip` visual search). Both use
`lib/scrapers/pinterest.js` anon web resource API through the bounded
transport; input hosts are Pinterest/pin.it only and result media must be
HTTPS `*.pinimg.com`. Lens upload/search-by-URL needs login and stays
`PINTEREST_LENS_NOT_LIVE`. The legacy `pinterestInfo`/`pinterestDownload`
contract (auto-download/social) is unchanged.
Mobile Legends stalk (`.mlstalk`, `plugins/tools/mlstalk.js`) uses
`lib/scrapers/mlbb.js`, adapted from gist
ayashiiiyo/5baa5b5afa40b3fa9465fe0a80a935d2: raw TCP guest login to
Moonton auth (`login.ml.youngjoygame.com:30021`) then the zone server
returned by auth (usually `:30103`), SDP + zstd frames, no account/JWT/
third party. The client is bounded (20s total deadline, frame/buffer/
SDP caps, zone host validated public host:port, private/metadata hosts
rejected), guest sessions are serialized through a global mutex with a
short queue (parallel guest logins cancel each other), and output is an
allowlist (no raw tags). The plugin caches a target for 5 minutes for
its stats/hero/match buttons dispatches run_command directly through the real listener (never the per-chat queue it already runs inside — that self-deadlocked), reports limit delta + sent media/interactive-list rows (titles + ids) to the model; synthetic run_command messages are flagged internal so they never re-enter passive handlers or trigger the agent's own busy reply, inspects feature code read-only, owner-only create_feature with confirm/validate/hot-reload, reads quoted/direct media as context (type/caption/sender; image/sticker attached as capped multimodal vision — chat `image_url`, responses `input_image`, webp→PNG, non-vision rejection retries text-only once; vision is only for seeing content — media context carries deterministic per-type action hints so non-vision models still convert/process via tools) and run_command inherits that quoted media so e.g. quoted sticker + "to image" runs `.toimage` as the user; sessions store text summaries only, never base64. Agent and real features share active-session state for ALL features via the generic registry in `lib/feature-sessions.js`: plugins register one provider (`registerFeatureSessionProvider(id, ctx => info|info[]|null)` with state/title/detail/commands/consumes/startCommands), DB state is detected generically (busuu/duolingo learn+auto, ChatGPT auto, AFK, agent reminders, premium pending, relevant group/auto-download modes, and every `db.jobs` job type present or future, deduped against live providers, secret-free), and button/list/form taps recorded by the listener surface next turn — a tap that starts a task (e.g. Gas render) guards run_command from re-executing it only while that feature's session/job is still active (stale taps after finish/failure/cancel/rejection, search taps, and learn-answer taps never block; gas/render confirm while collecting is allowed). Jobs surface only for their own sender, never for another group member. Generic passive handlers loaded before session owners (ChatGPT auto, auto-download, auto-sticker) yield via `messageOwnedByFeatureSession` when an active render/learn/form session consumes the message, and bare gas/status/batal/photo with both CapCut and Alight Motion sessions active asks for clarification instead of guessing. The summary enters the agent context every turn with the user's real prefix, run_command refuses duplicate starts via provider/job/button start rules and returns the real status + status/gas/batal direction (a running render is never suggested for cancellation), and passive dispatch is one-message-one-handler: features run before the agent (agentPassive last) and returning true/'handled' or setting context.handled consumes the message. Agent reserves 1 limit manually, refunding
on total failure. Protocol/client version can break on game updates;
outbound TCP from the panel is required.
ChatGPT web (`.chatgpt`, `plugins/ai/chatgpt.js`) uses each user's own
chatgpt.com cookie through `lib/scrapers/chatgpt.js` (adapted user toolkit:
cookie -> accessToken via `/api/auth/session`, sentinel proof-of-work, SSE
chat with conversation/parent ids, file upload to Azure blob, picture_v2
image generate/edit) over the bounded transport with host allowlists
(chatgpt.com API; OpenAI blob/CDN hosts for file transfer) and typed errors
that never carry cookie/token/body. Cookies (string or Netscape file,
foreign domains dropped) are stored per user encrypted by
`lib/chatgpt-session.js` (same AES-256-GCM/sessionSecret pattern as
Pintarnya; login private-chat only, verified against `/api/auth/session`
before storing, rotated Set-Cookie saved back encrypted). Non-sensitive
state (model, conversation ids, lastUsedAt, agent mode chatJid) lives in
`user.chatgpt`. Chat/image work runs in the background with a manually
reserved/refunded 1-limit cost so the 5-minute stream cap cannot hit
`pluginTimeoutMs`; conversation auto-resets after 6h idle. agent mode
replies only in the chat where it was enabled (groups: mention/quote only)
and the agent plugin skips a sender whose ChatGPT mode owns that
chat, so the two never double-reply. Expired cookies (401) clear the
session and mode and ask for re-login.
Agent mode backend (`lib/agent-chatgpt.js`): ordinary users always run
on their OWN ChatGPT session above (never the owner's or another
user's); not logged in means login guidance with no limit charged,
unless the owner enables `setting.agentGatewayFallback` (default off).
The owner picks their own backend with `.agent backend
chatgpt/gateway/auto` (persisted on the owner record; auto = ChatGPT
when logged in, else the AI gateway). The ChatGPT scraper streams SSE
deltas (`onDelta`): analysis-channel/thoughts messages are the real
thinking, shown realtime in the edited progress message, final-channel
text streams as the answer; abort cancels the stream. ChatGPT web has
no native function calling, so tools are set up via a strict
one-tool-per-turn JSON protocol in the prompt (all agent tools,
tolerant parser, tool results sent back as the next message in the
same conversation, same 6-step loop; tool JSON never reaches the user —
the answer stream is gated/classified, a truncated tool JSON is
re-requested once, and the final answer is never raw tool JSON).
Generated ChatGPT images are downloaded and forwarded to WhatsApp
(picture_v2 hint on image requests). Quoted/direct image/sticker is
uploaded as a ChatGPT attachment on the user's account (upload failure
keeps the non-vision tool-convert path). Agent ChatGPT conversations
are stored per chat+user (`user.agentChatgptConversations`, 6h idle),
separate from the `.chatgpt`/auto conversation; `.agent new` clears
both the agent session and that chat's agent conversation. `run_command`
cannot invoke `.chatgpt` itself (double backend/session).
Alight Motion rendering (`.amrender`/`.jjam`, `plugins/maker/amrender.js`)
runs on GitHub Actions, not the panel (no EGL/native am-render engine
there): `lib/amrender.js` dispatches `.github/workflows/amrender.yml` in the
owner's separate render repo (`global.amrender` config; fine-grained PAT
with Actions read/write on that repo only, config-file only, never
chat-settable, sent only to `api.github.com` — the bounded transport strips
it on the cross-origin artifact redirect), finds the run by a unique
`request_id` in the run name, polls to a deadline (also fetching the run's
jobs/steps each poll for an optional onProgress callback: dispatch,
queued, running with the active step, completed/failed; jobs-API or
callback failures never fail the render), and extracts the MP4
from the artifact zip in memory with entry-path/size validation (fflate).
Preset metadata comes from a `mode=inspect` run and is cached per preset
URL in the database setting (`amrenderPresets`, capped at 200 entries), so
repeat presets skip the inspect run. The workflow additionally enriches
inspect.json from the preset XML when it can be located on the share page
(XML file name, ratios, CC layer heuristic from layer labels, preset
audio presence, creator, slot start times — all optional, never
fabricated, enrichment failure never fails inspect; old inspect/cache
entries without the fields stay valid). Sessions are one per user (media
collected by a passive handler in the same chat within
`sessionTimeoutMs`, default 5 minutes; expiry/cancel/failure refunds the
manually reserved 1 limit, partner/owner free; subcommands are free).
Media can also be added by quoting an older message and typing `add`
(passive, only with an active session in that chat; `.add` itself belongs
to admin-tools, so `.amrender add` is the prefixed form); audio/VN/MP3
becomes a replacement track (workflow `audio_url` input, ffmpeg swap
after render, failure keeps the original audio with an honest note).
Confirmation (`gas`/`.amrender render`) is tiered: free is locked to
480p and renders immediately, premium/partner picks a resolution up to
`maxRes` (interactive list + numeric/text reply, 2-minute choice window
falling back to the session), owner additionally gets fps-60 options;
`--res` is only a preselect within tier. Job payloads carry tier,
res/fps, and the uploaded audio URL so recovery resumes the same run.
Confirmed renders queue globally (`maxConcurrentRenders`, default 2, one
slot pool for all chats/users): when full, the progress message shows the
effective queue position and updates it as the queue moves (throttled
edits, latest text flushed after the throttle window); premium/partner
jump ahead of not-yet-started free renders, FIFO within a tier, and the
owner bypasses the queue without consuming a slot so others never wait
longer because of the owner. Cancelling while queued refunds and bumps
the positions behind. Queue entries persist tier + queued-at in the job
payload, so recovery rebuilds the queue in priority/arrival order (after
a short registration grace) and re-displays positions; already-dispatched
renders resume polling their GitHub run immediately;
inspect/render run in the background so the listener's plugin timeout does
not kill them. Sessions are recorded as persistent jobs (below), so a
worker restart/reconnect resumes them instead of dropping them.
User media is uploaded to a public temporary uploader (uguu, then quax,
then catbox) so the runner can fetch it — stated in the command help.
Measured on a GPU-less runner: a 26.4s/6-slot preset at height 1080 took
405s render (608×1080, 30fps, 11.7 MB); default height is 720. The
plugin shows inspect/render progress by editing one WhatsApp message in
place (throttled, only on change; edit failure falls back to a final new
message). The workflow checks out the pinned amrender-skill, installs
EGL/GLES libraries + xvfb and runs inspect/render headless under
`xvfb-run` (proven Mesa software-GL path otherwise unchanged),
and validates all inputs (preset host allowlist, HTTPS media, res/fps
ranges) with values passed via env vars only. Both render features
share photo fit modes via `lib/photo-fit.js` (sharp): in an active
session `mode crop|fit|blur|normal` (passive, or `.amrender mode …` /
`.capcut mode …`, session-card button + interactive list with text
fallback; default `normal` leaves photos untouched) adjusts photos to
the template ratio — crop fills the frame (centre cut), fit keeps the
whole photo with black bars, blur keeps it centred over a blurred,
darkened enlargement of itself. The mode is applied at render start
from the original photo (already-sent photos included; amrender video
is never processed, CapCut output is capped at 2 MiB by stepped
quality/dimension reduction, longest side ≤1920, EXIF orientation
honoured), so it can change any time before rendering starts; an
unknown template ratio rejects crop/fit/blur honestly instead of
guessing, a per-photo processing failure falls back to the original
with a caption note, and only the mode string rides the job payload —
recovery reprocesses from the original URLs, never double-processes,
and an already-found GitHub run / created CapCut task is resumed
as-is. Manus (`.manus`, `plugins/ai/manus.js`, category `ai`, `limit: false` manual costs) reads the user's own Manus account via `lib/scrapers/manus.js` (api.manus.im host allowlist, bounded transport, cookie `session_id` + Bearer): credits (`user.v1.UserService/GetAvailableCredits`), main model candidates, session list (`session.v1.SessionService/ListSessions`), and task summary (getSessionV2/outline/files) from the hazeloffc gist endpoints; menu free, login/account/model/sessions/task premium-only (limit 1 manual refund-on-failure, partner/owner free), cookie login private-chat only, sessions encrypted in `lib/manus-session.js` under `sessionSecret`. Temp-mail auto-login is honestly unavailable (email registration is Turnstile/hCaptcha-gated and phone verification follows the email code; captcha never bypassed) and task creation is not invented (web chat websocket protocol undocumented). XPT (`.xpt`, `plugins/ai/xpt.js`, category `ai`, `limit: false` manual costs) chats via the xpt.chat web API + official websocket (`lib/scrapers/xpt.js`, xpt.chat host allowlist, bounded transport, `X-Parent-Id: UNCENSAI`): menu free, login/chat/model/history premium-only (limit 1 manual refund-on-failure, partner/owner free), streaming edited into one message from provider `reasoning.available` + `message.delta` events (never invented thinking), per-chat topic sessions, models/credits from `/user/profile` `versionInfo`. Login per user via temp-mail email code (`lib/temp-mail.js` TempMail.id then generator.email; XPT rejects common temp-mail domains live and code-send is reCAPTCHA-gated, so failures are honest `XPT_DOMAIN`/`XPT_CAPTCHA`, captcha never bypassed), own email+password (private chat only, password never stored) or own `uncensai.authToken`; sessions encrypted in `lib/xpt-session.js` under `sessionSecret`, 1 successful temp-mail create/hour (failed attempts 1-minute gap, owner/partner exempt). DeepArena (`.deeparena`, `plugins/ai/deeparena.js`, category `ai`, `limit: false` manual costs) generates images via the deeparena.ai web API (`lib/scrapers/deeparena.js`, deeparena.ai host allowlist, bounded transport, captcha fail-closed): public model list for everyone, generate + login premium-only (limit 2 manual refund-on-failure, partner/owner free). Login per user via temp-mail email OTP (`lib/temp-mail.js` provider fallback TempMail.id `lib/scrapers/temp-mail-id.js` Livewire v3 HTTP-only without a browser, then generator.email; 1 successful create/hour incl. recreate (failed attempts only a 1-minute anti-spam gap, owner/partner exempt, legacy pre-stamped anchors ignored), OTP/full email never echoed) or own cookie in private chat only; sessions encrypted in `lib/deeparena-session.js` under `sessionSecret`. CapCut templates/render (`.capcut`/`.ccrender`, alias `.cc`,
`plugins/maker/capcut.js`, category `maker`, `limit: false` with manual
costs) splits by tier: search/detail/download/stalk and the legacy URL
preview are for everyone (search/download/stalk/legacy reserve 1 limit
manually and refund on any failure, detail is free), while render and
account login are premium-only (owner/partner included; free users are
sent to `.buyprem`). `lib/scrapers/capcut.js` is one self-contained file
over the bounded transport with a CapCut/ByteDance host allowlist, typed
`CAPCUT_*` errors that never carry cookies/passwords/OTP/raw bodies, and
fail-closed captcha handling; only templates whose `biz_vip_pay` is
exactly `0`/`'0'` are free — Pro or unknown status (`free`/`premium`
null, shown honestly in cards) is rejected before origin/upload is
touched. Login is per user: an automatic temp-mail account via the shared
`lib/temp-mail.js` provider fallback (TempMail.id, then generator.email
whose public inbox makes the created account render-only; progress
names the provider tried and captcha/rate-limit is never retried
through the next provider; register OTP, 1 successful create/hour/user cooldown — failed attempts only a 1-minute anti-spam gap, owner/partner exempt — that
survives logout, `.capcut recreate` for a fresh account) or the user's
own cookie in private chat only. Sessions live encrypted on the user
record (`lib/capcut-session.js`, AES-256-GCM/HKDF from
`global.sessionSecret`, sender as AAD, no plaintext fallback; only
method + masked email + cooldown metadata in plaintext), and render
needs an SG-stack session (US-stack sessions get ret 1015 on the
upload/save/render plane). Photo sessions mirror amrender (metadata
card, direct photos or quote + `add` (quoting an album container
resolves its children from `lib/album-cache.js`, the bounded
in-memory metadata cache serialize fills from MEDIA_ALBUM-associated
child messages; pre-online albums honestly cannot be read),
`gas`/`batal`/`status`, JPEG/PNG
≤2 MiB with bounded auto-compress, fewer photos than slots reuse the
last), reserve 3 limit manually (partner/owner free, refund on
cancel/expiry/failure), and queue globally
(`global.capcut.maxConcurrentRenders`, default 2; partner ahead of
premium, FIFO within tier, owner bypasses without consuming a slot,
positions shown/updated in one edited progress message). Photos are
uploaded to a public temporary uploader (catbox/uguu/quax) so the
persistent `capcut-render` job (payload: template/detail snapshot,
photo URLs, tier/queued-at, taskId — never cookie/password/email) can
resume after restart: collecting/queued sessions rebuild from photo
URLs and a created render task resumes polling the same taskId instead
of re-uploading.
Template Viral catalog (`.tviral`/`.templateviral`,
`plugins/maker/templateviral.js`, category `maker`, `limit: false` with
manual costs) browses templateviral.web.id public pages only via
`lib/scrapers/templateviral.js` (bounded transport, single-host
allowlist, 30-minute in-memory page cache): SSR listing/detail parsing
(`window.__TV_INITIAL__` plus SSR paragraphs), title search over the
home+AM+CapCut listings, cover/preview assets; the closed
`/api/t/{id}` JSON endpoint is never used. Browse/search/preview/random
reserve 1 limit manually (refund on failure, partner/owner free);
menu/detail/related are free. Render integration is honest about the
missing identifiers: public pages expose neither alight.link preset
URLs nor CapCut template_ids, so CapCut templates are title-matched
against `capcutSearch` (strong non-Pro match gets a button into the
real `.capcut render` handler with its premium/limit/queue gates,
otherwise a `.capcut cari` button), and Alight Motion presets route to
the real `.jjam <preset link>` session when the user has the link.
Interactive buttons are quick-reply only (the native-flow helper cannot
mix quick replies with CTA URLs), so the editor link rides in the card
text/fallback.
Long-running work survives restarts through `lib/job-recovery.js`:
features record a persistent job in the database `jobs` collection
(serializable payload only — secret keys, buffers, and oversized payloads
are rejected; chat/sender, reserved limit, TTL, attempts, progress
message key) before external work starts, and flush it immediately.
`recoverJobs` runs when the WhatsApp connection opens (jobs claimed by
the current process are skipped, so a plain reconnect never re-recovers
running work; amrender releases its claim on disconnect). Registered
handlers resume the same provider task where possible — amrender polls
the existing GitHub run by request/run id and restores collecting
sessions from uploaded media URLs, Mindgrasp re-polls its provider task
id without burning guest quota, CapCut render resumes its taskId
polling — or repeat idempotent work (social/
auto-download resolve from the URL, ChatGPT re-runs the prompt once
against the encrypted per-user session; attachments lost in a restart
are reported honestly). Expired jobs, exhausted attempts (max 3), and
unknown types notify the origin chat and refund the reserved limit;
handler failures do the same. Owner `.jobs` lists/cancels pending jobs.
Short synchronous commands (seconds, inside `pluginTimeoutMs`) do not
need jobs; new long-running features must register a handler here.
Registration form (`.daftar`, `plugins/user-info/daftar.js`) is a
native WhatsApp a2ui_form (`form_message` native flow, payload
`{version:'2', payload:{type:'a2ui_form', data:{root:'form',
components}}}` built in `lib/form-app.js` and sent through
`sendFormMessage` (`lib/functions/message.js`), which mirrors the fork's
`MB.sendA2UIForm` wire but with the complete 1.4.7-shaped biz node
(attrs + quality_control, native_flow v2 `form_message`): the fork
helper's stripped biz node did not render live, same as buttons. Three steps
(InputFields identity, ChoicePicker interest, InputFields note; limits
3 steps / 5 fields / 128 chars), answers return as
`interactiveResponseMessage.nativeFlowResponseMessage.paramsJson`
(Android wraps `{response:"<json>"}`) and are handled by a passive
event handler in the same plugin: in-memory session per chat+sender,
15-minute expiry, single use, unknown/expired/replay answered
honestly, fields validated/bounded (birth date parsed loosely and
normalized), records stored in `setting.registrations` (capped 500)
with an in-chat confirmation summary; owner `.daftar list` shows
recent records, per-user cooldown 1/minute, manual fallback
`.daftar Nama|Kota|2000-01-31|Minat|Catatan`. No `formApp` config or
Worker is needed. The previous aiRich HTML mini app + Cloudflare
relay (`workers/form-relay/`, `lib/form-relay-client.js`, HMAC tokens)
remains as legacy code only: live tests on 2026-12-26 showed the
WhatsApp WebView cannot open the form WebSocket (opaque origin,
trusted-origin and community-proven embedded shapes all failed at
handshake), so `.daftar` no longer sends it; the relay client still
starts when `global.formApp` is configured so old forms in flight can
submit.
An optional in-process MCP
server (`lib/mcp-server.js`, `global.mcp` config) exposes a stateless
streamable-HTTP JSON-RPC endpoint inside the worker for AI agents — no
second process or WhatsApp session, no SDK dependency (manual
initialize/ping/tools/list/tools/call, protocol 2024-11-05 through
2025-06-18 negotiation, GET/DELETE 405). It is disabled unless enabled
with a ≥24-char token (config-file only, never chat-settable or logged);
every request needs that bearer token (timing-safe compare), bodies are
capped at 1 MB, per-IP rate limits apply, there is no CORS, and a bind
failure logs and leaves the bot running without MCP. Tools: `bot_status`,
`list_commands`, `run_command` (synthesizes an owner message through the
real listener and the shared per-chat queue, capturing outgoing
sendMessage/relayMessage summaries via AsyncLocalStorage while replies
still go to the target chat; plugin read/write, backup/restore/update,
and restart commands are blocked), `send_message`, `send_media` (public
HTTPS only, bounded transport), `group_info`/`group_members` (cached
metadata), `recent_messages` (100-entry in-memory ring of truncated
incoming text, recorded only while MCP is enabled), and
`get_settings`/`set_setting` (the owner-settings whitelist; secrets stay
locked). On a public panel IP the transport is plaintext HTTP unless the
owner fronts it with a tunnel/HTTPS reverse proxy — documented in README
and `config.js.example`. Chromium is
isolated under `.github/chromium/`; it is not installed by or loaded into the
WhatsApp runtime.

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
| `lib/Scraper/_agent.js` | removed duplicate; active `plugins/ai/agent.js` retained |
| `lib/Components/Gemini.js` | removed unreferenced implementation; active AI plugins retained |
| `lib/SessionBackup.js` | removed unreferenced backup implementation; active owner ZIP operations retained |
| `script_reference/` | removed separate, unreferenced 117-file example bot and its contradictory setup docs |
| `app.config.cjs` | removed duplicate PM2 configuration; `ecosystem.config.cjs` is canonical |

All static imports, package aliases, and active dynamic-discovery roots were checked
before removal. The reference application had its own entry points, plugins, and
package manifest; no ROCCKY runtime, workflow, or script referenced it. Existing
agent workflows still use `prompt.md`, so that file and those workflows remain.
The direct launcher is `index.js`. The existing manual bot workflow still
references `../codex-output/roccky-bot/run-bot.sh`, a sibling path not supplied
by the checkout/workflow; it is not a verified launch path. Bundled media paths
and data remain intact.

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

Existing command/alias declarations remain intact. After the ImageTools feature,
offline discovery yielded 129 plugin files, 203 handlers and 486 commands/aliases;
after downloader integration it yields 130 files, 211 handlers, 514 commands/aliases,
and 25 passive events; after the Mindgrasp plugin it yields 131 files, 213
handlers, 551 commands/aliases, and 25 passive events.
`npm run check:plugins` is the authoritative count. The
`ytmp3`/`ytmp4` commands and `yta`/`ytaudio` aliases share one download plugin.

## Dependencies and deployment

Removed direct dependencies: `@hono/node-server`, `hono`, `awesome-phonenumber`, and
`chalk`, after checking runtime source and dynamic loading. `sharp` and
`fluent-ffmpeg` remain because Baileys loads them dynamically for image/video
previews. `fluent-ffmpeg` is deprecated upstream, but replacing it is outside this
maintenance change. Baileys is explicitly pinned to elaina-baileys 1.5.1 at GitHub commit
`10c6b588643fa326bc01647ef44e34e431d799ca` (upgraded 2026-12-26 for `sendA2UIForm`; text audit found no
DONATE_URL/publisher-link insertion in 1.5.1, preinstall only checks
Node >=20, new transitive `@rexxhayanasidev/wangcap-id-bridge` handles
crypto/signal; panel must reinstall dependencies after pull).
Interactive buttons: 1.5.1's relayMessage emits a stripped biz node
(`native_flow_name` only, no `quality_control`) and buttons stopped
rendering live after the upgrade, so `lib/functions/message.js` builds
the 1.4.7-shaped biz node itself (attrs + quality_control, mixed v9)
and passes it via `additionalNodes`; `.daftar` form_message uses the
same builder (native_flow v2 `form_message`) because
`MB.sendA2UIForm` always prepends its stripped biz node and the form
did not render live either, while buttons returned with the legacy node.
That pin is a third-party fork (`@rexxhayanasidev/elaina-baileys`), not upstream
Baileys: it runs with full access to the WhatsApp session keys, so treat every
upgrade as a trust decision — review the fork's diff/changelog, keep the exact
pin (never `latest`), and re-run the offline suite plus a supervised pairing
test before deploying. Run a dependency audit (`bun audit`) periodically and
before releases; a registry failure means "not audited", not "no advisories".
A missing `bun.lock` was generated and a frozen reinstall verified during the
earlier migration. Chromium has its own package and lockfile under
`.github/chromium/`; `playwright-core`, `@sparticuz/chromium` and `tar-fs` are
absent from the bot's root manifest and lockfile. There is one PM2 configuration
using the Node launcher; PM2 itself is pinned in `install.sh` (the only place
it is installed — Docker/Nixpacks rely on the launcher's own supervision plus
the platform restart policy, avoiding double supervision). The Docker image
is multi-stage and runs as the non-root `node` user with read-only code;
state paths (`session/`, `temp/`, `storage/`, database/store files, the
instance lock) are the writable surface and must be mounted for persistence.
Owner `updatesc` downloads only from GitHub over the bounded transport,
extracts to a staging directory, syntax-checks changed files, and applies
with per-file backup and automatic rollback; protected paths (config,
session, database, media, dotfiles) are never overwritten, and traversal or
symlink escapes reject the update. `saveplugin` writes only inside
`plugins/` (realpath-checked, syntax-checked, atomic). Both therefore fail
inside the read-only container by design — update by rebuilding the image.

## Validation and limits

The regression suite covers full plugin loading and aliases, metadata rejection,
failed-reload recovery, command/event permissions, persistence on handler errors,
local database defaults and binary-message round trips, event deduplication and
append storage, interactive reply parsing, quoted sender identity, listener dispatch,
offline launcher/worker startup and shutdown, and local image/sticker/audio/probe processing.
As of the Tahap 3 deployment/documentation pass the suite is 172 tests,
including dispose/reconnect, queue close/timeout, metadata TTL, auto-download
refund, passive moderation, path guard, atomic write, snapshot
quarantine/revision conflict, instance-lock coverage
(`test/resilience.test.js`), and updatesc staging/rollback plus saveplugin
path-guard coverage (`test/owner-updates.test.js`).

The earlier migration was validated with Node 22.12.0 (the minimum), Node
22.23.5, and Bun 1.4.4. The memory/latency audit uses Node 22.23.5 and Bun 1.4.4;
Node runs all 23 tests and Bun runs 22, skipping the Node-specific loader-hook
startup test. Both runtimes load all production
plugins offline. Syntax/literal import/dependency checks, frozen-lockfile install,
old-path searches, and diff whitespace checks are also available via the README
commands. No standalone lint configuration existed in the runtime application;
`npm run check` provides syntax and reference validation without a new dependency.

The Chromium workflow runs the bot checks before installing its isolated browser
package, then runs an offline browser fixture and optional public scrape. It
uploads JSON/PNG artifacts without secrets. ImageTools gallery and downloader
provider tests mock the APIs; live Pinterest/Reddit/Twitter and YouTube
availability is not asserted. YTDownloaderHub reports YouTube mostly paused and
TikTok not live; real-y2mate can gate individual videos through app/DMCA policy.
Live WhatsApp login/reconnect, remote MongoDB/PostgreSQL services, and third-party
AI/downloader API responses still require separate verification. The startup test executes the real launcher and worker with fake Baileys
transport/authentication; it does not certify a live connection. Provider endpoints, credentials,
and upstream availability can still cause individual commands to fail. The large
`DOCS_BAILEYS.md` reference is unchanged; its upstream setup examples do not override
ROCCKY's configuration or runtime requirements. Node 24 remains the recommended
production runtime; the actual tested versions above are stated explicitly.

## Memory and latency audit — November 29, 2026

The checkout still contained ten capitalized source paths despite lowercase
imports: eight modules directly under `lib/`, plus maintenance and scheduler
under `lib/Components/`. On a case-sensitive filesystem these produced 95
literal-import failures. The files now use the canonical lowercase paths already
referenced by the worker, plugins, scripts and tests. No parallel implementation
or compatibility shim was introduced.

Changes target the existing runtime rather than reducing available commands:

| Finding | Applied change |
| --- | --- |
| The global message cap was checked only during periodic maintenance; bursts across chats could exceed it until then. Pruning sorted chats and removed whole chat histories. | An insertion-order index enforces the existing global cap immediately, evicting individual oldest cached messages. Replacement, deletion, expiry and restore maintain the same index. Per-chat caps remain in place. |
| Direct `contacts.set()` mutations could exceed the cap; the proxy also allocated a wrapper on every method lookup and returned the raw Map from `set()`. | Bound methods are reused, insertion enforces the existing contact cap, and chained `set()` calls stay behind the dirty-tracking proxy. |
| A snapshot save loop could serialize/upload again immediately whenever a message changed data during disk/cloud I/O. | Normal flushes save one revision and debounce subsequent mutations. Explicit forced saves wait for their requested revision; shutdown drains outstanding changes. Errors remain dirty and retry later. Atomic replacement and cloud pending markers are retained. |
| Snapshot reads decoded the same local JSON twice; decoding each Buffer created intermediate byte arrays and copies. | Decode local snapshots once and decode Buffers directly. Exact backing storage is still created for typed-array/ArrayBuffer/DataView round trips. |
| AFK state stored the complete serialized message, including methods closing over its socket. | Store only the quote key and original message payload. AFK reasons, timestamps, quoted replies and media payloads are preserved. |
| Prayer timers captured every participating group's full metadata for most of a day. | Timer closures retain only group IDs. |
| The anti-spam Map never removed inactive users. | Lazily expire the three-second windows and cap tracked entries at 10,000, retaining the existing four-message threshold. |
| Every presence type triggered identity lookup, and large updates created a waiting chain outside the message queue. | Only composing/recording updates, the states used by AFK logic, enter one queue task per event. |
| The AI session provider used unbounded `fetch()` and logged entire responses. | Nonce and answer requests use the canonical bounded HTTP transport (`requestTimeout`, `maxDownloadBytes`). Safe error reports replace response dumps, and idle session timers do not keep the process alive. |

The persistent database remains a whole JSON snapshot with users/groups/settings;
the message store remains a separate bounded cache. This avoids an incompatible
storage migration. Large user databases can still incur synchronous JSON encoding
and parsing time, and the cache is bounded by count rather than total bytes. Media
size, provider time, runtime allocator behavior and active commands still affect
RSS. Cache eviction does not remove user accounts, groups, credentials or features.

### Synthetic cache measurement

One isolated Node 22.23.5 process per version, with `--expose-gc`, inserted 24,000
messages into 1,000 chats (24 per chat). Each message had a distinct 8 KiB image
thumbnail and a small media key. The configured limits were 50 messages/chat and
8,000 messages total. Measurements below were taken after three GC/event-loop
turns and before maintenance. The baseline used the original store implementation
with import paths corrected so it could run; no WhatsApp or cloud was contacted.

| Metric | Before | After |
| --- | ---: | ---: |
| Messages retained before maintenance | 24,000 | 8,000 |
| Additional ArrayBuffer storage | 187.68 MiB | 62.57 MiB |
| Additional JS heap | 11.83 MiB | 4.70 MiB |
| Additional RSS | 208.85 MiB | 157.03 MiB |
| Total insertion time | 122 ms | 151 ms |
| One subsequent prune | 5.40 ms | 1.41 ms |

Immediate eviction trades a small insertion cost for a bounded live cache and
less maintenance work. These are single-run synthetic observations, not a claim
of a fixed RAM reduction or response-time improvement for a live bot. RSS does
not fall proportionally to retained buffers because runtimes can keep freed pages.

### Audit verification

Executed `bun install --frozen-lockfile`, `npm run check`, `npm run check:plugins`,
`npm test`, `bun scripts/check-plugins.mjs`, and
`bun test test/architecture.test.js test/media.test.js test/persistence.test.js test/memory.test.js`.
The new tests cover insertion/restore caps, replacement/deletion/expiry, malformed
store import protection, flush batching and shutdown races, forced saves during
active writes, binary types and offsets, cloud pending-marker recovery using a
fake cloud, AFK quote retention, presence batching, anti-spam windows and bounded
AI transport using mocked responses. FFmpeg/ffprobe were installed in the test
environment after the initial media check reported `ENOENT`; no npm dependency
or lockfile change was required. Final source/path checks and `git diff --check`
cover the renamed and newly added files. Live WhatsApp behavior, remote database
availability and real AI/provider responses still require integration validation.

## Limit dan progres pengguna

`lib/user-progression.js` menjadi pusat perhitungan jatah, migrasi field EXP/level,
reset tanggal lokal, biaya kategori, dan cache resolusi undangan grup utama.
Listener menghitung EXP sesudah pemeriksaan mode/izin chat dan menerapkan biaya
command sesudah pemeriksaan izin plugin. Metadata biaya eksplisit tetap diutamakan.
Maintenance menjadwalkan batas tanggal dari helper `getNextMidnight()` yang aman
terhadap DST; setiap akses saldo juga mengejar reset yang terlewat. Field tanggal
reset disimpan per pengguna agar operasi bersamaan tidak mengisi saldo dua kali.
Transfer memvalidasi lalu mengubah kedua saldo tanpa await di antara mutasi,
kemudian menandai database dirty sebelum mengirim balasan.

Premium mengubah jatah sebesar 4x dengan tambahan selisih saat aktivasi pertama;
perpanjangan tidak menggandakan saldo. Kedaluwarsa membatasi saldo ke jatah biasa
tanpa mengisi ulang saldo yang sudah habis. Izin owner/partner dan semua alias
lama dipertahankan. Handler manipulasi saldo digunakan bersama command partner
lama dan command owner baru; tidak ada dispatcher atau penyimpanan paralel.
`test/user-progression.test.js` menguji reset/DST, premium, claim, transfer, biaya,
bonus EXP, cache undangan, dan tombol ucapan memakai socket palsu.

`lib/premium.js` adalah pusat paket/status/grant/revoke premium: permanen adalah
`premiumExpiry` sangat jauh (9999) agar jalur lama `premiumExpiry > now` (limit,
listener, amrender) tetap mengenalinya, sementara tampilan dan scheduler
memperlakuannya sebagai permanen. Harga paket, info pembayaran, dan permintaan
pembelian pending (`.buyprem`, cooldown anti-spam, ditutup saat `.addprem`/
`.+premium` mengaktifkan) tersimpan di `setting.premiumStore`. Profile
(`plugins/user-info/profile.js`) hanya menampilkan metadata aman (mention untuk
pengguna lain, nomor sendiri tersamar, tanpa JID/LID/sesi) dengan tombol
interaktif + fallback teks; `createdAt` hanya diisi untuk record baru dan
`lastActiveAt` diperbarui listener, pengguna lama tanpa `createdAt` tampil `-`.
Scheduler existing memberi pengingat premium <=3 hari dan saat berakhir
(sekali per masa lewat `_notifiedPremium`, direset saat grant/revoke).
`test/premium-profile.test.js` menguji profile aman, buyprem/pending/cooldown,
owner/partner grant-revoke, permanen, dan harga setting.
