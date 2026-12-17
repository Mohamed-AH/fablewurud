/**
 * Dual-host recognition for R2 public URLs (custom domain + legacy r2.dev).
 * Guards the custom-domain migration: old r2.dev rows must still presign after
 * R2_PUBLIC_URL is switched to a custom domain, and OCI URLs must never match.
 */
const { isR2Url, r2KeyFromPublicUrl } = require('../../utils/r2Storage');

const CUSTOM = 'https://cdn.rasmihassan.com';
const DEV = 'https://pub-abc123.r2.dev';
const OCI = 'https://objectstorage.me-jeddah-1.oraclecloud.com/n/x/b/y/o/file.mp3';

describe('r2Storage dual-host URL helpers', () => {
  const saved = process.env.R2_PUBLIC_URL;
  afterAll(() => { process.env.R2_PUBLIC_URL = saved; });

  describe('with R2_PUBLIC_URL = custom domain (post-switch)', () => {
    beforeEach(() => { process.env.R2_PUBLIC_URL = CUSTOM; });

    test('recognizes custom-domain URLs and extracts the key', () => {
      expect(isR2Url(`${CUSTOM}/18Fiqh.m4a`)).toBe(true);
      expect(r2KeyFromPublicUrl(`${CUSTOM}/18Fiqh.m4a`)).toBe('18Fiqh.m4a');
    });

    test('STILL recognizes legacy r2.dev URLs (same bucket) and extracts the key', () => {
      expect(isR2Url(`${DEV}/18Fiqh.m4a`)).toBe(true);
      expect(r2KeyFromPublicUrl(`${DEV}/18Fiqh.m4a`)).toBe('18Fiqh.m4a');
    });

    test('decodes percent-encoded keys incl. the pdf/ prefix', () => {
      expect(r2KeyFromPublicUrl(`${DEV}/pdf/book%20one.pdf`)).toBe('pdf/book one.pdf');
      expect(r2KeyFromPublicUrl(`${CUSTOM}/pdf/book%20one.pdf`)).toBe('pdf/book one.pdf');
    });

    test('does NOT match OCI or unrelated URLs', () => {
      expect(isR2Url(OCI)).toBe(false);
      expect(r2KeyFromPublicUrl(OCI)).toBeNull();
      expect(isR2Url('https://example.com/x.mp3')).toBe(false);
    });

    test('handles empty / nullish input safely', () => {
      expect(isR2Url('')).toBe(false);
      expect(isR2Url(null)).toBe(false);
      expect(r2KeyFromPublicUrl(null)).toBeNull();
    });
  });

  describe('with R2_PUBLIC_URL = r2.dev (pre-switch)', () => {
    beforeEach(() => { process.env.R2_PUBLIC_URL = DEV; });

    test('recognizes r2.dev, rejects OCI', () => {
      expect(isR2Url(`${DEV}/a.m4a`)).toBe(true);
      expect(r2KeyFromPublicUrl(`${DEV}/a.m4a`)).toBe('a.m4a');
      expect(isR2Url(OCI)).toBe(false);
    });
  });
});
