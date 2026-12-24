const express = require('express');
const router = express.Router();

const authRoutes = require('./auth.routes');
const candidateRoutes = require('./candidate.routes');
const companyRoutes = require('./company.routes');
const jobRoutes = require('./job.routes');
const recruitmentRequestRoutes = require('./recruitmentRequest.routes');
const reportRoutes = require('./report.routes');
const adminRoutes = require('./admin.routes');
const recommendationRoutes = require('./recommendation.routes');
const adminNotificationRoutes = require('./adminNotification.routes');
const paymentRoutes = require('./payment.routes');
const jobPostLinkRoutes = require('./jobPostLink.routes');
const salesRoutes = require('./sales.routes');
const { getStats, recordVisit, getJobAvailability } = require('../controllers/stats.controller');

const mongoose = require('mongoose');

// Health check endpoint
router.get('/health', (req, res) => {
  const dbState = mongoose.connection.readyState;
  const dbStatusMap = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
  res.status(200).json({
    success: true,
    status: 'ok',
    database: dbStatusMap[dbState] || 'disconnected',
    timestamp: new Date().toISOString(),
    service: 'Asher Jobs API'
  });
});

// Public stats and visit tracking
router.get('/stats', getStats);
router.get('/stats/job-availability', getJobAvailability);
router.post('/stats/visit', recordVisit);

router.use('/auth', authRoutes);
router.use('/candidates', candidateRoutes);
router.use('/companies', companyRoutes);
router.use('/jobs', jobRoutes);
router.use('/recruitment-requests', recruitmentRequestRoutes);
router.use('/reports', reportRoutes);
router.use('/recommendations', recommendationRoutes);
router.use('/admin/notifications', adminNotificationRoutes);
router.use('/admin', adminRoutes);
router.use('/payments', paymentRoutes);
router.use('/job-post-links', jobPostLinkRoutes);
router.use('/sales', salesRoutes);

module.exports = router;
