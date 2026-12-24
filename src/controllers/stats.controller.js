const mongoose = require('mongoose');
const Candidate = require('../models/Candidate');
const Company = require('../models/Company');
const SiteVisit = require('../models/SiteVisit');
const SystemSetting = require('../models/SystemSetting');
const { connectDB } = require('../config/db');

const statsCache = { data: null, expiresAt: 0 };
const STATS_CACHE_TTL_MS = 30000; // 30 seconds
let jobAvailabilityCache = { data: null, expiresAt: 0 };
const JOB_AVAILABILITY_TTL_MS = 60000; // 60 seconds

// Preserve the last verified positive count per metric so a transient DB flicker
// never resets a homepage insight back to 0.
const lastKnownGood = {
  candidates: null,
  companies: null,
  visitors: null
};

async function ensureDbConnected() {
  if (mongoose.connection.readyState === 1) return true;
  try {
    await connectDB();
  } catch (err) {
    console.warn('[stats] connectDB retry warning:', err.message);
  }
  return mongoose.connection.readyState === 1;
}

/**
 * Helper to fetch real total visitor count directly aggregated from SiteVisit.
 * Returns null (never a fake 0) if the database query cannot complete.
 */
async function getTotalVisitors() {
  if (mongoose.connection.readyState !== 1) {
    return null;
  }
  try {
    const totalVisitResult = await SiteVisit.aggregate([
      { $group: { _id: null, total: { $sum: '$count' } } }
    ]);
    const realTotal = totalVisitResult[0]?.total;
    if (typeof realTotal === 'number' && Number.isFinite(realTotal)) {
      lastKnownGood.visitors = realTotal;
      return realTotal;
    }
    return 0;
  } catch (err) {
    console.error('[stats] Error in getTotalVisitors:', err.message);
    return null;
  }
}

/**
 * GET /api/stats
 * Read-only endpoint returning real counts:
 * - candidates
 * - approved companies
 * - live total site visitors (always fresh)
 * Never returns fake 0 values on cold start or DB error; uses last-known-good
 * values per metric or responds 503 so clients keep retrying/fail over cleanly.
 */
async function getStats(req, res) {
  try {
    const now = Date.now();
    const isDbConnected = await ensureDbConnected();

    let candidateCount = null;
    let companyCount = null;
    let visitorsCount = null;

    if (statsCache.data && now < statsCache.expiresAt) {
      candidateCount = statsCache.data.candidates;
      companyCount = statsCache.data.companies;
    } else if (isDbConnected) {
      const [candRes, compRes] = await Promise.allSettled([
        Candidate.countDocuments({ isDeleted: false, accountStatus: 'active' }),
        Company.countDocuments({ verificationStatus: 'Approved', isDeleted: false })
      ]);

      if (candRes.status === 'fulfilled' && typeof candRes.value === 'number') {
        candidateCount = candRes.value;
        lastKnownGood.candidates = candRes.value;
      } else if (candRes.status === 'rejected') {
        console.warn('[stats] Candidate count warning:', candRes.reason?.message);
      }

      if (compRes.status === 'fulfilled' && typeof compRes.value === 'number') {
        companyCount = compRes.value;
        lastKnownGood.companies = compRes.value;
      } else if (compRes.status === 'rejected') {
        console.warn('[stats] Company count warning:', compRes.reason?.message);
      }

      if (candidateCount !== null && companyCount !== null) {
        statsCache.data = { candidates: candidateCount, companies: companyCount };
        statsCache.expiresAt = now + STATS_CACHE_TTL_MS;
      }
    }

    // Always fetch live visitor count directly so reloading immediately shows the incremented number
    if (isDbConnected) {
      visitorsCount = await getTotalVisitors();
    }

    // Fall back to last-known-good per metric instead of ever flashing 0
    if (candidateCount === null && lastKnownGood.candidates !== null) {
      candidateCount = lastKnownGood.candidates;
    }
    if (companyCount === null && lastKnownGood.companies !== null) {
      companyCount = lastKnownGood.companies;
    }
    if (visitorsCount === null && lastKnownGood.visitors !== null) {
      visitorsCount = lastKnownGood.visitors;
    }

    // If any metric is still unavailable (no live read and no cached value), signal 503
    // so the frontend keeps counting & retries (and multi-backend failover can switch nodes).
    const allAvailable =
      candidateCount !== null && companyCount !== null && visitorsCount !== null;

    if (!allAvailable) {
      return res.status(503).json({
        success: false,
        code: 'STATS_UNAVAILABLE',
        message: 'Statistics are temporarily unavailable while connecting to database.',
        data: {
          candidates: candidateCount,
          companies: companyCount,
          visitors: visitorsCount,
          ready: false,
          dbConnected: isDbConnected
        }
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        candidates: candidateCount,
        companies: companyCount,
        visitors: visitorsCount,
        ready: true,
        dbConnected: isDbConnected
      }
    });
  } catch (err) {
    console.error('[stats] Error in getStats:', err.message);
    return res.status(503).json({
      success: false,
      code: 'STATS_UNAVAILABLE',
      message: 'Failed to load platform statistics.'
    });
  }
}

/**
 * POST /api/stats/visit
 * Records every site visit (increments total count on each visit/reload).
 */
async function recordVisit(req, res) {
  try {
    const isDbConnected = await ensureDbConnected();
    if (!isDbConnected) {
      if (lastKnownGood.visitors !== null) {
        return res.status(200).json({
          success: true,
          data: { visitors: lastKnownGood.visitors, recorded: false }
        });
      }
      return res.status(503).json({
        success: false,
        code: 'STATS_UNAVAILABLE',
        message: 'Database unavailable while recording visit.'
      });
    }

    const today = new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'

    // Increment visitor count atomically without unbounded IP array
    await SiteVisit.findOneAndUpdate(
      { date: today },
      { $inc: { count: 1 } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    const realTotal = await getTotalVisitors();
    const resolvedTotal = realTotal !== null ? realTotal : lastKnownGood.visitors;

    // Sync cumulative total setting in database (non-blocking)
    if (resolvedTotal !== null) {
      SystemSetting.findOneAndUpdate(
        { key: 'total_visitor_count' },
        { value: resolvedTotal },
        { upsert: true }
      ).catch(() => {});
    }

    if (resolvedTotal === null) {
      return res.status(503).json({
        success: false,
        code: 'STATS_UNAVAILABLE',
        message: 'Could not read total visitor count.'
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        visitors: resolvedTotal,
        recorded: true
      }
    });
  } catch (err) {
    console.error('[stats] Error in recordVisit:', err.message);
    if (lastKnownGood.visitors !== null) {
      return res.status(200).json({
        success: true,
        data: { visitors: lastKnownGood.visitors, recorded: false }
      });
    }
    return res.status(503).json({
      success: false,
      code: 'STATS_UNAVAILABLE',
      message: 'Failed to record site visit.'
    });
  }
}

/**
 * GET /api/stats/job-availability
 * Public read-only endpoint returning aggregated { [jobId]: availableCount }
 * strictly for jobs with >= 1 available candidate. Exposes NO personal data.
 */
async function getJobAvailability(req, res) {
  try {
    const now = Date.now();
    if (jobAvailabilityCache.data && now < jobAvailabilityCache.expiresAt) {
      return res.status(200).json({
        success: true,
        data: jobAvailabilityCache.data
      });
    }

    const isDbConnected = await ensureDbConnected();
    if (!isDbConnected) {
      if (jobAvailabilityCache.data) {
        return res.status(200).json({
          success: true,
          data: jobAvailabilityCache.data
        });
      }
      return res.status(503).json({
        success: false,
        code: 'STATS_UNAVAILABLE',
        message: 'Job availability counts are temporarily unavailable.'
      });
    }

    const cartService = require('../services/cart.service');
    const counts = await cartService.getAvailableJobCounts('');
    jobAvailabilityCache = {
      data: counts,
      expiresAt: now + JOB_AVAILABILITY_TTL_MS
    };

    return res.status(200).json({
      success: true,
      data: counts
    });
  } catch (err) {
    console.error('[stats] Error in getJobAvailability:', err.message);
    if (jobAvailabilityCache.data) {
      return res.status(200).json({
        success: true,
        data: jobAvailabilityCache.data
      });
    }
    return res.status(503).json({
      success: false,
      code: 'STATS_UNAVAILABLE',
      message: 'Failed to load job availability counts.'
    });
  }
}

module.exports = { getStats, recordVisit, getJobAvailability };
