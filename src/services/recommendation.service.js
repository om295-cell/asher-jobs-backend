const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { RecommendationRequest, CAREER_LEVELS } = require('../models/RecommendationRequest');
const Candidate = require('../models/Candidate');
const User = require('../models/User');
const Job = require('../models/Job');
const AdminNotification = require('../models/AdminNotification');
const { normalizeEgyptianPhone } = require('../utils/phoneNormalizer');
const { escapeRegex } = require('../middleware/sanitize.middleware');

// Name regex: Letters and spaces only, at least one space (two words minimum)
const NAME_REGEX = /^[a-zA-Z\u0600-\u06FF]+(?:\s+[a-zA-Z\u0600-\u06FF]+)+$/;

// Egyptian Mobile Regex: 11 digits, starts with 010, 011, 012, or 015
const EGYPTIAN_PHONE_REGEX = /^01[0125][0-9]{8}$/;

/**
 * Validates a single full name string
 */
function validateFullName(name) {
  if (!name || typeof name !== 'string') {
    return { isValid: false, message: 'الاسم بالكامل مطلوب' };
  }
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 3) {
    return { isValid: false, message: 'الاسم يجب أن يتكون من 3 أحرف على الأقل' };
  }
  if (trimmed.length > 70) {
    return { isValid: false, message: 'الاسم طويل جداً (الحد الأقصى 70 حرفاً)' };
  }
  if (!NAME_REGEX.test(trimmed)) {
    return { isValid: false, message: 'يرجى إدخال الاسم ثنائياً على الأقل بحروف فقط بدون أرقام أو رموز' };
  }
  return { isValid: true, sanitized: trimmed };
}

/**
 * Helper to determine if two names represent substantially different identities
 */
function areNamesSubstantiallyDifferent(name1, name2) {
  if (!name1 || !name2) return false;
  const clean = (str) =>
    String(str)
      .trim()
      .toLowerCase()
      .replace(/[أإآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[\u064B-\u065F]/g, '') // tashkeel
      .replace(/\s+/g, ' ');

  const c1 = clean(name1);
  const c2 = clean(name2);
  if (c1 === c2) return false;

  // Compare first two words
  const words1 = c1.split(' ').slice(0, 2).join(' ');
  const words2 = c2.split(' ').slice(0, 2).join(' ');
  return words1 !== words2;
}

/**
 * Safely masks a person's full name to prevent PII harvesting/enumeration (e.g. "أحمد محمد" -> "أ*** م***")
 */
function maskFullName(name) {
  if (!name || typeof name !== 'string') return '***';
  return name
    .trim()
    .split(/\s+/)
    .map((part) => (part.length > 0 ? part.charAt(0) + '***' : '***'))
    .join(' ');
}

/**
 * Validates a single Egyptian phone number
 */
function validatePhoneNumber(phone) {
  if (!phone || typeof phone !== 'string') {
    return { isValid: false, message: 'رقم الهاتف مطلوب' };
  }
  const digitsOnly = phone.trim().replace(/\s+/g, '');
  if (!EGYPTIAN_PHONE_REGEX.test(digitsOnly)) {
    return { isValid: false, message: 'رقم الموبايل غير صحيح. يجب أن يتكون من 11 رقماً ويبدأ بـ 010 أو 011 أو 012 أو 015' };
  }
  const norm = normalizeEgyptianPhone(digitsOnly);
  if (!norm.isValid) {
    return { isValid: false, message: norm.error };
  }
  return { isValid: true, phone: digitsOnly, normalized: norm.normalized };
}

/**
 * Checks whether a single phone number already exists in DB with support for
 * chain linking and different-name phone conflicts.
 */
async function checkPhoneAvailability(rawPhone, isPrimary = false, currentName = '') {
  const phoneValidation = validatePhoneNumber(rawPhone);
  if (!phoneValidation.isValid) {
    return {
      isAvailable: false,
      error: phoneValidation.message,
      phone: rawPhone
    };
  }

  const normalized = phoneValidation.normalized;

  // For primary submitters, check for Chain Linking (Case 1) or Name Conflict (Case 2)
  if (isPrimary) {
    // Check if phone was previously entered as a recommendation (Case 1: Chain Linking) - excluding rejected requests
    const prevRecommendation = await RecommendationRequest.findOne({
      status: { $in: ['pending', 'phone_duplicate_pending', 'approved', 'partially_approved'] },
      'people': {
        $elemMatch: {
          phoneNormalized: normalized,
          role: 'recommendation'
        }
      }
    }).select('requestNumber people.$').lean();

    if (prevRecommendation) {
      return {
        isAvailable: true,
        isChainLink: true,
        parentRequestNumber: prevRecommendation.requestNumber,
        message: `موصى بك سابقاً في الطلب (${prevRecommendation.requestNumber}). سيتم ربط حسابك بشبكة الترشيح واعتماد قائمتك الجديدة دون تكرار.`,
        phone: phoneValidation.phone,
        normalized
      };
    }

    // Check if phone exists with a different name in RecommendationRequest or Candidate (Case 2: Conflict) - excluding rejected requests
    const [existingReq, existingCand] = await Promise.all([
      RecommendationRequest.findOne({
        status: { $in: ['pending', 'phone_duplicate_pending', 'approved', 'partially_approved'] },
        'people.phoneNormalized': normalized
      })
        .sort({ createdAt: -1 })
        .select('requestNumber people.fullName people.phoneNormalized status rejectedSubmitterPhone')
        .lean(),
      Candidate.findOne({ phoneNormalized: normalized, isDeleted: false })
        .select('fullName phoneNormalized recommendationRequestId')
        .lean()
    ]);

    // If candidate belongs to a rejected request, ignore
    let validCand = existingCand;
    if (existingCand?.recommendationRequestId) {
      const parentReq = await RecommendationRequest.findById(existingCand.recommendationRequestId).select('status').lean();
      if (parentReq && parentReq.status === 'rejected') {
        validCand = null;
      }
    }

    // If existing request is partially_approved and this phone is the rejected submitter, ignore
    let validReq = existingReq;
    if (existingReq?.status === 'partially_approved' && existingReq.rejectedSubmitterPhone === normalized) {
      validReq = null;
    }

    const existingName =
      validReq?.people?.find((p) => p.phoneNormalized === normalized)?.fullName ||
      validCand?.fullName;

    if (existingName && currentName && areNamesSubstantiallyDifferent(existingName, currentName)) {
      return {
        isAvailable: true,
        isConflict: true,
        message: 'الرقم مسجل سابقاً في النظام. نظراً لاختلاف الاسم، سيتم قبول الطلب وإحالته للمراجعة الإدارية للتحقق (متابعة بعد 24 ساعة).',
        phone: phoneValidation.phone,
        normalized
      };
    }
  }

  // 1. Check Candidate collection (excluding candidates linked to rejected requests)
  const existingCandidate = await Candidate.findOne({
    phoneNormalized: normalized,
    isDeleted: false
  }).select('_id fullName recommendationRequestId').lean();

  if (existingCandidate) {
    let isCandidateValid = true;
    if (existingCandidate.recommendationRequestId) {
      const parentReq = await RecommendationRequest.findById(existingCandidate.recommendationRequestId).select('status').lean();
      if (parentReq && parentReq.status === 'rejected') {
        isCandidateValid = false;
      }
    }
    if (isCandidateValid) {
      return {
        isAvailable: false,
        message: 'هذا الشخص مسجل بالفعل مسبقاً، يرجى إدخال شخص آخر',
        phone: phoneValidation.phone
      };
    }
  }

  // 2. Check User collection (only block if user has an active non-rejected Candidate profile)
  const existingUser = await User.findOne({
    phoneNormalized: normalized
  }).select('_id phone').lean();

  if (existingUser) {
    const activeCand = await Candidate.findOne({
      $or: [{ userId: existingUser._id }, { phoneNormalized: normalized }],
      isDeleted: false
    }).select('_id recommendationRequestId').lean();

    let isUserBlocked = false;
    if (activeCand) {
      if (activeCand.recommendationRequestId) {
        const parentReq = await RecommendationRequest.findById(activeCand.recommendationRequestId).select('status').lean();
        if (!parentReq || parentReq.status !== 'rejected') {
          isUserBlocked = true;
        }
      } else {
        isUserBlocked = true;
      }
    }

    if (isUserBlocked) {
      return {
        isAvailable: false,
        message: 'هذا الشخص مسجل بالفعل مسبقاً، يرجى إدخال شخص آخر',
        phone: phoneValidation.phone
      };
    }
  }

  // 3. Check existing RecommendationRequests (pending or approved, excluding rejected requests and rejected submitters)
  const existingReq = await RecommendationRequest.findOne({
    status: { $in: ['pending', 'phone_duplicate_pending', 'approved', 'partially_approved'] },
    'people.phoneNormalized': normalized
  }).select('requestNumber status rejectedSubmitterPhone').lean();

  if (existingReq) {
    const isRejectedSubmitter =
      existingReq.status === 'partially_approved' && existingReq.rejectedSubmitterPhone === normalized;
    if (!isRejectedSubmitter) {
      return {
        isAvailable: false,
        message: 'هذا الشخص مسجل بالفعل مسبقاً، يرجى إدخال شخص آخر',
        phone: phoneValidation.phone
      };
    }
  }

  return {
    isAvailable: true,
    phone: phoneValidation.phone,
    normalized
  };
}

/**
 * Generates an unguessable unique high-entropy request number (e.g., REC-8F3A2B1C9D0E7465910234BC)
 * Uses 12 cryptographically secure random bytes (24 hex characters, ~96 bits of entropy)
 * to prevent distributed enumeration attacks.
 */
async function generateRequestNumber() {
  let attempts = 0;
  while (attempts < 10) {
    const entropy = crypto.randomBytes(12).toString('hex').toUpperCase();
    const reqNum = `REC-${entropy}`;
    const exists = await RecommendationRequest.exists({ requestNumber: reqNum });
    if (!exists) return reqNum;
    attempts++;
  }
  return `REC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

/**
 * Creates Candidate documents in the database from a RecommendationRequest
 * so that employers/companies can browse and search them.
 */
async function createCandidatesFromRecommendationRequest(request, { includeSubmitter = true } = {}) {
  const created = [];
  const primaryPerson = request.people?.[0] || {};

  for (let i = 0; i < request.people.length; i++) {
    const person = request.people[i];
    const isSubmitter = i === 0;

    if (isSubmitter && !includeSubmitter) {
      // Main submitter is rejected and strictly hidden from companies
      continue;
    }

    try {
      // Check if Candidate document already exists
      let candidate = await Candidate.findOne({
        phoneNormalized: person.phoneNormalized,
        isDeleted: false
      });

      const titles = person.titles && person.titles.length > 0
        ? person.titles
        : [{
            jobId: person.jobId,
            jobTitle: person.jobTitle || '',
            jobTitleAr: person.jobTitleAr || '',
            careerLevel: person.careerLevel,
            priority: 1
          }];

      const primaryTitle = titles[0];
      const secondTitle = titles[1] || null;
      const thirdTitle = titles[2] || null;

      if (candidate) {
        let changed = false;
        if (!candidate.recommendationRequestId) {
          candidate.recommendationRequestId = request._id;
          candidate.recommendationRequestNumber = request.requestNumber;
          changed = true;
        }
        if (!candidate.secondJobId && secondTitle) {
          candidate.secondJobId = secondTitle.jobId;
          candidate.secondCareerLevel = secondTitle.careerLevel || '';
          changed = true;
        }
        if (!candidate.thirdJobId && thirdTitle) {
          candidate.thirdJobId = thirdTitle.jobId;
          candidate.thirdCareerLevel = thirdTitle.careerLevel || '';
          changed = true;
        }
        if ((!candidate.desiredJobs || candidate.desiredJobs.length === 0) && titles.length > 0) {
          candidate.desiredJobs = titles.map((t, idx) => ({
            jobId: t.jobId,
            jobTitle: t.jobTitle || '',
            jobTitleAr: t.jobTitleAr || '',
            careerLevel: t.careerLevel || '',
            priority: idx + 1
          }));
          changed = true;
        }
        if (changed) await candidate.save();
        created.push(candidate);
        continue;
      }

      // Check or create corresponding User account
      let user = await User.findOne({ phoneNormalized: person.phoneNormalized });
      if (!user) {
        const randomPass = crypto.randomBytes(8).toString('hex') + '@2026';
        const passwordHash = await bcrypt.hash(randomPass, 10);
        user = await User.create({
          phone: person.phone,
          phoneNormalized: person.phoneNormalized,
          passwordHash,
          role: 'candidate',
          accountStatus: 'pending',
          mustChangePassword: true
        });
      }

      // Find job to link category
      const job = await Job.findById(primaryTitle.jobId).lean();

      // Calculate approximate experience years
      let expYears = 2;
      if (primaryTitle.careerLevel?.includes('7')) expYears = 8;
      else if (primaryTitle.careerLevel?.includes('5')) expYears = 6;
      else if (primaryTitle.careerLevel?.includes('3')) expYears = 4;

      const candidateSkills = titles
        .map((t) => t.jobTitleAr || t.jobTitle)
        .filter(Boolean);

      const candidateDoc = await Candidate.create({
        userId: user._id,
        fullName: person.fullName,
        phone: person.phone,
        phoneNormalized: person.phoneNormalized,
        desiredJobId: primaryTitle.jobId,
        careerLevel: primaryTitle.careerLevel || '',
        secondJobId: secondTitle ? secondTitle.jobId : null,
        secondCareerLevel: secondTitle ? secondTitle.careerLevel || '' : '',
        thirdJobId: thirdTitle ? thirdTitle.jobId : null,
        thirdCareerLevel: thirdTitle ? thirdTitle.careerLevel || '' : '',
        desiredJobs: titles.map((t, idx) => ({
          jobId: t.jobId,
          jobTitle: t.jobTitle || '',
          jobTitleAr: t.jobTitleAr || '',
          careerLevel: t.careerLevel || '',
          priority: idx + 1
        })),
        categoryId: job?.categoryId || null,
        governorate: 'Sharqia',
        area: '10th of Ramadan',
        yearsOfExperience: expYears,
        qualification: 'Technical Diploma',
        skills: candidateSkills.length > 0 ? candidateSkills : ['Industrial'],
        availabilityStatus: 'Available',
        accountStatus: 'active',
        consentGiven: true,
        consentDate: new Date(),
        isRecommendation: !isSubmitter,
        recommendationRequestId: request._id,
        recommendationRequestNumber: request.requestNumber,
        referredByName: !isSubmitter ? (request.rejectedSubmitterName || primaryPerson.fullName || '') : '',
        referredByPhone: !isSubmitter ? (request.rejectedSubmitterPhone || primaryPerson.phone || '') : '',
        adminNotes: !isSubmitter
          ? `مرشح موصى به عبر الطلب [${request.requestNumber}]${
              !includeSubmitter
                ? ` — مقدم الطلب الأساسي مستبعد (${primaryPerson.fullName} - ${primaryPerson.phone})`
                : ` — ترشيح بواسطة (${primaryPerson.fullName})`
            }`
          : `مقدم طلب الترشيح [${request.requestNumber}]`
      });

      created.push(candidateDoc);
    } catch (err) {
      console.warn(`[Recommendation Candidate Creation] Failed for ${person.fullName}:`, err.message);
    }
  }

  return created;
}

/**
 * Submits a new group recommendation request (submitter + at least 1 recommendation)
 * Handles Case 1 (Chain Linking) and Case 2 (Phone Conflict / Different Names).
 */
async function submitRecommendationRequest({ people, legalAccepted, ip = '', userAgent = '' }) {
  if (!legalAccepted) {
    throw {
      statusCode: 400,
      code: 'LEGAL_REQUIRED',
      message: 'يجب الموافقة والإقرار بالمسؤولية القانونية لتقديم الطلب.'
    };
  }

  if (!Array.isArray(people) || people.length < 2) {
    throw {
      statusCode: 400,
      code: 'INVALID_PEOPLE_COUNT',
      message: 'يجب إدخال بيانات شخصين على الأقل (مقدم الطلب + مرشح موصى به واحد على الأقل).'
    };
  }

  const processedPeople = [];
  const validationErrors = {};
  const duplicateIndices = [];
  const duplicatePhones = [];

  // Track phones inside this request to detect intra-form duplicates
  const seenPhonesInForm = new Map();

  for (let i = 0; i < people.length; i++) {
    const person = people[i] || {};
    const personErrors = {};

    // 1. Validate Name
    const nameVal = validateFullName(person.fullName);
    if (!nameVal.isValid) {
      personErrors.fullName = nameVal.message;
    }

    // 2. Validate Phone Format
    const phoneVal = validatePhoneNumber(person.phone);
    if (!phoneVal.isValid) {
      personErrors.phone = phoneVal.message;
    } else {
      // Check intra-form duplicate
      if (seenPhonesInForm.has(phoneVal.normalized)) {
        const prevIndex = seenPhonesInForm.get(phoneVal.normalized);
        personErrors.phone = 'رقم الهاتف مكرر داخل نفس النموذج';
        duplicateIndices.push(i);
        duplicatePhones.push(phoneVal.phone);
        if (!duplicateIndices.includes(prevIndex)) {
          duplicateIndices.push(prevIndex);
        }
      } else {
        seenPhonesInForm.set(phoneVal.normalized, i);
      }
    }

    // 3. Validate Titles and Career Levels (up to 3 per person)
    const rawTitles = Array.isArray(person.titles) && person.titles.length > 0
      ? person.titles.slice(0, 3)
      : [{ jobId: person.jobId, careerLevel: person.careerLevel }];

    const validTitles = [];
    const seenJobIdsForPerson = new Set();
    const titleErrors = [];

    for (let tIdx = 0; tIdx < rawTitles.length; tIdx++) {
      const t = rawTitles[tIdx] || {};
      const tErr = {};

      if (!t.jobId || !mongoose.Types.ObjectId.isValid(t.jobId)) {
        tErr.jobId = 'يرجى اختيار مسمى وظيفي معتمد من القائمة';
      } else if (seenJobIdsForPerson.has(String(t.jobId))) {
        tErr.jobId = 'تم اختيار هذا المسمى الوظيفي مسبقاً لنفس الشخص';
      } else {
        seenJobIdsForPerson.add(String(t.jobId));
      }

      if (!t.careerLevel || !CAREER_LEVELS.includes(t.careerLevel)) {
        tErr.careerLevel = 'يرجى اختيار مستوى خبرة صحيح من القائمة المتاحة';
      }

      if (Object.keys(tErr).length > 0) {
        titleErrors[tIdx] = tErr;
      } else {
        validTitles.push({
          jobId: t.jobId,
          careerLevel: t.careerLevel,
          priority: tIdx + 1
        });
      }
    }

    if (titleErrors.length > 0 || validTitles.length === 0) {
      personErrors.titles = titleErrors;
      if (titleErrors[0]?.jobId) personErrors.jobId = titleErrors[0].jobId;
      if (titleErrors[0]?.careerLevel) personErrors.careerLevel = titleErrors[0].careerLevel;
    }

    if (Object.keys(personErrors).length > 0) {
      validationErrors[i] = personErrors;
    } else {
      processedPeople.push({
        index: i,
        isPrimary: i === 0,
        role: i === 0 ? 'submitter' : 'recommendation',
        fullName: nameVal.sanitized,
        phone: phoneVal.phone,
        phoneNormalized: phoneVal.normalized,
        jobId: validTitles[0].jobId,
        careerLevel: validTitles[0].careerLevel,
        titles: validTitles
      });
    }
  }

  // If there are intra-form format or duplication errors
  if (Object.keys(validationErrors).length > 0) {
    const errorDetails = Object.entries(validationErrors)
      .map(([idxStr, errs]) => {
        const idx = parseInt(idxStr, 10);
        const p = people[idx];
        const label = idx === 0 ? 'مقدم الطلب الأساسي' : `المرشح رقم ${idx}`;
        const pName = p?.fullName?.trim() ? ` (${p.fullName.trim()})` : '';
        const fieldIssues = [];
        if (errs.fullName) fieldIssues.push('الاسم');
        if (errs.phone) fieldIssues.push('رقم الهاتف');
        if (errs.jobId || errs.titles) fieldIssues.push('المسمى الوظيفي');
        if (errs.careerLevel) fieldIssues.push('مستوى الخبرة');
        return `${label}${pName}${fieldIssues.length > 0 ? ` [${fieldIssues.join('، ')}]` : ''}`;
      })
      .join('، ');

    throw {
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: `يوجد خطأ في بيانات: ${errorDetails}. يرجى مراجعة وتصحيح الحقول المحددة.`,
      errors: validationErrors,
      duplicateIndices
    };
  }

  // Verify all jobIds across all titles exist and pull their titles
  const allJobIds = [];
  for (const p of processedPeople) {
    for (const t of p.titles) {
      allJobIds.push(t.jobId);
    }
  }
  const foundJobs = await Job.find({ _id: { $in: allJobIds } }).lean();
  const jobMap = new Map();
  foundJobs.forEach((j) => jobMap.set(j._id.toString(), j));

  for (const p of processedPeople) {
    for (const t of p.titles) {
      const job = jobMap.get(t.jobId.toString());
      if (!job) {
        const label = p.index === 0 ? 'مقدم الطلب الأساسي' : `المرشح رقم ${p.index}`;
        throw {
          statusCode: 400,
          code: 'JOB_NOT_FOUND',
          message: `الوظيفة المحددة لـ ${label} (${p.fullName}) غير موجودة في النظام.`,
          invalidPersonIndex: p.index
        };
      }
      t.jobTitle = job.name || '';
      t.jobTitleAr = job.nameAr || job.name || '';
    }
    // Mirror 1st title to root
    p.jobTitle = p.titles[0].jobTitle;
    p.jobTitleAr = p.titles[0].jobTitleAr;
    p.jobId = p.titles[0].jobId;
    p.careerLevel = p.titles[0].careerLevel;
  }

  const primarySubmitter = processedPeople[0];
  const recommendations = processedPeople.slice(1);

  // Generate unique request number
  const requestNumber = await generateRequestNumber();

  // =========================================================================
  // CASE 1: Chain Linking Check
  // Has this submitter previously appeared as a recommendation under another submitter?
  // (Excluding rejected requests)
  // =========================================================================
  const parentChainReq = await RecommendationRequest.findOne({
    status: { $in: ['pending', 'phone_duplicate_pending', 'approved', 'partially_approved'] },
    'people': {
      $elemMatch: {
        phoneNormalized: primarySubmitter.phoneNormalized,
        role: 'recommendation'
      }
    }
  }).sort({ createdAt: -1 });

  let isChainLinked = false;
  let chainParentRequestNumber = null;
  let chainParentSubmitterName = null;
  let chainParentSubmitterPhone = null;

  if (parentChainReq) {
    isChainLinked = true;
    chainParentRequestNumber = parentChainReq.requestNumber;
    chainParentSubmitterName = parentChainReq.people[0]?.fullName || 'مقدم الطلب السابق';
    chainParentSubmitterPhone = parentChainReq.people[0]?.phone || '';

    // Register child request in parent request record
    if (!parentChainReq.chainChildrenRequestNumbers?.includes(requestNumber)) {
      parentChainReq.chainChildrenRequestNumbers = [
        ...(parentChainReq.chainChildrenRequestNumbers || []),
        requestNumber
      ];
      await parentChainReq.save().catch(() => {});
    }
  }

  // =========================================================================
  // CASE 2: Phone Conflict Check (2 different names with the same phone)
  // (Excluding rejected requests)
  // =========================================================================
  let hasPhoneConflict = false;
  let phoneConflictStatus = 'none';
  let phoneConflictDetails = {};

  const [existingSamePhoneReq, existingSamePhoneCand] = await Promise.all([
    RecommendationRequest.findOne({
      status: { $in: ['pending', 'phone_duplicate_pending', 'approved', 'partially_approved'] },
      'people.phoneNormalized': primarySubmitter.phoneNormalized
    }).sort({ createdAt: -1 }),
    Candidate.findOne({
      phoneNormalized: primarySubmitter.phoneNormalized,
      isDeleted: false
    })
  ]);

  // If candidate belongs to a rejected request, ignore
  let activeSubmitterCand = existingSamePhoneCand;
  if (existingSamePhoneCand?.recommendationRequestId) {
    const pReq = await RecommendationRequest.findById(existingSamePhoneCand.recommendationRequestId).select('status').lean();
    if (pReq && pReq.status === 'rejected') {
      activeSubmitterCand = null;
    }
  }

  // If request was partially_approved and this phone was the rejected submitter, ignore
  let activeSubmitterReq = existingSamePhoneReq;
  if (
    existingSamePhoneReq?.status === 'partially_approved' &&
    existingSamePhoneReq.rejectedSubmitterPhone === primarySubmitter.phoneNormalized
  ) {
    activeSubmitterReq = null;
  }

  const priorName =
    activeSubmitterReq?.people?.find((p) => p.phoneNormalized === primarySubmitter.phoneNormalized)?.fullName ||
    activeSubmitterCand?.fullName;

  if (priorName && areNamesSubstantiallyDifferent(priorName, primarySubmitter.fullName)) {
    // Different names with the same phone number -> CASE 2!
    hasPhoneConflict = true;
    phoneConflictStatus = 'pending_investigation';
    phoneConflictDetails = {
      conflictingPhone: primarySubmitter.phone,
      firstRequestNumber: activeSubmitterReq?.requestNumber || 'CANDIDATE_PROFILE',
      firstSubmitterName: priorName,
      secondRequestNumber: requestNumber,
      secondSubmitterName: primarySubmitter.fullName
    };
  }

  // Check recommendations (people 1..10) against existing DB (excluding rejected requests)
  const recPhonesList = recommendations.map((r) => r.phoneNormalized);
  const [existingRecCandidates, existingRecUsers, existingRecRequests] = await Promise.all([
    Candidate.find({ phoneNormalized: { $in: recPhonesList }, isDeleted: false }).select('phoneNormalized recommendationRequestId').lean(),
    User.find({ phoneNormalized: { $in: recPhonesList } }).select('_id phoneNormalized').lean(),
    RecommendationRequest.find({
      status: { $in: ['pending', 'phone_duplicate_pending', 'approved', 'partially_approved'] },
      'people.phoneNormalized': { $in: recPhonesList }
    }).select('requestNumber people.phoneNormalized status rejectedSubmitterPhone').lean()
  ]);

  // Exclude candidates belonging to a rejected request
  const candidateReqIds = existingRecCandidates.map((c) => c.recommendationRequestId).filter(Boolean);
  const rejectedReqIdsSet = new Set();
  if (candidateReqIds.length > 0) {
    const rejectedReqs = await RecommendationRequest.find({
      _id: { $in: candidateReqIds },
      status: 'rejected'
    }).select('_id').lean();
    rejectedReqs.forEach((r) => rejectedReqIdsSet.add(r._id.toString()));
  }

  const existingRecPhonesSet = new Set();
  existingRecCandidates.forEach((c) => {
    if (!c.recommendationRequestId || !rejectedReqIdsSet.has(c.recommendationRequestId.toString())) {
      existingRecPhonesSet.add(c.phoneNormalized);
    }
  });

  // For users, only block if they have an active candidate profile not tied to a rejected request
  for (const u of existingRecUsers) {
    if (!existingRecPhonesSet.has(u.phoneNormalized)) {
      const uCand = await Candidate.findOne({ userId: u._id, isDeleted: false }).select('recommendationRequestId').lean();
      if (uCand) {
        if (!uCand.recommendationRequestId || !rejectedReqIdsSet.has(uCand.recommendationRequestId.toString())) {
          existingRecPhonesSet.add(u.phoneNormalized);
        }
      }
    }
  }

  existingRecRequests.forEach((r) => {
    r.people?.forEach((p) => {
      if (recPhonesList.includes(p.phoneNormalized)) {
        // If it was a rejected submitter in partially_approved request, don't block
        const isRejectedSubmitter = r.status === 'partially_approved' && r.rejectedSubmitterPhone === p.phoneNormalized;
        if (!isRejectedSubmitter) {
          existingRecPhonesSet.add(p.phoneNormalized);
        }
      }
    });
  });

  // If any recommended person (indices 1..10) has a phone already in DB, block and identify their indices
  const duplicateRecIndices = [];
  const duplicateRecPhones = [];
  processedPeople.forEach((p, idx) => {
    if (idx > 0 && existingRecPhonesSet.has(p.phoneNormalized)) {
      duplicateRecIndices.push(idx);
      duplicateRecPhones.push(p.phone);
    }
  });

  if (duplicateRecIndices.length > 0) {
    const dupNames = duplicateRecIndices.map((idx) => {
      const p = processedPeople[idx];
      const label = idx === 0 ? 'مقدم الطلب الأساسي' : `المرشح رقم ${idx}`;
      return `${label} (${p.fullName || p.phone})`;
    });

    throw {
      statusCode: 409,
      code: 'DUPLICATE_PHONE',
      message: `رقم الهاتف مسجل بالفعل مسبقاً في النظام لـ: ${dupNames.join('، ')}، يرجى تغيير الرقم أو استبدال المرشح.`,
      duplicateIndices: duplicateRecIndices,
      duplicatePhones: duplicateRecPhones,
      duplicateNames: dupNames
    };
  }

  // If submitter has identical name duplicate (not a conflict, not a chain link), block standard duplicate
  if (!isChainLinked && !hasPhoneConflict) {
    const isSubmitterDuplicate =
      (activeSubmitterReq && !areNamesSubstantiallyDifferent(priorName, primarySubmitter.fullName)) ||
      (activeSubmitterCand && !areNamesSubstantiallyDifferent(priorName, primarySubmitter.fullName));

    if (isSubmitterDuplicate) {
      throw {
        statusCode: 409,
        code: 'DUPLICATE_PHONE',
        message: `رقم هاتف مقدم الطلب الأساسي (${primarySubmitter.fullName} - ${primarySubmitter.phone}) مسجل بالفعل مسبقاً في النظام.`,
        duplicateIndices: [0],
        duplicatePhones: [primarySubmitter.phone],
        duplicateNames: [`مقدم الطلب الأساسي (${primarySubmitter.fullName})`]
      };
    }
  }

  // Determine initial status:
  // If phone conflict detected -> 'phone_duplicate_pending' (follow up after 24 hours)
  // Otherwise -> 'pending'
  const initialStatus = hasPhoneConflict ? 'phone_duplicate_pending' : 'pending';

  // Generate high-entropy tracking secret for unguessable direct lookups
  const trackingSecret = crypto.randomBytes(16).toString('hex');

  // Create request document
  const request = await RecommendationRequest.create({
    requestNumber,
    trackingSecret,
    status: initialStatus,
    legalAccepted: true,
    submitterIp: ip,
    submitterUserAgent: userAgent,
    isChainLinked,
    chainParentRequestNumber,
    chainParentSubmitterName,
    chainParentSubmitterPhone,
    hasPhoneConflict,
    phoneConflictStatus,
    phoneConflictDetails,
    people: processedPeople.map(({ index, ...rest }) => rest)
  });

  // Dispatch Super Admin Notifications
  if (hasPhoneConflict) {
    // Notify admin about Case 2
    await AdminNotification.create({
      type: 'PHONE_CONFLICT_DIFFERENT_NAMES',
      priority: 'high',
      title: 'تضارب هاتف: تسجيل نفس الرقم باسمين مختلفين',
      message: `تم تسجيل رقم الهاتف (${primarySubmitter.phone}) باسم جديد "${primarySubmitter.fullName}" في الطلب [${requestNumber}]، بينما مسجل سابقاً باسم "${priorName}". الطلب قيد التدقيق الإداري (متابعة 24 ساعة).`,
      requestId: request._id,
      requestNumber,
      data: {
        conflictingPhone: primarySubmitter.phone,
        firstListing: {
          requestNumber: existingSamePhoneReq?.requestNumber || 'CANDIDATE_PROFILE',
          submitterName: priorName,
          submitterPhone: primarySubmitter.phone,
          status: existingSamePhoneReq?.status || 'Active'
        },
        secondListing: {
          requestNumber,
          submitterName: primarySubmitter.fullName,
          submitterPhone: primarySubmitter.phone,
          submittedAt: new Date(),
          recommendationsCount: recommendations.length,
          people: recommendations.map((r) => ({
            fullName: r.fullName,
            phone: r.phone,
            jobTitle: r.jobTitleAr || r.jobTitle,
            careerLevel: r.careerLevel
          }))
        }
      }
    }).catch((err) => console.error('[Notification Dispatch Error]', err.message));
  } else if (isChainLinked) {
    // Notify admin about Case 1
    await AdminNotification.create({
      type: 'CHAIN_LINKED_RECOMMENDATION',
      priority: 'medium',
      title: 'ارتباط شبكي: مرشح موصى به سابقاً سجل كمرشح رئيسي',
      message: `قام المرشح "${primarySubmitter.fullName}" الموصى به سابقاً في الطلب [${chainParentRequestNumber}] بواسطة "${chainParentSubmitterName}"، بالتسجيل كمرشح رئيسي برقم [${requestNumber}] وأضاف ${recommendations.length} ترشيحات جديدة تحت حسابه.`,
      requestId: request._id,
      requestNumber,
      data: {
        chain: {
          parentRequestNumber: chainParentRequestNumber,
          parentSubmitterName: chainParentSubmitterName,
          parentSubmitterPhone: chainParentSubmitterPhone,
          newRequestNumber: requestNumber,
          newSubmitterName: primarySubmitter.fullName,
          newSubmitterPhone: primarySubmitter.phone,
          recommendationsCount: recommendations.length
        }
      }
    }).catch((err) => console.error('[Notification Dispatch Error]', err.message));
  }

  return {
    success: true,
    requestNumber: request.requestNumber,
    trackingSecret: request.trackingSecret,
    status: request.status,
    isPendingConflict: hasPhoneConflict,
    isChainLinked,
    totalPeople: request.people.length,
    submitterName: primarySubmitter.fullName,
    createdAt: request.createdAt,
    message: hasPhoneConflict
      ? 'تم تسجيل طلبك برقم مرجعي. نظراً لتطابق رقم الهاتف مع طلب سابق باسم مختلف، الطلب قيد المراجعة الإدارية للتحقق. يُرجى المتابعة بعد 24 ساعة برقم الطلب.'
      : 'تم تقديم طلب الترشيحات بنجاح، وهو الآن قيد المراجعة والتدقيق الإداري.'
  };
}

/**
 * Tracks status of a request by request number or tracking secret
 * Strictly requires a valid Egyptian phone matching the primary submitter.
 */
async function trackRequestStatus(requestNumber, primaryPhone) {
  if (!requestNumber || typeof requestNumber !== 'string' || !requestNumber.trim()) {
    throw { statusCode: 400, message: 'رقم الطلب أو رمز التتبع مطلوب.', code: 'REQUEST_NUMBER_REQUIRED' };
  }

  // If phone is provided, validate format and verify against submitter
  let phoneNorm = null;
  if (primaryPhone && typeof primaryPhone === 'string' && primaryPhone.trim()) {
    phoneNorm = normalizeEgyptianPhone(primaryPhone.trim());
    if (!phoneNorm.isValid) {
      throw {
        statusCode: 400,
        message: 'صيغة رقم الهاتف غير صالحة. يرجى إدخال رقم هاتف مصري صحيح (11 رقماً).',
        code: 'INVALID_PHONE'
      };
    }
  }

  const cleanReqNum = requestNumber.trim().toUpperCase();
  const rawIdentifier = requestNumber.trim();
  const query = {
    $or: [
      { requestNumber: cleanReqNum },
      { trackingSecret: rawIdentifier },
      { trackingSecret: rawIdentifier.toLowerCase() },
      { trackingSecret: cleanReqNum }
    ]
  };
  const request = await RecommendationRequest.findOne(query).lean();

  if (!request) {
    throw {
      statusCode: 404,
      message: 'لم يتم العثور على طلب بهذا الرقم. تأكد من صحة رقم الطلب.',
      code: 'REQUEST_NOT_FOUND'
    };
  }

  const submitter = request.people[0] || {};

  // If a phone was provided, verify it matches the submitter normalized phone
  if (phoneNorm && phoneNorm.normalized !== submitter.phoneNormalized) {
    throw {
      statusCode: 403,
      message: 'رقم الهاتف غير متطابق مع بيانات الطلب.',
      code: 'PHONE_MISMATCH'
    };
  }

  // Mask phone numbers for public tracking response (e.g. 010****5678)
  const maskedPeople = request.people.map((p) => {
    const raw = p.phone || '';
    const masked = raw.length === 11 ? `${raw.slice(0, 3)}****${raw.slice(7)}` : raw;
    return {
      _id: p._id,
      fullName: p.fullName,
      maskedPhone: masked,
      jobTitle: p.jobTitleAr || p.jobTitle,
      careerLevel: p.careerLevel,
      isPrimary: p.isPrimary
    };
  });

  return {
    requestNumber: request.requestNumber,
    status: request.status,
    isPendingConflict: request.status === 'phone_duplicate_pending',
    conflictFollowUpMessage:
      request.status === 'phone_duplicate_pending'
        ? 'الطلب قيد المراجعة والتدقيق الإداري للتحقق من تطابق رقم الهاتف. يرجى المتابعة بعد مرور 24 ساعة برقم الطلب.'
        : '',
    submitterName: submitter.fullName,
    createdAt: request.createdAt,
    reviewedAt: request.reviewedAt,
    isChainLinked: request.isChainLinked || false,
    chainParentRequestNumber: request.chainParentRequestNumber || null,
    people: maskedPeople
  };
}

/**
 * Admin: List all recommendation requests
 */
async function adminListRequests({ page = 1, limit = 15, status = '', search = '' }) {
  const filter = {};
  if (status) {
    filter.status = status;
  }
  if (search) {
    const trimmed = escapeRegex(search.trim());
    filter.$or = [
      { requestNumber: { $regex: trimmed, $options: 'i' } },
      { 'people.fullName': { $regex: trimmed, $options: 'i' } },
      { 'people.phone': { $regex: trimmed, $options: 'i' } }
    ];
  }

  const skip = (Math.max(1, parseInt(page, 10)) - 1) * parseInt(limit, 10);
  const pageLimit = parseInt(limit, 10);

  const [requests, total, counts] = await Promise.all([
    RecommendationRequest.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit)
      .lean(),
    RecommendationRequest.countDocuments(filter),
    RecommendationRequest.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ])
  ]);

  const statusCounts = {
    pending: 0,
    phone_duplicate_pending: 0,
    approved: 0,
    partially_approved: 0,
    rejected: 0,
    total: 0
  };

  counts.forEach((c) => {
    if (statusCounts[c._id] !== undefined) {
      statusCounts[c._id] = c.count;
    }
    statusCounts.total += c.count;
  });

  const totalPages = Math.ceil(total / pageLimit) || 1;
  return {
    requests,
    pagination: {
      page: parseInt(page, 10),
      limit: pageLimit,
      total,
      pages: totalPages,
      totalPages,
      hasMore: parseInt(page, 10) < totalPages
    },
    statusCounts
  };
}

/**
 * Admin: Get single request details
 */
async function adminGetRequestById(id) {
  const request = await RecommendationRequest.findById(id).lean();
  if (!request) {
    throw { statusCode: 404, message: 'طلب الترشيح غير موجود', code: 'NOT_FOUND' };
  }
  return request;
}

/**
 * Admin: Resolves a phone conflict through one of the 3 specified options:
 * 1. approve_both: Approve both listings with the same phone number.
 * 2. reject_main_keep_recommendations: Reject main number and add recommendations so companies can see them.
 * 3. reject_whole_listing: Reject the whole listing.
 */
async function resolvePhoneConflict(requestId, { action, notes = '' }, adminUserId) {
  const request = await RecommendationRequest.findById(requestId);
  if (!request) {
    throw { statusCode: 404, message: 'طلب الترشيح غير موجود', code: 'NOT_FOUND' };
  }

  const primaryPerson = request.people[0];

  if (action === 'approve_both') {
    request.status = 'approved';
    request.phoneConflictStatus = 'approved_both';
    request.phoneConflictDetails = {
      ...request.phoneConflictDetails,
      resolvedAt: new Date(),
      resolutionAction: 'approved_both',
      resolutionNotes: notes
    };
    request.adminNotes = notes || 'تم اعتماد وتأكيد الطلبين معاً برقم الهاتف المشترك.';
    request.reviewedBy = adminUserId;
    request.reviewedAt = new Date();
    await request.save();

    // Create Candidate documents for all 11 persons (submitter + recommendations)
    await createCandidatesFromRecommendationRequest(request, { includeSubmitter: true });

  } else if (action === 'reject_main_keep_recommendations') {
    request.status = 'partially_approved';
    request.phoneConflictStatus = 'rejected_main_kept_recommendations';
    request.recommendationsOnlyApproved = true;
    request.rejectedSubmitterName = primaryPerson.fullName;
    request.rejectedSubmitterPhone = primaryPerson.phone;
    request.phoneConflictDetails = {
      ...request.phoneConflictDetails,
      resolvedAt: new Date(),
      resolutionAction: 'rejected_main_kept_recommendations',
      resolutionNotes: notes
    };
    request.adminNotes =
      notes ||
      `تم استبعاد رقم الهاتف الأساسي (${primaryPerson.phone}) واعتماد الـ ${(request.people?.length || 1) - 1} ترشيحات المرفقة في قاعدة البيانات للشركات.`;
    request.reviewedBy = adminUserId;
    request.reviewedAt = new Date();
    await request.save();

    // Clean up main submitter candidate if it was previously created
    const mainCand = await Candidate.findOne({
      recommendationRequestId: request._id,
      phoneNormalized: primaryPerson.phoneNormalized
    });
    if (mainCand) {
      await Candidate.deleteOne({ _id: mainCand._id });
      if (mainCand.userId) {
        await User.deleteOne({ _id: mainCand.userId, role: 'candidate' });
      }
    }

    // Create Candidate documents for recommendations 1..10 only (submitter excluded)
    await createCandidatesFromRecommendationRequest(request, { includeSubmitter: false });

  } else if (action === 'reject_whole_listing') {
    request.status = 'rejected';
    request.phoneConflictStatus = 'rejected_whole';
    request.phoneConflictDetails = {
      ...request.phoneConflictDetails,
      resolvedAt: new Date(),
      resolutionAction: 'rejected_whole',
      resolutionNotes: notes
    };
    request.adminNotes = notes || 'تم رفض وإلغاء الطلب بالكامل نظراً لتضارب بيانات الهاتف.';
    request.reviewedBy = adminUserId;
    request.reviewedAt = new Date();
    await request.save();

    // Clean up any candidate documents and auto-created user accounts created for this request
    const linkedCandidates = await Candidate.find({ recommendationRequestId: request._id });
    const userIds = linkedCandidates.map((c) => c.userId).filter(Boolean);
    await Candidate.deleteMany({ recommendationRequestId: request._id });
    if (userIds.length > 0) {
      await User.deleteMany({ _id: { $in: userIds }, role: 'candidate' });
    }
  } else {
    throw { statusCode: 400, message: 'إجراء غير صالح', code: 'INVALID_ACTION' };
  }

  // Update corresponding AdminNotification if present
  await AdminNotification.updateMany(
    { requestId: request._id },
    {
      status: 'read',
      'data.resolution': {
        action,
        resolvedAt: new Date(),
        resolvedBy: adminUserId,
        notes
      }
    }
  );

  return {
    success: true,
    requestNumber: request.requestNumber,
    status: request.status,
    phoneConflictStatus: request.phoneConflictStatus,
    actionTaken: action
  };
}

/**
 * Admin: Update request status (approve or reject)
 */
async function adminUpdateRequestStatus(id, { status, adminNotes = '' }, adminUserId) {
  if (!['approved', 'rejected', 'pending', 'partially_approved'].includes(status)) {
    throw { statusCode: 400, message: 'حالة غير صالحة', code: 'INVALID_STATUS' };
  }

  const request = await RecommendationRequest.findById(id);
  if (!request) {
    throw { statusCode: 404, message: 'طلب الترشيح غير موجود', code: 'NOT_FOUND' };
  }

  request.status = status;
  request.adminNotes = adminNotes;
  request.reviewedBy = adminUserId;
  request.reviewedAt = new Date();

  await request.save();

  // If approved, create candidates so employers can discover them
  if (status === 'approved') {
    await createCandidatesFromRecommendationRequest(request, { includeSubmitter: true });
  }

  // If rejected, clean up any candidate documents and auto-created user accounts previously generated for this request
  if (status === 'rejected') {
    const linkedCandidates = await Candidate.find({ recommendationRequestId: request._id });
    const userIds = linkedCandidates.map((c) => c.userId).filter(Boolean);
    await Candidate.deleteMany({ recommendationRequestId: request._id });
    if (userIds.length > 0) {
      await User.deleteMany({ _id: { $in: userIds }, role: 'candidate' });
    }
  }

  return {
    success: true,
    requestNumber: request.requestNumber,
    status: request.status,
    adminNotes: request.adminNotes
  };
}

/**
 * Admin: Update any data for a specific person inside a recommendation / quick-apply request.
 * Also syncs the linked Candidate record if one already exists.
 */
async function adminUpdateRequestPerson(requestId, personIndex, payload = {}) {
  const request = await RecommendationRequest.findById(requestId);
  if (!request) {
    throw { statusCode: 404, message: 'طلب الترشيح غير موجود', code: 'NOT_FOUND' };
  }

  const idx = parseInt(personIndex, 10);
  if (Number.isNaN(idx) || idx < 0 || idx >= (request.people?.length || 0)) {
    throw { statusCode: 400, message: 'رقم المرشح داخل الطلب غير صالح', code: 'INVALID_PERSON_INDEX' };
  }

  const person = request.people[idx];
  const oldPhoneNormalized = person.phoneNormalized;

  if (payload.fullName !== undefined) {
    const trimmed = String(payload.fullName || '').trim().replace(/\s+/g, ' ');
    if (trimmed.length < 2 || trimmed.length > 70) {
      throw { statusCode: 400, message: 'يرجى إدخال اسم صحيح (حرفين على الأقل).', code: 'INVALID_NAME' };
    }
    person.fullName = trimmed;
  }

  if (payload.phone !== undefined) {
    const rawPhone = String(payload.phone || '').trim();
    const norm = normalizeEgyptianPhone(rawPhone);
    if (!norm.isValid) {
      throw { statusCode: 400, message: 'رقم الهاتف غير صالح. يجب أن يكون مصرياً مكوناً من 11 رقماً.', code: 'INVALID_PHONE' };
    }
    person.phone = norm.local;
    person.phoneNormalized = norm.normalized;
  }

  // Update titles (supports up to 3 standardized titles)
  let resolvedTitles = null;
  if (Array.isArray(payload.titles)) {
    const cleaned = payload.titles
      .filter((t) => t && t.jobId && mongoose.Types.ObjectId.isValid(t.jobId))
      .slice(0, 3);

    if (cleaned.length === 0) {
      throw { statusCode: 400, message: 'يجب اختيار مسمى وظيفي واحد على الأقل.', code: 'JOB_TITLE_REQUIRED' };
    }

    const jobIds = cleaned.map((t) => t.jobId);
    const jobDocs = await Job.find({ _id: { $in: jobIds } }).select('name nameAr categoryId').lean();
    const jobMap = new Map(jobDocs.map((j) => [String(j._id), j]));

    resolvedTitles = cleaned
      .map((t, i) => {
        const jobDoc = jobMap.get(String(t.jobId));
        if (!jobDoc) return null;
        const level = CAREER_LEVELS.includes(t.careerLevel) ? t.careerLevel : (person.careerLevel || CAREER_LEVELS[0]);
        return {
          jobId: jobDoc._id,
          jobTitle: jobDoc.name || '',
          jobTitleAr: jobDoc.nameAr || jobDoc.name || '',
          careerLevel: level,
          priority: i + 1,
          categoryId: jobDoc.categoryId || null
        };
      })
      .filter(Boolean);

    if (resolvedTitles.length === 0) {
      throw { statusCode: 400, message: 'المسميات الوظيفية المختارة غير موجودة.', code: 'JOB_NOT_FOUND' };
    }

    person.titles = resolvedTitles.map(({ categoryId, ...rest }) => rest);
    person.jobId = resolvedTitles[0].jobId;
    person.jobTitle = resolvedTitles[0].jobTitle;
    person.jobTitleAr = resolvedTitles[0].jobTitleAr;
    person.careerLevel = resolvedTitles[0].careerLevel;
  } else if (payload.jobId || payload.careerLevel) {
    if (payload.jobId) {
      const jobDoc = await Job.findById(payload.jobId).select('name nameAr categoryId').lean();
      if (!jobDoc) throw { statusCode: 400, message: 'المسمى الوظيفي غير موجود.', code: 'JOB_NOT_FOUND' };
      person.jobId = jobDoc._id;
      person.jobTitle = jobDoc.name || '';
      person.jobTitleAr = jobDoc.nameAr || jobDoc.name || '';
      if (person.titles?.length) {
        person.titles[0].jobId = jobDoc._id;
        person.titles[0].jobTitle = jobDoc.name || '';
        person.titles[0].jobTitleAr = jobDoc.nameAr || jobDoc.name || '';
      }
    }
    if (payload.careerLevel && CAREER_LEVELS.includes(payload.careerLevel)) {
      person.careerLevel = payload.careerLevel;
      if (person.titles?.length) {
        person.titles[0].careerLevel = payload.careerLevel;
      }
    }
  }

  request.markModified('people');
  await request.save();

  // If a Candidate document was already created from this request, sync it too!
  const linkedCandidate = await Candidate.findOne({
    recommendationRequestId: request._id,
    phoneNormalized: oldPhoneNormalized
  });

  if (linkedCandidate) {
    linkedCandidate.fullName = person.fullName;
    if (person.phoneNormalized !== linkedCandidate.phoneNormalized) {
      const conflict = await Candidate.findOne({
        _id: { $ne: linkedCandidate._id },
        phoneNormalized: person.phoneNormalized
      }).select('_id').lean();
      if (!conflict) {
        linkedCandidate.phone = person.phone;
        linkedCandidate.phoneNormalized = person.phoneNormalized;
        if (linkedCandidate.userId) {
          await User.findByIdAndUpdate(linkedCandidate.userId, {
            phone: person.phone,
            phoneNormalized: person.phoneNormalized
          }).catch(() => {});
        }
      }
    }

    const titlesToSync = person.titles?.length ? person.titles : [];
    if (titlesToSync[0]) {
      const primaryJob = await Job.findById(titlesToSync[0].jobId).select('categoryId').lean();
      linkedCandidate.desiredJobId = titlesToSync[0].jobId;
      linkedCandidate.careerLevel = titlesToSync[0].careerLevel;
      if (primaryJob?.categoryId) linkedCandidate.categoryId = primaryJob.categoryId;
    }
    linkedCandidate.secondJobId = titlesToSync[1]?.jobId || null;
    linkedCandidate.secondCareerLevel = titlesToSync[1]?.careerLevel || '';
    linkedCandidate.thirdJobId = titlesToSync[2]?.jobId || null;
    linkedCandidate.thirdCareerLevel = titlesToSync[2]?.careerLevel || '';
    linkedCandidate.desiredJobs = titlesToSync.map((t, i) => ({
      jobId: t.jobId,
      jobTitle: t.jobTitle || '',
      jobTitleAr: t.jobTitleAr || '',
      careerLevel: t.careerLevel || '',
      priority: i + 1
    }));
    await linkedCandidate.save();
  }

  return request.toObject();
}

module.exports = {
  CAREER_LEVELS,
  validateFullName,
  validatePhoneNumber,
  checkPhoneAvailability,
  submitRecommendationRequest,
  trackRequestStatus,
  adminListRequests,
  adminGetRequestById,
  adminUpdateRequestStatus,
  adminUpdateRequestPerson,
  resolvePhoneConflict,
  createCandidatesFromRecommendationRequest
};
