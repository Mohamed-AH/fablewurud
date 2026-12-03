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

const { fmtDuration, DURATION_PLACEHOLDER } = require('./telegramCaption');

const TG_API = 'https://api.telegram.org';
const URL_SIZE_LIMIT = 20 * 1024 * 1024;    // Telegram's URL-fetch cap (20 MB)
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
 *
 * Delivery is ZERO-EGRESS by default: Telegram fetches the file straight from R2
 * via a short-lived presigned URL that forces an audio Content-Type (so it
 * renders as an audio player, not a document — the public URL may serve
 * octet-stream on old imports). The server only streams the bytes itself (which
 * costs Render egress) for files Telegram can't fetch by URL: non-R2 (OCI) files
 * or anything over the 20 MB URL-fetch limit. Either way Telegram extracts the
 * real duration and returns it, which we use to fill the caption's {المدة}
 * placeholder and backfill the lecture.
 *
 * @returns {Promise<{ok:boolean, messageId?:number, extractedDuration?:number, captionEdited?:boolean, error?:string, tooLarge?:boolean, size?:number}>}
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

  // Refuse up front anything over the Bot API's 50 MB upload cap.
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
    // Prefer zero-egress delivery (Telegram fetches from R2 via a presigned URL).
    // Fall back to streaming the bytes only when that's not possible.
    const presigned = (!size || size <= URL_SIZE_LIMIT)
      ? await presignedAudioUrl(audioUrl)
      : null;

    let data;
    if (presigned) {
      let resp = await sendByUrl(endpoint, channel, presigned, caption, meta);
      data = await resp.json().catch(() => null);
      // Unknown-size file that turned out too big for a URL fetch → upload instead.
      if (data && !data.ok && /too big|too large/i.test(data.description || '')) {
        resp = await sendByUpload(endpoint, channel, audioUrl, caption, meta);
        data = await resp.json().catch(() => null);
      }
    } else {
      const resp = await sendByUpload(endpoint, channel, audioUrl, caption, meta);
      data = await resp.json().catch(() => null);
    }

    if (!data || !data.ok) {
      const desc = (data && data.description) || 'unknown error';
      return { ok: false, error: `Telegram rejected the post: ${desc}` };
    }
    const result = data.result;
    const messageId = result.message_id;
    // Duration Telegram extracted from the uploaded audio (seconds).
    const extractedDuration = (result.audio && result.audio.duration) ? result.audio.duration : null;

    // Post-publish caption edit (best-effort — the post already succeeded):
    //   (a) fill the {المدة} placeholder from the extracted duration;
    //   (b) deep-link the "listen via Telegram" box to THIS post.
    let finalCaption = caption || '';
    if (extractedDuration && finalCaption.includes(DURATION_PLACEHOLDER)) {
      finalCaption = finalCaption.split(DURATION_PLACEHOLDER).join(fmtDuration(extractedDuration));
    }
    const self = messageLink(messageId);
    if (self && channel.startsWith('@')) {
      const channelUrl = `https://t.me/${channel.slice(1)}`;
      const re = new RegExp(channelUrl.replace(/[.]/g, '\\.') + '(?!/)', 'g');
      if (re.test(finalCaption)) finalCaption = finalCaption.replace(re, self);
    }

    let captionEdited = false;
    if (finalCaption !== (caption || '') && [...finalCaption].length <= CAPTION_LIMIT) {
      captionEdited = await editMessageCaption(token, channel, messageId, finalCaption);
    }

    return { ok: true, messageId, extractedDuration, captionEdited };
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

/** Zero-egress path: hand Telegram a URL (a presigned R2 URL); it fetches the file itself. */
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

/**
 * Short-lived presigned R2 URL for the lecture's audio that forces an audio
 * Content-Type, so Telegram renders an audio player and fetches straight from
 * R2 (no bytes through the server). Returns null for non-R2 files (then we
 * upload) or if R2/presigning isn't available.
 */
async function presignedAudioUrl(audioUrl) {
  try {
    const r2 = require('./r2Storage');
    if (!r2.isR2Url || !r2.isR2Url(audioUrl)) return null;
    const key = r2.r2KeyFromPublicUrl(audioUrl);
    if (!key) return null;
    const { name, type } = audioFileMeta(audioUrl, null);
    return await r2.createR2PresignedUrl(key, 3600, {
      responseContentType: type,
      responseContentDisposition: `inline; filename="${encodeURIComponent(name)}"`
    });
  } catch (_) {
    return null; // R2 not configured / presign failed → fall back to upload
  }
}

/** Download the file (≤50 MB by the size check) and upload the bytes with an explicit audio MIME. */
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
