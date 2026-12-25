const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Candidate = require('../models/Candidate');
const Company = require('../models/Company');
const Job = require('../models/Job');
const Referral = require('../models/Referral');
const { JWT_SECRET, JWT_EXPIRES_IN } = require('../config/env');
const { normalizeEgyptianPhone } = require('../utils/phoneNormalizer');
const { logActivity } = require('./activity.service');

function generateToken(user) {
  return jwt.sign(
    {
      id: user._id,
      role: user.role,
      tv: user.tokenVersion ?? 0  // SEC-22/23: token version for session revocation
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

function generateReferralCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'ASH-';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

async function registerCandidate(data, req) {
  const {
    fullName,
    phone,
    email,
    desiredJobId,
    careerLevel,
    secondJobId,
    secondCareerLevel,
    thirdJobId,
    thirdCareerLevel,
    desiredJobs,
    password,
    passwordConfirm,
    governorate,
    area,
    yearsOfExperience,
    qualification,
    skills,
    consentGiven,
    refCode,
    phoneVerificationToken
  } = data;

  if (!fullName || !fullName.trim()) {
    throw { statusCode: 400, message: 'Full name is required.', code: 'NAME_REQUIRED' };
  }
  if (fullName.length > 200) {
    throw { statusCode: 400, message: 'Full name exceeds 200 characters limit.', code: 'INPUT_TOO_LONG' };
  }
  if (email && email.length > 255) {
    throw { statusCode: 400, message: 'Email exceeds 255 characters limit.', code: 'INPUT_TOO_LONG' };
  }
  if (phone && phone.length > 50) {
    throw { statusCode: 400, message: 'Phone exceeds 50 characters limit.', code: 'INPUT_TOO_LONG' };
  }
  if (password && password.length > 255) {
    throw { statusCode: 400, message: 'Password exceeds 255 characters limit.', code: 'INPUT_TOO_LONG' };
  }

  if (!phone) {
    throw { statusCode: 400, message: 'Phone number is required.', code: 'PHONE_REQUIRED' };
  }

  // Egyptian phone normalization
  const phoneCheck = normalizeEgyptianPhone(phone);
  if (!phoneCheck.isValid) {
    throw { statusCode: 400, message: phoneCheck.error, code: 'INVALID_PHONE' };
  }

  if (!desiredJobId) {
    throw { statusCode: 400, message: 'Please select a desired job title from the list.', code: 'JOB_REQUIRED' };
  }

  // Verify job exists and is active
  const job = await Job.findById(desiredJobId);
  if (!job || !job.isActive) {
    throw { statusCode: 400, message: 'Selected job title is invalid or no longer active.', code: 'INVALID_JOB' };
  }

  // Mandatory consent check
  if (!consentGiven) {
    throw {
      statusCode: 400,
      message: 'You must consent to allowing Asher Jobs to use your data for recruitment purposes.',
      code: 'CONSENT_REQUIRED'
    };
  }

  if (!password || password.length < 8) {
    throw { statusCode: 400, message: 'Password must be at least 8 characters.', code: 'INVALID_PASSWORD' };
  }

  if (passwordConfirm && password !== passwordConfirm) {
    throw { statusCode: 400, message: 'Passwords do not match.', code: 'PASSWORDS_MISMATCH' };
  }

  // Duplicate candidate prevention by normalized phone number
  const existingCandidate = await Candidate.findOne({ phoneNormalized: phoneCheck.normalized, isDeleted: false });
  if (existingCandidate && !existingCandidate.isRecommendation) {
    throw {
      statusCode: 409,
      message: 'A candidate profile with this mobile number already exists. Please log in or update your existing profile.',
      code: 'DUPLICATE_PHONE'
    };
  }

  // Format skills array
  let skillsArray = [];
  if (Array.isArray(skills)) {
    skillsArray = skills;
  } else if (typeof skills === 'string') {
    skillsArray = skills.split(',').map((s) => s.trim()).filter(Boolean);
  }

  // If candidate was created via recommendation, upgrade to full main account ONLY IF phone ownership is verified!
  if (existingCandidate && existingCandidate.isRecommendation) {
    // SEC-26: Strictly require phone ownership verification before allowing password change or issuing a token
    let isOwnershipVerified = false;
    if (phoneVerificationToken) {
      try {
        const decoded = jwt.verify(phoneVerificationToken, JWT_SECRET);
        if (
          decoded.phoneNormalized === phoneCheck.normalized &&
          decoded.purpose === 'phone_verification'
        ) {
          isOwnershipVerified = true;
        }
      } catch (_) {}
    }

    if (!isOwnershipVerified) {
      throw {
        statusCode: 403,
        message: 'A candidate profile with this mobile number already exists from a nomination. Phone ownership verification is required to claim this account.',
        code: 'PHONE_VERIFICATION_REQUIRED'
      };
    }

    // 1. Validate and update Candidate record FIRST (prevent partial writes if candidate validation fails)
    existingCandidate.fullName = fullName.trim();
    existingCandidate.desiredJobId = job._id;
    existingCandidate.categoryId = job.categoryId;
    if (careerLevel) existingCandidate.careerLevel = careerLevel;
    if (secondJobId) existingCandidate.secondJobId = secondJobId;
    if (secondCareerLevel) existingCandidate.secondCareerLevel = secondCareerLevel;
    if (thirdJobId) existingCandidate.thirdJobId = thirdJobId;
    if (thirdCareerLevel) existingCandidate.thirdCareerLevel = thirdCareerLevel;
    if (desiredJobs && Array.isArray(desiredJobs)) existingCandidate.desiredJobs = desiredJobs;
    existingCandidate.governorate = governorate || 'Sharqia';
    existingCandidate.area = area || '10th of Ramadan';
    existingCandidate.yearsOfExperience = Number(yearsOfExperience) || 0;
    existingCandidate.qualification = qualification || 'Technical Diploma';
    existingCandidate.skills = skillsArray;
    existingCandidate.consentGiven = true;
    existingCandidate.isRecommendation = false; // Upgraded to main!
    await existingCandidate.save();

    // 2. Hash new password and update User account AFTER candidate validation succeeds
    let user = await User.findOne({ phoneNormalized: phoneCheck.normalized }).select('+tokenVersion');
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    if (user) {
      user.passwordHash = passwordHash;
      // Do not automatically activate account without administrative verification
      if (user.accountStatus !== 'active') {
        user.accountStatus = 'pending';
      }
      user.mustChangePassword = false;
      user.tokenVersion = (user.tokenVersion || 0) + 1; // Invalidate any previous sessions
      if (email && email.trim()) user.email = email.trim().toLowerCase();
      await user.save();
    } else {
      user = await User.create({
        email: email && email.trim() ? email.trim().toLowerCase() : undefined,
        phone: phoneCheck.local,
        phoneNormalized: phoneCheck.normalized,
        passwordHash,
        role: 'candidate',
        accountStatus: 'pending',
        mustChangePassword: false,
        tokenVersion: 1
      });
      existingCandidate.userId = user._id;
      await existingCandidate.save();
    }

    // Notify Super Admin
    const AdminNotification = require('../models/AdminNotification');
    await AdminNotification.create({
      type: 'CHAIN_LINKED_RECOMMENDATION',
      priority: 'medium',
      title: 'ترقية مرشح موصى به إلى حساب رئيسي مكتمل',
      message: `قام المرشح الموصى به (${fullName.trim()} - ${phoneCheck.local}) باستكمال تسجيله كمرشح رئيسي في المنصة. حسابه مرتبط بسلسلة الترشيح السابقة [${existingCandidate.recommendationRequestNumber || 'طلب ترشيح'}].`,
      data: {
        candidateId: existingCandidate._id,
        phone: phoneCheck.normalized,
        name: fullName.trim()
      }
    }).catch(() => {});

    const token = generateToken(user);
    return {
      token,
      user: {
        id: user._id,
        role: user.role,
        phone: user.phoneNormalized,
        email: user.email,
        accountStatus: user.accountStatus
      },
      candidate: existingCandidate
    };
  }

  // Check user by normalized phone or email
  let existingUser = await User.findOne({ phoneNormalized: phoneCheck.normalized });
  if (existingUser) {
    throw {
      statusCode: 409,
      message: 'An account with this phone number already exists. Please log in.',
      code: 'DUPLICATE_USER'
    };
  }

  if (email && email.trim()) {
    const existingEmailUser = await User.findOne({ email: email.trim().toLowerCase() });
    if (existingEmailUser) {
      throw { statusCode: 409, message: 'An account with this email already exists.', code: 'DUPLICATE_EMAIL' };
    }
  }

  // Handle referral invitation if refCode provided
  let invitedByCandidate = null;
  if (refCode) {
    const referrer = await Candidate.findOne({ referralCode: refCode.trim().toUpperCase() });
    if (referrer) {
      invitedByCandidate = referrer;
    }
  }

  // Hash password
  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(password, salt);

  // Create User
  const user = await User.create({
    email: email && email.trim() ? email.trim().toLowerCase() : undefined,
    phone: phoneCheck.local,
    phoneNormalized: phoneCheck.normalized,
    passwordHash,
    role: 'candidate',
    accountStatus: 'active'
  });

  // Generate unique referral code for this new candidate
  let myReferralCode = generateReferralCode();
  let codeUnique = false;
  while (!codeUnique) {
    const checkCode = await Candidate.findOne({ referralCode: myReferralCode });
    if (!checkCode) codeUnique = true;
    else myReferralCode = generateReferralCode();
  }

  // Format skills array if not already parsed
  if (!skillsArray || skillsArray.length === 0) {
    if (Array.isArray(skills)) {
      skillsArray = skills;
    } else if (typeof skills === 'string') {
      skillsArray = skills.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }

  // Create Candidate
  const candidate = await Candidate.create({
    userId: user._id,
    fullName: fullName.trim(),
    phone: phoneCheck.local,
    phoneNormalized: phoneCheck.normalized,
    email: email && email.trim() ? email.trim().toLowerCase() : '',
    desiredJobId: job._id,
    careerLevel: careerLevel || '',
    secondJobId: secondJobId || null,
    secondCareerLevel: secondCareerLevel || '',
    thirdJobId: thirdJobId || null,
    thirdCareerLevel: thirdCareerLevel || '',
    desiredJobs: desiredJobs && Array.isArray(desiredJobs) ? desiredJobs : [
      { jobId: job._id, jobTitle: job.name, jobTitleAr: job.nameAr, careerLevel: careerLevel || '', priority: 1 }
    ],
    categoryId: job.categoryId,
    governorate: governorate || 'Sharqia',
    area: area || '10th of Ramadan',
    yearsOfExperience: Number(yearsOfExperience) || 0,
    qualification: qualification || 'Technical Diploma',
    skills: skillsArray,
    availabilityStatus: 'Available',
    consentGiven: true,
    consentDate: new Date(),
    consentVersion: '1.0',
    referralCode: myReferralCode,
    invitedBy: invitedByCandidate ? invitedByCandidate._id : null
  });

  // Record referral tracking if applicable
  if (invitedByCandidate) {
    await Referral.create({
      referrerCandidateId: invitedByCandidate._id,
      referredCandidateId: candidate._id,
      referralCode: refCode.trim().toUpperCase(),
      status: 'Registered'
    });
    await Candidate.findByIdAndUpdate(invitedByCandidate._id, { $inc: { referralCount: 1 } });
  }

  const token = generateToken(user);

  await logActivity({
    actorId: user._id,
    actorRole: 'candidate',
    action: 'CANDIDATE_REGISTERED',
    entityType: 'Candidate',
    entityId: candidate._id,
    metadata: { job: job.name, phone: phoneCheck.normalized },
    req
  });

  return {
    user: {
      id: user._id,
      email: user.email,
      phone: user.phone,
      role: user.role
    },
    candidate,
    token
  };
}

async function registerCompany(data, req) {
  const {
    companyName,
    email,
    phone,
    password,
    passwordConfirm,
    address,
    governorate,
    area,
    industry,
    website,
    contactPerson,
    contactPersonPhone
  } = data;

  if (!companyName || !companyName.trim()) {
    throw { statusCode: 400, message: 'Company name is required.', code: 'COMPANY_NAME_REQUIRED' };
  }
  if (companyName.length > 200) {
    throw { statusCode: 400, message: 'Company name exceeds 200 characters limit.', code: 'INPUT_TOO_LONG' };
  }
  if (contactPerson && contactPerson.length > 200) {
    throw { statusCode: 400, message: 'Contact person exceeds 200 characters limit.', code: 'INPUT_TOO_LONG' };
  }
  if (email && email.length > 255) {
    throw { statusCode: 400, message: 'Email exceeds 255 characters limit.', code: 'INPUT_TOO_LONG' };
  }
  if (phone && phone.length > 50) {
    throw { statusCode: 400, message: 'Phone exceeds 50 characters limit.', code: 'INPUT_TOO_LONG' };
  }
  if (password && password.length > 255) {
    throw { statusCode: 400, message: 'Password exceeds 255 characters limit.', code: 'INPUT_TOO_LONG' };
  }

  if (!email || !email.trim()) {
    throw { statusCode: 400, message: 'Company email is required.', code: 'EMAIL_REQUIRED' };
  }

  if (!phone) {
    throw { statusCode: 400, message: 'Contact phone is required.', code: 'PHONE_REQUIRED' };
  }

  if (!password || password.length < 8) {
    throw { statusCode: 400, message: 'Password must be at least 8 characters.', code: 'INVALID_PASSWORD' };
  }

  if (passwordConfirm && password !== passwordConfirm) {
    throw { statusCode: 400, message: 'Passwords do not match.', code: 'PASSWORDS_MISMATCH' };
  }

  const normalizedEmail = email.trim().toLowerCase();

  const existingEmail = await User.findOne({ email: normalizedEmail });
  if (existingEmail) {
    throw { statusCode: 409, message: 'An account with this email address already exists.', code: 'DUPLICATE_EMAIL' };
  }

  const phoneCheck = normalizeEgyptianPhone(phone);
  const phoneNormalized = phoneCheck.isValid ? phoneCheck.normalized : phone;

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(password, salt);

  const user = await User.create({
    email: normalizedEmail,
    phone: phoneCheck.isValid ? phoneCheck.local : phone,
    phoneNormalized,
    passwordHash,
    role: 'company',
    accountStatus: 'pending'
  });

  const company = await Company.create({
    userId: user._id,
    companyName: companyName.trim(),
    email: normalizedEmail,
    phone: phoneCheck.isValid ? phoneCheck.local : phone,
    phoneNormalized,
    address: address || '',
    governorate: governorate || 'Sharqia',
    area: area || '10th of Ramadan',
    industry: industry || 'Manufacturing & Industrial',
    website: website || '',
    contactPerson: contactPerson || '',
    contactPersonPhone: contactPersonPhone || '',
    verificationStatus: 'Pending', // pending review
    subscriptionStatus: 'inactive',
    subscriptionPlan: 'Basic',
    subscriptionPriceEgp: 0,
    monthlyPriceEgp: 0
  });

  const token = generateToken(user);

  await logActivity({
    actorId: user._id,
    actorRole: 'company',
    action: 'COMPANY_REGISTERED',
    entityType: 'Company',
    entityId: company._id,
    metadata: { companyName: company.companyName, email: normalizedEmail },
    req
  });

  return {
    user: {
      id: user._id,
      email: user.email,
      phone: user.phone,
      role: user.role
    },
    company,
    token
  };
}

async function login(credential, password, req) {
  // OWASP A03/A07: Validate that credential and password are strictly strings
  if (typeof credential !== 'string' || typeof password !== 'string' || !credential.trim() || !password) {
    throw { statusCode: 400, message: 'Email or phone and password are required.', code: 'CREDENTIALS_REQUIRED' };
  }
  if (credential.length > 255 || password.length > 255) {
    throw { statusCode: 400, message: 'Credentials exceed maximum length limit.', code: 'INPUT_TOO_LONG' };
  }

  const trimmed = credential.trim();
  let user = null;

  if (trimmed.includes('@')) {
    const emailQuery = { email: trimmed.toLowerCase() };
    user = await User.findOne({ ...emailQuery, accountStatus: { $ne: 'deactivated' } }).select('+passwordHash +tokenVersion');
    if (!user) {
      user = await User.findOne(emailQuery).select('+passwordHash +tokenVersion');
    }
  } else {
    const phoneCheck = normalizeEgyptianPhone(trimmed);
    const normalized = phoneCheck.isValid ? phoneCheck.normalized : trimmed;
    const phoneQuery = { $or: [{ phoneNormalized: normalized }, { phone: trimmed }] };
    user = await User.findOne({ ...phoneQuery, accountStatus: { $ne: 'deactivated' } }).select('+passwordHash +tokenVersion');
    if (!user) {
      user = await User.findOne(phoneQuery).select('+passwordHash +tokenVersion');
    }
  }

  if (!user) {
    throw { statusCode: 401, message: 'Invalid credentials. Please verify and try again.', code: 'INVALID_CREDENTIALS' };
  }

  if (user.isBlocked) {
    throw {
      statusCode: 403,
      message: user.blockReason ? `Account blocked: ${user.blockReason}` : 'Your account has been blocked by administrators.',
      code: 'ACCOUNT_BLOCKED'
    };
  }

  if (user.accountStatus === 'deactivated') {
    throw { statusCode: 403, message: 'This account has been deactivated.', code: 'ACCOUNT_DEACTIVATED' };
  }

  if (user.accountStatus === 'suspended') {
    throw { statusCode: 403, message: 'This account has been suspended by administration.', code: 'ACCOUNT_SUSPENDED' };
  }

  if (user.accountStatus === 'on_hold') {
    throw { statusCode: 403, message: 'This account is currently on hold.', code: 'ACCOUNT_ON_HOLD' };
  }

  // Compare credentials before enforcing lockout so an attacker cannot lock
  // the legitimate account owner out by submitting bad passwords.
  const accountLocked = user.loginLockedUntil && user.loginLockedUntil > new Date();
  const isMatch = await bcrypt.compare(password, user.passwordHash);
  if (!isMatch) {
    if (accountLocked) {
      const minutesLeft = Math.ceil((user.loginLockedUntil.getTime() - Date.now()) / (60 * 1000));
      throw {
        statusCode: 429,
        message: `Account is temporarily locked due to multiple failed login attempts. Please try again in ${minutesLeft} minute(s).`,
        code: 'ACCOUNT_LOCKED'
      };
    }

    // SEC-48 / SEC-52: Atomic increment on failed login counter prevents race conditions
    // where concurrent failed attempts overwrite each other's count.
    const updatedUser = await User.findOneAndUpdate(
      { _id: user._id },
      { $inc: { loginFailedCount: 1 } },
      { new: true }
    );
    const failedCount = (updatedUser && typeof updatedUser.loginFailedCount === 'number')
      ? updatedUser.loginFailedCount
      : (user.loginFailedCount || 0) + 1;
    user.loginFailedCount = failedCount;

    if (failedCount >= 10) {
      const lockUntil = new Date(Date.now() + 10 * 60 * 1000); // 10 min lockout
      await User.updateOne(
        { _id: user._id },
        { $set: { loginLockedUntil: lockUntil, loginFailedCount: 0 } }
      );
      user.loginLockedUntil = lockUntil;
      user.loginFailedCount = 0;
    }
    if (typeof user.save === 'function') {
      await user.save().catch(() => {});
    }
    throw { statusCode: 401, message: 'Invalid credentials. Please verify and try again.', code: 'INVALID_CREDENTIALS' };
  }

  // Update last login and reset lockout counters on successful login
  user.loginFailedCount = 0;
  user.loginLockedUntil = null;
  user.lastLoginAt = new Date();
  await user.save();

  const token = generateToken(user);

  // Fetch role-specific profile
  let profile = null;
  if (user.role === 'candidate') {
    profile = await Candidate.findOne({ userId: user._id })
      .populate('desiredJobId', 'name nameAr')
      .populate('categoryId', 'name nameAr');
  } else if (user.role === 'company') {
    profile = await Company.findOne({ userId: user._id });
  } else if (user.role === 'sales_leader' || user.role === 'sales_agent') {
    const SalesTeam = require('../models/SalesTeam');
    const team = user.salesTeamId ? await SalesTeam.findById(user.salesTeamId).select('name teamLeaderId memberIds isActive').lean() : null;
    profile = {
      fullName: user.fullName || '',
      role: user.role,
      salesTeamId: user.salesTeamId || null,
      team
    };
  }

  await logActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'LOGIN',
    entityType: 'User',
    entityId: user._id,
    metadata: { role: user.role },
    req
  });

  return {
    user: {
      id: user._id,
      fullName: user.fullName || '',
      email: user.email,
      phone: user.phone,
      role: user.role,
      salesTeamId: user.salesTeamId || null,
      accountStatus: user.accountStatus,
      mustChangePassword: user.mustChangePassword || false
    },
    profile,
    token
  };
}

async function getMe(userId) {
  const user = await User.findById(userId);
  if (!user) {
    throw { statusCode: 404, message: 'User not found.', code: 'USER_NOT_FOUND' };
  }

  let profile = null;
  if (user.role === 'candidate') {
    profile = await Candidate.findOne({ userId: user._id, isDeleted: false })
      .populate('desiredJobId', 'name nameAr')
      .populate('categoryId', 'name nameAr');
  } else if (user.role === 'company') {
    profile = await Company.findOne({ userId: user._id, isDeleted: false });

    // Auto-expire subscription if end date has passed
    if (
      profile &&
      profile.subscriptionStatus === 'active' &&
      profile.subscriptionEndDate &&
      new Date(profile.subscriptionEndDate) < new Date()
    ) {
      profile.subscriptionStatus = 'expired';
      await profile.save().catch(() => {});
    }
  } else if (user.role === 'sales_leader' || user.role === 'sales_agent') {
    const SalesTeam = require('../models/SalesTeam');
    const team = user.salesTeamId ? await SalesTeam.findById(user.salesTeamId).select('name teamLeaderId memberIds isActive').lean() : null;
    profile = {
      fullName: user.fullName || '',
      role: user.role,
      salesTeamId: user.salesTeamId || null,
      team
    };
  }

  return {
    user: {
      id: user._id,
      fullName: user.fullName || '',
      email: user.email,
      phone: user.phone,
      role: user.role,
      salesTeamId: user.salesTeamId || null,
      accountStatus: user.accountStatus,
      isBlocked: user.isBlocked,
      mustChangePassword: user.mustChangePassword || false
    },
    profile
  };
}


async function updatePassword(userId, currentPassword, newPassword) {
  if (!currentPassword || !newPassword || newPassword.length < 8) {
    throw { statusCode: 400, message: 'New password must be at least 8 characters.', code: 'INVALID_PASSWORD' };
  }

  const user = await User.findById(userId).select('+passwordHash +tokenVersion');
  if (!user) {
    throw { statusCode: 404, message: 'User not found.', code: 'USER_NOT_FOUND' };
  }

  const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!isMatch) {
    throw { statusCode: 400, message: 'Current password is incorrect.', code: 'INCORRECT_PASSWORD' };
  }

  const salt = await bcrypt.genSalt(10);
  user.passwordHash = await bcrypt.hash(newPassword, salt);
  user.tokenVersion = (user.tokenVersion || 0) + 1;  // SEC-22: invalidate all pre-change tokens
  await user.save();

  return { success: true };
}

module.exports = {
  registerCandidate,
  registerCompany,
  login,
  getMe,
  updatePassword,
  generateToken
};
