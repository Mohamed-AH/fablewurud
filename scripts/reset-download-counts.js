#!/usr/bin/env node
/**
 * Reset inflated Lecture downloadCount to 0.
 *
 * WHY: GET /download/:id incremented downloadCount on every request (including
 * crawlers following the plain <a href="/download/:id"> anchor), with no bot
 * filter — so the stored totals are ~70-80x the real figure (e.g. 156k/109k
 * "downloads" against a few hundred real plays). Going forward the counter is
 * bot-filtered (utils/botDetect.js), but the already-accumulated garbage stays
 * in the DB until cleared. This script clears it.
 *
 * Scope: ONLY Lecture.downloadCount. playCount is left untouched (it was
 * JS-only via /stream and is genuine). Publication.downloadCount is left
 * untouched too (pass --publications to include it).
 *
 * SAFETY: dry-run by default. Prints the current totals + top offenders and
 * exits WITHOUT writing. Pass --apply to actually reset.
 *
 * Usage:
 *   node scripts/reset-download-counts.js                 # dry run (no writes)
 *   node scripts/reset-download-counts.js --apply         # reset Lecture.downloadCount -> 0
 *   node scripts/reset-download-counts.js --apply --publications  # also reset Publication.downloadCount
 *   node scripts/reset-download-counts.js --env .env.production --apply
 *
 * This writes to the MAIN DB (MONGODB_URI). Take a backup first.
 */

const args = process.argv.slice(2);
const envIndex = args.indexOf('--env');
const envPath = envIndex !== -1 ? args[envIndex + 1] : '.env';
require('dotenv').config({ path: envPath });

const APPLY = args.includes('--apply');
const INCLUDE_PUBS = args.includes('--publications');

const mongoose = require('mongoose');
const Lecture = require('../models/Lecture');

const line = (c = '═') => c.repeat(60);

async function summarize(Model, label) {
  const total = await Model.countDocuments({});
  const withCount = await Model.countDocuments({ downloadCount: { $gt: 0 } });
  const agg = await Model.aggregate([
    { $group: { _id: null, sum: { $sum: '$downloadCount' }, max: { $max: '$downloadCount' } } }
  ]);
  const sum = agg[0] ? agg[0].sum : 0;
  const max = agg[0] ? agg[0].max : 0;
  const top = await Model.find({ downloadCount: { $gt: 0 } })
    .sort({ downloadCount: -1 }).limit(5)
    .select('titleArabic title shortId downloadCount')
    .lean();

  console.log(`\n  ${label}`);
  console.log(`    documents:              ${total}`);
  console.log(`    with downloadCount > 0: ${withCount}`);
  console.log(`    sum of downloadCount:   ${sum.toLocaleString()}`);
  console.log(`    single highest:         ${max.toLocaleString()}`);
  if (top.length) {
    console.log('    top 5:');
    top.forEach(d => {
      const t = (d.titleArabic || d.title || '(untitled)').toString().slice(0, 40);
      console.log(`      ${String(d.downloadCount).padStart(8)}  #${d.shortId ?? '?'}  ${t}`);
    });
  }
  return { withCount, sum };
}

async function main() {
  console.log(line());
  console.log('  RESET DOWNLOAD COUNTS');
  console.log(line());
  console.log(`\n  Mode:   ${APPLY ? 'APPLY (will write)' : 'DRY RUN (no writes)'}`);
  console.log(`  Env:    ${envPath}`);
  console.log(`  Scope:  Lecture.downloadCount${INCLUDE_PUBS ? ' + Publication.downloadCount' : ''}`);

  if (!process.env.MONGODB_URI) {
    console.error('\n  ✗ MONGODB_URI not set (check --env path). Aborting.');
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGODB_URI);
  console.log('\n  Connected to MongoDB (MAIN)');

  // Before
  const before = await summarize(Lecture, 'Lectures — BEFORE');

  let Publication = null;
  if (INCLUDE_PUBS) {
    Publication = require('../models/Publication');
    await summarize(Publication, 'Publications — BEFORE');
  }

  if (!APPLY) {
    console.log('\n' + line('─'));
    console.log('  DRY RUN — nothing was written.');
    console.log(`  Re-run with --apply to reset ${before.withCount} lecture(s) to downloadCount: 0.`);
    console.log(line('─'));
    await mongoose.disconnect();
    return;
  }

  // Apply
  console.log('\n  Applying reset…');
  const lecRes = await Lecture.updateMany(
    { downloadCount: { $gt: 0 } },
    { $set: { downloadCount: 0 } }
  );
  console.log(`    Lectures:     matched ${lecRes.matchedCount ?? lecRes.n}, modified ${lecRes.modifiedCount ?? lecRes.nModified}`);

  if (INCLUDE_PUBS && Publication) {
    const pubRes = await Publication.updateMany(
      { downloadCount: { $gt: 0 } },
      { $set: { downloadCount: 0 } }
    );
    console.log(`    Publications: matched ${pubRes.matchedCount ?? pubRes.n}, modified ${pubRes.modifiedCount ?? pubRes.nModified}`);
  }

  // After
  await summarize(Lecture, 'Lectures — AFTER');
  if (INCLUDE_PUBS && Publication) await summarize(Publication, 'Publications — AFTER');

  console.log('\n' + line());
  console.log('  ✓ Done. downloadCount reset to 0.');
  console.log('  NOTE: the admin dashboard caches stats ~60s — refresh after a minute.');
  console.log(line());

  await mongoose.disconnect();
}

main().catch(err => {
  console.error('\n  ✗ Error:', err.message);
  process.exit(1);
});
