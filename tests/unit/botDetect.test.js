const { isBotRequest } = require('../../utils/botDetect');

const mk = (ua) => (ua === undefined ? { headers: {} } : { headers: { 'user-agent': ua } });

describe('isBotRequest', () => {
  test('real desktop browser is not a bot', () => {
    expect(isBotRequest(mk(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
    ))).toBe(false);
  });

  test('real mobile browser is not a bot', () => {
    expect(isBotRequest(mk(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    ))).toBe(false);
    expect(isBotRequest(mk(
      'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'
    ))).toBe(false);
  });

  test('missing or empty user-agent is treated as a bot', () => {
    expect(isBotRequest(mk(undefined))).toBe(true);
    expect(isBotRequest(mk(''))).toBe(true);
    expect(isBotRequest(mk('   '))).toBe(true);
  });

  test('null/undefined request is safe (not a bot)', () => {
    expect(isBotRequest(null)).toBe(false);
    expect(isBotRequest(undefined)).toBe(false);
  });

  test.each([
    'Googlebot/2.1 (+http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'Mozilla/5.0 (compatible; Applebot/0.1; +http://www.apple.com/go/applebot)',
    'Bytespider',
    'CCBot/2.0 (https://commoncrawl.org/faq/)',
    'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'TelegramBot (like TwitterBot)',
    'python-requests/2.31.0',
    'curl/8.4.0',
    'Wget/1.21.3',
    'Go-http-client/2.0',
    'okhttp/4.9.3',
    'axios/1.6.0',
    'Scrapy/2.11 (+https://scrapy.org)',
    'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0',
  ])('bot/crawler/script UA is detected: %s', (ua) => {
    expect(isBotRequest(mk(ua))).toBe(true);
  });

  test('works with express-style req.get()', () => {
    const req = { get: (h) => (h.toLowerCase() === 'user-agent' ? 'Googlebot/2.1' : null), headers: {} };
    expect(isBotRequest(req)).toBe(true);
  });
});
