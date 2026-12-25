const adminService = require('../services/admin.service');
const reportService = require('../services/report.service');
const titleExtractionService = require('../services/titleExtraction.service');
const candidateImportService = require('../services/candidateImport.service');
const employerAccountService = require('../services/employerAccount.service');
const JobSuggestion = require('../models/JobSuggestion');
const Subscription = require('../models/Subscription');
const PaymentOrder = require('../models/PaymentOrder');
const Company = require('../models/Company');
const { getActivityLogs } = require('../services/activity.service');
const { successResponse, errorResponse } = require('../utils/response');

async function getDashboard(req, res, next) {
  try {
    const metrics = await adminService.getDashboardMetrics();
    return successResponse(res, metrics, 'Admin dashboard metrics retrieved');
  } catch (err) {
    next(err);
  }
}

// Candidates
async function listCandidates(req, res, next) {
  try {
    const result = await adminService.listCandidatesForAdmin(req.query);
    return successResponse(res, result.items, 'Candidates retrieved', 200, result.pagination);
  } catch (err) {
    next(err);
  }
}

async function exportCandidates(req, res, next) {
  try {
    const result = await adminService.exportCandidatesForAdmin(req.query, req.user, req);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    return res.send(result.data);
  } catch (err) {
    next(err);
  }
}

async function previewBulkCandidates(req, res, next) {
  try {
    const result = await adminService.previewBulkCandidatesForAdmin(req.body?.items, {
      availability: req.body?.availability
    });
    return successResponse(res, result, 'Bulk candidate preview generated');
  } catch (err) {
    next(err);
  }
}

async function bulkExportCandidates(req, res, next) {
  try {
    const result = await adminService.bulkExportCandidatesForAdmin(req.body, req.user, req);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    return res.send(result.data);
  } catch (err) {
    next(err);
  }
}

async function updateCandidate(req, res, next) {
  try {
    const candidate = await adminService.updateCandidateAdmin(req.params.id, req.body, req.user, req);
    return successResponse(res, candidate, 'Candidate updated successfully');
  } catch (err) {
    next(err);
  }
}

async function updateCandidateStatus(req, res, next) {
  try {
    const { availabilityStatus } = req.body;
    const candidate = await adminService.updateCandidateStatus(req.params.id, availabilityStatus, req.user, req);
    return successResponse(res, candidate, 'Candidate status updated');
  } catch (err) {
    next(err);
  }
}

async function toggleBlockCandidate(req, res, next) {
  try {
    const { isBlocked, blockReason } = req.body;
    const candidate = await adminService.toggleBlockCandidate(req.params.id, isBlocked, blockReason, req.user, req);
    return successResponse(res, candidate, isBlocked ? 'Candidate account blocked' : 'Candidate account unblocked');
  } catch (err) {
    next(err);
  }
}

async function deleteCandidate(req, res, next) {
  try {
    await adminService.softDeleteCandidate(req.params.id, req.user, req);
    return successResponse(res, null, 'Candidate profile deleted successfully');
  } catch (err) {
    next(err);
  }
}

// Companies
async function listCompanies(req, res, next) {
  try {
    const result = await adminService.listCompaniesForAdmin(req.query);
    return successResponse(res, result.items, 'Companies retrieved', 200, result.pagination);
  } catch (err) {
    next(err);
  }
}

async function approveCompany(req, res, next) {
  try {
    const company = await adminService.approveCompany(req.params.id, req.user, req);
    return successResponse(res, company, `Company "${company.companyName}" approved successfully.`);
  } catch (err) {
    next(err);
  }
}

async function rejectCompany(req, res, next) {
  try {
    const { reason } = req.body;
    const company = await adminService.rejectCompany(req.params.id, reason, req.user, req);
    return successResponse(res, company, `Company "${company.companyName}" marked as Rejected.`);
  } catch (err) {
    next(err);
  }
}

async function toggleBlockCompany(req, res, next) {
  try {
    const { isBlocked, blockReason } = req.body;
    const company = await adminService.toggleBlockCompany(req.params.id, isBlocked, blockReason, req.user, req);
    return successResponse(res, company, isBlocked ? 'Company blocked' : 'Company unblocked');
  } catch (err) {
    next(err);
  }
}

async function deleteCompany(req, res, next) {
  try {
    const company = await employerAccountService.updateAccountStatus(
      req.params.id,
      'removed',
      req.body?.reason || 'Deleted by super admin',
      req.user,
      req
    );
    return successResponse(res, { _id: company._id }, `تم حذف حساب الشركة "${company.companyName}" بنجاح.`);
  } catch (err) {
    next(err);
  }
}

async function updateCompanySubscription(req, res, next) {
  try {
    const company = await adminService.updateCompanySubscription(req.params.id, req.body, req.user, req);
    return successResponse(res, company, 'Company subscription updated successfully');
  } catch (err) {
    next(err);
  }
}

async function getCompanyOrders(req, res, next) {
  try {
    const { id } = req.params;
    const orders = await PaymentOrder.find({ companyId: id })
      .sort({ createdAt: -1 })
      .lean();
    return successResponse(res, orders, 'Company payment orders retrieved');
  } catch (err) {
    next(err);
  }
}

async function updateCompanyOrderStatus(req, res, next) {
  try {
    const { id, orderId } = req.params;
    const { status, reason } = req.body;

    if (!['paid', 'refunded'].includes(status)) {
      return errorResponse(res, 'الحالة يجب أن تكون مدفوع (paid) أو مسترد (refunded)', 400);
    }

    const order = await PaymentOrder.findOne({ _id: orderId, companyId: id });
    if (!order) {
      return errorResponse(res, 'طلب الدفع غير موجود', 404);
    }

    order.status = status;
    if (status === 'refunded') {
      order.refundedAt = new Date();
      order.refundReason = reason || 'Manual refund processed by admin';
      // Deactivate subscription
      const company = await Company.findById(id);
      if (company && company.subscriptionStatus === 'active') {
        company.subscriptionStatus = 'inactive';
        await company.save();
      }
    } else if (status === 'paid') {
      order.paidAt = order.paidAt || new Date();
      order.refundedAt = null;
      order.refundReason = '';
      // Activate subscription
      const company = await Company.findById(id);
      if (company) {
        const months = order.billingMonths || 1;
        const startDate = new Date();
        const endDate = new Date(startDate);
        endDate.setMonth(endDate.getMonth() + months);
        company.subscriptionPlan = order.planName;
        company.subscriptionStatus = 'active';
        company.subscriptionStartDate = startDate;
        company.subscriptionEndDate = endDate;
        company.subscriptionPaymentOrderId = order._id;
        await company.save();
      }
    }

    await order.save();
    return successResponse(res, order, `تم تحديث حالة العملية بنجاح إلى ${status === 'refunded' ? 'مسترد' : 'مدفوع'}`);
  } catch (err) {
    next(err);
  }
}

// Jobs
async function listJobs(req, res, next) {
  try {
    const result = await adminService.getAllJobsWithCandidateCounts(true, req.query);
    return successResponse(res, result, 'All jobs retrieved');
  } catch (err) {
    next(err);
  }
}

async function createJob(req, res, next) {
  try {
    const job = await adminService.createJob(req.body);
    return successResponse(res, job, 'Job created successfully', 201);
  } catch (err) {
    next(err);
  }
}

async function updateJob(req, res, next) {
  try {
    const job = await adminService.updateJob(req.params.id, req.body);
    return successResponse(res, job, 'Job updated successfully');
  } catch (err) {
    next(err);
  }
}

async function deleteJob(req, res, next) {
  try {
    await adminService.deleteJob(req.params.id);
    return successResponse(res, null, 'Job deleted successfully');
  } catch (err) {
    next(err);
  }
}

// Categories
async function listCategories(req, res, next) {
  try {
    const categories = await adminService.getAllCategories(true);
    return successResponse(res, categories, 'All categories retrieved');
  } catch (err) {
    next(err);
  }
}

async function createCategory(req, res, next) {
  try {
    const category = await adminService.createCategory(req.body);
    return successResponse(res, category, 'Job category created successfully', 201);
  } catch (err) {
    next(err);
  }
}

async function updateCategory(req, res, next) {
  try {
    const category = await adminService.updateCategory(req.params.id, req.body);
    return successResponse(res, category, 'Category updated successfully');
  } catch (err) {
    next(err);
  }
}

async function deleteCategory(req, res, next) {
  try {
    await adminService.deleteCategory(req.params.id);
    return successResponse(res, null, 'Category deleted successfully');
  } catch (err) {
    next(err);
  }
}

// Reports
async function listReports(req, res, next) {
  try {
    const result = await reportService.getAllReportsForAdmin(req.query);
    return successResponse(res, result.items, 'Reports retrieved', 200, result.pagination);
  } catch (err) {
    next(err);
  }
}

async function resolveReport(req, res, next) {
  try {
    const report = await reportService.resolveReport(req.params.id, req.user, req.body, req);
    return successResponse(res, report, 'Report status updated successfully');
  } catch (err) {
    next(err);
  }
}

// Activity logs
async function listActivityLogs(req, res, next) {
  try {
    const result = await getActivityLogs(req.query);
    return successResponse(res, result.items, 'Activity logs retrieved', 200, result.pagination);
  } catch (err) {
    next(err);
  }
}

// System Settings
async function getSettings(req, res, next) {
  try {
    const settings = await adminService.getSettings();
    return successResponse(res, settings, 'System settings retrieved');
  } catch (err) {
    next(err);
  }
}

async function updateSetting(req, res, next) {
  try {
    const { key, value, description } = req.body;
    const setting = await adminService.updateSetting(key, value, description);
    return successResponse(res, setting, 'System setting updated');
  } catch (err) {
    next(err);
  }
}

async function getCandidate(req, res, next) {
  try {
    const candidate = await adminService.getCandidateByIdAdmin(req.params.id);
    return successResponse(res, candidate, 'Candidate details retrieved');
  } catch (err) {
    next(err);
  }
}

async function getCompany(req, res, next) {
  try {
    const company = await adminService.getCompanyByIdAdmin(req.params.id);
    return successResponse(res, company, 'Company details retrieved');
  } catch (err) {
    next(err);
  }
}

async function listRequests(req, res, next) {
  try {
    const result = await adminService.listRecruitmentRequestsAdmin(req.query);
    return successResponse(res, result.items, 'Recruitment requests retrieved', 200, result.pagination);
  } catch (err) {
    next(err);
  }
}

async function updateRequestStatus(req, res, next) {
  try {
    const { status, notes } = req.body;
    const reqDoc = await adminService.updateRequestStatusAdmin(req.params.id, status, notes);
    return successResponse(res, reqDoc, 'Request status updated');
  } catch (err) {
    next(err);
  }
}

// ==========================================
// Job Titles Extraction & Multi-Process Save
// ==========================================

async function extractJobTitles(req, res, next) {
  try {
    const buffer = req.file?.buffer;
    const originalname = req.file?.originalname;
    const mimetype = req.file?.mimetype;
    const rawText = req.body?.text;
    const defaultCategoryId = req.body?.defaultCategoryId;

    if (!buffer && (!rawText || !rawText.trim())) {
      return res.status(400).json({
        success: false,
        message: 'Please upload a valid file or provide text to extract job titles from.'
      });
    }

    const result = await titleExtractionService.extractTitlesForReview({
      buffer,
      originalname,
      mimetype,
      rawText,
      defaultCategoryId
    });

    return successResponse(res, result, 'Job titles extracted successfully for review');
  } catch (err) {
    console.error('[Admin] extractJobTitles error:', err.message);
    next(err);
  }
}

async function confirmSingleJobTitle(req, res, next) {
  try {
    const { name, nameAr, categoryId, description } = req.body;
    const job = await titleExtractionService.processSingleTitle({
      name,
      nameAr,
      categoryId,
      description
    });
    return successResponse(res, job, 'Job title saved successfully', 201);
  } catch (err) {
    const isDuplicate = err.message.toLowerCase().includes('duplicate');
    return res.status(isDuplicate ? 409 : 400).json({
      success: false,
      status: isDuplicate ? 'duplicate' : 'failed',
      message: err.message,
      code: isDuplicate ? 'DUPLICATE_TITLE' : 'PROCESS_FAILED'
    });
  }
}

async function batchConfirmJobTitles(req, res, next) {
  try {
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Items array is required for batch title confirmation'
      });
    }

    const results = [];
    let successCount = 0;
    let duplicateCount = 0;
    let failureCount = 0;

    // Process each item as an independent, isolated process
    for (const item of items) {
      try {
        const job = await titleExtractionService.processSingleTitle(item);
        results.push({
          id: item.id,
          title: item.title || item.name || item.nameAr,
          status: 'success',
          jobId: job._id,
          job
        });
        successCount++;
      } catch (err) {
        const isDuplicate = err.message.toLowerCase().includes('duplicate');
        if (isDuplicate) {
          duplicateCount++;
          results.push({
            id: item.id,
            title: item.title || item.name || item.nameAr,
            status: 'duplicate',
            error: err.message
          });
        } else {
          failureCount++;
          results.push({
            id: item.id,
            title: item.title || item.name || item.nameAr,
            status: 'failed',
            error: err.message
          });
        }
      }
    }

    return successResponse(
      res,
      {
        summary: {
          total: items.length,
          success: successCount,
          duplicate: duplicateCount,
          failed: failureCount
        },
        results
      },
      `Processed ${items.length} titles: ${successCount} added, ${duplicateCount} duplicate, ${failureCount} failed`
    );
  } catch (err) {
    next(err);
  }
}

// Company Job Suggestions
async function listJobSuggestions(req, res, next) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.query.source && ['subscriber', 'public'].includes(req.query.source)) query.source = req.query.source;
    const suggestions = await JobSuggestion.find(query)
      .populate('companyId', 'companyName email industry phone contactPerson subscriptionPlan')
      .sort({ priority: -1, createdAt: -1 })
      .lean();
    return successResponse(res, suggestions, 'Company job suggestions retrieved');
  } catch (err) {
    next(err);
  }
}

async function reviewJobSuggestion(req, res, next) {
  try {
    const { id } = req.params;
    const { status, categoryId, notes } = req.body; // status: 'Approved' | 'Rejected'

    const suggestion = await JobSuggestion.findById(id);
    if (!suggestion) {
      return res.status(404).json({ success: false, message: 'Suggestion not found' });
    }

    suggestion.status = status;
    if (notes && typeof notes === 'string') {
      const { sanitizeText } = require('../middleware/sanitize.middleware');
      suggestion.notes = sanitizeText(notes, 400);
    }
    suggestion.reviewedBy = req.user._id;
    suggestion.reviewedAt = new Date();
    await suggestion.save();

    let createdJob = null;
    if (status === 'Approved') {
      try {
        createdJob = await titleExtractionService.processSingleTitle({
          name: suggestion.proposedTitle,
          nameAr: suggestion.proposedTitle,
          categoryId: categoryId || req.body.defaultCategoryId
        });
      } catch (err) {
        console.warn('[reviewJobSuggestion] Could not create job automatically:', err.message);
      }
    }

    return successResponse(
      res,
      { suggestion, createdJob },
      `Suggestion has been marked as ${status}`
    );
  } catch (err) {
    next(err);
  }
}

// Employer Accounts Management
async function createEmployerAccount(req, res, next) {
  try {
    const result = await employerAccountService.createEmployerAccount(req.body, req.user, req);
    return successResponse(res, result, 'تم إنشاء حساب صاحب العمل بنجاح.', 201);
  } catch (err) {
    next(err);
  }
}

async function listEmployerAccounts(req, res, next) {
  try {
    const result = await employerAccountService.listEmployerAccounts(req.query);
    return successResponse(res, result.accounts, 'قائمة حسابات أصحاب العمل', 200, result.pagination);
  } catch (err) {
    next(err);
  }
}

async function getEligibleVerifyingCompanies(req, res, next) {
  try {
    const result = await employerAccountService.getEligibleVerifyingCompanies();
    return successResponse(res, result, 'الشركات المؤهلة للتوثيق');
  } catch (err) {
    next(err);
  }
}

async function resetEmployerPassword(req, res, next) {
  try {
    const result = await employerAccountService.resetPasswordByAdmin(req.params.id, req.user, req);
    return successResponse(res, result, result.message || 'تم إعادة تعيين كلمة المرور بنجاح.');
  } catch (err) {
    next(err);
  }
}

async function updateEmployerStatus(req, res, next) {
  try {
    const { status, reason } = req.body;
    const result = await employerAccountService.updateAccountStatus(req.params.id, status, reason, req.user, req);
    return successResponse(res, result, 'تم تحديث حالة الحساب بنجاح.');
  } catch (err) {
    next(err);
  }
}

async function updateEmployerSubscription(req, res, next) {
  try {
    const result = await employerAccountService.updateSubscriptionPlan(req.params.id, req.body, req.user, req);
    return successResponse(res, result, 'تم تحديث خطة اشتراك الحساب بنجاح.');
  } catch (err) {
    next(err);
  }
}

async function getEmployerAccountAnalytics(req, res, next) {
  try {
    const result = await employerAccountService.getAccountAnalytics(req.params.id);
    return successResponse(res, result, 'تحليلات الحساب');
  } catch (err) {
    next(err);
  }
}

async function getEmployerActivityRankings(req, res, next) {
  try {
    const result = await employerAccountService.getActivityRankings(req.query);
    return successResponse(res, result, 'ترتيب نشاط الحسابات');
  } catch (err) {
    next(err);
  }
}

async function getBulkEmployerAnalytics(req, res, next) {
  try {
    const result = await employerAccountService.getBulkEmployerAnalytics();
    return successResponse(res, result, 'إحصائيات المنصة الشاملة');
  } catch (err) {
    next(err);
  }
}

// Subscription Plans Management
async function listSubscriptionPlans(req, res, next) {
  try {
    let plans = await Subscription.find().sort({ priceEgp: 1 });

    // Auto-seed if empty (e.g. fresh DB where autoSeed ran before this fix)
    if (plans.length === 0) {
      const defaults = [
        {
          planName: 'Basic', displayName: 'Basic Plan', displayNameAr: 'الباقة الأساسية',
          priceMonthlyEgp: 500, priceEgp: 500, billingCycleDays: 30,
          dailySearchLimit: 15, dailyDownloadLimitPerTitle: 3, maxCandidatesPerTitle: 10,
          cartEnabled: false, platinumBrowseEnabled: false, isActive: true
        },
        {
          planName: 'Gold', displayName: 'Gold Plan', displayNameAr: 'الباقة الذهبية',
          priceMonthlyEgp: 1000, priceEgp: 1000, billingCycleDays: 30,
          dailySearchLimit: 20, dailyDownloadLimitPerTitle: 4, maxCandidatesPerTitle: 10,
          cartEnabled: true, platinumBrowseEnabled: false, isActive: true
        },
        {
          planName: 'Platinum', displayName: 'Platinum Plan', displayNameAr: 'الباقة البلاتينية',
          priceMonthlyEgp: 2000, priceEgp: 2000, billingCycleDays: 30,
          dailySearchLimit: 30, dailyDownloadLimitPerTitle: 6, maxCandidatesPerTitle: 10,
          cartEnabled: true, platinumBrowseEnabled: true, isActive: true
        }
      ];
      for (const p of defaults) {
        await Subscription.findOneAndUpdate({ planName: p.planName }, { $setOnInsert: p }, { upsert: true, new: true });
      }
      plans = await Subscription.find().sort({ priceEgp: 1 });
    }

    return successResponse(res, plans, 'خطط الاشتراك');
  } catch (err) {
    next(err);
  }
}

async function updateSubscriptionPlan(req, res, next) {
  try {
    const { id } = req.params;
    const {
      priceEgp,
      dailySearchLimit,
      dailyDownloadLimitPerTitle,
      maxCandidatesPerTitle,
      cartEnabled,
      platinumBrowseEnabled,
      displayNameAr,
      discountPct,
      discountLabel,
      discountStartsAt,
      discountEndsAt
    } = req.body;

    const plan = await Subscription.findById(id);
    if (!plan) {
      return errorResponse(res, 'خطة الاشتراك غير موجودة', 404, 'PLAN_NOT_FOUND');
    }

    if (priceEgp !== undefined) {
      const normalizedPrice = Math.max(0, Number(priceEgp) || 0);
      plan.priceEgp = normalizedPrice;
      plan.priceMonthlyEgp = normalizedPrice;
    }
    if (dailySearchLimit !== undefined) plan.dailySearchLimit = Number(dailySearchLimit);
    if (dailyDownloadLimitPerTitle !== undefined) plan.dailyDownloadLimitPerTitle = Number(dailyDownloadLimitPerTitle);
    if (maxCandidatesPerTitle !== undefined) plan.maxCandidatesPerTitle = Number(maxCandidatesPerTitle);
    if (cartEnabled !== undefined) plan.cartEnabled = Boolean(cartEnabled);
    if (platinumBrowseEnabled !== undefined) plan.platinumBrowseEnabled = Boolean(platinumBrowseEnabled);
    if (displayNameAr) plan.displayNameAr = displayNameAr;
    if (discountPct !== undefined) {
      const pct = Math.min(100, Math.max(0, Number(discountPct) || 0));
      plan.discountPct = pct;
      if (pct === 0) {
        plan.discountLabel = '';
        plan.discountStartsAt = null;
        plan.discountEndsAt = null;
      }
    }
    if (discountLabel !== undefined && plan.discountPct > 0) plan.discountLabel = discountLabel;
    if (discountStartsAt !== undefined && plan.discountPct > 0) {
      plan.discountStartsAt = discountStartsAt ? new Date(discountStartsAt) : null;
    }
    if (discountEndsAt !== undefined && plan.discountPct > 0) {
      plan.discountEndsAt = discountEndsAt ? new Date(discountEndsAt) : null;
    }

    await plan.save();
    return successResponse(res, plan, 'تم تحديث خطة الاشتراك وأسعارها بنجاح.');
  } catch (err) {
    next(err);
  }
}

// Candidate Database Excel Import
// ==========================================

async function extractCandidatesExcel(req, res, next) {
  try {
    const buffer = req.file?.buffer;
    const originalname = req.file?.originalname;
    const mimetype = req.file?.mimetype;
    const defaultCategoryId = req.body?.defaultCategoryId;

    if (!buffer) {
      return res.status(400).json({
        success: false,
        message: 'يرجى رفع ملف إكسيل صالح لاستخراج بيانات المرشحين'
      });
    }

    const result = await candidateImportService.extractCandidatesFromExcel({
      buffer,
      originalname,
      mimetype,
      defaultCategoryId
    });

    return successResponse(res, result, 'تم استخراج بيانات المرشحين بنجاح للمراجعة');
  } catch (err) {
    console.error('[Admin] extractCandidatesExcel error:', err.message);
    next(err);
  }
}

async function searchMainCandidates(req, res, next) {
  try {
    const search = req.query?.search || '';
    const candidates = await candidateImportService.searchCandidatesForMain({ search });
    return successResponse(res, candidates, 'Candidates found for main selection');
  } catch (err) {
    next(err);
  }
}

async function executeCandidateImport(req, res, next) {
  try {
    const { items, mainCandidate } = req.body;
    const adminUserId = req.user?._id;

    const result = await candidateImportService.executeCandidateImport({
      items,
      mainCandidate,
      adminUserId
    });

    return successResponse(res, result, 'تم استيراد قاعدة بيانات المرشحين واعتماد المسميات بنجاح');
  } catch (err) {
    console.error('[Admin] executeCandidateImport error:', err.message);
    next(err);
  }
}


module.exports = {
  getDashboard,
  listCandidates,
  getCandidate,
  updateCandidate,
  updateCandidateStatus,
  toggleBlockCandidate,
  deleteCandidate,
  listCompanies,
  getCompany,
  approveCompany,
  rejectCompany,
  toggleBlockCompany,
  deleteCompany,
  updateCompanySubscription,
  getCompanyOrders,
  updateCompanyOrderStatus,
  listRequests,
  updateRequestStatus,
  listJobs,
  createJob,
  updateJob,
  deleteJob,
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  listReports,
  resolveReport,
  listActivityLogs,
  getSettings,
  updateSetting,
  extractJobTitles,
  confirmSingleJobTitle,
  batchConfirmJobTitles,
  listJobSuggestions,
  reviewJobSuggestion,
  // Employer Accounts & Subscriptions
  createEmployerAccount,
  listEmployerAccounts,
  getEligibleVerifyingCompanies,
  resetEmployerPassword,
  updateEmployerStatus,
  updateEmployerSubscription,
  getEmployerAccountAnalytics,
  getEmployerActivityRankings,
  getBulkEmployerAnalytics,
  listSubscriptionPlans,
  updateSubscriptionPlan,
  extractCandidatesExcel,
  searchMainCandidates,
  executeCandidateImport,
  exportCandidates,
  previewBulkCandidates,
  bulkExportCandidates,
  getCandidatesWithoutJobTitle: async function(req, res, next) {
    try {
      const result = await adminService.getCandidatesWithoutJobTitle();
      return successResponse(res, result, 'Diagnostic: candidates without valid job title');
    } catch (err) {
      next(err);
    }
  },
  restoreAndMergeCandidateTitles: async function(req, res, next) {
    try {
      const dryRun = req.query.dryRun !== 'false';
      const result = await adminService.restoreAndMergeTitles({ dryRun });
      return successResponse(res, result, dryRun ? 'Preview of title restoration & duplicate merge' : 'Title restoration & duplicate merge executed successfully');
    } catch (err) {
      next(err);
    }
  }
};

