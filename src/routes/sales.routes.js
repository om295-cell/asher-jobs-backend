const express = require('express');
const router = express.Router();
const controller = require('../controllers/sales.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { authorize } = require('../middleware/role.middleware');
const { authLimiter } = require('../middleware/rateLimit.middleware');

router.use(authenticate);

// Shared read (admin, sales_leader, sales_agent)
router.get('/config', authorize('admin', 'sales_leader', 'sales_agent'), controller.getConfig);
router.get('/analytics', authorize('admin', 'sales_leader', 'sales_agent'), controller.getAnalytics);
router.get('/archives', authorize('admin', 'sales_leader', 'sales_agent'), controller.listArchives);
router.post('/archives/run', authorize('admin'), controller.runArchive);

// Company directory (grouped for TL/Admin), phone lookup, paid creation, renewal
router.get('/companies', authorize('admin', 'sales_leader'), controller.listCompanies);
router.get('/companies/check-phone', authorize('admin', 'sales_leader', 'sales_agent'), controller.checkCompanyPhone);
router.post('/companies', authorize('admin', 'sales_leader', 'sales_agent'), controller.createPaidCompany);
router.post('/companies/:companyId/renew', authorize('admin', 'sales_leader', 'sales_agent'), controller.renewPaidCompany);
router.post('/companies/:companyId/reset-password', authLimiter, authorize('admin', 'sales_leader', 'sales_agent'), controller.resetCompanyPassword);
router.post('/companies/:companyId/assign', authorize('admin'), controller.assignCompany);

// Password reset notifications & audit log
router.get('/password-resets', authorize('admin', 'sales_leader', 'sales_agent'), controller.listPasswordResets);
router.post('/password-resets/mark-seen', authorize('sales_leader'), controller.markPasswordResetsSeen);

// Admin-sent company leads (Super Admin sends -> Sales member converts -> adds to their target)
router.get('/leads', authorize('admin', 'sales_leader', 'sales_agent'), controller.listLeads);
router.post('/leads', authorize('admin'), controller.createLead);
router.patch('/leads/:leadId/cancel', authorize('admin'), controller.cancelLead);

// Dummy 2-hour 1-use trial accounts (1/year/phone; TL exception only if unused; notifies TL & Super Admin)
router.get('/dummy-trials', authorize('admin', 'sales_leader', 'sales_agent'), controller.listDummyTrials);
router.post('/dummy-trials', authLimiter, authorize('admin', 'sales_leader', 'sales_agent'), controller.createDummyTrial);
router.post('/dummy-trials/mark-seen', authorize('sales_leader'), controller.markDummyTrialsSeen);

// Free 1-month exception requests
router.get('/free-requests', authorize('admin', 'sales_leader', 'sales_agent'), controller.listFreeRequests);
router.post('/free-requests', authLimiter, authorize('sales_leader', 'sales_agent'), controller.createFreeRequest);
router.post('/free-requests/:id/review', authorize('admin', 'sales_leader'), controller.reviewFreeRequest);

// Super Admin configuration & team management (1 TL + 3 agents)
router.post('/adjustments', authorize('admin'), controller.createAdjustment);
router.delete('/adjustments/:adjustmentId', authorize('admin'), controller.deleteAdjustment);
router.delete('/sales/:saleId', authorize('admin'), controller.deleteSale);
router.put('/config', authorize('admin'), controller.updateConfig);
router.get('/teams', authorize('admin'), controller.listTeams);
router.post('/teams', authorize('admin'), controller.createTeam);
router.patch('/teams/:teamId', authorize('admin'), controller.updateTeam);
router.delete('/teams/:teamId', authorize('admin'), controller.deleteTeam);
router.post('/teams/:teamId/members', authorize('admin'), controller.createMember);
router.delete('/teams/:teamId/members/:memberId', authorize('admin'), controller.removeMember);
router.patch('/members/:memberId', authorize('admin'), controller.updateMember);

module.exports = router;
