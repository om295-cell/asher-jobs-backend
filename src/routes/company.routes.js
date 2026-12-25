const express = require('express');
const router = express.Router();
const companyController = require('../controllers/company.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { authorize } = require('../middleware/role.middleware');

const { requireApprovedCompany } = require('../middleware/companyApproval.middleware');
const { requirePasswordChanged } = require('../middleware/mustChangePassword.middleware');
const { requireActiveSubscription } = require('../middleware/subscription.middleware');

router.use(authenticate, authorize('company', 'admin'), requirePasswordChanged);

router.get('/me', companyController.getMyCompany);
router.put('/me', companyController.updateMyCompany);
router.get('/me/dashboard', companyController.getDashboardStats);
router.get('/job-suggestions/mine', requireApprovedCompany, requireActiveSubscription(), companyController.getMyJobSuggestions);
router.post('/job-suggestions', requireApprovedCompany, requireActiveSubscription(), companyController.suggestJob);

// Entitlements & Quotas
router.get('/entitlements', requireApprovedCompany, companyController.getEntitlements);

// Multi-title Candidate Cart (Gold & Platinum)
router.get('/cart', requireApprovedCompany, companyController.getCart);
router.get('/cart/available-job-counts', requireApprovedCompany, companyController.getAvailableJobCounts);
router.post('/cart', requireApprovedCompany, companyController.addOrUpdateCart);
router.delete('/cart/:itemId', requireApprovedCompany, companyController.removeCartItem);
router.delete('/cart', requireApprovedCompany, companyController.clearCart);
// Subscribed companies (Gold/Platinum) have unlimited cart exports — no monthly limit gate
router.post('/cart/export', requireApprovedCompany, requireActiveSubscription(), companyController.exportCart);

module.exports = router;
