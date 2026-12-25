const Company = require('../models/Company');
const JobSuggestion = require('../models/JobSuggestion');
const RecruitmentRequest = require('../models/RecruitmentRequest');
const Candidate = require('../models/Candidate');
const { logActivity } = require('./activity.service');

async function getMyCompanyProfile(userId) {
  const company = await Company.findOne({ userId, isDeleted: false });
  if (!company) {
    throw { statusCode: 404, message: 'Company profile not found.', code: 'COMPANY_NOT_FOUND' };
  }
  return company;
}

async function updateMyCompanyProfile(userId, updateData) {
  const company = await Company.findOne({ userId, isDeleted: false });
  if (!company) {
    throw { statusCode: 404, message: 'Company profile not found.', code: 'COMPANY_NOT_FOUND' };
  }

  const allowedFields = [
    'companyName',
    'phone',
    'address',
    'governorate',
    'area',
    'industry',
    'website',
    'contactPerson',
    'contactPersonPhone'
  ];

  allowedFields.forEach((field) => {
    if (updateData[field] !== undefined) {
      company[field] = updateData[field];
    }
  });

  await company.save();
  return company;
}

async function getCompanyDashboardStats(companyId) {
  const [totalAvailableCandidates, requestsCount, company] = await Promise.all([
    Candidate.countDocuments({ availabilityStatus: 'Available', accountStatus: 'active', isDeleted: false }),
    RecruitmentRequest.countDocuments({ companyId }),
    Company.findById(companyId)
  ]);

  return {
    totalAvailableCandidates,
    myRequestsCount: requestsCount,
    searchesUsed: company.searchesUsed || 0,
    searchLimit: company.searchLimit || 100,
    exportsUsed: company.exportsUsed || 0,
    exportLimit: company.exportLimit || 20,
    viewsUsed: company.viewsUsed || 0,
    viewLimit: company.viewLimit || 200,
    verificationStatus: company.verificationStatus,
    subscriptionStatus: company.subscriptionStatus,
    subscriptionPlan: company.subscriptionPlan,
    subscriptionEndDate: company.subscriptionEndDate
  };
}

async function suggestJobTitle(companyOrId, { proposedTitle, category, notes }, req) {
  const { sanitizeText } = require('../middleware/sanitize.middleware');
  if (typeof proposedTitle !== 'string') {
    throw { statusCode: 400, message: 'يرجى إدخال المسمى الوظيفي المقترح كنص صحيح.', code: 'INVALID_TITLE' };
  }
  const cleanTitle = sanitizeText(proposedTitle, 120);
  if (cleanTitle.length < 2) {
    throw { statusCode: 400, message: 'يرجى إدخال المسمى الوظيفي المقترح (حرفين على الأقل).', code: 'TITLE_REQUIRED' };
  }
  const cleanCategory = typeof category === 'string' ? sanitizeText(category, 100) : '';
  const cleanNotes = typeof notes === 'string' ? sanitizeText(notes, 400) : '';

  const company = companyOrId && typeof companyOrId === 'object' && companyOrId._id
    ? companyOrId
    : await Company.findById(companyOrId).lean();
  const companyId = company?._id || companyOrId;

  const suggestion = await JobSuggestion.create({
    companyId,
    source: 'subscriber',
    priority: 2, // High priority ahead of public home-page requests
    subscriptionPlan: company?.subscriptionPlan || '',
    whatsappPhone: company?.phone || '',
    whatsappPhoneNormalized: company?.phoneNormalized || '',
    requesterName: company?.companyName || '',
    proposedTitle: cleanTitle,
    category: cleanCategory,
    notes: cleanNotes,
    status: 'Pending'
  });

  await logActivity({
    actorId: req.user._id,
    actorRole: req.user.role || 'company',
    companyId,
    action: 'JOB_SUGGESTION_SUBMITTED',
    entityType: 'Job',
    metadata: { proposedTitle: cleanTitle, priority: 'subscriber' },
    req
  }).catch(() => {});

  return suggestion;
}

async function listMyJobSuggestions(companyId) {
  return JobSuggestion.find({ companyId })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
}

module.exports = {
  getMyCompanyProfile,
  updateMyCompanyProfile,
  getCompanyDashboardStats,
  suggestJobTitle,
  listMyJobSuggestions
};
