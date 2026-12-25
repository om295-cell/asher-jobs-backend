const adminService = require('../services/admin.service');
const { successResponse } = require('../utils/response');
const { syncJobCatalog } = require('../seed/seed-full-catalog');

async function getJobs(req, res, next) {
  try {
    let jobs = await adminService.getAllJobs(false);

    // SEC-35: count ALL jobs (including admin-disabled ones) for the bootstrap check,
    // so a catalog where the admin deactivated all entries is NOT treated as empty.
    // This prevents the bootstrap sync from re-enabling deliberately disabled jobs.
    // SEC-28 (retained): ?refresh=true never triggers an unauthenticated sync.
    const allJobsCount = (await adminService.getAllJobs(true)).length;
    if (allJobsCount === 0) {
      console.log('[JobController] Catalog is empty – running bootstrap sync.');
      await syncJobCatalog();
      adminService.invalidateCatalogueCache();
      jobs = await adminService.getAllJobs(false);
    }

    return successResponse(res, jobs || [], 'Active jobs retrieved');
  } catch (err) {
    console.error('[getJobs error]:', err.message);
    const Job = require('../models/Job');
    const fallback = await Job.find({ isActive: true }).select('name nameAr categoryId').lean().catch(() => []);
    return successResponse(res, fallback || [], 'Active jobs retrieved (Fallback)');
  }
}

async function getCategories(req, res, next) {
  try {
    const categories = await adminService.getAllCategories(false);
    return successResponse(res, categories || [], 'Active categories retrieved');
  } catch (err) {
    console.error('[getCategories error]:', err.message);
    const JobCategory = require('../models/JobCategory');
    const fallback = await JobCategory.find({ isActive: true }).lean().catch(() => []);
    return successResponse(res, fallback || [], 'Active categories retrieved (Fallback)');
  }
}

async function syncCatalog(req, res, next) {
  try {
    const result = await syncJobCatalog();
    adminService.invalidateCatalogueCache();
    const jobs = await adminService.getAllJobs(false);
    return successResponse(res, { result, totalJobs: jobs.length }, 'Catalog synchronized successfully');
  } catch (err) {
    next(err);
  }
}

async function mergeDuplicates(req, res, next) {
  try {
    const { mergeDuplicateJobTitles } = require('../services/titleDeduplication.service');
    const result = await mergeDuplicateJobTitles();
    adminService.invalidateCatalogueCache();
    const jobs = await adminService.getAllJobs(false);
    return successResponse(res, { result, totalJobs: jobs.length }, 'Duplicate job titles merged successfully');
  } catch (err) {
    next(err);
  }
}

// Public (no login required): visitors request adding a new job title + WhatsApp number
async function submitPublicJobRequest(req, res, next) {
  try {
    const JobSuggestion = require('../models/JobSuggestion');
    const { normalizeEgyptianPhone } = require('../utils/phoneNormalizer');
    const { sanitizeText, escapeRegex } = require('../middleware/sanitize.middleware');
    const { errorResponse } = require('../utils/response');

    if (typeof req.body?.proposedTitle !== 'string' || typeof req.body?.whatsappPhone !== 'string') {
      return errorResponse(res, 'بيانات غير صالحة. يرجى إرسال المسمى الوظيفي ورقم الواتساب كنص.', 400, 'INVALID_INPUT_TYPE');
    }

    const proposedTitle = sanitizeText(req.body.proposedTitle, 120);
    const rawPhone = sanitizeText(req.body.whatsappPhone, 25);
    const requesterName = typeof req.body?.requesterName === 'string' ? sanitizeText(req.body.requesterName, 100) : '';
    const notes = typeof req.body?.notes === 'string' ? sanitizeText(req.body.notes, 400) : '';

    if (proposedTitle.length < 2) {
      return errorResponse(res, 'يرجى إدخال اسم المسمى الوظيفي المطلوب (من 2 إلى 120 حرفاً).', 400, 'INVALID_TITLE');
    }

    const phoneCheck = normalizeEgyptianPhone(rawPhone);
    if (!phoneCheck.isValid) {
      return errorResponse(res, 'يرجى إدخال رقم واتساب مصري صحيح مكون من 11 رقماً (مثال: 010XXXXXXXX).', 400, 'INVALID_WHATSAPP');
    }

    const existing = await JobSuggestion.findOne({
      source: 'public',
      status: 'Pending',
      whatsappPhoneNormalized: phoneCheck.normalized,
      proposedTitle: { $regex: `^${escapeRegex(proposedTitle)}$`, $options: 'i' }
    }).lean();

    if (existing) {
      return successResponse(
        res,
        { _id: existing._id, proposedTitle: existing.proposedTitle, status: existing.status, duplicate: true },
        'تم تسجيل طلبك بالفعل وهو قيد المراجعة.'
      );
    }

    const doc = await JobSuggestion.create({
      companyId: null,
      source: 'public',
      priority: 1, // Standard priority — subscribed companies have priority 2
      whatsappPhone: phoneCheck.local,
      whatsappPhoneNormalized: phoneCheck.normalized,
      requesterName,
      proposedTitle,
      notes,
      status: 'Pending'
    });

    return successResponse(
      res,
      { _id: doc._id, proposedTitle: doc.proposedTitle, status: doc.status },
      'تم إرسال طلبك بنجاح! سنقوم بمراجعته وإضافة المسمى الوظيفي لإدراج المرشحين تحته.',
      201
    );
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getJobs,
  getCategories,
  syncCatalog,
  mergeDuplicates,
  submitPublicJobRequest
};
