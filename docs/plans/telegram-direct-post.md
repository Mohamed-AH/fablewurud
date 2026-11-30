# Direct "Post to Telegram" from Admin

**Status:** Planned 2026-11-30 — approved direction, not yet built.
**Goal:** Turn the existing one-click **📋 TG copy** aid on `/admin/manage` into a true **📤 Post to Telegram** button that publishes the audio file **and** its generated caption to the channel in one step (with a preview/edit stage), instead of copy-paste + manual upload.
**Branch:** restart from latest `main` as `claude/comprehensive-code-audit-mf1wc8` when building (prior PR merged).

---

## Viability summary (confirmed)

Feasible and small. The three ingredients already exist: the Telegram **bot token** in env (contact-form bot, reused), the caption generator **`utils/telegramCaption.js`**, and each lecture's **public R2 audio URL** in the DB. Telegram fetches the audio from that URL itself.

- **Caption fits.** Measured current output: **lesson 595 chars, khutba 574** — well under Telegram's **1024-char** audio-caption limit. Posts as a single audio message with the full text as caption, exactly like the manual flow. (If a future caption exceeds 1024, fall back to audio + a follow-up `sendMessage`.)
- **Duration** is captured at upload, so `sendAudio`'s player shows the correct length.

### Owner-approved decisions
- **Reuse the contact-form bot** (rarely used) — no dedicated bot.
- **Single channel, no Najmi channel.** Target = **`@daririhasan`** (public username; confirmed correct). Stored as env `TELEGRAM_CHANNEL_ID=@daririhasan`. (Public username works directly as the Bot API `chat_id`; numeric `-100…` id not needed.)
- **Preview + edit before posting** — some posts need small manual tweaks, and it guards against accidental one-click posts to a public channel.
- **Auto-edit self-link** = nice-to-have (Phase 3).

---

## One-time owner setup (prerequisites — before/at build time)
1. Channel → **Administrators → Add Admin → <contact-form bot>**, enable **Post Messages only**. Leave everything else off (Delete Messages, Add Subscribers, Ban, Change Info, Manage Admins, Stories…). Add **Edit Messages** later only for Phase 3 (auto self-link).
2. Confirm the bot token is present in Render env (already used by the contact form).
3. Set env `TELEGRAM_CHANNEL_ID=@daririhasan`.

### Safety note (adding the bot as admin)
Granular perms + fully reversible. With **Post Messages** only, the worst case is an unwanted post/edit — both reversible (delete post, revoke bot); not destructive. A bot admin **cannot** delete the channel, transfer/remove ownership, rename it, or promote admins — only the creator can. Revoke anytime. The one real risk: reusing the contact-form bot means **that token also gains channel-posting power** — mitigated by keeping it a secret in env and rotating via BotFather if ever exposed.

---

## Architecture

- **Trigger:** on `/admin/manage`, a **📤 Post to Telegram** button per lecture row (beside the existing 📋 TG copy). Disabled/▸ "✓ Posted" once a lecture has been posted.
- **Preview modal:** opens with the generated caption in an **editable textarea**, plus the audio filename + size and the target channel (`@daririhasan`) shown for confirmation. Admin edits text if needed → **Confirm & Post**.
- **Route:** `POST /admin/lectures/:id/post-to-telegram` (`isAdmin`, rate-limited). Accepts the **confirmed caption text** from the client (honors manual edits), re-reads the lecture server-side for the audio URL/size/metadata.
- **Telegram helper:** `sendAudio` to `TELEGRAM_CHANNEL_ID` with `audio` = R2 URL (or uploaded bytes, see size tiers), `caption`, and metadata `title`/`performer`/`duration`/`parse_mode` (none — plain text). Returns `message_id`.
- **Posted-state:** new Lecture fields `telegram: { posted: Boolean, messageId: Number, postedAt: Date }` (additive, non-breaking). Button reflects state; blocks double-post.
- **Error surfacing:** bot-not-admin, file too big, R2 fetch failure, network → shown on the admin page (mirror the existing upload-error pattern) + `captureException`.

### File-size tiers (the main real constraint)
Bot API limits: **by URL ≤ 20 MB**, **by multipart upload ≤ 50 MB**, beyond that needs a self-hosted Bot API server (≤2 GB).
- **≤ 20 MB:** pass the R2 URL directly (simplest; Telegram fetches it). At 32 kbps that's up to ~1.5 h.
- **20–50 MB:** server streams the file from R2 and uploads bytes (multipart). Heavier on Render Hobby but fine when streamed.
- **> 50 MB:** skip with a clear message (rare if audio is optimized; self-hosted Bot API server is out of scope).
The route probes `Content-Length` (HEAD on the R2 URL) and auto-selects URL vs upload.

---

## Phased build (each independently shippable)

**Phase 1 — Preview + post (≤20 MB via URL)** ☐
- Lecture `telegram` subdoc; admin route; preview modal with editable caption; `sendAudio` by URL; posted-state + button states; error surfacing; `TELEGRAM_CHANNEL_ID` env + validation.
- Covers the common case (optimized lectures ≤20 MB).

**Phase 2 — Large-file upload fallback (20–50 MB)** ✅ (2026-11-30)
- HEAD probe for size; ≤20 MB send-by-URL, 20–50 MB download from R2 + multipart upload (`sendByUpload`, global `FormData`/`Blob`, no deps), >50 MB refused (`tooLarge`). Filename/MIME via `audioFileMeta`.

**Phase 3 — Auto-edit self-link** ✅ (2026-11-30)
- After posting, `editMessageCaption` rewrites the "listen via Telegram" box's bare channel URL to the post's own `t.me/<channel>/<message_id>` link (regex `https://t.me/<ch>(?!/)`; WhatsApp/site links untouched). Best-effort (`selfLinked`); needs the bot's **Edit Messages** right (granted 2026-11-30).

**Out of scope:** PDFs/publications (`sendDocument` later); Najmi channel; scheduling/auto-posting (manual button only).

---

## Decisions still open (non-blocking)
- Exact placement/label of the button and whether "✓ Posted" should also show the `t.me` link once known.
- Whether to allow re-posting (e.g. after a correction) — default: block double-post, with an explicit "post again" override.
