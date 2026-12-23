const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const controller = require('../controllers/jobPostLink.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { authorize } = require('../middleware/role.middleware');
const { MongoRateLimitStore } = require('../middleware/mongoRateLimitStore');

const publicLookupLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 30,
  store: new MongoRateLimitStore('job-post-public-lookup'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'يرجى الانتظار قليلاً والمحاولة مرة أخرى.',
    code: 'RATE_LIMIT_EXCEEDED'
  }
});

const publicCheckPhoneLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 20,
  store: new MongoRateLimitStore('job-post-check-phone'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'يرجى التمهل في التحقق من رقم الهاتف.',
    code: 'RATE_LIMIT_EXCEEDED'
  }
});

const publicApplyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  store: new MongoRateLimitStore('job-post-apply'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'تم تجاوز الحد المسموح به مؤقتاً. يرجى المحاولة لاحقاً.',
    code: 'RATE_LIMIT_EXCEEDED'
  }
});

// Admin routes
router.post('/admin/extract', authenticate, authorize('admin'), controller.adminExtract);
router.get('/admin/valid-numbers', authenticate, authorize('admin'), controller.adminListValidNumbers);
router.post('/admin/valid-numbers', authenticate, authorize('admin'), controller.adminAddValidNumber);
router.delete('/admin/valid-numbers/:id', authenticate, authorize('admin'), controller.adminDeleteValidNumber);
router.get('/admin', authenticate, authorize('admin'), controller.adminList);
router.post('/admin', authenticate, authorize('admin'), controller.adminCreate);
router.patch('/admin/:id', authenticate, authorize('admin'), controller.adminUpdate);
router.post('/admin/:id/check-whatsapp', authenticate, authorize('admin'), controller.adminCheckWhatsapp);
router.delete('/admin/:id', authenticate, authorize('admin'), controller.adminDelete);

// Public routes
router.get('/public/:slug', publicLookupLimiter, controller.publicGetBySlug);
router.post('/public/:slug/check-phone', publicCheckPhoneLimiter, controller.publicCheckPhone);
router.post('/public/:slug/apply', publicApplyLimiter, controller.publicApply);

module.exports = router;
