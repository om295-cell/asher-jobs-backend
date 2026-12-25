const express = require('express');
const router = express.Router();
const jobController = require('../controllers/job.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { authorize } = require('../middleware/role.middleware');
const { registerLimiter } = require('../middleware/rateLimit.middleware');

// Public endpoints for candidate registration and search dropdowns
router.get('/', jobController.getJobs);
router.get('/categories', jobController.getCategories);
// Public job-title addition request (no login required, rate-limited)
router.post('/public-request', registerLimiter, jobController.submitPublicJobRequest);

// Admin-only catalog synchronization and title deduplication
router.post('/sync-catalog', authenticate, authorize('admin'), jobController.syncCatalog);
router.post('/merge-duplicates', authenticate, authorize('admin'), jobController.mergeDuplicates);

module.exports = router;
