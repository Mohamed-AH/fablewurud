/**
 * Lightweight user-agent based bot/crawler detection.
 *
 * Used to keep bots out of the play/download analytics counters. The audio and
 * PDF files still serve to everyone (bot or not) — this only gates the vanity
 * `$inc` on playCount/downloadCount so the numbers reflect humans.
 *
 * Why this exists: the download button is a plain crawlable `<a href="/download/:id">`,
 * and GET /download/:id increments downloadCount on the 302 redirect with no
 * interaction required. Crawlers following that anchor inflated downloadCount to
 * ~70-80x the real figure while playCount (JS-only, via /stream) stayed low.
 *
 * Deliberately conservative: a false "bot" only drops one analytics tick, never
 * blocks a real download. We err toward NOT counting when the request looks
 * automated (known crawler UA, generic HTTP-client UA, or no UA at all).
 */

// Known crawlers + generic automated-client signatures + a missing-UA catch.
// One case-insensitive regex; order doesn't matter (first match wins the test).
const BOT_UA_PATTERN = new RegExp([
  // Generic crawler tokens
  'bot', 'crawl', 'spider', 'slurp',
  // Search / AI / SEO crawlers seen in this site's logs + robots.txt blocklist
  'googlebot', 'bingbot', 'applebot', 'yandex', 'baiduspider', 'duckduckbot',
  'bytespider', 'ccbot', 'gptbot', 'claudebot', 'perplexitybot', 'amazonbot',
  'ahrefs', 'semrush', 'mj12', 'dotbot', 'dataforseo', 'petalbot', 'sogou',
  'facebookexternalhit', 'facebot', 'meta-externalagent', 'telegrambot',
  'whatsapp', 'twitterbot', 'linkedinbot', 'embedly', 'quora', 'pinterest',
  'archive\\.org', 'ia_archiver', 'imagesift', 'diffbot', 'omgili',
  // Generic HTTP clients / scripts (not real browsers)
  'python-requests', 'python-urllib', 'aiohttp', 'httpx', 'curl', 'wget',
  'libwww', 'go-http-client', 'java/', 'okhttp', 'axios', 'node-fetch',
  'scrapy', 'headlesschrome', 'phantomjs', 'puppeteer', 'playwright',
  'lighthouse', 'pingdom', 'uptimerobot', 'statuscake', 'monitor'
].join('|'), 'i');

/**
 * True if the request's User-Agent looks like a bot, crawler, or automated
 * HTTP client (or is missing entirely). Real browsers always send a UA and
 * none of them match the patterns above.
 *
 * @param {import('express').Request|{headers?:object,get?:Function}} req
 * @returns {boolean}
 */
function isBotRequest(req) {
  if (!req) return false;
  let ua = '';
  try {
    ua = (typeof req.get === 'function' ? req.get('user-agent') : null)
      || (req.headers && (req.headers['user-agent'] || req.headers['User-Agent']))
      || '';
  } catch (_) {
    ua = '';
  }
  ua = String(ua).trim();
  if (!ua) return true;               // no UA → treat as bot/script
  return BOT_UA_PATTERN.test(ua);
}

module.exports = { isBotRequest, BOT_UA_PATTERN };
