#!/usr/bin/env node
/**
 * Migrate stored R2 public URLs from the bucket's *.r2.dev host to a custom
 * domain (e.g. https://cdn.rasmihassan.com), after you connect the custom
 * domain to the R2 bucket in Cloudflare.
 *
 * Scope (one R2 bucket holds all of it): rewrites the HOST of
 *   - Lecture.audioUrl      (Hasan + Najmi audio)
 *   - Publication.fileUrl   (Najmi PDFs)
 * ONLY when the value is an `https://<...>.r2.dev/...` URL. The object key (the
 * path) is preserved exactly, incl. the `pdf/` prefix. **OCI URLs
 * (objectstorage...oraclecloud.com) and anything else are left untouched.**
 *
 * This is optional: the app already recognises both hosts (utils/r2Storage.js),
 * so old r2.dev URLs keep working. Running this just makes the DB consistent
 * with the new domain (and lets you retire the r2.dev URL later).
 *
 * SAFETY: dry-run by default — prints counts + before/after samples and writes
 * nothing. Pass --apply to write. Take a DB backup first. Writes the MAIN DB.
 *
 * Usage:
 *   node scripts/migrate-r2-urls.js --to https://cdn.rasmihassan.com
 *   node scripts/migrate-r2-urls.js --to https://cdn.rasmihassan.com --apply
 *   node scripts/migrate-r2-urls.js --env .env.production --to https://cdn.rasmihassan.com --apply
 *   (if --to is omitted it falls back to R2_PUBLIC_URL, when that's not an r2.dev host)
 */

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i !== -1 ? args[i + 1] : undefined; };
const envPath = argVal('--env') || '.env';
require('dotenv').config({ path: envPath });

const APPLY = args.includes('--apply');
const R2_DEV_RE = /^https:\/\/[^/]+\.r2\.dev/i;

// Target base (no trailing slash). From --to, else R2_PUBLIC_URL if it isn't r2.dev.
let TO = (argVal('--to') || process.env.R2_PUBLIC_URL || '').replace(/\/+$/, '');

const mongoose = require('mongoose');
const Lecture = require('../models/Lecture');
const Publication = require('../models/Publication');

const line = (c = '═') => c.repeat(64);
const rewrite = (url) => url.replace(R2_DEV_RE, TO);

async function migrateField(Model, field, label) {
  const q = { [field]: { $regex: '^https://[^/]+\\.r2\\.dev', $options: 'i' } };
  const docs = await Model.find(q).select(`_id ${field}`).lean();
  console.log(`\n  ${label}: ${docs.length} doc(s) with an r2.dev ${field}`);

  // Sanity: show the distinct old host(s) — should normally be exactly one.
  const hosts = [...new Set(docs.map(d => { try { return new URL(d[field]).host; } catch { return '?'; } }))];
  if (hosts.length) console.log(`    old host(s): ${hosts.join(', ')}`);

  docs.slice(0, 3).forEach(d => {
    console.log(`    e.g.  ${d[field]}`);
    console.log(`      ->  ${rewrite(d[field])}`);
  });

  if (!APPLY || docs.length === 0) return docs.length;

  const ops = docs.map(d => ({
    updateOne: { filter: { _id: d._id }, update: { $set: { [field]: rewrite(d[field]) } } }
  }));
  let modified = 0;
  for (let i = 0; i < ops.length; i += 500) {
    const res = await Model.bulkWrite(ops.slice(i, i + 500), { ordered: false });
    modified += res.modifiedCount || 0;
  }
  console.log(`    ✓ modified ${modified}`);
  return docs.length;
}

async function main() {
  console.log(line());
  console.log('  MIGRATE R2 URLS  (*.r2.dev  ->  custom domain)');
  console.log(line());
  console.log(`\n  Mode: ${APPLY ? 'APPLY (will write)' : 'DRY RUN (no writes)'}`);
  console.log(`  Env:  ${envPath}`);
  console.log(`  To:   ${TO || '(none)'}`);

  if (!TO) { console.error('\n  ✗ No target. Pass --to https://cdn.yourdomain or set R2_PUBLIC_URL. Aborting.'); process.exit(1); }
  if (R2_DEV_RE.test(TO + '/')) { console.error('\n  ✗ --to looks like an r2.dev host; give the custom domain. Aborting.'); process.exit(1); }
  if (!/^https:\/\//i.test(TO)) { console.error('\n  ✗ --to must start with https://. Aborting.'); process.exit(1); }
  if (!process.env.MONGODB_URI) { console.error('\n  ✗ MONGODB_URI not set (check --env). Aborting.'); process.exit(1); }

  await mongoose.connect(process.env.MONGODB_URI);
  console.log('\n  Connected to MongoDB (MAIN)');

  const a = await migrateField(Lecture, 'audioUrl', 'Lecture.audioUrl');
  const b = await migrateField(Publication, 'fileUrl', 'Publication.fileUrl');

  console.log('\n' + line());
  if (APPLY) console.log(`  ✓ Done. Rewrote r2.dev host on ${a} lecture(s) + ${b} publication(s).`);
  else console.log(`  DRY RUN — nothing written. ${a} lecture(s) + ${b} publication(s) would change.\n  Re-run with --apply to write.`);
  console.log(line());

  await mongoose.disconnect();
}

main().catch(err => { console.error('\n  ✗ Error:', err.message); process.exit(1); });
