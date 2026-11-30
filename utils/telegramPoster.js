/**
 * Telegram channel poster (admin "Post to Telegram" button).
 *
 * Phase 1: posts a lecture's audio to the channel via the Bot API `sendAudio`
 * method, passing the lecture's public R2/OCI audio URL so Telegram fetches the
 * file itself (no bytes through our server). This works for files up to 20 MB —
 * the Bot API's send-by-URL limit. Larger files (up to 50 MB via multipart
 * upload) are a later phase; here we detect them and return a clear message
 * instead of a cryptic Telegram error.
 *
 * Reuses the existing contact-form bot (TELEGRAM_BOT_TOKEN). Target channel is
 * TELEGRAM_CHANNEL_ID (a public @username, e.g. @daririhasan, or a -100… id).
 * The bot must be an admin of the channel with "Post Messages" rights.
 *
 * Posts to a channel are attributed to the channel itself, not to the bot
 * (unless the channel has "Sign messages" enabled).
 */

const TG_API = 'https://api.telegram.org';
const URL_SIZE_LIMIT = 20 * 1024 * 1024;    // Bot API send-by-URL cap (20 MB)
const UPLOAD_SIZE_LIMIT = 50 * 1024 * 1024; // Bot API multipart-upload cap (50 MB)
const CAPTION_LIMIT = 1024;                 // Bot API audio-caption cap

/** True when both the bot token and the target channel are configured. */
function isConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHANNEL_ID);
}

/** Public t.me link for a posted message, when the channel is a @username. */
function messageLink(messageId) {
  const ch = process.env.TELEGRAM_CHANNEL_ID || '';
  return ch.startsWith('@') && messageId
    ? `https://t.me/${ch.slice(1)}/${messageId}`
    : null;
}

/** HEAD the audio URL to learn its size (null if the server doesn't report it). */
async function remoteSize(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', redirect: 'follow' });
    const len = r.headers.get('content-length');
    return len ? parseInt(len, 10) : null;
  } catch (_) {
    return null; // couldn't probe — let Telegram decide
  }
}

/**
 * Post a lecture's audio + caption to the channel.
 * @returns {Promise<{ok:boolean, messageId?:number, error?:string, tooLarge?:boolean, size?:number}>}
 */
async function postLectureAudio({ audioUrl, caption, title, performer, duration }) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const channel = process.env.TELEGRAM_CHANNEL_ID;
  if (!token || !channel) {
    return { ok: false, error: 'Telegram posting is not configured (TELEGRAM_BOT_TOKEN / TELEGRAM_CHANNEL_ID).' };
  }
  if (!audioUrl) {
    return { ok: false, error: 'This lecture has no audio URL to post.' };
  }
  if (caption && [...caption].length > CAPTION_LIMIT) {
    return { ok: false, error: `Caption is ${[...caption].length} chars; Telegram's limit is ${CAPTION_LIMIT}. Trim it in the preview.` };
  }

  // Choose the delivery method by file size:
  //   ≤20 MB (or unknown) → send-by-URL (Telegram fetches it; cheapest)
  //   20–50 MB            → download from storage + multipart upload the bytes
  //   >50 MB              → refuse (Bot API hard cap; needs a self-hosted API server)
  const size = await remoteSize(audioUrl);
  if (size && size > UPLOAD_SIZE_LIMIT) {
    return {
      ok: false, tooLarge: true, size,
      error: `Audio is ${(size / 1048576).toFixed(1)} MB — over Telegram's 50 MB bot limit. Can't post this file directly.`
    };
  }

  const endpoint = `${TG_API}/bot${token}/sendAudio`;
  const meta = {
    title: title ? String(title).slice(0, 64) : undefined,
    performer: performer ? String(performer).slice(0, 64) : undefined,
    duration: (duration && duration > 0) ? Math.round(duration) : undefined
  };

  try {
    const resp = (size && size > URL_SIZE_LIMIT)
      ? await sendByUpload(endpoint, channel, audioUrl, caption, meta)
      : await sendByUrl(endpoint, channel, audioUrl, caption, meta);
    const data = await resp.json().catch(() => null);
    if (!data || !data.ok) {
      const desc = (data && data.description) || `HTTP ${resp.status}`;
      return { ok: false, error: `Telegram rejected the post: ${desc}` };
    }
    const messageId = data.result.message_id;

    // Phase 3: now that the post exists, deep-link the "listen via Telegram"
    // box to THIS post (t.me/<channel>/<id>) instead of the generic channel
    // link. Best-effort — the post already succeeded, so a failed edit is not
    // fatal. Needs the bot's "Edit Messages" right and a @username channel.
    let selfLinked = false;
    const self = messageLink(messageId);
    if (self && channel.startsWith('@') && caption) {
      const channelUrl = `https://t.me/${channel.slice(1)}`;
      // Replace the bare channel URL (not one already followed by /<id>).
      const re = new RegExp(channelUrl.replace(/[.]/g, '\\.') + '(?!/)', 'g');
      if (re.test(caption)) {
        const newCaption = caption.replace(re, self);
        if (newCaption !== caption && [...newCaption].length <= CAPTION_LIMIT) {
          selfLinked = await editMessageCaption(token, channel, messageId, newCaption);
        }
      }
    }

    return { ok: true, messageId, selfLinked };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

/** Edit a posted message's caption. Returns true on success, false otherwise (best-effort). */
async function editMessageCaption(token, channel, messageId, caption) {
  try {
    const resp = await fetch(`${TG_API}/bot${token}/editMessageCaption`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: channel, message_id: messageId, caption })
    });
    const data = await resp.json().catch(() => null);
    return !!(data && data.ok);
  } catch (_) {
    return false;
  }
}

/** ≤20 MB path: hand Telegram the URL as JSON; it fetches the file. */
function sendByUrl(endpoint, channel, audioUrl, caption, meta) {
  const body = { chat_id: channel, audio: audioUrl, caption: caption || '' };
  if (meta.title) body.title = meta.title;
  if (meta.performer) body.performer = meta.performer;
  if (meta.duration) body.duration = meta.duration;
  return fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

/** 20–50 MB path: download the file (bounded by the size check) and upload the bytes. */
async function sendByUpload(endpoint, channel, audioUrl, caption, meta) {
  let fileResp;
  try {
    fileResp = await fetch(audioUrl, { redirect: 'follow' });
  } catch (err) {
    throw new Error(`Could not fetch the audio from storage: ${err.message}`);
  }
  if (!fileResp.ok) throw new Error(`Audio fetch from storage failed (HTTP ${fileResp.status}).`);
  const buf = Buffer.from(await fileResp.arrayBuffer());

  const { name, type } = audioFileMeta(audioUrl, fileResp.headers.get('content-type'));
  const form = new FormData();
  form.append('chat_id', channel);
  form.append('caption', caption || '');
  if (meta.title) form.append('title', meta.title);
  if (meta.performer) form.append('performer', meta.performer);
  if (meta.duration) form.append('duration', String(meta.duration));
  form.append('audio', new Blob([buf], { type }), name);

  // No Content-Type header — fetch sets the multipart boundary itself.
  return fetch(endpoint, { method: 'POST', body: form });
}

/** Derive a filename + MIME type for the upload (Telegram keys format off these). */
function audioFileMeta(url, headerType) {
  let base = 'audio.mp3';
  try {
    base = (decodeURIComponent(new URL(url).pathname).split('/').pop()) || base;
  } catch (_) { /* keep default */ }
  const ext = (base.split('.').pop() || '').toLowerCase();
  const byExt = {
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
    ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav',
    flac: 'audio/flac', webm: 'audio/webm'
  };
  if (!base.includes('.')) base += '.mp3';
  return { name: base, type: byExt[ext] || headerType || 'audio/mpeg' };
}

module.exports = { postLectureAudio, isConfigured, messageLink, CAPTION_LIMIT };
