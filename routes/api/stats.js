/**
 * GET /api/stats — public, non-personal content counters for an external
 * monitoring dashboard (polled ~once a day).
 *
 * Returns { lectures, latestLectureAt, time }:
 *   - lectures:       count of published lectures
 *   - latestLectureAt: createdAt (ISO) of the newest published lecture, or null
 *   - time:           current server time (ISO)
 *
 * The two DB reads use the existing { published: 1, createdAt: -1 } index
 * (count on the `published` prefix; newest via a sort on `createdAt`). The
 * count+newest pair is cached in memory for 10 minutes, so it costs at most one
 * query pair per 10 min regardless of poll frequency. `time` is always current.
 *
 * Mounted BEFORE dbHealthMiddleware, so when MongoDB is disconnected this
 * handler returns 503 { error: "database unavailable" } itself rather than
 * letting the DB-health gate (or a thrown query) handle it. No personal or
 * admin data is exposed.
 */

const express = require('express');
const mongoose = require('mongoose');
const { Lecture } = require('../../models');
const { captureException } = require('../../utils/errorReporter');

const router = express.Router();

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
let cache = null;        // { lectures, latestLectureAt }
let cacheExpiresAt = 0;  // epoch ms

router.get('/', async (req, res) => {
  // No caching at the edge/browser; never indexed.
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex');

  // Only serve when the DB is actually connected (readyState 1 = connected).
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ error: 'database unavailable' });
  }

  try {
    const now = Date.now();
    if (!cache || now >= cacheExpiresAt) {
      // One query pair, both served by { published: 1, createdAt: -1 }.
      const [lectures, newest] = await Promise.all([
        Lecture.countDocuments({ published: true }),
        Lecture.findOne({ published: true })
          .sort({ createdAt: -1 })
          .select('createdAt')
          .lean()
      ]);
      cache = {
        lectures,
        latestLectureAt: newest && newest.createdAt
          ? new Date(newest.createdAt).toISOString()
          : null
      };
      cacheExpiresAt = now + CACHE_TTL_MS;
    }

    return res.json({
      lectures: cache.lectures,
      latestLectureAt: cache.latestLectureAt,
      time: new Date().toISOString()
    });
  } catch (err) {
    // Never throw out of the handler — report and degrade to 503.
    captureException(err, req);
    return res.status(503).json({ error: 'database unavailable' });
  }
});

// Exposed for tests to force a cold read.
router._resetCache = () => { cache = null; cacheExpiresAt = 0; };

module.exports = router;
