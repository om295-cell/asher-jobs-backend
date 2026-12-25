const mongoose = require('mongoose');
const User = require('../models/User');
const Candidate = require('../models/Candidate');
const Company = require('../models/Company');
const Job = require('../models/Job');
const JobCategory = require('../models/JobCategory');
const RecruitmentRequest = require('../models/RecruitmentRequest');
const CandidateReport = require('../models/CandidateReport');
const Subscription = require('../models/Subscription');
const SystemSetting = require('../models/SystemSetting');
const XLSX = require('xlsx');
const JSZip = require('jszip');
const { stringify } = require('csv-stringify/sync');
const { getPagination, formatPagination } = require('../utils/pagination');
const { logActivity } = require('./activity.service');
const { escapeRegex } = require('../middleware/sanitize.middleware');

function sanitizeExportCell(val) {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${val}`;
  }
  return val;
}

function buildAdminCandidateFilter(queryParams = {}) {
  const filter = { isDeleted: false };

  const {
    candidateId,
    candidateIds,
    jobId,
    desiredJobId,
    categoryId,
    careerLevel,
    governorate,
    area,
    availability,
    availabilityStatus,
    accountStatus,
    minExperience,
    maxExperience,
    minExp,
    maxExp,
    keyword
  } = queryParams;

  const andClauses = [];

  if (candidateId && mongoose.Types.ObjectId.isValid(candidateId)) {
    filter._id = new mongoose.Types.ObjectId(candidateId);
  } else if (candidateIds) {
    const ids = (Array.isArray(candidateIds) ? candidateIds : String(candidateIds).split(','))
      .map((id) => String(id).trim())
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    if (ids.length > 0) {
      filter._id = { $in: ids };
    }
  }

  const effectiveJobId = jobId || desiredJobId;
  const cleanLevel = typeof careerLevel === 'string' && careerLevel !== 'ALL' ? careerLevel.trim() : '';

  if (effectiveJobId && effectiveJobId !== 'ALL') {
    if (mongoose.Types.ObjectId.isValid(effectiveJobId)) {
      const jidObj = new mongoose.Types.ObjectId(effectiveJobId);
      if (cleanLevel) {
        andClauses.push({
          $or: [
            { desiredJobId: jidObj, careerLevel: cleanLevel },
            { secondJobId: jidObj, secondCareerLevel: cleanLevel },
            { thirdJobId: jidObj, thirdCareerLevel: cleanLevel },
            { desiredJobs: { $elemMatch: { jobId: jidObj, careerLevel: cleanLevel } } }
          ]
        });
      } else {
        andClauses.push({
          $or: [
            { desiredJobId: jidObj },
            { secondJobId: jidObj },
            { thirdJobId: jidObj },
            { 'desiredJobs.jobId': jidObj }
          ]
        });
      }
    } else {
      andClauses.push({ desiredJobId: effectiveJobId });
    }
  } else if (cleanLevel) {
    andClauses.push({
      $or: [
        { careerLevel: cleanLevel },
        { secondCareerLevel: cleanLevel },
        { thirdCareerLevel: cleanLevel },
        { 'desiredJobs.careerLevel': cleanLevel }
      ]
    });
  }

  if (categoryId && categoryId !== 'ALL') {
    if (mongoose.Types.ObjectId.isValid(categoryId)) {
      filter.categoryId = new mongoose.Types.ObjectId(categoryId);
    } else {
      filter.categoryId = categoryId;
    }
  }

  const effectiveAvailability = availability || availabilityStatus;
  if (effectiveAvailability && effectiveAvailability !== 'ALL') {
    filter.availabilityStatus = effectiveAvailability;
  }
  if (accountStatus && accountStatus !== 'ALL') {
    filter.accountStatus = accountStatus;
  }
  if (governorate && governorate !== 'ALL' && governorate.trim()) {
    filter.governorate = new RegExp(escapeRegex(governorate.trim()), 'i');
  }
  if (area && area !== 'ALL' && area.trim()) {
    filter.area = new RegExp(escapeRegex(area.trim()), 'i');
  }

  const effectiveMinExp = minExperience !== undefined && minExperience !== '' ? minExperience : minExp;
  const effectiveMaxExp = maxExperience !== undefined && maxExperience !== '' ? maxExperience : maxExp;
  if ((effectiveMinExp !== undefined && effectiveMinExp !== '') || (effectiveMaxExp !== undefined && effectiveMaxExp !== '')) {
    filter.yearsOfExperience = {};
    if (effectiveMinExp !== undefined && effectiveMinExp !== '') {
      filter.yearsOfExperience.$gte = Number(effectiveMinExp);
    }
    if (effectiveMaxExp !== undefined && effectiveMaxExp !== '') {
      filter.yearsOfExperience.$lte = Number(effectiveMaxExp);
    }
  }

  if (keyword && keyword.trim()) {
    const kw = keyword.trim();
    const regex = new RegExp(escapeRegex(kw), 'i');
    andClauses.push({
      $or: [
        { fullName: regex },
        { phone: regex },
        { phoneNormalized: regex },
        { email: regex },
        { area: regex },
        { governorate: regex },
        { qualification: regex },
        { skills: { $in: [regex] } }
      ]
    });
  }

  if (andClauses.length > 0) {
    filter.$and = andClauses;
  }

  return filter;
}

async function getDashboardMetrics() {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const AdminNotification = require('../models/AdminNotification');
  const { RecommendationRequest } = require('../models/RecommendationRequest');

  const [
    totalCandidates,
    availableCandidates,
    totalCompanies,
    pendingCompanies,
    approvedCompanies,
    activeSubscriptions,
    pendingReports,
    totalRequests,
    pendingRecommendations,
    unreadNotifications,
    totalJobs,
    totalCategories,
    candidatesToday,
    companiesToday,
    candidatesByAvailability,
    topJobsAggregation
  ] = await Promise.all([
    Candidate.countDocuments({ isDeleted: false }),
    Candidate.countDocuments({ availabilityStatus: 'Available', isDeleted: false, accountStatus: 'active' }),
    Company.countDocuments({ isDeleted: { $ne: true } }),
    Company.countDocuments({ verificationStatus: 'Pending', isDeleted: { $ne: true } }),
    Company.countDocuments({ verificationStatus: 'Approved', isDeleted: { $ne: true } }),
    Company.countDocuments({ subscriptionStatus: 'active', isDeleted: { $ne: true } }),
    CandidateReport.countDocuments({ status: 'Open' }),
    RecruitmentRequest.countDocuments(),
    RecommendationRequest.countDocuments({ status: { $in: ['pending', 'phone_duplicate_pending'] } }).catch(() => 0),
    AdminNotification.countDocuments({ status: 'unread', isArchived: false }).catch(() => 0),
    Job.countDocuments({ isActive: true }).catch(() => 0),
    JobCategory.countDocuments({ isActive: true, systemGenerated: { $ne: true } }).catch(() => 0),
    Candidate.countDocuments({ createdAt: { $gte: startOfToday }, isDeleted: false }),
    Company.countDocuments({ createdAt: { $gte: startOfToday }, isDeleted: false }),
    Candidate.aggregate([
      { $match: { isDeleted: false } },
      { $group: { _id: '$availabilityStatus', count: { $sum: 1 } } }
    ]),
    Candidate.aggregate([
      { $match: { isDeleted: false } },
      { $group: { _id: '$desiredJobId', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 6 },
      {
        $lookup: {
          from: 'jobs',
          localField: '_id',
          foreignField: '_id',
          as: 'job'
        }
      },
      { $unwind: '$job' },
      {
        $project: {
          _id: 1,
          count: 1,
          name: '$job.name',
          nameAr: '$job.nameAr'
        }
      }
    ])
  ]);

  return {
    totalCandidates,
    availableCandidates,
    totalCompanies,
    pendingCompanies,
    approvedCompanies,
    activeSubscriptions,
    pendingReports,
    totalRequests,
    pendingRecommendations,
    unreadNotifications,
    totalJobs,
    totalCategories,
    candidatesToday,
    companiesToday,
    candidatesByAvailability: candidatesByAvailability.reduce((acc, curr) => {
      acc[curr._id] = curr.count;
      return acc;
    }, {}),
    topJobs: topJobsAggregation
  };
}

async function listCandidatesForAdmin(queryParams) {
  const { page, limit, skip } = getPagination(queryParams, 20);
  const filter = buildAdminCandidateFilter(queryParams);
  const effectiveJobId = queryParams.jobId || queryParams.desiredJobId;
  const isJobValid = effectiveJobId && effectiveJobId !== 'ALL' && mongoose.Types.ObjectId.isValid(effectiveJobId);
  const targetJobObjId = isJobValid ? new mongoose.Types.ObjectId(effectiveJobId) : null;

  let items;
  let total;

  if (targetJobObjId) {
    const [rawItems, count] = await Promise.all([
      Candidate.aggregate([
        { $match: filter },
        {
          $addFields: {
            matchPriority: {
              $cond: [
                { $eq: ['$desiredJobId', targetJobObjId] },
                1,
                {
                  $cond: [
                    { $eq: ['$secondJobId', targetJobObjId] },
                    2,
                    {
                      $cond: [
                        { $eq: ['$thirdJobId', targetJobObjId] },
                        3,
                        4
                      ]
                    }
                  ]
                }
              ]
            }
          }
        },
        { $sort: { matchPriority: 1, createdAt: -1 } },
        { $skip: skip },
        { $limit: limit }
      ]),
      Candidate.countDocuments(filter)
    ]);

    total = count;
    items = await Candidate.populate(rawItems, [
      { path: 'desiredJobId', select: 'name nameAr' },
      { path: 'secondJobId', select: 'name nameAr' },
      { path: 'thirdJobId', select: 'name nameAr' },
      { path: 'categoryId', select: 'name nameAr' },
      { path: 'userId', select: 'role accountStatus isBlocked email phone' },
      { path: 'invitedBy', select: 'fullName phone' }
    ]);
  } else {
    const [rawItems, count] = await Promise.all([
      Candidate.find(filter)
        .populate('desiredJobId', 'name nameAr')
        .populate('secondJobId', 'name nameAr')
        .populate('thirdJobId', 'name nameAr')
        .populate('categoryId', 'name nameAr')
        .populate('userId', 'role accountStatus isBlocked email phone')
        .populate('invitedBy', 'fullName phone')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Candidate.countDocuments(filter)
    ]);
    items = rawItems;
    total = count;
  }

  return {
    items,
    pagination: formatPagination(total, page, limit)
  };
}

async function exportCandidatesForAdmin(queryParams = {}, adminUser = null, req = null) {
  const filter = buildAdminCandidateFilter(queryParams);
  const requestedLimit = parseInt(queryParams.limit, 10);
  const limit = requestedLimit && requestedLimit > 0 ? Math.min(requestedLimit, 5000) : 1000;
  const format = (queryParams.format || 'xlsx').toLowerCase() === 'csv' ? 'csv' : 'xlsx';

  const candidates = await Candidate.find(filter)
    .select('fullName phone desiredJobId careerLevel')
    .populate('desiredJobId', 'name nameAr')
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  // Strictly ONLY the 4 collected fields
  const rows = candidates.map((c) => ({
    'اسم المرشح': sanitizeExportCell(c.fullName || 'N/A'),
    'رقم الهاتف': sanitizeExportCell(c.phone || 'N/A'),
    'المسمى الوظيفي': sanitizeExportCell(c.desiredJobId ? (c.desiredJobId.nameAr || c.desiredJobId.name) : 'N/A'),
    'مستوى الخبرة': sanitizeExportCell(c.careerLevel || 'N/A')
  }));

  if (adminUser) {
    await logActivity({
      actorId: adminUser._id,
      actorRole: 'admin',
      action: 'EXPORT_CREATED',
      entityType: 'Candidate',
      metadata: { format, count: rows.length, queryParams },
      req
    }).catch(() => {});
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  const singleSuffix = queryParams.candidateId ? '_single' : '';
  if (format === 'csv') {
    const csvData = '\ufeff' + stringify(rows, { header: true });
    return {
      data: csvData,
      contentType: 'text/csv; charset=utf-8',
      filename: `asher_admin_candidates${singleSuffix}_${dateStr}.csv`
    };
  }

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Candidates');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  return {
    data: buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `asher_admin_candidates${singleSuffix}_${dateStr}.xlsx`
  };
}

function getSafeAdminSheetName(name, fallback = 'Candidates') {
  if (!name || typeof name !== 'string') return fallback;
  const clean = name.replace(/[\\/?*[\]:]/g, '').trim().slice(0, 30);
  return clean || fallback;
}

function buildBulkTitleQuery(jobId, careerLevel = '', availability = '') {
  const jId = mongoose.Types.ObjectId.isValid(jobId) ? new mongoose.Types.ObjectId(jobId) : jobId;
  const cleanLevel = (careerLevel || '').trim();
  const query = { isDeleted: false };

  if (availability && availability !== 'ALL') {
    query.availabilityStatus = availability;
  }

  if (cleanLevel && cleanLevel !== 'all' && cleanLevel !== 'الكل') {
    query.$or = [
      { desiredJobId: jId, careerLevel: cleanLevel },
      { secondJobId: jId, secondCareerLevel: cleanLevel },
      { thirdJobId: jId, thirdCareerLevel: cleanLevel },
      { desiredJobs: { $elemMatch: { jobId: jId, careerLevel: cleanLevel } } }
    ];
  } else {
    query.$or = [
      { desiredJobId: jId },
      { secondJobId: jId },
      { thirdJobId: jId },
      { 'desiredJobs.jobId': jId }
    ];
  }

  return query;
}

async function previewBulkCandidatesForAdmin(items = [], options = {}) {
  const validItems = (Array.isArray(items) ? items : [])
    .filter((i) => i && i.jobId && mongoose.Types.ObjectId.isValid(i.jobId))
    .slice(0, 20);

  const availability = options.availability || '';

  const results = await Promise.all(
    validItems.map(async (item) => {
      const job = await Job.findById(item.jobId).select('name nameAr categoryId').populate('categoryId', 'name nameAr').lean();
      if (!job) {
        return { jobId: item.jobId, job: null, careerLevel: item.careerLevel || '', quantity: 0, availableCount: 0, preview: [] };
      }
      const careerLevel = (item.careerLevel || '').trim();
      const rawQty = Number(item.quantity);
      const limitQty = rawQty > 0 ? Math.min(Math.floor(rawQty), 1000) : 50;
      const matchQuery = buildBulkTitleQuery(job._id, careerLevel, availability);

      const [availableCount, preview] = await Promise.all([
        Candidate.countDocuments(matchQuery),
        Candidate.find(matchQuery)
          .select('fullName phone careerLevel availabilityStatus governorate area yearsOfExperience desiredJobId')
          .populate('desiredJobId', 'name nameAr')
          .sort({ createdAt: -1 })
          .limit(Math.min(limitQty, 5))
          .lean()
      ]);

      return {
        jobId: String(job._id),
        job,
        careerLevel,
        quantity: rawQty > 0 ? Math.min(Math.floor(rawQty), 1000) : availableCount,
        availableCount,
        preview
      };
    })
  );

  return { items: results };
}

async function bulkExportCandidatesForAdmin(payload = {}, adminUser = null, req = null) {
  const format = payload.format || payload.exportFormat || 'multi_sheet';
  const availability = payload.availability || '';
  const validItems = (Array.isArray(payload.items) ? payload.items : [])
    .filter((i) => i && i.jobId && mongoose.Types.ObjectId.isValid(i.jobId))
    .slice(0, 20);

  if (validItems.length === 0) {
    throw { statusCode: 400, message: 'يرجى إضافة مسمى وظيفي واحد على الأقل للتصدير المجمع.', code: 'BULK_ITEMS_EMPTY' };
  }

  const nowStr = new Date().toISOString().slice(0, 10);

  const formatRow = (c, jobTitleName, careerLevelFilter = '') => ({
    'اسم المرشح': sanitizeExportCell(c.fullName || 'N/A'),
    'رقم الهاتف': sanitizeExportCell(c.phone || 'N/A'),
    'المسمى الوظيفي': sanitizeExportCell(jobTitleName || (c.desiredJobId ? (c.desiredJobId.nameAr || c.desiredJobId.name) : 'N/A')),
    'مستوى الخبرة': sanitizeExportCell(c.careerLevel || careerLevelFilter || 'N/A')
  });

  if (format === 'zip') {
    const zip = new JSZip();
    const usedFiles = new Set();
    let totalRows = 0;

    for (const item of validItems) {
      const job = await Job.findById(item.jobId).select('name nameAr').lean();
      if (!job) continue;
      const jobName = job.nameAr || job.name || 'Job';
      const careerLevel = (item.careerLevel || '').trim();
      const rawQty = Number(item.quantity);
      const limitQty = rawQty > 0 ? Math.min(Math.floor(rawQty), 2000) : 2000;

      const matchQuery = buildBulkTitleQuery(job._id, careerLevel, availability);
      const candidates = await Candidate.find(matchQuery)
        .select('fullName phone careerLevel desiredJobId')
        .populate('desiredJobId', 'name nameAr')
        .sort({ createdAt: -1 })
        .limit(limitQty)
        .lean();

      const rows = candidates.map((c) => formatRow(c, jobName, careerLevel));
      totalRows += rows.length;

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(
        rows.length > 0 ? rows : [{ 'ملاحظة': `لا يوجد مرشحون لمسمى ${jobName}${careerLevel ? ` بمستوى ${careerLevel}` : ''}` }]
      );
      XLSX.utils.book_append_sheet(wb, ws, getSafeAdminSheetName(jobName, 'المرشحون'));
      const singleBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

      let baseFile = `${jobName.replace(/[/\\?%*:|"<>]/g, '_')}${careerLevel ? `_${careerLevel.replace(/[/\\?%*:|"<>]/g, '_')}` : ''}`;
      let fileName = `${baseFile}.xlsx`;
      let counter = 1;
      while (usedFiles.has(fileName)) {
        fileName = `${baseFile}_${counter++}.xlsx`;
      }
      usedFiles.add(fileName);
      zip.file(fileName, singleBuffer);
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    if (adminUser) {
      await logActivity({
        actorId: adminUser._id,
        actorRole: 'admin',
        action: 'EXPORT_CREATED',
        entityType: 'Candidate',
        metadata: { format: 'zip', titlesCount: validItems.length, count: totalRows },
        req
      }).catch(() => {});
    }

    return {
      data: zipBuffer,
      contentType: 'application/zip',
      filename: `asher_admin_bulk_archive_${nowStr}.zip`
    };
  }

  const workbook = XLSX.utils.book_new();
  const combinedRows = [];
  const usedSheetNames = new Set();

  for (const item of validItems) {
    const job = await Job.findById(item.jobId).select('name nameAr').lean();
    if (!job) continue;
    const jobName = job.nameAr || job.name || 'Job';
    const careerLevel = (item.careerLevel || '').trim();
    const rawQty = Number(item.quantity);
    const limitQty = rawQty > 0 ? Math.min(Math.floor(rawQty), 2000) : 2000;

    const matchQuery = buildBulkTitleQuery(job._id, careerLevel, availability);
    const candidates = await Candidate.find(matchQuery)
      .select('fullName phone careerLevel desiredJobId')
      .populate('desiredJobId', 'name nameAr')
      .sort({ createdAt: -1 })
      .limit(limitQty)
      .lean();

    const rows = candidates.map((c) => formatRow(c, jobName, careerLevel));

    if (format === 'multi_sheet') {
      let sheetName = getSafeAdminSheetName(jobName, 'مرشحون');
      let counter = 1;
      while (usedSheetNames.has(sheetName)) {
        sheetName = `${sheetName.slice(0, 26)}_${counter++}`;
      }
      usedSheetNames.add(sheetName);
      const ws = XLSX.utils.json_to_sheet(
        rows.length > 0 ? rows : [{ 'ملاحظة': `لا يوجد مرشحون لمسمى ${jobName}${careerLevel ? ` بمستوى ${careerLevel}` : ''}` }]
      );
      XLSX.utils.book_append_sheet(workbook, ws, sheetName);
    }
    combinedRows.push(...rows);
  }

  if (format === 'single_sheet' || format === 'single_sheet_categorized') {
    const ws = XLSX.utils.json_to_sheet(
      combinedRows.length > 0 ? combinedRows : [{ 'ملاحظة': 'لا يوجد مرشحون مطابقون' }]
    );
    XLSX.utils.book_append_sheet(workbook, ws, 'كافة المرشحين');
  }

  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  if (adminUser) {
    await logActivity({
      actorId: adminUser._id,
      actorRole: 'admin',
      action: 'EXPORT_CREATED',
      entityType: 'Candidate',
      metadata: { format, titlesCount: validItems.length, count: combinedRows.length },
      req
    }).catch(() => {});
  }

  return {
    data: buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `asher_admin_bulk_${format === 'multi_sheet' ? 'multisheet' : 'combined'}_${nowStr}.xlsx`
  };
}

const { normalizeEgyptianPhone } = require('../utils/phoneNormalizer');

async function updateCandidateAdmin(candidateId, updateData, adminUser, req) {
  const candidate = await Candidate.findById(candidateId);
  if (!candidate) {
    throw { statusCode: 404, message: 'Candidate not found.', code: 'CANDIDATE_NOT_FOUND' };
  }

  const allowedFields = [
    'fullName',
    'email',
    'governorate',
    'area',
    'yearsOfExperience',
    'qualification',
    'skills',
    'availabilityStatus',
    'accountStatus',
    'profileStatus',
    'careerLevel',
    'secondCareerLevel',
    'thirdCareerLevel',
    'referredByName',
    'referredByPhone',
    'adminNotes'
  ];

  allowedFields.forEach((field) => {
    if (updateData[field] !== undefined) {
      candidate[field] = updateData[field];
    }
  });

  // Handle phone change with Egyptian normalization & uniqueness guard
  if (updateData.phone !== undefined && String(updateData.phone).trim()) {
    const rawPhone = String(updateData.phone).trim();
    const norm = normalizeEgyptianPhone(rawPhone);
    const normalized = norm.isValid ? norm.normalized : rawPhone.replace(/\s+/g, '');

    if (normalized !== candidate.phoneNormalized) {
      const duplicate = await Candidate.findOne({
        _id: { $ne: candidate._id },
        phoneNormalized: normalized
      }).select('_id fullName').lean();

      if (duplicate) {
        throw {
          statusCode: 409,
          message: `رقم الهاتف مسجل بالفعل لمرشح آخر (${duplicate.fullName}).`,
          code: 'DUPLICATE_PHONE'
        };
      }
      candidate.phoneNormalized = normalized;
    }
    candidate.phone = norm.isValid ? norm.local : rawPhone;

    if (candidate.userId) {
      await User.findByIdAndUpdate(candidate.userId, {
        phone: candidate.phone,
        phoneNormalized: candidate.phoneNormalized
      }).catch(() => {});
    }
  }

  // Handle primary, secondary, tertiary job titles and keep desiredJobs synced
  const touchedJobs =
    updateData.desiredJobId !== undefined ||
    updateData.secondJobId !== undefined ||
    updateData.thirdJobId !== undefined ||
    updateData.careerLevel !== undefined ||
    updateData.secondCareerLevel !== undefined ||
    updateData.thirdCareerLevel !== undefined;

  if (updateData.desiredJobId) {
    const job = await Job.findById(updateData.desiredJobId);
    if (job) {
      candidate.desiredJobId = job._id;
      if (updateData.categoryId === undefined) {
        candidate.categoryId = job.categoryId;
      }
    }
  }

  if (updateData.secondJobId !== undefined) {
    if (!updateData.secondJobId) {
      candidate.secondJobId = null;
      candidate.secondCareerLevel = '';
    } else {
      const job2 = await Job.findById(updateData.secondJobId);
      if (job2) candidate.secondJobId = job2._id;
    }
  }

  if (updateData.thirdJobId !== undefined) {
    if (!updateData.thirdJobId) {
      candidate.thirdJobId = null;
      candidate.thirdCareerLevel = '';
    } else {
      const job3 = await Job.findById(updateData.thirdJobId);
      if (job3) candidate.thirdJobId = job3._id;
    }
  }

  if (updateData.categoryId) {
    candidate.categoryId = updateData.categoryId;
  }

  if (touchedJobs) {
    const jobIdsToLoad = [candidate.desiredJobId, candidate.secondJobId, candidate.thirdJobId].filter(Boolean);
    const loadedJobs = await Job.find({ _id: { $in: jobIdsToLoad } }).select('name nameAr categoryId').lean();
    const jobMap = new Map(loadedJobs.map((j) => [String(j._id), j]));

    const syncedDesiredJobs = [];
    if (candidate.desiredJobId && jobMap.has(String(candidate.desiredJobId))) {
      const j = jobMap.get(String(candidate.desiredJobId));
      syncedDesiredJobs.push({
        jobId: j._id,
        jobTitle: j.name || '',
        jobTitleAr: j.nameAr || j.name || '',
        careerLevel: candidate.careerLevel || '',
        priority: 1
      });
    }
    if (candidate.secondJobId && jobMap.has(String(candidate.secondJobId))) {
      const j = jobMap.get(String(candidate.secondJobId));
      syncedDesiredJobs.push({
        jobId: j._id,
        jobTitle: j.name || '',
        jobTitleAr: j.nameAr || j.name || '',
        careerLevel: candidate.secondCareerLevel || '',
        priority: 2
      });
    }
    if (candidate.thirdJobId && jobMap.has(String(candidate.thirdJobId))) {
      const j = jobMap.get(String(candidate.thirdJobId));
      syncedDesiredJobs.push({
        jobId: j._id,
        jobTitle: j.name || '',
        jobTitleAr: j.nameAr || j.name || '',
        careerLevel: candidate.thirdCareerLevel || '',
        priority: 3
      });
    }
    candidate.desiredJobs = syncedDesiredJobs;
  }

  if (updateData.yearsOfExperience !== undefined) {
    candidate.yearsOfExperience = Math.max(0, Number(updateData.yearsOfExperience) || 0);
  }

  await candidate.save();

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: 'CANDIDATE_UPDATED_BY_ADMIN',
    entityType: 'Candidate',
    entityId: candidate._id,
    metadata: { candidateName: candidate.fullName, updatedFields: Object.keys(updateData || {}) },
    req
  });

  return candidate;
}

async function updateCandidateStatus(candidateId, availabilityStatus, adminUser, req) {
  const candidate = await Candidate.findByIdAndUpdate(
    candidateId,
    { availabilityStatus },
    { new: true }
  );

  if (!candidate) {
    throw { statusCode: 404, message: 'Candidate not found.', code: 'CANDIDATE_NOT_FOUND' };
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: 'CANDIDATE_STATUS_CHANGED',
    entityType: 'Candidate',
    entityId: candidate._id,
    metadata: { newStatus: availabilityStatus },
    req
  });

  return candidate;
}

async function toggleBlockCandidate(candidateId, isBlocked, blockReason, adminUser, req) {
  const candidate = await Candidate.findById(candidateId);
  if (!candidate) {
    throw { statusCode: 404, message: 'Candidate not found.', code: 'CANDIDATE_NOT_FOUND' };
  }

  candidate.accountStatus = isBlocked ? 'blocked' : 'active';
  await candidate.save();

  if (candidate.userId) {
    await User.findByIdAndUpdate(candidate.userId, {
      isBlocked,
      blockReason: blockReason || ''
    });
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: isBlocked ? 'ACCOUNT_BLOCKED' : 'ACCOUNT_UNBLOCKED',
    entityType: 'Candidate',
    entityId: candidate._id,
    metadata: { isBlocked, blockReason },
    req
  });

  return candidate;
}

async function softDeleteCandidate(candidateId, adminUser, req) {
  const candidate = await Candidate.findByIdAndUpdate(
    candidateId,
    { isDeleted: true, deletedAt: new Date(), accountStatus: 'deactivated' },
    { new: true }
  );

  if (!candidate) {
    throw { statusCode: 404, message: 'Candidate not found.', code: 'CANDIDATE_NOT_FOUND' };
  }

  if (candidate.userId) {
    await User.findByIdAndUpdate(candidate.userId, { accountStatus: 'deactivated' });
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: 'CANDIDATE_DELETED',
    entityType: 'Candidate',
    entityId: candidate._id,
    metadata: { candidateName: candidate.fullName },
    req
  });

  return { success: true };
}

async function listCompaniesForAdmin(queryParams) {
  const { page, limit, skip } = getPagination(queryParams, 20);
  const filter = { isDeleted: { $ne: true } };

  const { verificationStatus, subscriptionStatus, keyword } = queryParams;

  if (verificationStatus && verificationStatus !== 'ALL') {
    filter.verificationStatus = verificationStatus;
  }

  if (subscriptionStatus && subscriptionStatus !== 'ALL') {
    filter.subscriptionStatus = subscriptionStatus;
  }

  if (keyword && keyword.trim()) {
    const regex = new RegExp(escapeRegex(keyword.trim()), 'i');
    filter.$or = [
      { companyName: regex },
      { email: regex },
      { phone: regex },
      { contactPerson: regex },
      { area: regex }
    ];
  }

  const [items, total] = await Promise.all([
    Company.find(filter)
      .populate('userId', 'isBlocked blockReason email phone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Company.countDocuments(filter)
  ]);

  return {
    items,
    pagination: formatPagination(total, page, limit)
  };
}

async function approveCompany(companyId, adminUser, req) {
  const company = await Company.findById(companyId);
  if (!company) {
    throw { statusCode: 404, message: 'Company not found.', code: 'COMPANY_NOT_FOUND' };
  }

  company.verificationStatus = 'Approved';
  company.rejectionReason = '';
  company.approvedAt = new Date();
  company.approvedBy = adminUser._id;
  await company.save();

  if (company.userId) {
    await User.findByIdAndUpdate(company.userId, { accountStatus: 'active' });
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: 'COMPANY_APPROVED',
    entityType: 'Company',
    entityId: company._id,
    metadata: { companyName: company.companyName },
    req
  });

  return company;
}

async function rejectCompany(companyId, reason, adminUser, req) {
  const company = await Company.findById(companyId);
  if (!company) {
    throw { statusCode: 404, message: 'Company not found.', code: 'COMPANY_NOT_FOUND' };
  }

  company.verificationStatus = 'Rejected';
  company.rejectionReason = reason || 'Requirements not met.';
  await company.save();

  if (company.userId) {
    await User.findByIdAndUpdate(company.userId, { accountStatus: 'suspended' });
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: 'COMPANY_REJECTED',
    entityType: 'Company',
    entityId: company._id,
    metadata: { companyName: company.companyName, reason },
    req
  });

  return company;
}

async function toggleBlockCompany(companyId, isBlocked, blockReason, adminUser, req) {
  const company = await Company.findById(companyId);
  if (!company) {
    throw { statusCode: 404, message: 'Company not found.', code: 'COMPANY_NOT_FOUND' };
  }

  company.isBlocked = isBlocked;
  company.blockReason = blockReason || '';
  if (isBlocked) {
    company.verificationStatus = 'Blocked';
    company.accountStatus = 'banned';
  } else {
    company.verificationStatus = 'Approved';
    company.accountStatus = 'active';
  }
  await company.save();

  if (company.userId) {
    await User.findByIdAndUpdate(
      company.userId,
      isBlocked
        ? {
            $set: { isBlocked: true, blockReason: blockReason || '', accountStatus: 'suspended' },
            $inc: { tokenVersion: 1 }
          }
        : {
            $set: { isBlocked: false, blockReason: '', accountStatus: 'active' }
          }
    );
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: isBlocked ? 'ACCOUNT_BLOCKED' : 'ACCOUNT_UNBLOCKED',
    entityType: 'Company',
    entityId: company._id,
    metadata: { companyName: company.companyName, isBlocked, blockReason },
    req
  });

  return company;
}

async function updateCompanySubscription(companyId, subData, adminUser, req) {
  const company = await Company.findById(companyId);
  if (!company) {
    throw { statusCode: 404, message: 'Company not found.', code: 'COMPANY_NOT_FOUND' };
  }

  const {
    subscriptionPlan,
    subscriptionStatus,
    durationDays,
    monthlyPriceEgp,
    searchLimit,
    exportLimit,
    viewLimit
  } = subData;

  if (subscriptionPlan) company.subscriptionPlan = subscriptionPlan;
  if (subscriptionStatus) company.subscriptionStatus = subscriptionStatus;
  if (monthlyPriceEgp !== undefined) {
    const normalizedPrice = Math.max(0, Number(monthlyPriceEgp) || 0);
    company.monthlyPriceEgp = normalizedPrice;
    company.subscriptionPriceEgp = normalizedPrice;
  }
  if (searchLimit !== undefined) company.searchLimit = Number(searchLimit);
  if (exportLimit !== undefined) company.exportLimit = Number(exportLimit);
  if (viewLimit !== undefined) company.viewLimit = Number(viewLimit);

  if (durationDays) {
    company.subscriptionStartDate = new Date();
    company.subscriptionEndDate = new Date(Date.now() + Number(durationDays) * 24 * 60 * 60 * 1000);
  }

  await company.save();

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: 'SUBSCRIPTION_CHANGED',
    entityType: 'Company',
    entityId: company._id,
    metadata: { subscriptionPlan: company.subscriptionPlan, status: company.subscriptionStatus },
    req
  });

  return company;
}

// Job & Category catalogue memory cache for ultra-fast response times (<2ms)
let jobsCache = { active: null, all: null, expiresAt: 0 };
let categoriesCache = { active: null, all: null, expiresAt: 0 };
const CATALOG_CACHE_TTL_MS = 60000; // 60 seconds

function invalidateCatalogueCache() {
  jobsCache = { active: null, all: null, expiresAt: 0 };
  categoriesCache = { active: null, all: null, expiresAt: 0 };
}

// Job catalogue management
async function getAllJobs(includeInactive = false) {
  const now = Date.now();
  const cacheKey = includeInactive ? 'all' : 'active';
  if (jobsCache[cacheKey] && now < jobsCache.expiresAt) {
    return jobsCache[cacheKey];
  }

  const query = includeInactive ? {} : { isActive: true };
  const jobs = await Job.find(query)
    .populate('categoryId', 'name nameAr sortOrder isActive')
    .sort({ sortOrder: 1, name: 1 })
    .lean();

  jobsCache[cacheKey] = jobs;
  jobsCache.expiresAt = now + CATALOG_CACHE_TTL_MS;
  return jobs;
}

// Job catalogue with candidate statistics (count of people per position)
async function getAllJobsWithCandidateCounts(includeInactive = true, queryParams = {}) {
  const query = includeInactive ? {} : { isActive: true };
  const jobs = await Job.find(query)
    .populate('categoryId', 'name nameAr sortOrder isActive')
    .sort({ sortOrder: 1, name: 1 })
    .lean();

  let primaryCountMap = new Map();
  let totalCountMap = new Map();

  try {
    const [primaryCounts, totalCounts] = await Promise.all([
      Candidate.aggregate([
        { $match: { isDeleted: false, desiredJobId: { $ne: null } } },
        { $group: { _id: '$desiredJobId', count: { $sum: 1 } } }
      ]),
      Candidate.aggregate([
        { $match: { isDeleted: false } },
        {
          $project: {
            allJobs: {
              $setUnion: [
                {
                  $filter: {
                    input: [
                      { $ifNull: ['$desiredJobId', null] },
                      { $ifNull: ['$secondJobId', null] },
                      { $ifNull: ['$thirdJobId', null] }
                    ],
                    as: 'id',
                    cond: { $ne: ['$$id', null] }
                  }
                },
                {
                  $map: {
                    input: { $ifNull: ['$desiredJobs', []] },
                    as: 'dj',
                    in: '$$dj.jobId'
                  }
                }
              ]
            }
          }
        },
        { $unwind: '$allJobs' },
        { $match: { allJobs: { $ne: null } } },
        { $group: { _id: '$allJobs', count: { $sum: 1 } } }
      ])
    ]);

    for (const p of primaryCounts) {
      if (p._id) primaryCountMap.set(p._id.toString(), p.count);
    }
    for (const t of totalCounts) {
      if (t._id) totalCountMap.set(t._id.toString(), t.count);
    }
  } catch (aggErr) {
    console.error('[Admin] Aggregating candidate counts failed, using fallback:', aggErr.message);
    try {
      const fallbackCounts = await Candidate.aggregate([
        { $match: { isDeleted: false, desiredJobId: { $ne: null } } },
        { $group: { _id: '$desiredJobId', count: { $sum: 1 } } }
      ]);
      for (const p of fallbackCounts) {
        if (p._id) {
          primaryCountMap.set(p._id.toString(), p.count);
          totalCountMap.set(p._id.toString(), p.count);
        }
      }
    } catch (fbErr) {
      console.error('[Admin] Fallback candidate aggregation error:', fbErr.message);
    }
  }

  let zeroCount = 0;
  let less10Count = 0;
  let less20Count = 0;
  let less50Count = 0;
  let twentyPlusCount = 0;

  const enrichedJobs = jobs.map((job) => {
    const jid = job._id.toString();
    const totalCount = totalCountMap.get(jid) || primaryCountMap.get(jid) || 0;
    const primaryCount = primaryCountMap.get(jid) || 0;

    if (totalCount === 0) zeroCount++;
    if (totalCount < 10) less10Count++;
    if (totalCount < 20) less20Count++;
    if (totalCount < 50) less50Count++;
    if (totalCount >= 20) twentyPlusCount++;

    return {
      ...job,
      candidateCount: totalCount,
      primaryCandidateCount: primaryCount
    };
  });

  const summary = {
    total: enrichedJobs.length,
    zeroCandidates: zeroCount,
    lessThan10: less10Count,
    lessThan20: less20Count,
    lessThan50: less50Count,
    twentyPlus: twentyPlusCount
  };

  let filteredJobs = enrichedJobs;
  const { candidateFilter, maxCandidates, minCandidates, categoryId, search, sortBy } = queryParams;

  if (categoryId && categoryId !== 'ALL') {
    filteredJobs = filteredJobs.filter(j => {
      const cId = j.categoryId?._id ? j.categoryId._id.toString() : j.categoryId?.toString();
      return cId === categoryId.toString();
    });
  }

  if (search && search.trim()) {
    const s = search.trim().toLowerCase();
    filteredJobs = filteredJobs.filter(j =>
      (j.name && j.name.toLowerCase().includes(s)) ||
      (j.nameAr && j.nameAr.includes(s))
    );
  }

  if (candidateFilter) {
    if (candidateFilter === 'zero') {
      filteredJobs = filteredJobs.filter(j => j.candidateCount === 0);
    } else if (candidateFilter === 'less_10') {
      filteredJobs = filteredJobs.filter(j => j.candidateCount < 10);
    } else if (candidateFilter === 'less_20') {
      filteredJobs = filteredJobs.filter(j => j.candidateCount < 20);
    } else if (candidateFilter === 'less_50') {
      filteredJobs = filteredJobs.filter(j => j.candidateCount < 50);
    } else if (candidateFilter === 'twenty_plus') {
      filteredJobs = filteredJobs.filter(j => j.candidateCount >= 20);
    } else if (candidateFilter === 'between_1_9') {
      filteredJobs = filteredJobs.filter(j => j.candidateCount >= 1 && j.candidateCount < 10);
    } else if (candidateFilter === 'between_10_19') {
      filteredJobs = filteredJobs.filter(j => j.candidateCount >= 10 && j.candidateCount < 20);
    } else if (candidateFilter === 'custom' && maxCandidates !== undefined && maxCandidates !== '') {
      const max = Number(maxCandidates);
      const min = minCandidates !== undefined && minCandidates !== '' ? Number(minCandidates) : 0;
      filteredJobs = filteredJobs.filter(j => j.candidateCount >= min && j.candidateCount <= max);
    }
  }

  if (sortBy) {
    if (sortBy === 'candidateCount_asc') {
      filteredJobs.sort((a, b) => a.candidateCount - b.candidateCount || a.nameAr.localeCompare(b.nameAr));
    } else if (sortBy === 'candidateCount_desc') {
      filteredJobs.sort((a, b) => b.candidateCount - a.candidateCount || a.nameAr.localeCompare(b.nameAr));
    } else if (sortBy === 'name') {
      filteredJobs.sort((a, b) => a.nameAr.localeCompare(b.nameAr));
    }
  }

  return {
    jobs: filteredJobs,
    allJobsCount: enrichedJobs.length,
    summary
  };
}

async function createJob(data) {
  const { name, nameAr, categoryId, description, isActive, sortOrder } = data;
  if (!name || !nameAr || !categoryId) {
    throw { statusCode: 400, message: 'Job name (English & Arabic) and category are required.', code: 'FIELDS_REQUIRED' };
  }

  const trimmedName = name.trim();
  const trimmedNameAr = nameAr.trim();

  // SEC-46: Prevent duplicate titles across all categories
  const existingJob = await Job.findOne({
    $or: [
      { name: new RegExp(`^${escapeRegex(trimmedName)}$`, 'i') },
      { nameAr: trimmedNameAr }
    ]
  }).lean();

  if (existingJob) {
    throw {
      statusCode: 409,
      message: `مسمى وظيفي بهذا الاسم موجود بالفعل (${existingJob.nameAr || existingJob.name}). لا يمكن تكرار نفس المسمى عبر الأقسام.`,
      code: 'JOB_ALREADY_EXISTS'
    };
  }

  const job = await Job.create({
    name: trimmedName,
    nameAr: trimmedNameAr,
    categoryId,
    description: description || '',
    isActive: isActive !== undefined ? isActive : true,
    sortOrder: sortOrder || 0
  });
  invalidateCatalogueCache();
  return job;
}

async function updateJob(id, data) {
  if (data.name || data.nameAr) {
    const orConditions = [];
    if (data.name) orConditions.push({ name: new RegExp(`^${escapeRegex(data.name.trim())}$`, 'i') });
    if (data.nameAr) orConditions.push({ nameAr: data.nameAr.trim() });

    const duplicate = await Job.findOne({
      _id: { $ne: id },
      $or: orConditions
    }).lean();

    if (duplicate) {
      throw {
        statusCode: 409,
        message: `مسمى وظيفي بهذا الاسم موجود بالفعل (${duplicate.nameAr || duplicate.name}). لا يمكن تكرار نفس المسمى عبر الأقسام.`,
        code: 'JOB_ALREADY_EXISTS'
      };
    }
  }

  const job = await Job.findByIdAndUpdate(id, data, { new: true });
  if (!job) throw { statusCode: 404, message: 'Job not found.', code: 'JOB_NOT_FOUND' };
  invalidateCatalogueCache();
  return job;
}

async function deleteJob(id) {
  const job = await Job.findByIdAndDelete(id);
  if (!job) throw { statusCode: 404, message: 'Job not found.', code: 'JOB_NOT_FOUND' };
  invalidateCatalogueCache();
  return { success: true };
}

// Category catalogue management
async function getAllCategories(includeInactive = false) {
  const now = Date.now();
  const cacheKey = includeInactive ? 'all' : 'active';
  if (categoriesCache[cacheKey] && now < categoriesCache.expiresAt) {
    return categoriesCache[cacheKey];
  }

  const query = includeInactive
    ? { name: { $ne: 'Uncategorized' }, nameAr: { $ne: 'غير مصنف' } }
    : { isActive: true, name: { $ne: 'Uncategorized' }, nameAr: { $ne: 'غير مصنف' } };
  const categories = await JobCategory.find(query).sort({ sortOrder: 1, name: 1 }).lean();

  categoriesCache[cacheKey] = categories;
  categoriesCache.expiresAt = now + CATALOG_CACHE_TTL_MS;
  return categories;
}

async function createCategory(data) {
  const { name, nameAr, description, isActive, sortOrder } = data;
  if (!name || !nameAr) {
    throw { statusCode: 400, message: 'Category name (English & Arabic) is required.', code: 'FIELDS_REQUIRED' };
  }
  const category = await JobCategory.create({
    name: name.trim(),
    nameAr: nameAr.trim(),
    description: description || '',
    isActive: isActive !== undefined ? isActive : true,
    sortOrder: sortOrder || 0
  });
  invalidateCatalogueCache();
  return category;
}

async function updateCategory(id, data) {
  // Always mark as manually edited when admin touches it —
  // this prevents the auto-seed from ever overriding these fields again.
  const updatePayload = { ...data, manuallyEdited: true };
  const cat = await JobCategory.findByIdAndUpdate(id, updatePayload, { new: true });
  if (!cat) throw { statusCode: 404, message: 'Category not found.', code: 'CATEGORY_NOT_FOUND' };
  invalidateCatalogueCache();
  return cat;
}

async function deleteCategory(id) {
  const cat = await JobCategory.findByIdAndDelete(id);
  if (!cat) throw { statusCode: 404, message: 'Category not found.', code: 'CATEGORY_NOT_FOUND' };
  invalidateCatalogueCache();
  return { success: true };
}

// System settings
async function getSettings() {
  const settings = await SystemSetting.find().lean();
  return settings;
}

async function updateSetting(key, value, description = '') {
  const setting = await SystemSetting.findOneAndUpdate(
    { key },
    { value, description },
    { new: true, upsert: true }
  );
  return setting;
}

async function getCandidateByIdAdmin(candidateId) {
  const candidate = await Candidate.findById(candidateId)
    .populate('desiredJobId', 'name nameAr categoryId')
    .populate('secondJobId', 'name nameAr categoryId')
    .populate('thirdJobId', 'name nameAr categoryId')
    .populate('categoryId', 'name nameAr')
    .populate('userId', 'role accountStatus isBlocked email phone')
    .populate('invitedBy', 'fullName phone')
    .lean();
  if (!candidate) throw { statusCode: 404, message: 'Candidate not found.', code: 'CANDIDATE_NOT_FOUND' };
  return candidate;
}

async function getCompanyByIdAdmin(companyId) {
  const company = await Company.findById(companyId)
    .populate('userId', 'role accountStatus isBlocked email phone')
    .lean();
  if (!company) throw { statusCode: 404, message: 'Company not found.', code: 'COMPANY_NOT_FOUND' };
  return company;
}

async function listRecruitmentRequestsAdmin(queryParams) {
  const { page, limit, skip } = getPagination(queryParams, 20);
  const filter = {};
  if (queryParams.status && queryParams.status !== 'ALL') {
    filter.status = queryParams.status;
  }
  const [items, total] = await Promise.all([
    RecruitmentRequest.find(filter)
      .populate('jobId', 'name nameAr')
      .populate('categoryId', 'name nameAr')
      .populate('companyId', 'companyName phone email area')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    RecruitmentRequest.countDocuments(filter)
  ]);
  return {
    items,
    pagination: formatPagination(total, page, limit)
  };
}

async function updateRequestStatusAdmin(requestId, status, notes = '') {
  const reqDoc = await RecruitmentRequest.findByIdAndUpdate(
    requestId,
    { status, ...(notes ? { adminNotes: notes } : {}) },
    { new: true }
  );
  if (!reqDoc) throw { statusCode: 404, message: 'Request not found.', code: 'REQUEST_NOT_FOUND' };
  return reqDoc;
}

module.exports = {
  getDashboardMetrics,
  listCandidatesForAdmin,
  exportCandidatesForAdmin,
  previewBulkCandidatesForAdmin,
  bulkExportCandidatesForAdmin,
  getCandidateByIdAdmin,
  updateCandidateAdmin,
  updateCandidateStatus,
  toggleBlockCandidate,
  softDeleteCandidate,
  listCompaniesForAdmin,
  getCompanyByIdAdmin,
  approveCompany,
  rejectCompany,
  toggleBlockCompany,
  updateCompanySubscription,
  listRecruitmentRequestsAdmin,
  updateRequestStatusAdmin,
  getAllJobs,
  getAllJobsWithCandidateCounts,
  createJob,
  updateJob,
  deleteJob,
  getAllCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  getSettings,
  updateSetting,
  invalidateCatalogueCache,
  getCandidatesWithoutJobTitle,
  restoreAndMergeTitles
};

function normalizeTitle(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s+/g, ' ');
}

// ── Restore candidate titles from when first added & merge duplicate titles ──
async function restoreAndMergeTitles({ dryRun = true } = {}) {
  // 1. Fetch all jobs
  const allJobs = await Job.find({}).lean();
  
  // 2. Find or create fallback category for any restored jobs that don't exist
  let fallbackCategory = await JobCategory.findOne({
    $or: [{ systemGenerated: true }, { name: 'General' }, { nameAr: 'عام' }, { nameAr: 'أخرى' }]
  });
  if (!fallbackCategory) {
    fallbackCategory = await JobCategory.findOne({ isActive: true });
  }

  // 3. Detect duplicate jobs by normalized nameAr / name
  const jobByNormTitle = new Map(); // normTitle -> canonicalJob
  const duplicateJobMap = new Map(); // duplicateJobIdString -> canonicalJobIdString
  const duplicateGroups = [];

  const groupedByNorm = new Map();
  for (const job of allJobs) {
    const norm = normalizeTitle(job.nameAr) || normalizeTitle(job.name);
    if (!groupedByNorm.has(norm)) {
      groupedByNorm.set(norm, []);
    }
    groupedByNorm.get(norm).push(job);
  }

  for (const [norm, list] of groupedByNorm.entries()) {
    if (list.length > 1) {
      // Pick canonical: prefer active, then oldest / lowest sortOrder
      list.sort((a, b) => {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        if ((a.sortOrder || 0) !== (b.sortOrder || 0)) return (a.sortOrder || 0) - (b.sortOrder || 0);
        return new Date(a.createdAt) - new Date(b.createdAt);
      });
      const canonical = list[0];
      const dupes = list.slice(1);
      duplicateGroups.push({
        normalized: norm,
        canonical: { _id: canonical._id.toString(), name: canonical.name, nameAr: canonical.nameAr },
        duplicates: dupes.map(d => ({ _id: d._id.toString(), name: d.name, nameAr: d.nameAr }))
      });
      for (const d of dupes) {
        duplicateJobMap.set(d._id.toString(), canonical._id.toString());
      }
      jobByNormTitle.set(norm, canonical);
    } else {
      jobByNormTitle.set(norm, list[0]);
    }
  }

  // Also map existing exact job IDs
  const existingJobIdSet = new Set(allJobs.map(j => j._id.toString()));

  // 4. Scan all candidates
  const allCandidates = await Candidate.find({ isDeleted: false }).lean();

  const candidateUpdates = [];
  const missingJobsToCreate = new Map(); // normTitle -> { name, nameAr }
  let alreadyValidCount = 0;

  for (const c of allCandidates) {
    let desiredJobIdStr = c.desiredJobId ? c.desiredJobId.toString() : null;
    let needsUpdate = false;
    let targetJob = null;

    // Check if candidate has primary title text in desiredJobs
    const primaryDesired = (c.desiredJobs && c.desiredJobs.length > 0) ? c.desiredJobs[0] : null;
    const titleText = (primaryDesired?.jobTitleAr || primaryDesired?.jobTitle || '').trim();
    const normTitleText = normalizeTitle(titleText);

    // Case A: desiredJobId points to a duplicate job -> remap to canonical
    if (desiredJobIdStr && duplicateJobMap.has(desiredJobIdStr)) {
      const canonicalIdStr = duplicateJobMap.get(desiredJobIdStr);
      targetJob = allJobs.find(j => j._id.toString() === canonicalIdStr);
      needsUpdate = true;
    }
    // Case B: desiredJobId points to a deleted job (not in existingJobIdSet) or is null
    else if (!desiredJobIdStr || !existingJobIdSet.has(desiredJobIdStr)) {
      if (normTitleText && jobByNormTitle.has(normTitleText)) {
        targetJob = jobByNormTitle.get(normTitleText);
        needsUpdate = true;
      } else if (normTitleText) {
        // Needs creation
        if (!missingJobsToCreate.has(normTitleText)) {
          missingJobsToCreate.set(normTitleText, {
            name: primaryDesired.jobTitle || primaryDesired.jobTitleAr,
            nameAr: primaryDesired.jobTitleAr || primaryDesired.jobTitle
          });
        }
        needsUpdate = true;
      }
    } else {
      // Already points to existing job, check if title text matches or if already valid
      alreadyValidCount++;
    }

    if (needsUpdate) {
      candidateUpdates.push({
        candidateId: c._id.toString(),
        fullName: c.fullName,
        phone: c.phone,
        currentJobId: desiredJobIdStr,
        originalTitle: titleText,
        normTitle: normTitleText,
        matchedJob: targetJob ? { _id: targetJob._id.toString(), nameAr: targetJob.nameAr } : null,
        status: targetJob ? 'ready_to_remap' : 'needs_job_creation'
      });
    }
  }

  // 5. If NOT dryRun (real execution):
  const executionResults = {
    jobsCreatedCount: 0,
    duplicateJobsRemovedCount: 0,
    candidatesUpdatedCount: 0
  };

  if (!dryRun) {
    // A. Create or find missing jobs safely
    for (const [norm, jobData] of missingJobsToCreate.entries()) {
      const cleanName = (jobData.name || jobData.nameAr || '').trim();
      const cleanNameAr = (jobData.nameAr || jobData.name || '').trim();
      if (!cleanName && !cleanNameAr) continue;

      let existing = await Job.findOne({
        $or: [
          { name: cleanName },
          { nameAr: cleanNameAr }
        ]
      });

      if (!existing) {
        try {
          existing = await Job.create({
            name: cleanName,
            nameAr: cleanNameAr,
            categoryId: fallbackCategory ? fallbackCategory._id : null,
            isActive: true,
            sortOrder: 0
          });
          executionResults.jobsCreatedCount++;
        } catch (err) {
          existing = await Job.findOne({
            $or: [{ name: cleanName }, { nameAr: cleanNameAr }]
          });
        }
      }

      if (existing) {
        jobByNormTitle.set(norm, existing);
        existingJobIdSet.add(existing._id.toString());
      }
    }

    // B. Bulk update candidates using bulkWrite for maximum speed and safety
    const candidateBulkOps = [];
    for (const item of candidateUpdates) {
      let finalJob = item.matchedJob;
      if (!finalJob && item.normTitle && jobByNormTitle.has(item.normTitle)) {
        const j = jobByNormTitle.get(item.normTitle);
        finalJob = { _id: j._id.toString(), nameAr: j.nameAr };
      }

      if (finalJob) {
        candidateBulkOps.push({
          updateOne: {
            filter: { _id: new mongoose.Types.ObjectId(item.candidateId) },
            update: {
              $set: {
                desiredJobId: new mongoose.Types.ObjectId(finalJob._id),
                'desiredJobs.0.jobId': new mongoose.Types.ObjectId(finalJob._id)
              }
            }
          }
        });
      }
    }

    if (candidateBulkOps.length > 0) {
      const bulkRes = await Candidate.bulkWrite(candidateBulkOps, { ordered: false });
      executionResults.candidatesUpdatedCount = (bulkRes.modifiedCount || 0) + (bulkRes.upsertedCount || 0);
    }

    // C. Remap secondJobId and thirdJobId if pointing to duplicates
    if (duplicateJobMap.size > 0) {
      for (const [dupId, canonId] of duplicateJobMap.entries()) {
        await Promise.all([
          Candidate.updateMany(
            { secondJobId: new mongoose.Types.ObjectId(dupId) },
            { $set: { secondJobId: new mongoose.Types.ObjectId(canonId) } }
          ),
          Candidate.updateMany(
            { thirdJobId: new mongoose.Types.ObjectId(dupId) },
            { $set: { thirdJobId: new mongoose.Types.ObjectId(canonId) } }
          )
        ]);
      }

      // Remove duplicate jobs
      const dupIds = Array.from(duplicateJobMap.keys()).map(id => new mongoose.Types.ObjectId(id));
      const delResult = await Job.deleteMany({ _id: { $in: dupIds } });
      executionResults.duplicateJobsRemovedCount = delResult.deletedCount;
    }

    // Clear catalogue cache
    invalidateCatalogueCache();
  }

  return {
    dryRun,
    totalCandidates: allCandidates.length,
    alreadyValidCandidates: alreadyValidCount,
    candidatesNeedingUpdate: candidateUpdates.length,
    duplicateGroupsCount: duplicateGroups.length,
    duplicateJobsCount: duplicateJobMap.size,
    duplicateGroupsSample: duplicateGroups.slice(0, 10),
    missingJobsToCreateCount: missingJobsToCreate.size,
    missingJobsSample: Array.from(missingJobsToCreate.values()).slice(0, 10),
    candidateUpdatesSample: candidateUpdates.slice(0, 10),
    executionResults: dryRun ? null : executionResults
  };
}

// ── Diagnostic: candidates and cart health diagnostic ──────────────
async function getCandidatesWithoutJobTitle() {
  const totalCandidates = await Candidate.countDocuments({ isDeleted: false });
  const totalJobs = await Job.countDocuments({});
  const activeJobs = await Job.countDocuments({ isActive: true });

  // Test getCart and getAccountEntitlementSummary for ALL companies to diagnose any 500 errors
  let cartDiagnostic = [];
  try {
    const cartService = require('./cart.service');
    const entitlementService = require('./entitlement.service');
    const companies = await Company.find({ isDeleted: false }).lean();
    cartDiagnostic.push({ totalCompaniesFound: companies.length });

    for (const c of companies) {
      const result = {
        companyId: c._id,
        companyName: c.companyName,
        plan: c.subscriptionPlan
      };

      try {
        const cart = await cartService.getCart(c._id);
        result.cartStatus = 'ok';
        result.cartItemsCount = cart.items?.length || 0;
      } catch (cErr) {
        result.cartStatus = 'error';
        result.cartError = cErr.message;
        result.cartStack = cErr.stack;
      }

      try {
        const ent = await entitlementService.getAccountEntitlementSummary(c._id);
        result.entitlementStatus = 'ok';
        result.dailySearchLimit = ent.planLimits?.dailySearchLimit;
      } catch (eErr) {
        result.entitlementStatus = 'error';
        result.entitlementError = eErr.message;
        result.entitlementStack = eErr.stack;
      }

      cartDiagnostic.push(result);
    }
  } catch (err) {
    cartDiagnostic.push({ status: 'outer_error', error: err.message, stack: err.stack });
  }

  // 1. Fast count of missing job titles
  const nullJobIdCount = await Candidate.countDocuments({
    isDeleted: false,
    $or: [{ desiredJobId: null }, { desiredJobId: { $exists: false } }]
  });

  return {
    cartDiagnostic,
    totalCandidates,
    totalJobs,
    activeJobs,
    nullJobIdCount
  };
}


