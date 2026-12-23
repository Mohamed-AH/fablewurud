/**
 * Integration tests for GET /api/stats (routes/api/stats.js).
 *
 * The handler only needs the Lecture model and mongoose connection state, so we
 * mock both and mount the router on a minimal express app — no live DB needed.
 */

jest.mock('../../../utils/errorReporter', () => ({
  captureException: jest.fn(),
  asyncHandler: (fn) => fn
}));

// Chainable findOne().sort().select().lean() mock.
const mockFindOneResult = { value: null };
const mockLean = jest.fn(() => Promise.resolve(mockFindOneResult.value));
const mockSelect = jest.fn(() => ({ lean: mockLean }));
const mockSort = jest.fn(() => ({ select: mockSelect }));

jest.mock('../../../models', () => ({
  Lecture: {
    countDocuments: jest.fn(),
    findOne: jest.fn(() => ({ sort: mockSort }))
  }
}));

const request = require('supertest');
const express = require('express');
const mongoose = require('mongoose');
const { Lecture } = require('../../../models');
const statsRouter = require('../../../routes/api/stats');

function setReadyState(state) {
  Object.defineProperty(mongoose.connection, 'readyState', {
    value: state,
    configurable: true
  });
}

function makeApp() {
  const app = express();
  app.use('/api/stats', statsRouter);
  return app;
}

describe('GET /api/stats', () => {
  let app;
  const originalReadyState = mongoose.connection.readyState;

  beforeEach(() => {
    app = makeApp();
    statsRouter._resetCache();
    jest.clearAllMocks();
    mockFindOneResult.value = null;
    // default: connected
    setReadyState(1);
  });

  afterAll(() => {
    setReadyState(originalReadyState);
  });

  it('returns counts, latestLectureAt and time when connected', async () => {
    Lecture.countDocuments.mockResolvedValue(42);
    mockFindOneResult.value = { createdAt: new Date('2026-12-01T10:00:00.000Z') };

    const res = await request(app).get('/api/stats');

    expect(res.status).toBe(200);
    expect(res.body.lectures).toBe(42);
    expect(res.body.latestLectureAt).toBe('2026-12-01T10:00:00.000Z');
    expect(typeof res.body.time).toBe('string');
    expect(new Date(res.body.time).toISOString()).toBe(res.body.time);

    // Only published lectures are counted.
    expect(Lecture.countDocuments).toHaveBeenCalledWith({ published: true });
    // Newest via the { published: 1, createdAt: -1 } index.
    expect(Lecture.findOne).toHaveBeenCalledWith({ published: true });
    expect(mockSort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('sets Cache-Control: no-store and X-Robots-Tag: noindex', async () => {
    Lecture.countDocuments.mockResolvedValue(1);
    const res = await request(app).get('/api/stats');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex');
  });

  it('returns null latestLectureAt when there are no published lectures', async () => {
    Lecture.countDocuments.mockResolvedValue(0);
    mockFindOneResult.value = null;
    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(200);
    expect(res.body.lectures).toBe(0);
    expect(res.body.latestLectureAt).toBeNull();
  });

  it('caches the count pair for 10 minutes (one query pair across repeats)', async () => {
    Lecture.countDocuments.mockResolvedValue(7);
    mockFindOneResult.value = { createdAt: new Date('2026-12-05T00:00:00.000Z') };

    const first = await request(app).get('/api/stats');
    const second = await request(app).get('/api/stats');

    expect(first.body.lectures).toBe(7);
    expect(second.body.lectures).toBe(7);
    // DB hit only once despite two requests.
    expect(Lecture.countDocuments).toHaveBeenCalledTimes(1);
    expect(Lecture.findOne).toHaveBeenCalledTimes(1);
    // `time` is still computed fresh per request.
    expect(typeof second.body.time).toBe('string');
  });

  it('returns 503 database unavailable when mongoose is not connected', async () => {
    setReadyState(0); // disconnected
    const res = await request(app).get('/api/stats');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'database unavailable' });
    // No query attempted while disconnected.
    expect(Lecture.countDocuments).not.toHaveBeenCalled();
    expect(Lecture.findOne).not.toHaveBeenCalled();
    // Headers still set.
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex');
  });

  it('returns 503 instead of throwing when a query fails', async () => {
    Lecture.countDocuments.mockRejectedValue(new Error('boom'));
    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'database unavailable' });
  });
});
