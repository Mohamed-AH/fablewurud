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
const URL_SIZE_LIMIT = 20 * 1024 * 1024; // Bot API send-by-URL cap (20 MB)
const CAPTION_LIMIT = 1024;              // Bot API audio-caption cap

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

  // Phase 1 is send-by-URL only (≤20 MB). Detect oversize up front.
  const size = await remoteSize(audioUrl);
  if (size && size > URL_SIZE_LIMIT) {
    return {
      ok: false, tooLarge: true, size,
      error: `Audio is ${(size / 1048576).toFixed(1)} MB — over Telegram's 20 MB send-by-URL limit. Large-file upload is a later phase.`
    };
  }

  const body = { chat_id: channel, audio: audioUrl, caption: caption || '' };
  if (title) body.title = String(title).slice(0, 64);
  if (performer) body.performer = String(performer).slice(0, 64);
  if (duration && duration > 0) body.duration = Math.round(duration);

  let resp, data;
  try {
    resp = await fetch(`${TG_API}/bot${token}/sendAudio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    data = await resp.json().catch(() => null);
  } catch (err) {
    return { ok: false, error: `Could not reach Telegram: ${err.message}` };
  }

  if (!data || !data.ok) {
    const desc = (data && data.description) || `HTTP ${resp && resp.status}`;
    return { ok: false, error: `Telegram rejected the post: ${desc}` };
  }
  return { ok: true, messageId: data.result.message_id };
}

module.exports = { postLectureAudio, isConfigured, messageLink, CAPTION_LIMIT };
