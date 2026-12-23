const crypto = require('crypto');
const mongoose = require('mongoose');
const JobPostLink = require('../models/JobPostLink');
const ValidPhoneNumber = require('../models/ValidPhoneNumber');
const Candidate = require('../models/Candidate');
const Job = require('../models/Job');
const { RecommendationRequest, CAREER_LEVELS } = require('../models/RecommendationRequest');
const { normalizeEgyptianPhone } = require('../utils/phoneNormalizer');
const {
  toAsciiDigits,
  detectEgyptianCarrier,
  checkFakePhonePattern,
  checkWhatsAppStatus,
  extractJobPostData,
  buildFormattedPostText
} = require('../utils/jobPostParser');
const { successResponse, errorResponse } = require('../utils/response');
const { escapeRegex } = require('../middleware/sanitize.middleware');
const { CLIENT_URL } = require('../config/env');

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const SUPPORT_VALIDATION_PHONE = '+201556454666';

function generateSlug() {
  return crypto.randomBytes(6).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) ||
    crypto.randomBytes(4).toString('hex');
}

function getPublicApplyBaseUrl(req) {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\//i.test(origin)) {
    return origin.replace(/\/+$/, '');
  }
  return (CLIENT_URL || 'https://www.asher-jobs.com').replace(/\/+$/, '');
}

/**
 * Strict 11-digit Egyptian mobile validation + anti-fake check + ValidPhoneNumber whitelist.
 */
async function validateApplicantPhone(rawPhone) {
  const cleaned = toAsciiDigits(String(rawPhone || '')).replace(/\D/g, '');

  if (cleaned.length !== 11 || !/^01[0125][0-9]{8}$/.test(cleaned)) {
    return {
      isValid: false,
      isSuspicious: false,
      code: 'INVALID_PHONE_FORMAT',
      message: `يرجى إدخال رقم هاتف مصري صحيح مكون من 11 رقماً ويبدأ بـ 010 أو 011 أو 012 أو 015، أو تواصل مع ${SUPPORT_VALIDATION_PHONE} للتحقق من الرقم وإضافته لقائمة الأرقام المعتمدة.`
    };
  }

  const norm = normalizeEgyptianPhone(cleaned);
  if (!norm.isValid) {
    return {
      isValid: false,
      isSuspicious: false,
      code: 'INVALID_PHONE_FORMAT',
      message: `رقم الهاتف غير صحيح. يرجى إدخال رقم صحيح أو التواصل مع ${SUPPORT_VALIDATION_PHONE} للتحقق وإضافته لقائمة الأرقام المعتمدة.`
    };
  }

  // Check whitelist FIRST — manually validated numbers always pass
  const whitelisted = await ValidPhoneNumber.findOne({ phoneNormalized: norm.normalized }).lean();
  if (whitelisted) {
    return {
      isValid: true,
      isSuspicious: false,
      isWhitelisted: true,
      local: norm.local,
      normalized: norm.normalized
    };
  }

  // Check obvious fake/dummy patterns
  const fakeCheck = checkFakePhonePattern(norm.local);
  if (fakeCheck.isSuspicious) {
    return {
      isValid: false,
      isSuspicious: true,
      code: 'SUSPICIOUS_PHONE',
      message: `هذا الرقم يبدو غير صحيح (${norm.local}). يرجى إدخال رقم هاتفك الحقيقي، أو التواصل مع ${SUPPORT_VALIDATION_PHONE} لتأكيد الرقم وإضافته إلى قائمة الأرقام المعتمدة.`
    };
  }

  return {
    isValid: true,
    isSuspicious: false,
    isWhitelisted: false,
    local: norm.local,
    normalized: norm.normalized
  };
}

/**
 * Checks if a normalized phone already exists in Candidate (active/non-deleted)
 * OR in a non-rejected RecommendationRequest.
 */
async function checkPhoneExistsInDatabase(phoneNormalized) {
  const [candidate, reqDoc] = await Promise.all([
    Candidate.findOne({ phoneNormalized, isDeleted: false }).select('_id recommendationRequestId').lean(),
    RecommendationRequest.findOne({
      status: { $in: ['pending', 'phone_duplicate_pending', 'approved', 'partially_approved'] },
      'people.phoneNormalized': phoneNormalized
    })
      .select('_id status rejectedSubmitterPhone')
      .lean()
  ]);

  let existsInCandidate = false;
  if (candidate) {
    if (candidate.recommendationRequestId) {
      const parentReq = await RecommendationRequest.findById(candidate.recommendationRequestId).select('status').lean();
      existsInCandidate = !(parentReq && parentReq.status === 'rejected');
    } else {
      existsInCandidate = true;
    }
  }

  let existsInRequest = false;
  if (reqDoc) {
    if (reqDoc.status === 'partially_approved' && reqDoc.rejectedSubmitterPhone === phoneNormalized) {
      existsInRequest = false;
    } else {
      existsInRequest = true;
    }
  }

  return existsInCandidate || existsInRequest;
}

/**
 * Builds the Step 6 contact action payload without exposing internal approval state.
 */
function buildContactActionPayload(post, selectedJobTitle) {
  const title = selectedJobTitle || post.jobTitles[0] || '';
  const message = `أود أن أقدم على وظيفة ${title}`;
  const digitsForWa = post.whatsappNormalized ? post.whatsappNormalized.replace('+', '') : '';
  const whatsappUrl = digitsForWa
    ? `https://wa.me/${digitsForWa}?text=${encodeURIComponent(message)}`
    : '';

  const email = post.email || '';
  const mailtoUrl = email
    ? `mailto:${email}?subject=${encodeURIComponent(title)}`
    : '';

  return {
    contactType: post.contactType,
    selectedJobTitle: title,
    whatsappNumber: post.whatsappNumber || '',
    whatsappUrl,
    whatsappMessage: message,
    email,
    mailtoUrl
  };
}

/**
 * Generates unique requestNumber matching the /recommend convention.
 */
async function generateRequestNumber() {
  for (let i = 0; i < 6; i++) {
    const code = crypto.randomBytes(3).toString('hex').toUpperCase();
    const candidate = `REC-${code}`;
    const exists = await RecommendationRequest.findOne({ requestNumber: candidate }).select('_id').lean();
    if (!exists) return candidate;
  }
  return `REC-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

// ============================================================================
// ADMIN ENDPOINTS
// ============================================================================

/**
 * POST /api/job-post-links/admin/extract
 * Extracts job titles, WhatsApp number (with check), and email from pasted post text.
 */
async function adminExtract(req, res, next) {
  try {
    const { text } = req.body;
    if (!text || typeof text !== 'string' || text.trim().length < 5) {
      return errorResponse(res, 'يرجى لصق نص إعلان الوظيفة أولاً.', 400, 'TEXT_REQUIRED');
    }
    const extracted = await extractJobPostData(text);
    return successResponse(res, extracted, 'تم استخراج بيانات الإعلان بنجاح.');
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/job-post-links/admin
 * Saves the extracted/edited job post link (auto-deletes after 30 days via TTL index).
 */
async function adminCreate(req, res, next) {
  try {
    const {
      originalText,
      jobTitles,
      whatsappNumber,
      whatsappCheckStatus,
      whatsappCheckNote,
      email
    } = req.body;

    if (!originalText || typeof originalText !== 'string' || !originalText.trim()) {
      return errorResponse(res, 'نص الإعلان الأصلي مطلوب.', 400, 'TEXT_REQUIRED');
    }

    const cleanedTitles = Array.isArray(jobTitles)
      ? [...new Set(jobTitles.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 25)
      : [];

    if (cleanedTitles.length === 0) {
      return errorResponse(res, 'يجب إضافة مسمى وظيفي واحد على الأقل.', 400, 'JOB_TITLES_REQUIRED');
    }

    let waLocal = '';
    let waNorm = '';
    let waCarrier = '';
    let waStatus = 'none';
    let waNote = '';

    if (whatsappNumber && String(whatsappNumber).trim()) {
      const norm = normalizeEgyptianPhone(toAsciiDigits(String(whatsappNumber)));
      if (!norm.isValid) {
        return errorResponse(res, 'رقم الواتساب غير صالح. يجب أن يكون رقماً مصرياً مكوناً من 11 رقماً.', 400, 'INVALID_WHATSAPP');
      }
      waLocal = norm.local;
      waNorm = norm.normalized;
      waCarrier = detectEgyptianCarrier(norm.local);

      if (['verified', 'unverified', 'not_working'].includes(whatsappCheckStatus)) {
        waStatus = whatsappCheckStatus;
        waNote = whatsappCheckNote || '';
      } else {
        const check = await checkWhatsAppStatus(norm.normalized);
        waStatus = check.status;
        waNote = check.note;
      }
    }

    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : '';
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return errorResponse(res, 'البريد الإلكتروني غير صالح.', 400, 'INVALID_EMAIL');
    }

    if (!waNorm && !cleanEmail) {
      return errorResponse(res, 'يجب توفير رقم واتساب أو بريد إلكتروني واحد على الأقل للتواصل.', 400, 'CONTACT_REQUIRED');
    }

    let contactType = 'whatsapp';
    if (waNorm && cleanEmail) contactType = 'both';
    else if (cleanEmail) contactType = 'email';

    // Generate unique short slug
    let slug = generateSlug();
    for (let i = 0; i < 6; i++) {
      const exists = await JobPostLink.findOne({ slug }).select('_id').lean();
      if (!exists) break;
      slug = generateSlug();
    }

    const doc = await JobPostLink.create({
      slug,
      originalText: originalText.trim().slice(0, 12000),
      jobTitles: cleanedTitles,
      whatsappNumber: waLocal,
      whatsappNormalized: waNorm,
      whatsappCarrier: waCarrier,
      whatsappCheckStatus: waStatus,
      whatsappCheckNote: waNote,
      email: cleanEmail,
      contactType,
      createdBy: req.user?._id || null,
      expiresAt: new Date(Date.now() + THIRTY_DAYS_MS)
    });

    const baseUrl = getPublicApplyBaseUrl(req);
    const applyUrl = `${baseUrl}/apply/${doc.slug}`;
    const formattedPost = buildFormattedPostText(doc.originalText, applyUrl);

    return successResponse(
      res,
      {
        ...doc.toObject(),
        applyUrl,
        formattedPost
      },
      'تم إنشاء رابط التقديم الذكي بنجاح (صالح لمدة شهر واحد).',
      201
    );
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/job-post-links/admin
 * Lists all active job post links.
 */
async function adminList(req, res, next) {
  try {
    const { search = '', page = 1, limit = 20 } = req.query;
    const filter = { expiresAt: { $gt: new Date() } };

    if (search.trim()) {
      const rx = escapeRegex(search.trim());
      filter.$or = [
        { slug: { $regex: rx, $options: 'i' } },
        { jobTitles: { $regex: rx, $options: 'i' } },
        { whatsappNumber: { $regex: rx, $options: 'i' } },
        { email: { $regex: rx, $options: 'i' } },
        { originalText: { $regex: rx, $options: 'i' } }
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const [docs, total] = await Promise.all([
      JobPostLink.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum).lean(),
      JobPostLink.countDocuments(filter)
    ]);

    const baseUrl = getPublicApplyBaseUrl(req);
    const items = docs.map((d) => {
      const applyUrl = `${baseUrl}/apply/${d.slug}`;
      return {
        ...d,
        applyUrl,
        formattedPost: buildFormattedPostText(d.originalText, applyUrl)
      };
    });

    const totalPages = Math.ceil(total / limitNum) || 1;
    return res.status(200).json({
      success: true,
      data: items,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: totalPages,
        totalPages,
        hasMore: pageNum < totalPages
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/job-post-links/admin/:id
 * Updates job titles, contact details, or manual WhatsApp status.
 */
async function adminUpdate(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return errorResponse(res, 'معرف الرابط غير صالح.', 400, 'INVALID_ID');
    }

    const doc = await JobPostLink.findById(id);
    if (!doc) {
      return errorResponse(res, 'الرابط غير موجود أو انتهت صلاحيته.', 404, 'NOT_FOUND');
    }

    if (Array.isArray(req.body.jobTitles)) {
      const cleaned = [...new Set(req.body.jobTitles.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 25);
      if (cleaned.length === 0) {
        return errorResponse(res, 'يجب إبقاء مسمى وظيفي واحد على الأقل.', 400, 'JOB_TITLES_REQUIRED');
      }
      doc.jobTitles = cleaned;
    }

    if (req.body.whatsappNumber !== undefined) {
      const rawWa = String(req.body.whatsappNumber || '').trim();
      if (!rawWa) {
        doc.whatsappNumber = '';
        doc.whatsappNormalized = '';
        doc.whatsappCarrier = '';
        doc.whatsappCheckStatus = 'none';
        doc.whatsappCheckNote = '';
      } else {
        const norm = normalizeEgyptianPhone(toAsciiDigits(rawWa));
        if (!norm.isValid) {
          return errorResponse(res, 'رقم الواتساب غير صالح.', 400, 'INVALID_WHATSAPP');
        }
        doc.whatsappNumber = norm.local;
        doc.whatsappNormalized = norm.normalized;
        doc.whatsappCarrier = detectEgyptianCarrier(norm.local);
      }
    }

    if (req.body.whatsappCheckStatus && ['verified', 'unverified', 'not_working', 'none'].includes(req.body.whatsappCheckStatus)) {
      doc.whatsappCheckStatus = req.body.whatsappCheckStatus;
    }
    if (typeof req.body.whatsappCheckNote === 'string') {
      doc.whatsappCheckNote = req.body.whatsappCheckNote.slice(0, 300);
    }

    if (req.body.email !== undefined) {
      const cleanEmail = String(req.body.email || '').trim().toLowerCase();
      if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return errorResponse(res, 'البريد الإلكتروني غير صالح.', 400, 'INVALID_EMAIL');
      }
      doc.email = cleanEmail;
    }

    if (!doc.whatsappNormalized && !doc.email) {
      return errorResponse(res, 'يجب إبقاء وسيلة تواصل واحدة على الأقل (واتساب أو إيميل).', 400, 'CONTACT_REQUIRED');
    }

    if (doc.whatsappNormalized && doc.email) doc.contactType = 'both';
    else if (doc.email) doc.contactType = 'email';
    else doc.contactType = 'whatsapp';

    await doc.save();

    const baseUrl = getPublicApplyBaseUrl(req);
    const applyUrl = `${baseUrl}/apply/${doc.slug}`;
    return successResponse(
      res,
      { ...doc.toObject(), applyUrl, formattedPost: buildFormattedPostText(doc.originalText, applyUrl) },
      'تم تحديث بيانات الرابط بنجاح.'
    );
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/job-post-links/admin/:id/check-whatsapp
 */
async function adminCheckWhatsapp(req, res, next) {
  try {
    const { id } = req.params;
    const doc = await JobPostLink.findById(id);
    if (!doc) return errorResponse(res, 'الرابط غير موجود.', 404, 'NOT_FOUND');

    const result = await checkWhatsAppStatus(doc.whatsappNormalized);
    doc.whatsappCheckStatus = result.status;
    doc.whatsappCheckNote = result.note;
    if (result.carrier) doc.whatsappCarrier = result.carrier;
    await doc.save();

    return successResponse(res, { ...result, doc }, 'تم فحص رقم الواتساب.');
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/job-post-links/admin/:id
 */
async function adminDelete(req, res, next) {
  try {
    const { id } = req.params;
    const deleted = await JobPostLink.findByIdAndDelete(id);
    if (!deleted) return errorResponse(res, 'الرابط غير موجود.', 404, 'NOT_FOUND');
    return successResponse(res, { deletedId: id }, 'تم حذف الرابط بنجاح.');
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// ADMIN: VALID PHONE NUMBERS WHITELIST
// ============================================================================

async function adminListValidNumbers(req, res, next) {
  try {
    const { search = '' } = req.query;
    const filter = {};
    if (search.trim()) {
      const rx = escapeRegex(search.trim());
      filter.$or = [
        { phone: { $regex: rx, $options: 'i' } },
        { notes: { $regex: rx, $options: 'i' } }
      ];
    }
    const items = await ValidPhoneNumber.find(filter).sort({ createdAt: -1 }).limit(500).lean();
    return successResponse(res, items);
  } catch (err) {
    next(err);
  }
}

async function adminAddValidNumber(req, res, next) {
  try {
    const { phone, notes = '' } = req.body;
    const cleaned = toAsciiDigits(String(phone || '')).replace(/\D/g, '');
    if (cleaned.length !== 11 || !/^01[0125][0-9]{8}$/.test(cleaned)) {
      return errorResponse(res, 'يجب إدخال رقم مصري مكون من 11 رقماً ويبدأ بـ 010 أو 011 أو 012 أو 015.', 400, 'INVALID_PHONE');
    }
    const norm = normalizeEgyptianPhone(cleaned);
    const existing = await ValidPhoneNumber.findOne({ phoneNormalized: norm.normalized });
    if (existing) {
      return errorResponse(res, 'هذا الرقم مضاف بالفعل في قائمة الأرقام المعتمدة.', 409, 'ALREADY_EXISTS');
    }

    const doc = await ValidPhoneNumber.create({
      phone: norm.local,
      phoneNormalized: norm.normalized,
      notes: String(notes || '').trim().slice(0, 300),
      addedBy: req.user?._id || null
    });
    return successResponse(res, doc, 'تمت إضافة الرقم إلى قائمة الأرقام المعتمدة بنجاح.', 201);
  } catch (err) {
    next(err);
  }
}

async function adminDeleteValidNumber(req, res, next) {
  try {
    const { id } = req.params;
    const deleted = await ValidPhoneNumber.findByIdAndDelete(id);
    if (!deleted) return errorResponse(res, 'الرقم غير موجود.', 404, 'NOT_FOUND');
    return successResponse(res, { deletedId: id }, 'تم حذف الرقم من قائمة الأرقام المعتمدة.');
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// PUBLIC ENDPOINTS (for /apply/:slug popup)
// ============================================================================

/**
 * GET /api/job-post-links/public/:slug
 * Returns job titles and contact type only (actual contact details are returned on Apply).
 */
async function publicGetBySlug(req, res, next) {
  try {
    const { slug } = req.params;
    const post = await JobPostLink.findOne({ slug, expiresAt: { $gt: new Date() } }).lean();
    if (!post) {
      return errorResponse(res, 'عذراً، رابط التقديم غير موجود أو انتهت صلاحيته (تم الحذف بعد مرور شهر).', 404, 'LINK_EXPIRED');
    }

    // Best-effort click counter increment
    JobPostLink.updateOne({ _id: post._id }, { $inc: { clicksCount: 1 } }).catch(() => {});

    return successResponse(res, {
      slug: post.slug,
      jobTitles: post.jobTitles,
      contactType: post.contactType,
      hasWhatsapp: Boolean(post.whatsappNormalized),
      hasEmail: Boolean(post.email),
      expiresAt: post.expiresAt
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/job-post-links/public/:slug/check-phone
 * Validates phone format + anti-fake check + whitelist + checks whether stored in DB.
 * Returns NO personal info (no name leakage).
 */
async function publicCheckPhone(req, res, next) {
  try {
    const { slug } = req.params;
    const post = await JobPostLink.findOne({ slug, expiresAt: { $gt: new Date() } }).select('_id').lean();
    if (!post) {
      return errorResponse(res, 'رابط التقديم غير موجود أو انتهت صلاحيته.', 404, 'LINK_EXPIRED');
    }

    const validation = await validateApplicantPhone(req.body?.phone);
    if (!validation.isValid) {
      return successResponse(res, {
        isValid: false,
        isSuspicious: validation.isSuspicious,
        existsInDb: false,
        code: validation.code,
        supportPhone: SUPPORT_VALIDATION_PHONE,
        message: validation.message
      });
    }

    const existsInDb = await checkPhoneExistsInDatabase(validation.normalized);
    return successResponse(res, {
      isValid: true,
      isSuspicious: false,
      existsInDb,
      phone: validation.local
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/job-post-links/public/:slug/apply
 * - If phone is already stored in DB (Candidate or non-rejected RecommendationRequest):
 *   returns Step 6 contact action directly without duplicating data.
 * - If phone is valid and NOT in DB:
 *   validates fullName, systemJobId, careerLevel, confirmed === true,
 *   inserts a SINGLE-person RecommendationRequest (source: 'whatsapp_quick_apply')
 *   with deduplication guard, and returns the exact SAME Step 6 contact payload
 *   (NEVER exposing that it went to admin review/approval).
 */
async function publicApply(req, res, next) {
  try {
    const { slug } = req.params;
    const { phone, selectedJobTitle, fullName, systemJobId, careerLevel, confirmed } = req.body || {};

    const post = await JobPostLink.findOne({ slug, expiresAt: { $gt: new Date() } });
    if (!post) {
      return errorResponse(res, 'رابط التقديم غير موجود أو انتهت صلاحيته.', 404, 'LINK_EXPIRED');
    }

    // Validate selected job title against post titles
    const chosenTitle =
      post.jobTitles.length === 1
        ? post.jobTitles[0]
        : String(selectedJobTitle || '').trim();

    if (!chosenTitle || !post.jobTitles.includes(chosenTitle)) {
      return errorResponse(res, 'يرجى اختيار المسمى الوظيفي المطلوب التقديم عليه.', 400, 'INVALID_JOB_TITLE');
    }

    // Validate applicant phone (strict 11 digits + whitelist + anti-fake)
    const phoneCheck = await validateApplicantPhone(phone);
    if (!phoneCheck.isValid) {
      return errorResponse(res, phoneCheck.message, 400, phoneCheck.code);
    }

    // Deduplication / existing check
    const alreadyExists = await checkPhoneExistsInDatabase(phoneCheck.normalized);

    if (!alreadyExists) {
      // Require full profile fields when phone is new
      const trimmedName = String(fullName || '').trim().replace(/\s+/g, ' ');
      const NAME_REGEX = /^[a-zA-Z\u0600-\u06FF]+(?:\s+[a-zA-Z\u0600-\u06FF]+)+$/;
      if (trimmedName.length < 3 || trimmedName.length > 70 || !NAME_REGEX.test(trimmedName)) {
        return errorResponse(res, 'يرجى إدخال الاسم بالكامل (ثنائياً على الأقل وبحروف فقط).', 400, 'INVALID_NAME');
      }

      if (!systemJobId || !mongoose.Types.ObjectId.isValid(systemJobId)) {
        return errorResponse(res, 'يرجى اختيار المسمى الوظيفي من القائمة.', 400, 'INVALID_SYSTEM_JOB');
      }

      const jobDoc = await Job.findById(systemJobId).lean();
      if (!jobDoc) {
        return errorResponse(res, 'المسمى الوظيفي المختار غير موجود.', 400, 'INVALID_SYSTEM_JOB');
      }

      if (!careerLevel || !CAREER_LEVELS.includes(careerLevel)) {
        return errorResponse(res, 'يرجى اختيار مستوى الخبرة الصحيح.', 400, 'INVALID_CAREER_LEVEL');
      }

      if (confirmed !== true) {
        return errorResponse(res, 'يرجى تأكيد صحة البيانات المدخلة أولاً.', 400, 'CONFIRMATION_REQUIRED');
      }

      // Final race-safe check before creating RecommendationRequest
      const existsNow = await checkPhoneExistsInDatabase(phoneCheck.normalized);
      if (!existsNow) {
        const requestNumber = await generateRequestNumber();
        const trackingSecret = crypto.randomBytes(16).toString('hex');
        const ip =
          (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
          req.socket?.remoteAddress ||
          'unknown';

        await RecommendationRequest.create({
          requestNumber,
          trackingSecret,
          status: 'pending',
          legalAccepted: true,
          source: 'whatsapp_quick_apply',
          isSingleApplication: true,
          appliedJobPostId: post._id,
          appliedJobTitle: chosenTitle,
          submitterIp: ip,
          submitterUserAgent: String(req.headers['user-agent'] || '').slice(0, 500),
          people: [
            {
              isPrimary: true,
              role: 'submitter',
              fullName: trimmedName,
              phone: phoneCheck.local,
              phoneNormalized: phoneCheck.normalized,
              jobId: jobDoc._id,
              jobTitle: jobDoc.name || '',
              jobTitleAr: jobDoc.nameAr || jobDoc.name || '',
              careerLevel,
              titles: [
                {
                  jobId: jobDoc._id,
                  jobTitle: jobDoc.name || '',
                  jobTitleAr: jobDoc.nameAr || jobDoc.name || '',
                  careerLevel,
                  priority: 1
                }
              ]
            }
          ]
        });
      }
    }

    // Increment application counter cleanly
    JobPostLink.updateOne({ _id: post._id }, { $inc: { applicationsCount: 1 } }).catch(() => {});

    // Always return identical Step 6 payload — NEVER expose review/pending status
    const payload = buildContactActionPayload(post, chosenTitle);
    return successResponse(res, payload);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  adminExtract,
  adminCreate,
  adminList,
  adminUpdate,
  adminCheckWhatsapp,
  adminDelete,
  adminListValidNumbers,
  adminAddValidNumber,
  adminDeleteValidNumber,
  publicGetBySlug,
  publicCheckPhone,
  publicApply
};
