const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const Company = require('../models/Company');
const SalesConfig = require('../models/SalesConfig');
const SalesTeam = require('../models/SalesTeam');
const SalesSale = require('../models/SalesSale');
const SalesMonthlyArchive = require('../models/SalesMonthlyArchive');
const SalesLead = require('../models/SalesLead');
const SalesPasswordResetLog = require('../models/SalesPasswordResetLog');
const FreeSubscriptionRequest = require('../models/FreeSubscriptionRequest');
const Subscription = require('../models/Subscription');
const AdminNotification = require('../models/AdminNotification');
const { normalizeEgyptianPhone } = require('../utils/phoneNormalizer');
const { resolveEffectivePlanPrice } = require('../utils/planPricing');
const { escapeRegex, sanitizeText } = require('../middleware/sanitize.middleware');
const { logActivity } = require('./activity.service');

function assertValidObjectId(id, label = 'المعرف') {
  if (!id || typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
    throw { statusCode: 400, message: `${label} غير صالح.`, code: 'INVALID_ID' };
  }
}

function parseSafeAmount(raw, fallback = 0) {
  if (raw === undefined || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 1000000) {
    throw { statusCode: 400, message: 'قيمة الاشتراك غير صالحة (يجب أن تكون رقماً بين 0 و 1,000,000).', code: 'INVALID_AMOUNT' };
  }
  return Math.round(num);
}

function parseSafeDuration(raw, fallback = 30) {
  const num = Math.floor(Number(raw || fallback));
  if (!Number.isFinite(num) || num < 1 || num > 3650) {
    throw { statusCode: 400, message: 'مدة الاشتراك غير صالحة (من 1 إلى 3650 يوم).', code: 'INVALID_DURATION' };
  }
  return num;
}

const MAX_AGENTS_PER_TEAM = 3;
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

// ============================================================================
// CAIRO DATE & PERIOD HELPERS
// ============================================================================
function getCairoParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const str = fmt.format(date); // YYYY-MM-DD
  const [y, m, d] = str.split('-').map(Number);
  const q = Math.ceil(m / 3);
  return {
    year: y,
    month: m,
    day: d,
    cairoDate: str,
    cairoMonth: `${y}-${String(m).padStart(2, '0')}`,
    cairoQuarter: `${y}-Q${q}`,
    cairoYear: String(y)
  };
}

function isValidMonthKey(str) {
  return typeof str === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(str);
}

function getPreviousCairoMonth(cairoMonth) {
  if (!isValidMonthKey(cairoMonth)) return '';
  const [y, m] = cairoMonth.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function getNextResetDate(cairoMonth) {
  if (!isValidMonthKey(cairoMonth)) return '';
  const [y, m] = cairoMonth.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

let lastAutoArchiveMonth = '';

function getMonthKeysInRange(startDate, endDate) {
  const keys = [];
  const cursor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1));
  const endMonth = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), 1));
  while (cursor <= endMonth && keys.length < 36) {
    keys.push(`${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return keys;
}

/**
 * Computes start/end Date bounds (UTC approximating Cairo day boundary cleanly)
 * for 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly', plus matching previous period.
 */
function resolvePeriodBounds(period = 'monthly', referenceDateStr = null) {
  const base = referenceDateStr ? new Date(`${referenceDateStr}T12:00:00Z`) : new Date();
  const validBase = Number.isNaN(base.getTime()) ? new Date() : base;
  const parts = getCairoParts(validBase);

  let start;
  let end;
  let prevStart;
  let prevEnd;
  let label = '';
  let prevLabel = '';

  const p = String(period || 'monthly').toLowerCase();

  let query = {};
  let prevQuery = {};

  if (p === 'daily') {
    start = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0));
    end = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 23, 59, 59, 999));
    prevStart = new Date(start.getTime() - 86400000);
    prevEnd = new Date(end.getTime() - 86400000);
    label = parts.cairoDate;
    prevLabel = getCairoParts(prevStart).cairoDate;
    query = { cairoDate: label };
    prevQuery = { cairoDate: prevLabel };
  } else if (p === 'weekly') {
    // Rolling 7-day window ending today
    end = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 23, 59, 59, 999));
    start = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 6, 0, 0, 0));
    prevEnd = new Date(start.getTime() - 1);
    prevStart = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 13, 0, 0, 0));
    const startDateStr = getCairoParts(start).cairoDate;
    const prevStartStr = getCairoParts(prevStart).cairoDate;
    const prevEndStr = getCairoParts(prevEnd).cairoDate;
    label = `${startDateStr} → ${parts.cairoDate}`;
    prevLabel = `${prevStartStr} → ${prevEndStr}`;
    query = { cairoDate: { $gte: startDateStr, $lte: parts.cairoDate } };
    prevQuery = { cairoDate: { $gte: prevStartStr, $lte: prevEndStr } };
  } else if (p === 'quarterly') {
    const q = Math.ceil(parts.month / 3);
    const qStartMonth = (q - 1) * 3;
    start = new Date(Date.UTC(parts.year, qStartMonth, 1, 0, 0, 0));
    end = new Date(Date.UTC(parts.year, qStartMonth + 3, 0, 23, 59, 59, 999));
    const prevQStartMonth = qStartMonth - 3;
    prevStart = new Date(Date.UTC(parts.year, prevQStartMonth, 1, 0, 0, 0));
    prevEnd = new Date(Date.UTC(parts.year, prevQStartMonth + 3, 0, 23, 59, 59, 999));
    label = `${parts.year}-Q${q}`;
    const prevParts = getCairoParts(prevStart);
    prevLabel = `${prevParts.year}-Q${Math.ceil(prevParts.month / 3)}`;
    query = { cairoQuarter: label };
    prevQuery = { cairoQuarter: prevLabel };
  } else if (p === 'yearly') {
    start = new Date(Date.UTC(parts.year, 0, 1, 0, 0, 0));
    end = new Date(Date.UTC(parts.year, 11, 31, 23, 59, 59, 999));
    prevStart = new Date(Date.UTC(parts.year - 1, 0, 1, 0, 0, 0));
    prevEnd = new Date(Date.UTC(parts.year - 1, 11, 31, 23, 59, 59, 999));
    label = `${parts.year}`;
    prevLabel = `${parts.year - 1}`;
    query = { cairoYear: label };
    prevQuery = { cairoYear: prevLabel };
  } else {
    // monthly (default)
    start = new Date(Date.UTC(parts.year, parts.month - 1, 1, 0, 0, 0));
    end = new Date(Date.UTC(parts.year, parts.month, 0, 23, 59, 59, 999));
    prevStart = new Date(Date.UTC(parts.year, parts.month - 2, 1, 0, 0, 0));
    prevEnd = new Date(Date.UTC(parts.year, parts.month - 1, 0, 23, 59, 59, 999));
    label = parts.cairoMonth;
    prevLabel = getCairoParts(prevStart).cairoMonth;
    query = { cairoMonth: label };
    prevQuery = { cairoMonth: prevLabel };
  }

  return {
    period: ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'].includes(p) ? p : 'monthly',
    start,
    end,
    label,
    query,
    monthKeys: getMonthKeysInRange(start, end),
    prev: {
      start: prevStart,
      end: prevEnd,
      label: prevLabel,
      query: prevQuery,
      monthKeys: getMonthKeysInRange(prevStart, prevEnd)
    }
  };
}

function calcDeltaPct(current, previous) {
  if (!previous && !current) return 0;
  if (!previous && current > 0) return 100;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

// ============================================================================
// CONFIG
// ============================================================================
async function getSalesConfig() {
  let cfg = await SalesConfig.findOne({ key: 'default' }).lean();
  if (!cfg) {
    cfg = await SalesConfig.create({ key: 'default' });
    cfg = cfg.toObject();
  }
  return cfg;
}

async function updateSalesConfig(payload, adminUser) {
  const fields = [
    'commissionRatePct',
    'tlTeamOverrideRatePct',
    'tlSoloBonusRatePct',
    'agentMonthlyTargetEgp',
    'netGiftEgp',
    'monthlyFreeExceptionsLimit',
    'annualCompanyFreeLimit'
  ];

  const update = { updatedBy: adminUser?._id || null };
  for (const f of fields) {
    if (payload[f] !== undefined) {
      const val = Number(payload[f]);
      if (!Number.isFinite(val) || val < 0) {
        throw { statusCode: 400, message: `قيمة غير صالحة للحقل: ${f}`, code: 'INVALID_CONFIG' };
      }
      if (f.endsWith('Pct') && val > 100) {
        throw { statusCode: 400, message: 'النسبة المئوية يجب أن تكون بين 0 و 100.', code: 'INVALID_PCT' };
      }
      update[f] = val;
    }
  }

  return SalesConfig.findOneAndUpdate(
    { key: 'default' },
    { $set: update },
    { upsert: true, new: true }
  ).lean();
}

// ============================================================================
// PLAN LIMITS & BILLING CYCLE PRICING HELPER (SINGLE SOURCE OF TRUTH)
// ============================================================================
const VALID_BILLING_MONTHS = [1, 3, 6, 9, 12];

function billingMonthsToDays(months) {
  const m = Number(months);
  if (m === 12) return 365;
  return Math.max(30, m * 30);
}

async function getPlanMonthlyDefaults(planName = 'Basic', billingMonths = 1) {
  const safeMonths = VALID_BILLING_MONTHS.includes(Number(billingMonths)) ? Number(billingMonths) : 1;
  const sub = await Subscription.findOne({ planName }).lean();
  const pricing = resolveEffectivePlanPrice(sub, safeMonths);
  const basePrice = pricing ? pricing.effectiveMonthlyPrice : 0;
  const totalAmountEgp = pricing ? pricing.totalAmountEgp : 0;
  const dailySearch = sub?.dailySearchLimit || (planName === 'Platinum' ? 30 : planName === 'Gold' ? 20 : 15);
  const dailyDownload = sub?.dailyDownloadLimitPerTitle || (planName === 'Platinum' ? 6 : planName === 'Gold' ? 4 : 3);
  return {
    billingMonths: safeMonths,
    durationDays: billingMonthsToDays(safeMonths),
    basePrice,
    totalAmountEgp,
    fullPrice: pricing ? pricing.basePricePerMonth : 0,
    discountPct: pricing ? pricing.discountPct : 0,
    discountAmount: pricing ? pricing.discountAmount : 0,
    cycleDiscountPct: pricing ? pricing.cycleDiscountPct : 0,
    isDiscountActive: Boolean(pricing?.isDiscountActive),
    searchLimit: Math.max(dailySearch * 30, planName === 'Platinum' ? 1000 : planName === 'Gold' ? 600 : 450),
    exportLimit: Math.max(dailyDownload * 30, planName === 'Platinum' ? 300 : planName === 'Gold' ? 150 : 90)
  };
}

// ============================================================================
// TEAM & MEMBER MANAGEMENT (SUPER ADMIN) — 1 TEAM LEADER + 3 AGENTS = 4
// ============================================================================
async function listTeams() {
  return SalesTeam.find({})
    .populate('teamLeaderId', 'fullName email phone accountStatus isBlocked lastLoginAt role')
    .populate('memberIds', 'fullName email phone accountStatus isBlocked lastLoginAt role')
    .sort({ createdAt: -1 })
    .lean();
}

async function createTeam({ name, notes = '' }, adminUser) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw { statusCode: 400, message: 'اسم فريق المبيعات مطلوب.', code: 'NAME_REQUIRED' };

  const exists = await SalesTeam.findOne({ name: cleanName }).lean();
  if (exists) throw { statusCode: 409, message: 'يوجد فريق بنفس الاسم بالفعل.', code: 'TEAM_EXISTS' };

  const team = await SalesTeam.create({
    name: cleanName,
    notes: String(notes || '').trim(),
    createdBy: adminUser?._id || null
  });
  return team.toObject();
}

async function updateTeam(teamId, { name, notes, isActive }) {
  assertValidObjectId(teamId, 'معرف الفريق');
  const team = await SalesTeam.findById(teamId);
  if (!team) throw { statusCode: 404, message: 'الفريق غير موجود.', code: 'TEAM_NOT_FOUND' };
  if (name !== undefined && typeof name === 'string' && sanitizeText(name, 100)) team.name = sanitizeText(name, 100);
  if (notes !== undefined && typeof notes === 'string') team.notes = sanitizeText(notes, 400);
  if (typeof isActive === 'boolean') team.isActive = isActive;
  await team.save();
  return team.toObject();
}

async function deleteTeam(teamId) {
  assertValidObjectId(teamId, 'معرف الفريق');
  const team = await SalesTeam.findById(teamId);
  if (!team) throw { statusCode: 404, message: 'الفريق غير موجود.', code: 'TEAM_NOT_FOUND' };
  const activeMembers = (team.teamLeaderId ? 1 : 0) + (team.memberIds?.length || 0);
  if (activeMembers > 0) {
    throw { statusCode: 400, message: 'لا يمكن حذف فريق يحتوي على أعضاء. يرجى إزالة الأعضاء أولاً أو تعطيل الفريق.', code: 'TEAM_NOT_EMPTY' };
  }
  await SalesTeam.deleteOne({ _id: teamId });
  return { deletedId: teamId };
}

async function createSalesMember(teamId, { fullName, email, phone, password, role }, adminUser) {
  assertValidObjectId(teamId, 'معرف الفريق');
  const team = await SalesTeam.findById(teamId);
  if (!team) throw { statusCode: 404, message: 'الفريق غير موجود.', code: 'TEAM_NOT_FOUND' };

  if (!['sales_leader', 'sales_agent'].includes(role)) {
    throw { statusCode: 400, message: 'الدور يجب أن يكون قائد فريق أو مندوب مبيعات.', code: 'INVALID_ROLE' };
  }

  if (role === 'sales_leader' && team.teamLeaderId) {
    throw { statusCode: 409, message: 'هذا الفريق لديه قائد فريق بالفعل (1 قائد لكل فريق).', code: 'LEADER_EXISTS' };
  }
  if (role === 'sales_agent' && (team.memberIds?.length || 0) >= MAX_AGENTS_PER_TEAM) {
    throw { statusCode: 409, message: `الحد الأقصى للفريق هو ${MAX_AGENTS_PER_TEAM} مناديب مبيعات (إجمالي 4 مع القائد).`, code: 'TEAM_FULL' };
  }

  const cleanName = String(fullName || '').trim();
  if (!cleanName) throw { statusCode: 400, message: 'الاسم الكامل مطلوب.', code: 'NAME_REQUIRED' };

  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPhone = String(phone || '').trim();
  if (!cleanEmail && !rawPhone) {
    throw { statusCode: 400, message: 'البريد الإلكتروني أو رقم الهاتف مطلوب لتسجيل الدخول.', code: 'CREDENTIAL_REQUIRED' };
  }

  let localPhone = '';
  let normalizedPhone = '';
  if (rawPhone) {
    const norm = normalizeEgyptianPhone(rawPhone);
    if (!norm.isValid) throw { statusCode: 400, message: 'رقم الهاتف غير صحيح (11 رقم مصري).', code: 'INVALID_PHONE' };
    localPhone = norm.local;
    normalizedPhone = norm.normalized;
    const dupPhone = await User.findOne({
      phoneNormalized: normalizedPhone,
      role: { $in: ['sales_leader', 'sales_agent'] },
      accountStatus: { $ne: 'deactivated' }
    }).lean();
    if (dupPhone) throw { statusCode: 409, message: 'رقم الهاتف مستخدم بالفعل لحساب مبيعات آخر.', code: 'DUPLICATE_PHONE' };
  }

  if (cleanEmail) {
    const dupEmail = await User.findOne({
      email: cleanEmail,
      accountStatus: { $ne: 'deactivated' }
    }).lean();
    if (dupEmail) throw { statusCode: 409, message: 'البريد الإلكتروني مستخدم بالفعل.', code: 'DUPLICATE_EMAIL' };
  }

  const plainPassword = password && String(password).length >= 8
    ? String(password)
    : `Sales@${crypto.randomInt(1000, 9999)}`;

  const passwordHash = await bcrypt.hash(plainPassword, 10);

  const user = await User.create({
    fullName: cleanName,
    email: cleanEmail || undefined,
    phone: localPhone || undefined,
    phoneNormalized: normalizedPhone || undefined,
    passwordHash,
    role,
    accountType: 'sales',
    accountStatus: 'active',
    salesTeamId: team._id,
    mustChangePassword: false
  });

  if (role === 'sales_leader') {
    team.teamLeaderId = user._id;
  } else {
    team.memberIds.push(user._id);
  }
  await team.save();

  await logActivity({
    actorId: adminUser?._id,
    actorRole: 'admin',
    action: 'SALES_MEMBER_CREATED',
    entityType: 'User',
    entityId: user._id,
    metadata: { teamId: team._id, role, fullName: cleanName }
  }).catch(() => {});

  return {
    user: {
      _id: user._id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      salesTeamId: user.salesTeamId,
      accountStatus: user.accountStatus
    },
    tempPassword: plainPassword
  };
}

async function updateSalesMember(memberId, { fullName, phone, email, accountStatus, resetPassword }) {
  assertValidObjectId(memberId, 'معرف العضو');
  const user = await User.findById(memberId).select('+tokenVersion');
  if (!user || !['sales_leader', 'sales_agent'].includes(user.role)) {
    throw { statusCode: 404, message: 'حساب المبيعات غير موجود.', code: 'MEMBER_NOT_FOUND' };
  }

  if (fullName !== undefined && String(fullName).trim()) user.fullName = String(fullName).trim();
  if (email !== undefined) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (cleanEmail && cleanEmail !== user.email) {
      const dup = await User.findOne({
        _id: { $ne: user._id },
        email: cleanEmail,
        accountStatus: { $ne: 'deactivated' }
      }).lean();
      if (dup) throw { statusCode: 409, message: 'البريد الإلكتروني مستخدم بالفعل.', code: 'DUPLICATE_EMAIL' };
      user.email = cleanEmail;
    }
  }
  if (phone !== undefined && String(phone).trim()) {
    const norm = normalizeEgyptianPhone(String(phone).trim());
    if (!norm.isValid) throw { statusCode: 400, message: 'رقم الهاتف غير صالح.', code: 'INVALID_PHONE' };
    const dupPhone = await User.findOne({
      _id: { $ne: user._id },
      phoneNormalized: norm.normalized,
      role: { $in: ['sales_leader', 'sales_agent'] },
      accountStatus: { $ne: 'deactivated' }
    }).lean();
    if (dupPhone) throw { statusCode: 409, message: 'رقم الهاتف مستخدم بالفعل لحساب مبيعات آخر.', code: 'DUPLICATE_PHONE' };
    user.phone = norm.local;
    user.phoneNormalized = norm.normalized;
  }
  if (accountStatus && ['active', 'suspended', 'deactivated'].includes(accountStatus)) {
    user.accountStatus = accountStatus;
    if (accountStatus !== 'active') {
      user.tokenVersion = (user.tokenVersion || 0) + 1;
    }
  }

  let tempPassword = null;
  if (resetPassword) {
    tempPassword = typeof resetPassword === 'string' && resetPassword.length >= 8
      ? resetPassword
      : `Sales@${crypto.randomInt(1000, 9999)}`;
    user.passwordHash = await bcrypt.hash(tempPassword, 10);
    user.tokenVersion = (user.tokenVersion || 0) + 1;
  }

  await user.save();
  return {
    user: {
      _id: user._id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      salesTeamId: user.salesTeamId,
      accountStatus: user.accountStatus
    },
    tempPassword
  };
}

async function removeSalesMemberFromTeam(teamId, memberId) {
  assertValidObjectId(teamId, 'معرف الفريق');
  assertValidObjectId(memberId, 'معرف العضو');
  const team = await SalesTeam.findById(teamId);
  if (!team) throw { statusCode: 404, message: 'الفريق غير موجود.', code: 'TEAM_NOT_FOUND' };

  if (String(team.teamLeaderId) === String(memberId)) {
    team.teamLeaderId = null;
  }
  team.memberIds = (team.memberIds || []).filter((id) => String(id) !== String(memberId));
  await team.save();

  await User.findByIdAndUpdate(memberId, {
    $set: { salesTeamId: null, accountStatus: 'deactivated' },
    $inc: { tokenVersion: 1 }
  });

  return { success: true };
}

function normalizeCompanyNameKey(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // Arabic diacritics & tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[.,/#!$%^&*;:{}=\-_`~()\[\]"'«»|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Gently strip standalone common prefixes/suffixes only if a meaningful name remains
  const stripped = s
    .replace(/^(?:شركه|مصنع|مجموعه|مؤسسه|company|co|the)\s+/i, '')
    .replace(/\s+(?:ش م م|ذ م م|llc|ltd|inc|co|company|corp|group)$/i, '')
    .trim();

  const candidate = stripped.length >= 3 ? stripped : s;
  return candidate.length >= 2 ? candidate : '';
}

function normalizeCompanyPhoneKey(company) {
  const candidates = [company?.phoneNormalized, company?.phone].filter(Boolean);
  for (const val of candidates) {
    const str = String(val).trim();
    if (!str) continue;
    const norm = normalizeEgyptianPhone(str);
    if (norm.isValid && norm.normalized) return norm.normalized;
    const digits = str.replace(/\D/g, '');
    if (digits.length >= 8) return digits;
  }
  return '';
}

/**
 * Groups company accounts belonging to the same company (matching normalized phone OR normalized name)
 * using Union-Find so transitive links (A shares phone with B, B shares name with C) stay together.
 */
function buildCompanyGroups(rawCompanies, actingUser = null) {
  const n = rawCompanies.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const phoneKeyOf = rawCompanies.map((c) => normalizeCompanyPhoneKey(c));
  const nameKeyOf = rawCompanies.map((c) => normalizeCompanyNameKey(c.companyName));

  const firstByPhone = new Map();
  const firstByName = new Map();

  for (let i = 0; i < n; i += 1) {
    const pk = phoneKeyOf[i];
    if (pk) {
      if (firstByPhone.has(pk)) union(i, firstByPhone.get(pk));
      else firstByPhone.set(pk, i);
    }
    const nk = nameKeyOf[i];
    if (nk && nk.length >= 3) {
      if (firstByName.has(nk)) union(i, firstByName.get(nk));
      else firstByName.set(nk, i);
    }
  }

  const actingId = actingUser ? String(actingUser._id || actingUser.id || '') : '';
  const actingTeamId = actingUser?.salesTeamId ? String(actingUser.salesTeamId) : '';
  const isAdmin = actingUser?.role === 'admin';

  const buckets = new Map();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    if (!buckets.has(root)) buckets.set(root, []);
    buckets.get(root).push({ raw: rawCompanies[i], pk: phoneKeyOf[i], nk: nameKeyOf[i] });
  }

  const nowMs = Date.now();
  const groups = [];
  const enrichedFlat = [];

  for (const entries of buckets.values()) {
    entries.sort((a, b) => new Date(b.raw.createdAt || 0) - new Date(a.raw.createdAt || 0));

    const phoneCounts = new Map();
    const nameCounts = new Map();
    for (const e of entries) {
      if (e.pk) phoneCounts.set(e.pk, (phoneCounts.get(e.pk) || 0) + 1);
      if (e.nk) nameCounts.set(e.nk, (nameCounts.get(e.nk) || 0) + 1);
    }

    const hasSharedPhone = Array.from(phoneCounts.values()).some((cnt) => cnt > 1);
    const hasSharedName = Array.from(nameCounts.values()).some((cnt) => cnt > 1);
    const matchReason = entries.length <= 1
      ? 'single'
      : hasSharedPhone && hasSharedName
        ? 'phone+name'
        : hasSharedPhone
          ? 'phone'
          : 'name';

    const sharedPhones = [];
    for (const [pk, cnt] of phoneCounts.entries()) {
      if (cnt > 1) {
        const sample = entries.find((e) => e.pk === pk)?.raw?.phone || pk;
        sharedPhones.push(sample);
      }
    }

    let activeCount = 0;
    let expiredCount = 0;
    let myTeamCount = 0;
    const ownerNamesSet = new Set();

    const accounts = entries.map(({ raw }) => {
      const ownerId = raw.assignedToSalesUserId?._id
        ? String(raw.assignedToSalesUserId._id)
        : String(raw.assignedToSalesUserId || '');
      const teamIdStr = raw.salesTeamId?._id
        ? String(raw.salesTeamId._id)
        : String(raw.salesTeamId || '');
      const isInMyTeam = Boolean(actingTeamId && teamIdStr === actingTeamId);
      const canResetPassword = Boolean(isAdmin || (actingId && ownerId === actingId));
      const endMs = raw.subscriptionEndDate ? new Date(raw.subscriptionEndDate).getTime() : 0;
      const isActiveSub = raw.subscriptionStatus === 'active' && (!endMs || endMs >= nowMs);
      if (isActiveSub) activeCount += 1;
      else expiredCount += 1;
      if (isInMyTeam) myTeamCount += 1;
      if (raw.assignedToSalesUserId?.fullName) ownerNamesSet.add(raw.assignedToSalesUserId.fullName);

      const formatted = {
        _id: raw._id,
        companyName: raw.companyName || '',
        contactPerson: raw.contactPerson || '',
        phone: raw.phone || '',
        email: raw.email || '',
        governorate: raw.governorate || '',
        area: raw.area || '',
        accountType: raw.accountType || 'company',
        accountStatus: raw.accountStatus || 'active',
        verificationStatus: raw.verificationStatus || 'Approved',
        subscriptionPlan: raw.subscriptionPlan || 'Basic',
        subscriptionStatus: raw.subscriptionStatus || 'inactive',
        subscriptionStartDate: raw.subscriptionStartDate || null,
        subscriptionEndDate: raw.subscriptionEndDate || null,
        isActiveSubscription: isActiveSub,
        assignedToSalesUserId: raw.assignedToSalesUserId || null,
        salesTeamId: raw.salesTeamId || null,
        isInMyTeam,
        canResetPassword,
        createdAt: raw.createdAt || null,
        updatedAt: raw.updatedAt || null,
        multiAccountCount: entries.length,
        isMultiAccount: entries.length > 1,
        matchReason
      };
      enrichedFlat.push(formatted);
      return formatted;
    });

    const latestUpdated = entries.reduce((max, e) => {
      const t = new Date(e.raw.updatedAt || e.raw.createdAt || 0).getTime();
      return t > max ? t : max;
    }, 0);

    groups.push({
      groupKey: `${entries[0].raw._id}`,
      primaryName: accounts[0].companyName || '—',
      primaryPhone: sharedPhones[0] || accounts[0].phone || '',
      sharedPhones,
      accountCount: accounts.length,
      isMultiAccount: accounts.length > 1,
      matchReason,
      activeCount,
      expiredCount,
      myTeamCount,
      hasMyTeamAccount: myTeamCount > 0,
      ownerNames: Array.from(ownerNamesSet),
      latestUpdated,
      accounts
    });
  }

  // Sort: multi-account groups first (highest count first), then most recently updated
  groups.sort((a, b) => {
    if (a.isMultiAccount !== b.isMultiAccount) return a.isMultiAccount ? -1 : 1;
    if (b.accountCount !== a.accountCount) return b.accountCount - a.accountCount;
    return b.latestUpdated - a.latestUpdated;
  });

  return { groups, companies: enrichedFlat };
}

async function listCompaniesForSalesLeader(actingUser, { search = '', onlyMulti = '', scope = 'all', status = '' } = {}) {
  if (!actingUser || !['admin', 'sales_leader'].includes(actingUser.role)) {
    throw { statusCode: 403, message: 'هذه الصفحة متاحة لقائد فريق المبيعات والمدير العام فقط.', code: 'LEADER_ONLY' };
  }

  // Always load all non-deleted, non-dummy companies before grouping so cross-team duplicates are clearly detected
  const rawCompanies = await Company.find({
    isDeleted: { $ne: true },
    isDummyTrial: { $ne: true }
  })
    .populate('assignedToSalesUserId', 'fullName role')
    .populate('salesTeamId', 'name')
    .select('companyName contactPerson phone phoneNormalized email governorate area accountType accountStatus verificationStatus subscriptionPlan subscriptionStatus subscriptionStartDate subscriptionEndDate assignedToSalesUserId salesTeamId createdAt updatedAt')
    .sort({ updatedAt: -1 })
    .limit(1000)
    .lean();

  const { groups: allGroups, companies: allEnriched } = buildCompanyGroups(rawCompanies, actingUser);

  // Summary across visible scope (all companies so TL sees full duplicate picture)
  const summary = {
    totalAccounts: allEnriched.length,
    uniqueCompanies: allGroups.length,
    multiAccountCompanies: allGroups.filter((g) => g.isMultiAccount).length,
    multiAccountTotalRows: allGroups.filter((g) => g.isMultiAccount).reduce((acc, g) => acc + g.accountCount, 0),
    activeAccounts: allEnriched.filter((c) => c.isActiveSubscription).length,
    expiredAccounts: allEnriched.filter((c) => !c.isActiveSubscription).length,
    teamAccounts: allEnriched.filter((c) => c.isInMyTeam).length
  };

  const cleanSearch = typeof search === 'string' ? sanitizeText(search, 100).toLowerCase() : '';
  const searchDigits = cleanSearch.replace(/\D/g, '');
  const wantOnlyMulti = String(onlyMulti) === 'true';
  const cleanScope = scope === 'team' ? 'team' : 'all';
  const cleanStatus = ['active', 'expired'].includes(status) ? status : '';

  const filteredGroups = allGroups.filter((g) => {
    if (wantOnlyMulti && !g.isMultiAccount) return false;
    if (cleanScope === 'team' && actingUser.role === 'sales_leader' && !g.hasMyTeamAccount) return false;
    if (cleanStatus === 'active' && g.activeCount === 0) return false;
    if (cleanStatus === 'expired' && g.expiredCount === 0) return false;
    if (cleanSearch) {
      const matched = g.accounts.some((c) => {
        const hay = `${c.companyName} ${c.contactPerson} ${c.email} ${c.phone} ${c.governorate} ${c.area} ${c.assignedToSalesUserId?.fullName || ''} ${c.salesTeamId?.name || ''}`.toLowerCase();
        if (hay.includes(cleanSearch)) return true;
        if (searchDigits.length >= 3 && String(c.phone || '').replace(/\D/g, '').includes(searchDigits)) return true;
        return false;
      });
      if (!matched) return false;
    }
    return true;
  });

  const filteredCompanies = filteredGroups.flatMap((g) => g.accounts);

  return {
    summary,
    groups: filteredGroups,
    companies: filteredCompanies
  };
}

// ============================================================================
// COMPANY PHONE LOOKUP, CREATION, RENEWAL & ASSIGNMENT
// ============================================================================
function countRecentFreeExceptions(company) {
  const cutoff = Date.now() - ONE_YEAR_MS;
  return (company?.freeExceptionsGrantedAt || []).filter((d) => new Date(d).getTime() >= cutoff).length;
}

async function checkCompanyByPhone(rawPhone, actingUser = null) {
  const cleaned = String(rawPhone || '').trim();
  if (!cleaned) {
    throw { statusCode: 400, message: 'رقم الهاتف مطلوب للبحث.', code: 'PHONE_REQUIRED' };
  }

  const norm = normalizeEgyptianPhone(cleaned);
  const digits = cleaned.replace(/\D/g, '');
  const orConditions = [
    { phone: { $regex: escapeRegex(cleaned), $options: 'i' } },
    { contactPersonPhone: { $regex: escapeRegex(cleaned), $options: 'i' } }
  ];
  if (norm.isValid) {
    orConditions.push({ phoneNormalized: norm.normalized });
    orConditions.push({ phone: norm.local });
  } else if (digits.length >= 6) {
    orConditions.push({ phone: { $regex: escapeRegex(digits), $options: 'i' } });
  }

  const companies = await Company.find({
    isDeleted: { $ne: true },
    isDummyTrial: { $ne: true },
    $or: orConditions
  })
    .populate('assignedToSalesUserId', 'fullName email phone role')
    .populate('salesTeamId', 'name')
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  const cfg = await getSalesConfig();
  const actingId = actingUser ? String(actingUser._id || actingUser.id || '') : '';
  return {
    exists: companies.length > 0,
    count: companies.length,
    companies: companies.map((c) => {
      const freeUsedInYear = countRecentFreeExceptions(c);
      const ownerId = c.assignedToSalesUserId?._id ? String(c.assignedToSalesUserId._id) : String(c.assignedToSalesUserId || '');
      const canResetPassword = Boolean(actingUser && (actingUser.role === 'admin' || (actingId && ownerId === actingId)));
      return {
        _id: c._id,
        companyName: c.companyName,
        contactPerson: c.contactPerson,
        phone: c.phone,
        email: c.email,
        governorate: c.governorate,
        area: c.area,
        accountType: c.accountType,
        subscriptionPlan: c.subscriptionPlan,
        subscriptionStatus: c.subscriptionStatus,
        subscriptionEndDate: c.subscriptionEndDate,
        accountStatus: c.accountStatus,
        assignedTo: c.assignedToSalesUserId || null,
        salesTeam: c.salesTeamId || null,
        freeExceptionsUsedLastYear: freeUsedInYear,
        annualCompanyFreeLimit: cfg.annualCompanyFreeLimit,
        canReceiveFreeException: freeUsedInYear < cfg.annualCompanyFreeLimit,
        canResetPassword
      };
    })
  };
}

async function resolveTargetSalesUser(actingUser, assignToUserId = null) {
  if (actingUser.role === 'admin') {
    if (!assignToUserId) throw { statusCode: 400, message: 'يرجى تحديد عضو المبيعات.', code: 'TARGET_REQUIRED' };
    const u = await User.findById(assignToUserId);
    if (!u || !['sales_leader', 'sales_agent'].includes(u.role)) {
      throw { statusCode: 404, message: 'عضو المبيعات غير موجود.', code: 'MEMBER_NOT_FOUND' };
    }
    return u;
  }

  // Team leaders and agents can never reassign created accounts/sales to someone else — only Super Admin can send leads/assign accounts
  return actingUser;
}

/**
 * Helper to create a Company + User account (allows duplicate phone numbers intentionally!)
 */
async function provisionCompanyAccount({
  companyName,
  contactPerson,
  email,
  phone,
  accountType = 'company',
  governorate = 'الشرقية',
  area = 'العاشر من رمضان',
  planName = 'Basic',
  durationDays = 30,
  priceEgp = 0,
  paymentMethod = 'cash',
  salesUser,
  actingUser,
  isFreeException = false
}) {
  const cleanName = typeof companyName === 'string' ? sanitizeText(companyName, 140) : (typeof contactPerson === 'string' ? sanitizeText(contactPerson, 120) : '');
  if (!cleanName) throw { statusCode: 400, message: 'اسم الشركة أو مسؤول الموارد البشرية مطلوب.', code: 'NAME_REQUIRED' };

  const rawPhone = typeof phone === 'string' ? sanitizeText(phone, 25) : '';
  const norm = normalizeEgyptianPhone(rawPhone);
  if (!norm.isValid) {
    throw { statusCode: 400, message: 'يرجى إدخال رقم هاتف مصري صحيح (11 رقم).', code: 'INVALID_PHONE' };
  }

  const cleanEmail = typeof email === 'string' ? sanitizeText(email, 160).toLowerCase() : '';
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw { statusCode: 400, message: 'البريد الإلكتروني مطلوب وصحيح لأن الشركة ستستخدمه لتسجيل الدخول.', code: 'EMAIL_REQUIRED' };
  }
  const cleanContact = typeof contactPerson === 'string' && sanitizeText(contactPerson, 120) ? sanitizeText(contactPerson, 120) : cleanName;
  const cleanGov = typeof governorate === 'string' && sanitizeText(governorate, 80) ? sanitizeText(governorate, 80) : 'الشرقية';
  const cleanArea = typeof area === 'string' && sanitizeText(area, 100) ? sanitizeText(area, 100) : 'العاشر من رمضان';
  const tempPassword = `Temp@${crypto.randomInt(1000, 9999)}`;
  const passwordHash = await bcrypt.hash(tempPassword, 10);

  const planDefaults = await getPlanMonthlyDefaults(planName);
  const days = parseSafeDuration(durationDays, 30);

  const user = await User.create({
    fullName: cleanContact,
    email: cleanEmail,
    phone: norm.local,
    phoneNormalized: norm.normalized,
    passwordHash,
    role: 'company',
    accountType: accountType === 'individual_hr' ? 'individual_hr' : 'company',
    accountStatus: 'active',
    mustChangePassword: true
  });

  const company = await Company.create({
    userId: user._id,
    companyName: cleanName,
    contactPerson: cleanContact,
    email: cleanEmail,
    phone: norm.local,
    phoneNormalized: norm.normalized,
    accountType: accountType === 'individual_hr' ? 'individual_hr' : 'company',
    verificationMethod: 'manual',
    verificationStatus: 'Approved',
    approvedAt: new Date(),
    approvedBy: actingUser._id,
    accountStatus: 'active',
    mustChangePassword: true,
    governorate: cleanGov,
    area: cleanArea,
    subscriptionPlan: planName,
    subscriptionStatus: 'active',
    subscriptionStartDate: new Date(),
    subscriptionEndDate: new Date(Date.now() + days * 86400000),
    subscriptionPriceEgp: isFreeException ? 0 : Number(priceEgp),
    monthlyPriceEgp: isFreeException ? 0 : Number(priceEgp),
    paymentMethod: isFreeException ? 'free' : paymentMethod,
    searchLimit: planDefaults.searchLimit,
    exportLimit: planDefaults.exportLimit,
    createdByAdmin: actingUser._id,
    createdBySalesUserId: actingUser._id,
    assignedToSalesUserId: salesUser._id,
    salesTeamId: salesUser.salesTeamId || null,
    freeExceptionsGrantedAt: isFreeException ? [new Date()] : []
  });

  return { company, tempPassword, loginEmail: cleanEmail };
}

/**
 * Paid new company account creation by Sales Agent / Team Leader (or Admin)
 */
async function createPaidAccountBySales(actingUser, payload) {
  const targetUser = await resolveTargetSalesUser(actingUser, payload.assignToUserId);
  const teamId = targetUser.salesTeamId;
  if (!teamId) throw { statusCode: 400, message: 'المستخدم غير مرتبط بفريق مبيعات.', code: 'NO_TEAM' };

  const planName = ['Basic', 'Gold', 'Platinum'].includes(payload.planName) ? payload.planName : 'Basic';
  const hasBillingMonths = payload.billingMonths !== undefined && payload.billingMonths !== null && payload.billingMonths !== '';
  if (hasBillingMonths && !VALID_BILLING_MONTHS.includes(Number(payload.billingMonths))) {
    throw { statusCode: 400, message: 'مدة الاشتراك غير صالحة. اختر: شهر واحد، 3 أشهر، 6 أشهر، 9 أشهر، أو سنة (12 شهر).', code: 'INVALID_BILLING_MONTHS' };
  }
  const billingMonths = hasBillingMonths ? Number(payload.billingMonths) : 1;
  const planDefaults = await getPlanMonthlyDefaults(planName, billingMonths);
  const durationDays = hasBillingMonths
    ? planDefaults.durationDays
    : parseSafeDuration(payload.durationDays, 30);
  // Single Source of Truth: when billingMonths is selected, compute discounted total server-side from Subscription
  const amountEgp = hasBillingMonths && planDefaults.totalAmountEgp > 0
    ? planDefaults.totalAmountEgp
    : parseSafeAmount(payload.amountEgp, planDefaults.totalAmountEgp || planDefaults.basePrice);

  if (amountEgp <= 0) {
    throw {
      statusCode: 400,
      message: 'لإنشاء حساب مجاني، يجب استخدام طلب استثناء مجاني (بحد أقصى 2 شهرياً) مع موافقة قائد الفريق.',
      code: 'USE_FREE_EXCEPTION'
    };
  }

  const allowedPayMethods = ['cash', 'instapay', 'vodafone_cash', 'bank_transfer', 'online'];
  const paymentMethod = allowedPayMethods.includes(payload.paymentMethod) ? payload.paymentMethod : 'cash';

  const { company, tempPassword, loginEmail } = await provisionCompanyAccount({
    companyName: typeof payload.companyName === 'string' ? sanitizeText(payload.companyName, 140) : '',
    contactPerson: typeof payload.contactPerson === 'string' ? sanitizeText(payload.contactPerson, 120) : '',
    email: typeof payload.email === 'string' ? sanitizeText(payload.email, 160).toLowerCase() : '',
    phone: typeof payload.phone === 'string' ? sanitizeText(payload.phone, 25) : '',
    accountType: payload.accountType === 'individual_hr' ? 'individual_hr' : 'company',
    governorate: typeof payload.governorate === 'string' ? sanitizeText(payload.governorate, 80) : 'الشرقية',
    area: typeof payload.area === 'string' ? sanitizeText(payload.area, 100) : 'العاشر من رمضان',
    planName,
    durationDays,
    priceEgp: amountEgp,
    paymentMethod,
    salesUser: targetUser,
    actingUser,
    isFreeException: false
  });

  const parts = getCairoParts();
  const sale = await SalesSale.create({
    companyId: company._id,
    companyName: company.companyName,
    companyPhone: company.phone,
    salesUserId: targetUser._id,
    salesRole: targetUser.role,
    teamId,
    createdByUserId: actingUser._id,
    saleType: 'new_account',
    paymentType: 'paid',
    planName,
    durationDays,
    amountEgp,
    saleDate: new Date(),
    cairoDate: parts.cairoDate,
    cairoMonth: parts.cairoMonth,
    cairoQuarter: parts.cairoQuarter,
    cairoYear: parts.cairoYear,
    notes: String(payload.notes || '').trim()
  });

  if (payload.leadId && mongoose.Types.ObjectId.isValid(payload.leadId)) {
    await SalesLead.findOneAndUpdate(
      { _id: payload.leadId, assignedToUserId: targetUser._id, status: 'assigned' },
      { $set: { status: 'converted', convertedCompanyId: company._id, convertedSaleId: sale._id, convertedAt: new Date() } }
    );
  }

  return {
    company,
    sale,
    credentials: {
      email: loginEmail,
      phone: company.phone,
      tempPassword
    }
  };
}

/**
 * Paid subscription renewal by Sales Agent / Team Leader
 */
async function renewPaidSubscriptionBySales(actingUser, companyId, payload) {
  assertValidObjectId(companyId, 'معرف الشركة');
  const company = await Company.findById(companyId);
  if (!company || company.isDeleted) {
    throw { statusCode: 404, message: 'الحساب غير موجود.', code: 'COMPANY_NOT_FOUND' };
  }

  const targetUser = await resolveTargetSalesUser(actingUser, payload.assignToUserId);
  const teamId = targetUser.salesTeamId;
  if (!teamId) throw { statusCode: 400, message: 'المستخدم غير مرتبط بفريق مبيعات.', code: 'NO_TEAM' };

  const planName = ['Basic', 'Gold', 'Platinum'].includes(payload.planName) ? payload.planName : (company.subscriptionPlan || 'Basic');
  const hasBillingMonths = payload.billingMonths !== undefined && payload.billingMonths !== null && payload.billingMonths !== '';
  if (hasBillingMonths && !VALID_BILLING_MONTHS.includes(Number(payload.billingMonths))) {
    throw { statusCode: 400, message: 'مدة الاشتراك غير صالحة. اختر: شهر واحد، 3 أشهر، 6 أشهر، 9 أشهر، أو سنة (12 شهر).', code: 'INVALID_BILLING_MONTHS' };
  }
  const billingMonths = hasBillingMonths ? Number(payload.billingMonths) : 1;
  const planDefaults = await getPlanMonthlyDefaults(planName, billingMonths);
  const durationDays = hasBillingMonths
    ? planDefaults.durationDays
    : parseSafeDuration(payload.durationDays, 30);
  // Single Source of Truth: when billingMonths is selected, compute discounted total server-side from Subscription
  const amountEgp = hasBillingMonths && planDefaults.totalAmountEgp > 0
    ? planDefaults.totalAmountEgp
    : parseSafeAmount(payload.amountEgp, planDefaults.totalAmountEgp || planDefaults.basePrice);

  if (amountEgp <= 0) {
    throw {
      statusCode: 400,
      message: 'للتجديد المجاني، يرجى إرسال طلب استثناء مجاني (بحد أقصى 2 شهرياً) مع سبب وموافقة قائد الفريق.',
      code: 'USE_FREE_EXCEPTION'
    };
  }

  const allowedPayMethods = ['cash', 'instapay', 'vodafone_cash', 'bank_transfer', 'online'];
  const paymentMethod = allowedPayMethods.includes(payload.paymentMethod) ? payload.paymentMethod : 'cash';

  const now = new Date();
  const baseEnd = company.subscriptionEndDate && new Date(company.subscriptionEndDate) > now
    ? new Date(company.subscriptionEndDate)
    : now;

  company.subscriptionPlan = planName;
  company.subscriptionStatus = 'active';
  company.subscriptionStartDate = now;
  company.subscriptionEndDate = new Date(baseEnd.getTime() + durationDays * 86400000);
  company.subscriptionPriceEgp = amountEgp;
  company.monthlyPriceEgp = amountEgp;
  company.paymentMethod = paymentMethod;
  company.searchLimit = Math.max(company.searchLimit || 0, planDefaults.searchLimit);
  company.exportLimit = Math.max(company.exportLimit || 0, planDefaults.exportLimit);
  company.searchesUsed = 0;
  company.exportsUsed = 0;
  company.assignedToSalesUserId = targetUser._id;
  company.salesTeamId = teamId;
  if (company.verificationStatus === 'Pending') company.verificationStatus = 'Approved';
  await company.save();

  const parts = getCairoParts();
  const sale = await SalesSale.create({
    companyId: company._id,
    companyName: company.companyName,
    companyPhone: company.phone,
    salesUserId: targetUser._id,
    salesRole: targetUser.role,
    teamId,
    createdByUserId: actingUser._id,
    saleType: 'renewal',
    paymentType: 'paid',
    planName,
    durationDays,
    amountEgp,
    saleDate: now,
    cairoDate: parts.cairoDate,
    cairoMonth: parts.cairoMonth,
    cairoQuarter: parts.cairoQuarter,
    cairoYear: parts.cairoYear,
    notes: String(payload.notes || '').trim()
  });

  if (payload.leadId && mongoose.Types.ObjectId.isValid(payload.leadId)) {
    await SalesLead.findOneAndUpdate(
      { _id: payload.leadId, assignedToUserId: targetUser._id, status: 'assigned' },
      { $set: { status: 'converted', convertedCompanyId: company._id, convertedSaleId: sale._id, convertedAt: new Date() } }
    );
  }

  return { company, sale };
}

/**
 * Only Super Admin can assign/send a company account to a sales team member
 */
async function assignAccountToMember(actingUser, companyId, targetMemberId) {
  if (actingUser.role !== 'admin') {
    throw { statusCode: 403, message: 'فقط المدير العام يمكنه إرسال أو إسناد بيانات الشركات لأعضاء المبيعات.', code: 'ADMIN_ONLY' };
  }
  assertValidObjectId(companyId, 'معرف الشركة');
  assertValidObjectId(targetMemberId, 'معرف عضو المبيعات');
  const company = await Company.findById(companyId);
  if (!company || company.isDeleted) {
    throw { statusCode: 404, message: 'الحساب غير موجود.', code: 'COMPANY_NOT_FOUND' };
  }

  const targetUser = await resolveTargetSalesUser(actingUser, targetMemberId);
  company.assignedToSalesUserId = targetUser._id;
  company.salesTeamId = targetUser.salesTeamId || company.salesTeamId;
  await company.save();

  await logActivity({
    actorId: actingUser._id,
    actorRole: actingUser.role,
    action: 'SALES_ACCOUNT_ASSIGNED',
    entityType: 'Company',
    entityId: company._id,
    metadata: { assignedToUserId: targetUser._id, assignedToName: targetUser.fullName }
  }).catch(() => {});

  return company;
}

// ============================================================================
// FREE 1-MONTH EXCEPTION REQUESTS (2/month/agent, 2/year/company, TL approval)
// ============================================================================
async function getAgentFreeExceptionQuota(userId, cairoMonth = getCairoParts().cairoMonth) {
  const cfg = await getSalesConfig();
  const [pendingCount, approvedCount] = await Promise.all([
    FreeSubscriptionRequest.countDocuments({ requestedByUserId: userId, cairoMonth, status: 'pending' }),
    FreeSubscriptionRequest.countDocuments({ requestedByUserId: userId, cairoMonth, status: 'approved' })
  ]);
  const used = pendingCount + approvedCount;
  return {
    cairoMonth,
    limit: cfg.monthlyFreeExceptionsLimit,
    used,
    pending: pendingCount,
    approved: approvedCount,
    remaining: Math.max(0, cfg.monthlyFreeExceptionsLimit - used)
  };
}

async function submitFreeExceptionRequest(actingUser, payload) {
  const cfg = await getSalesConfig();
  const parts = getCairoParts();
  const teamId = actingUser.salesTeamId;
  if (!teamId) throw { statusCode: 400, message: 'حسابك غير مرتبط بفريق مبيعات.', code: 'NO_TEAM' };

  const team = await SalesTeam.findById(teamId).lean();
  if (!team) throw { statusCode: 404, message: 'فريق المبيعات غير موجود.', code: 'TEAM_NOT_FOUND' };

  const reason = typeof payload.reason === 'string' ? sanitizeText(payload.reason, 400) : '';
  if (reason.length < 5) {
    throw { statusCode: 400, message: 'يجب كتابة سبب واضح لمنح الاشتراك المجاني (5 أحرف على الأقل).', code: 'REASON_REQUIRED' };
  }

  // Enforce 2 free exceptions per calendar month per salesperson
  const quota = await getAgentFreeExceptionQuota(actingUser._id, parts.cairoMonth);
  if (quota.used >= cfg.monthlyFreeExceptionsLimit) {
    throw {
      statusCode: 400,
      message: `لقد استنفدت الحد الشهري للاستثناءات المجانية (${cfg.monthlyFreeExceptionsLimit} استثناء/شهر).`,
      code: 'MONTHLY_FREE_LIMIT_REACHED'
    };
  }

  const requestType = payload.requestType === 'renewal' ? 'renewal' : 'new_account';
  const planName = ['Basic', 'Gold', 'Platinum'].includes(payload.planName) ? payload.planName : 'Basic';

  let targetCompany = null;
  let newCompanyPayload = {};
  if (requestType === 'renewal') {
    if (!payload.targetCompanyId || !mongoose.Types.ObjectId.isValid(payload.targetCompanyId)) {
      throw { statusCode: 400, message: 'يرجى اختيار الشركة المطلوب تجديدها مجاناً.', code: 'COMPANY_REQUIRED' };
    }
    targetCompany = await Company.findById(payload.targetCompanyId);
    if (!targetCompany || targetCompany.isDeleted) {
      throw { statusCode: 404, message: 'الشركة غير موجودة.', code: 'COMPANY_NOT_FOUND' };
    }

    const usedLastYear = countRecentFreeExceptions(targetCompany);
    const pendingForCompany = await FreeSubscriptionRequest.countDocuments({
      targetCompanyId: targetCompany._id,
      status: 'pending'
    });
    if (usedLastYear + pendingForCompany >= cfg.annualCompanyFreeLimit) {
      throw {
        statusCode: 400,
        message: `لا يمكن منح هذا الحساب اشتراكاً مجانياً أكثر من ${cfg.annualCompanyFreeLimit} مرات خلال سنة واحدة.`,
        code: 'COMPANY_ANNUAL_FREE_LIMIT_REACHED'
      };
    }
  } else {
    const cleanPhone = typeof payload.phone === 'string' ? sanitizeText(payload.phone, 25) : '';
    const norm = normalizeEgyptianPhone(cleanPhone);
    if (!norm.isValid) {
      throw { statusCode: 400, message: 'يرجى إدخال رقم هاتف مصري صحيح (11 رقم).', code: 'INVALID_PHONE' };
    }
    const cleanName = typeof payload.companyName === 'string' && sanitizeText(payload.companyName, 140)
      ? sanitizeText(payload.companyName, 140)
      : (typeof payload.contactPerson === 'string' ? sanitizeText(payload.contactPerson, 120) : '');
    if (!cleanName) {
      throw { statusCode: 400, message: 'اسم الشركة أو مسؤول الموارد البشرية مطلوب.', code: 'NAME_REQUIRED' };
    }
    const cleanEmail = typeof payload.email === 'string' ? sanitizeText(payload.email, 160).toLowerCase() : '';
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw { statusCode: 400, message: 'البريد الإلكتروني مطلوب وصحيح لأن الشركة ستستخدمه لتسجيل الدخول.', code: 'EMAIL_REQUIRED' };
    }
    newCompanyPayload = {
      companyName: cleanName,
      contactPerson: typeof payload.contactPerson === 'string' && sanitizeText(payload.contactPerson, 120) ? sanitizeText(payload.contactPerson, 120) : cleanName,
      email: cleanEmail,
      phone: norm.local,
      accountType: payload.accountType === 'individual_hr' ? 'individual_hr' : 'company',
      governorate: typeof payload.governorate === 'string' && sanitizeText(payload.governorate, 80) ? sanitizeText(payload.governorate, 80) : 'الشرقية',
      area: typeof payload.area === 'string' && sanitizeText(payload.area, 100) ? sanitizeText(payload.area, 100) : 'العاشر من رمضان'
    };
  }

  const reqDoc = await FreeSubscriptionRequest.create({
    teamId: team._id,
    requestedByUserId: actingUser._id,
    teamLeaderId: team.teamLeaderId || null,
    requestType,
    targetCompanyId: targetCompany ? targetCompany._id : null,
    targetCompanyName: targetCompany ? targetCompany.companyName : newCompanyPayload.companyName,
    targetCompanyPhone: targetCompany ? targetCompany.phone : newCompanyPayload.phone,
    newCompanyPayload,
    planName,
    durationDays: 30,
    reason,
    status: 'pending',
    cairoDate: parts.cairoDate,
    cairoMonth: parts.cairoMonth
  });

  return reqDoc.toObject();
}

async function reviewFreeExceptionRequest(actingUser, requestId, { action, reviewNotes = '' }) {
  assertValidObjectId(requestId, 'معرف الطلب');
  if (!['approve', 'reject'].includes(action)) {
    throw { statusCode: 400, message: 'إجراء غير صالح (approve أو reject).', code: 'INVALID_ACTION' };
  }

  const reqDoc = await FreeSubscriptionRequest.findById(requestId);
  if (!reqDoc) throw { statusCode: 404, message: 'الطلب غير موجود.', code: 'REQUEST_NOT_FOUND' };
  if (reqDoc.status !== 'pending') {
    throw { statusCode: 400, message: 'تمت مراجعة هذا الطلب مسبقاً.', code: 'ALREADY_REVIEWED' };
  }

  // Only the team's Team Leader or Super Admin can approve/reject
  const isAdmin = actingUser.role === 'admin';
  const isOwnLeader = actingUser.role === 'sales_leader' && String(actingUser.salesTeamId) === String(reqDoc.teamId);
  if (!isAdmin && !isOwnLeader) {
    throw { statusCode: 403, message: 'فقط قائد الفريق أو المدير العام يمكنه اعتماد أو رفض هذا الطلب.', code: 'FORBIDDEN' };
  }

  const cfg = await getSalesConfig();
  const requester = await User.findById(reqDoc.requestedByUserId);

  if (action === 'reject') {
    reqDoc.status = 'rejected';
    reqDoc.reviewedByUserId = actingUser._id;
    reqDoc.reviewedAt = new Date();
    reqDoc.reviewNotes = String(reviewNotes || '').trim();
    await reqDoc.save();
    return { request: reqDoc.toObject(), activated: false };
  }

  // Approve → re-verify company annual free exception limit atomically
  let company = null;
  let credentials = null;

  if (reqDoc.requestType === 'renewal') {
    company = await Company.findById(reqDoc.targetCompanyId);
    if (!company || company.isDeleted) {
      throw { statusCode: 404, message: 'الشركة المطلوب تجديدها غير موجودة.', code: 'COMPANY_NOT_FOUND' };
    }
    if (countRecentFreeExceptions(company) >= cfg.annualCompanyFreeLimit) {
      throw {
        statusCode: 400,
        message: `هذا الحساب استهلك الحد الأقصى للاشتراكات المجانية (${cfg.annualCompanyFreeLimit} مرات خلال سنة).`,
        code: 'COMPANY_ANNUAL_FREE_LIMIT_REACHED'
      };
    }

    const planDefaults = await getPlanMonthlyDefaults(reqDoc.planName);
    const now = new Date();
    const baseEnd = company.subscriptionEndDate && new Date(company.subscriptionEndDate) > now
      ? new Date(company.subscriptionEndDate)
      : now;

    company.subscriptionPlan = reqDoc.planName;
    company.subscriptionStatus = 'active';
    company.subscriptionStartDate = now;
    company.subscriptionEndDate = new Date(baseEnd.getTime() + 30 * 86400000);
    company.subscriptionPriceEgp = 0;
    company.monthlyPriceEgp = 0;
    company.paymentMethod = 'free';
    company.searchLimit = Math.max(company.searchLimit || 0, planDefaults.searchLimit);
    company.exportLimit = Math.max(company.exportLimit || 0, planDefaults.exportLimit);
    company.searchesUsed = 0;
    company.exportsUsed = 0;
    company.freeExceptionsGrantedAt = [...(company.freeExceptionsGrantedAt || []), now];
    if (company.verificationStatus === 'Pending') company.verificationStatus = 'Approved';
    await company.save();
  } else {
    const prov = await provisionCompanyAccount({
      ...reqDoc.newCompanyPayload,
      planName: reqDoc.planName,
      durationDays: 30,
      priceEgp: 0,
      paymentMethod: 'free',
      salesUser: requester || actingUser,
      actingUser,
      isFreeException: true
    });
    company = prov.company;
    credentials = { email: prov.loginEmail, phone: company.phone, tempPassword: prov.tempPassword };
    reqDoc.targetCompanyId = company._id;
  }

  reqDoc.status = 'approved';
  reqDoc.reviewedByUserId = actingUser._id;
  reqDoc.reviewedAt = new Date();
  reqDoc.reviewNotes = String(reviewNotes || '').trim();
  await reqDoc.save();

  const parts = getCairoParts();
  await SalesSale.create({
    companyId: company._id,
    companyName: company.companyName,
    companyPhone: company.phone,
    salesUserId: reqDoc.requestedByUserId,
    salesRole: requester?.role || 'sales_agent',
    teamId: reqDoc.teamId,
    createdByUserId: reqDoc.requestedByUserId,
    saleType: reqDoc.requestType,
    paymentType: 'free_exception',
    planName: reqDoc.planName,
    durationDays: 30,
    amountEgp: 0,
    saleDate: new Date(),
    cairoDate: parts.cairoDate,
    cairoMonth: parts.cairoMonth,
    cairoQuarter: parts.cairoQuarter,
    cairoYear: parts.cairoYear,
    notes: `استثناء مجاني معتمد — السبب: ${reqDoc.reason}`,
    freeExceptionRequestId: reqDoc._id
  });

  return { request: reqDoc.toObject(), activated: true, company, credentials };
}

async function listFreeExceptionRequests(actingUser, { status = '', teamId = '' } = {}) {
  const filter = {};
  if (status && ['pending', 'approved', 'rejected'].includes(status)) filter.status = status;

  if (actingUser.role === 'admin') {
    if (teamId) filter.teamId = teamId;
  } else if (actingUser.role === 'sales_leader') {
    filter.teamId = actingUser.salesTeamId;
  } else {
    filter.requestedByUserId = actingUser._id;
  }

  return FreeSubscriptionRequest.find(filter)
    .populate('requestedByUserId', 'fullName email phone role')
    .populate('reviewedByUserId', 'fullName email role')
    .populate('teamId', 'name')
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
}

// ============================================================================
// EXACT COMMISSION, TARGET & ANALYTICS ENGINE
// ============================================================================
/**
 * Computes exact business-rule metrics for every team/member within `bounds`.
 * Multi-month periods (quarterly/yearly) evaluate target-unlock & TL solo rules
 * month-by-month so each month's net gift & TL unlock remain exact!
 */
async function computeSnapshot(teams, salesInRange, cfg, monthKeys) {
  const teamMap = new Map();

  for (const team of teams) {
    const leader = team.teamLeaderId
      ? {
          _id: String(team.teamLeaderId._id),
          fullName: team.teamLeaderId.fullName,
          email: team.teamLeaderId.email,
          phone: team.teamLeaderId.phone,
          accountStatus: team.teamLeaderId.accountStatus,
          paidSales: 0,
          paidDeals: 0,
          freeDeals: 0,
          newAccounts: 0,
          renewals: 0,
          teamOverrideCommission: 0,
          ownCountedCommission: 0,
          ownUncountedSales: 0,
          ownCountedSales: 0,
          netGiftEarned: 0,
          agentTargetHitsCount: 0,
          totalEarnings: 0,
          monthsUnlocked: 0,
          currentMonthUnlocked: false
        }
      : null;

    const agents = (team.memberIds || []).map((m) => ({
      _id: String(m._id),
      fullName: m.fullName,
      email: m.email,
      phone: m.phone,
      accountStatus: m.accountStatus,
      paidSales: 0,
      paidDeals: 0,
      freeDeals: 0,
      newAccounts: 0,
      renewals: 0,
      baseCommission: 0,
      netGiftEarned: 0,
      totalEarnings: 0,
      targetHits: 0,
      currentCycleProgressPct: 0,
      nextTargetRemaining: 0,
      monthsHitTarget: 0,
      targetAchieved: false,
      targetPct: 0
    }));

    teamMap.set(String(team._id), {
      _id: String(team._id),
      name: team.name,
      isActive: team.isActive,
      leader,
      agents,
      agentsPaidSales: 0,
      leaderOwnPaidSales: 0,
      totalTeamPaidSales: 0,
      countedSalesForCommission: 0,
      totalDeals: 0,
      totalFreeDeals: 0,
      totalNewAccounts: 0,
      totalRenewals: 0,
      totalCommissionsAndGifts: 0,
      allAgentsHitTarget: false
    });
  }

  // Group paid sales by (teamId -> monthKey -> userId -> sum)
  const monthlyBucket = new Map();
  for (const s of salesInRange) {
    const tId = String(s.teamId?._id || s.teamId);
    const tEntry = teamMap.get(tId);
    if (!tEntry) continue;

    const uId = String(s.salesUserId?._id || s.salesUserId);
    const isAdjustment = Boolean(s.isManualAdjustment || s.paymentType === 'adjustment' || s.saleType === 'adjustment' || s.saleType === 'refund');
    const isPaid = !isAdjustment && s.paymentType === 'paid' && s.amountEgp > 0;
    const affectsRevenue = isPaid || isAdjustment;
    const isNew = s.saleType === 'new_account';

    tEntry.totalDeals += isPaid ? 1 : 0;
    tEntry.totalFreeDeals += (!isPaid && !isAdjustment) ? 1 : 0;
    if (isPaid) {
      if (isNew) tEntry.totalNewAccounts += 1;
      else tEntry.totalRenewals += 1;
    }

    const agentObj = tEntry.agents.find((a) => a._id === uId);
    if (agentObj) {
      if (affectsRevenue) {
        agentObj.paidSales += s.amountEgp;
        if (isPaid) {
          agentObj.paidDeals += 1;
          if (isNew) agentObj.newAccounts += 1;
          else agentObj.renewals += 1;
        }
        tEntry.agentsPaidSales += s.amountEgp;
        tEntry.totalTeamPaidSales += s.amountEgp;
      } else {
        agentObj.freeDeals += 1;
      }
    } else if (tEntry.leader && tEntry.leader._id === uId) {
      if (affectsRevenue) {
        tEntry.leader.paidSales += s.amountEgp;
        if (isPaid) {
          tEntry.leader.paidDeals += 1;
          if (isNew) tEntry.leader.newAccounts += 1;
          else tEntry.leader.renewals += 1;
        }
        tEntry.leaderOwnPaidSales += s.amountEgp;
        tEntry.totalTeamPaidSales += s.amountEgp;
      } else {
        tEntry.leader.freeDeals += 1;
      }
    }

    if (affectsRevenue) {
      const mKey = s.cairoMonth;
      if (!monthlyBucket.has(tId)) monthlyBucket.set(tId, new Map());
      const tMonths = monthlyBucket.get(tId);
      if (!tMonths.has(mKey)) tMonths.set(mKey, new Map());
      const mUsers = tMonths.get(mKey);
      mUsers.set(uId, (mUsers.get(uId) || 0) + s.amountEgp);
    }
  }

  // Evaluate month-by-month commissions, net gifts, and TL solo unlock rule
  const activeMonths = monthKeys.length > 0 ? monthKeys : [getCairoParts().cairoMonth];
  const latestMonth = activeMonths[activeMonths.length - 1];
  const agentCommRate = Number.isFinite(Number(cfg.commissionRatePct)) ? Number(cfg.commissionRatePct) : 10;
  const tlOverrideRate = Number.isFinite(Number(cfg.tlTeamOverrideRatePct)) ? Number(cfg.tlTeamOverrideRatePct) : 10;
  const tlSoloRate = Number.isFinite(Number(cfg.tlSoloBonusRatePct)) ? Number(cfg.tlSoloBonusRatePct) : 10;
  const targetEgp = Number.isFinite(Number(cfg.agentMonthlyTargetEgp)) ? Number(cfg.agentMonthlyTargetEgp) : 25000;
  const netGiftEgp = Number.isFinite(Number(cfg.netGiftEgp)) ? Number(cfg.netGiftEgp) : 5000;

  for (const [tId, tEntry] of teamMap.entries()) {
    const tMonths = monthlyBucket.get(tId) || new Map();

    for (const mKey of activeMonths) {
      const mUsers = tMonths.get(mKey) || new Map();

      let monthAgentsTotal = 0;
      let monthAgentTargetHits = 0;
      let allHitThisMonth = tEntry.agents.length > 0;

      for (const agent of tEntry.agents) {
        const mSales = Math.max(0, Number(mUsers.get(agent._id) || 0));
        monthAgentsTotal += mSales;
        const mComm = Math.round((mSales * agentCommRate) / 100);
        agent.baseCommission += mComm;

        // Repeatable target hits: every full multiple of targetEgp earns +1 netGiftEgp for agent AND TL
        const hitsThisMonth = targetEgp > 0 ? Math.floor(mSales / targetEgp) : (mSales > 0 ? 1 : 0);
        const hit = hitsThisMonth >= 1;
        if (hit) {
          agent.monthsHitTarget += 1;
          agent.targetHits += hitsThisMonth;
          agent.netGiftEarned += hitsThisMonth * netGiftEgp;
          monthAgentTargetHits += hitsThisMonth;
        } else {
          allHitThisMonth = false;
        }

        if (mKey === latestMonth) {
          agent.targetAchieved = hit;
          agent.targetPct = targetEgp > 0
            ? Math.round((mSales / targetEgp) * 100)
            : (mSales > 0 ? 100 : 0);
          if (targetEgp > 0) {
            const remainder = mSales % targetEgp;
            agent.currentCycleProgressPct = Math.round((remainder / targetEgp) * 100);
            agent.nextTargetRemaining = remainder === 0 && mSales > 0 ? targetEgp : targetEgp - remainder;
          } else {
            agent.currentCycleProgressPct = mSales > 0 ? 100 : 0;
            agent.nextTargetRemaining = 0;
          }
        }
      }

      if (tEntry.leader) {
        const tlOverride = Math.round((monthAgentsTotal * tlOverrideRate) / 100);
        tEntry.leader.teamOverrideCommission += tlOverride;

        // Each time ANY agent achieves a target, the Team Leader earns netGiftEgp immediately
        if (monthAgentTargetHits > 0) {
          tEntry.leader.agentTargetHitsCount += monthAgentTargetHits;
          tEntry.leader.netGiftEarned += monthAgentTargetHits * netGiftEgp;
        }

        // Team Leader's own personal sales still stay locked until ALL agents hit target at least once this month
        const tlOwnMonthSales = Math.max(0, Number(mUsers.get(tEntry.leader._id) || 0));
        if (allHitThisMonth) {
          tEntry.leader.monthsUnlocked += 1;
          tEntry.leader.ownCountedSales += tlOwnMonthSales;
          tEntry.leader.ownCountedCommission += Math.round((tlOwnMonthSales * tlSoloRate) / 100);
        } else {
          tEntry.leader.ownUncountedSales += tlOwnMonthSales;
        }

        if (mKey === latestMonth) {
          tEntry.leader.currentMonthUnlocked = allHitThisMonth;
          tEntry.allAgentsHitTarget = allHitThisMonth;
        }
      }
    }

    // Final totals
    let teamPayout = 0;
    for (const agent of tEntry.agents) {
      agent.totalEarnings = agent.baseCommission + agent.netGiftEarned;
      teamPayout += agent.totalEarnings;
    }
    if (tEntry.leader) {
      tEntry.leader.totalEarnings =
        tEntry.leader.teamOverrideCommission +
        tEntry.leader.ownCountedCommission +
        tEntry.leader.netGiftEarned;
      teamPayout += tEntry.leader.totalEarnings;
    }
    tEntry.totalCommissionsAndGifts = teamPayout;
    tEntry.countedSalesForCommission = tEntry.agentsPaidSales + (tEntry.leader?.ownCountedSales || 0);
  }

  return Array.from(teamMap.values());
}

async function getAnalytics(actingUser, { period = 'monthly', referenceDate = null, teamId = '' } = {}) {
  const cfg = await getSalesConfig();
  const bounds = resolvePeriodBounds(period, referenceDate);
  const currentCairoMonth = getCairoParts().cairoMonth;
  const nextResetDate = getNextResetDate(currentCairoMonth);

  // Serverless-safe lazy monthly archive when Cairo month rolls over (non-blocking)
  if (lastAutoArchiveMonth !== currentCairoMonth) {
    lastAutoArchiveMonth = currentCairoMonth;
    ensurePastMonthsArchived().catch(() => {});
  }

  const teamFilter = {};
  if (actingUser.role === 'admin') {
    if (teamId) teamFilter._id = teamId;
  } else {
    teamFilter._id = actingUser.salesTeamId;
  }

  const teams = await SalesTeam.find(teamFilter)
    .populate('teamLeaderId', 'fullName email phone accountStatus')
    .populate('memberIds', 'fullName email phone accountStatus')
    .sort({ createdAt: 1 })
    .lean();

  const teamIds = teams.map((t) => t._id);

  const [currentSales, prevSales] = await Promise.all([
    SalesSale.find({ teamId: { $in: teamIds }, ...bounds.query })
      .populate('salesUserId', 'fullName role email phone')
      .populate('createdByUserId', 'fullName role')
      .sort({ saleDate: -1 })
      .lean(),
    SalesSale.find({ teamId: { $in: teamIds }, ...bounds.prev.query }).lean()
  ]);

  const currentTeams = await computeSnapshot(teams, currentSales, cfg, bounds.monthKeys);
  const prevTeams = await computeSnapshot(teams, prevSales, cfg, bounds.prev.monthKeys);

  // Restrict visibility for individual sales_agent: ONLY see himself!
  if (actingUser.role === 'sales_agent') {
    const myId = String(actingUser._id);
    const myTeam = currentTeams[0];
    const prevMyTeam = prevTeams[0];
    const me = myTeam?.agents.find((a) => a._id === myId) || null;
    const prevMe = prevMyTeam?.agents.find((a) => a._id === myId) || null;
    const myFreeQuota = await getAgentFreeExceptionQuota(actingUser._id);
    const mySales = currentSales.filter((s) => String(s.salesUserId?._id || s.salesUserId) === myId);
    const myAssignedCompanies = await Company.find({
      assignedToSalesUserId: actingUser._id,
      isDeleted: { $ne: true },
      isDummyTrial: { $ne: true }
    })
      .select('companyName contactPerson phone email subscriptionPlan subscriptionStatus subscriptionEndDate governorate area assignedToSalesUserId')
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();

    return {
      scope: 'agent',
      config: cfg,
      period: bounds.period,
      label: bounds.label,
      prevLabel: bounds.prev.label,
      currentCairoMonth,
      nextResetDate,
      agent: me,
      previous: prevMe,
      deltaSalesPct: calcDeltaPct(me?.paidSales || 0, prevMe?.paidSales || 0),
      deltaDealsPct: calcDeltaPct(me?.paidDeals || 0, prevMe?.paidDeals || 0),
      freeQuota: myFreeQuota,
      sales: mySales,
      assignedCompanies: myAssignedCompanies.map((c) => ({ ...c, canResetPassword: true }))
    };
  }

  // Team Leader or Super Admin summary totals
  const sumTotals = (list) => list.reduce(
    (acc, t) => ({
      paidSales: acc.paidSales + t.totalTeamPaidSales,
      agentsPaidSales: acc.agentsPaidSales + t.agentsPaidSales,
      leaderOwnPaidSales: acc.leaderOwnPaidSales + t.leaderOwnPaidSales,
      deals: acc.deals + t.totalDeals,
      freeDeals: acc.freeDeals + t.totalFreeDeals,
      newAccounts: acc.newAccounts + t.totalNewAccounts,
      renewals: acc.renewals + t.totalRenewals,
      payout: acc.payout + t.totalCommissionsAndGifts
    }),
    { paidSales: 0, agentsPaidSales: 0, leaderOwnPaidSales: 0, deals: 0, freeDeals: 0, newAccounts: 0, renewals: 0, payout: 0 }
  );

  const totals = sumTotals(currentTeams);
  const prevTotals = sumTotals(prevTeams);

  // Build daily breakdown series inside current range (for charts/insights)
  const dailyMap = new Map();
  for (const s of currentSales) {
    if (s.paymentType !== 'paid' && s.paymentType !== 'adjustment') continue;
    const prev = dailyMap.get(s.cairoDate) || { date: s.cairoDate, paidSales: 0, deals: 0 };
    prev.paidSales += s.amountEgp;
    if (s.paymentType === 'paid') prev.deals += 1;
    dailyMap.set(s.cairoDate, prev);
  }
  const dailyBreakdown = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  let freeQuota = null;
  let assignedCompanies = [];
  if (actingUser.role === 'sales_leader') {
    freeQuota = await getAgentFreeExceptionQuota(actingUser._id);
    const leaderIdStr = String(actingUser._id);
    const allCompaniesForGrouping = await Company.find({
      isDeleted: { $ne: true },
      isDummyTrial: { $ne: true }
    })
      .populate('assignedToSalesUserId', 'fullName role')
      .populate('salesTeamId', 'name')
      .select('companyName contactPerson phone phoneNormalized email subscriptionPlan subscriptionStatus subscriptionEndDate assignedToSalesUserId salesTeamId governorate area createdAt updatedAt')
      .sort({ updatedAt: -1 })
      .limit(1000)
      .lean();
    const { companies: enrichedAll } = buildCompanyGroups(allCompaniesForGrouping, actingUser);
    const myTeamIdStr = String(actingUser.salesTeamId || '');
    assignedCompanies = enrichedAll
      .filter((c) => String(c.salesTeamId?._id || c.salesTeamId || '') === myTeamIdStr)
      .slice(0, 150)
      .map((c) => ({
        ...c,
        canResetPassword: String(c.assignedToSalesUserId?._id || c.assignedToSalesUserId || '') === leaderIdStr
      }));
  }

  return {
    scope: actingUser.role === 'admin' ? 'admin' : 'leader',
    config: cfg,
    period: bounds.period,
    label: bounds.label,
    prevLabel: bounds.prev.label,
    currentCairoMonth,
    nextResetDate,
    totals,
    previousTotals: prevTotals,
    comparison: {
      paidSalesDeltaPct: calcDeltaPct(totals.paidSales, prevTotals.paidSales),
      dealsDeltaPct: calcDeltaPct(totals.deals, prevTotals.deals),
      payoutDeltaPct: calcDeltaPct(totals.payout, prevTotals.payout)
    },
    teams: currentTeams,
    previousTeams: prevTeams,
    dailyBreakdown,
    sales: currentSales.slice(0, 300),
    freeQuota,
    assignedCompanies
  };
}

// ============================================================================
// ADMIN-SENT SALES LEADS (Super Admin sends data -> Sales member creates account -> adds to their target)
// ============================================================================
async function createSalesLead(adminUser, payload) {
  const assignedToUserId = payload.assignedToUserId;
  if (!assignedToUserId || !mongoose.Types.ObjectId.isValid(assignedToUserId)) {
    throw { statusCode: 400, message: 'يرجى اختيار مندوب المبيعات أو قائد الفريق.', code: 'TARGET_REQUIRED' };
  }
  const targetUser = await User.findById(assignedToUserId).lean();
  if (!targetUser || !['sales_leader', 'sales_agent'].includes(targetUser.role)) {
    throw { statusCode: 404, message: 'عضو المبيعات غير موجود.', code: 'MEMBER_NOT_FOUND' };
  }
  if (!targetUser.salesTeamId) {
    throw { statusCode: 400, message: 'هذا العضو غير مرتبط بفريق مبيعات حالياً.', code: 'NO_TEAM' };
  }

  const companyName = typeof payload.companyName === 'string' ? sanitizeText(payload.companyName, 140) : '';
  if (!companyName) throw { statusCode: 400, message: 'اسم الشركة مطلوب.', code: 'NAME_REQUIRED' };

  const rawPhone = typeof payload.phone === 'string' ? sanitizeText(payload.phone, 25) : '';
  const norm = normalizeEgyptianPhone(rawPhone);
  if (!norm.isValid) throw { statusCode: 400, message: 'يرجى إدخال رقم هاتف مصري صحيح (11 رقم).', code: 'INVALID_PHONE' };

  const suggestedPlan = ['Basic', 'Gold', 'Platinum'].includes(payload.suggestedPlan) ? payload.suggestedPlan : 'Basic';

  const lead = await SalesLead.create({
    companyName,
    contactPerson: typeof payload.contactPerson === 'string' && sanitizeText(payload.contactPerson, 120) ? sanitizeText(payload.contactPerson, 120) : companyName,
    phone: norm.local,
    phoneNormalized: norm.normalized,
    email: typeof payload.email === 'string' ? sanitizeText(payload.email, 160).toLowerCase() : '',
    governorate: typeof payload.governorate === 'string' && sanitizeText(payload.governorate, 80) ? sanitizeText(payload.governorate, 80) : 'الشرقية',
    area: typeof payload.area === 'string' && sanitizeText(payload.area, 100) ? sanitizeText(payload.area, 100) : 'العاشر من رمضان',
    suggestedPlan,
    notes: typeof payload.notes === 'string' ? sanitizeText(payload.notes, 400) : '',
    assignedToUserId: targetUser._id,
    teamId: targetUser.salesTeamId,
    sentByAdminId: adminUser._id,
    status: 'assigned'
  });

  return SalesLead.findById(lead._id)
    .populate('assignedToUserId', 'fullName email phone role')
    .populate('teamId', 'name')
    .populate('sentByAdminId', 'fullName email')
    .lean();
}

async function listSalesLeads(actingUser, { status = '', teamId = '', assignedToUserId = '' } = {}) {
  const filter = {};
  if (status && ['assigned', 'converted', 'cancelled'].includes(status)) filter.status = status;

  if (actingUser.role === 'admin') {
    if (teamId) filter.teamId = teamId;
    if (assignedToUserId) filter.assignedToUserId = assignedToUserId;
  } else {
    // Both sales_agent and sales_leader see ONLY leads directly sent to them
    filter.assignedToUserId = actingUser._id;
  }

  return SalesLead.find(filter)
    .populate('assignedToUserId', 'fullName email phone role')
    .populate('teamId', 'name')
    .populate('sentByAdminId', 'fullName email')
    .sort({ status: 1, createdAt: -1 })
    .limit(200)
    .lean();
}

async function cancelSalesLead(adminUser, leadId) {
  assertValidObjectId(leadId, 'معرف البيانات');
  const lead = await SalesLead.findById(leadId);
  if (!lead) throw { statusCode: 404, message: 'البيانات غير موجودة.', code: 'LEAD_NOT_FOUND' };
  if (lead.status === 'converted') {
    throw { statusCode: 400, message: 'لا يمكن إلغاء بيانات تم تحويلها بالفعل إلى حساب واشتراك.', code: 'ALREADY_CONVERTED' };
  }
  lead.status = 'cancelled';
  await lead.save();
  return lead.toObject();
}

// ============================================================================
// DUMMY TRIAL ACCOUNTS (1 use within 2 hours, 1 time/year per phone;
// Team Leader can re-issue as exception for same phone ONLY if unused!)
// ============================================================================
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

async function createDummyTrialAccount(actingUser, payload = {}) {
  const rawPhone = typeof payload.phone === 'string' ? sanitizeText(payload.phone, 25) : '';
  const norm = normalizeEgyptianPhone(rawPhone);
  if (!norm.isValid) {
    throw { statusCode: 400, message: 'يرجى إدخال رقم هاتف مصري صحيح (11 رقم) للعميل.', code: 'INVALID_PHONE' };
  }

  const companyName = (typeof payload.companyName === 'string' ? sanitizeText(payload.companyName, 140) : '') || `تجربة عميل (${norm.local})`;
  const notes = typeof payload.notes === 'string' ? sanitizeText(payload.notes, 300) : '';
  const yearCutoff = new Date(Date.now() - ONE_YEAR_MS);

  const priorTrials = await Company.find({
    isDummyTrial: true,
    dummyTrialPhoneNormalized: norm.normalized,
    createdAt: { $gte: yearCutoff }
  }).sort({ createdAt: -1 });

  const anyUsed = priorTrials.some((t) => Boolean(t.dummyTrialUsed) || (t.searchesUsed || 0) >= 1 || (t.exportsUsed || 0) >= 1);
  if (anyUsed) {
    throw {
      statusCode: 400,
      message: 'هذا الرقم استخدم حساباً تجريبياً بالفعل خلال السنة الماضية ولا يمكن منحه مرة أخرى.',
      code: 'DUMMY_TRIAL_ALREADY_USED_THIS_YEAR'
    };
  }

  const isException = priorTrials.length > 0;
  if (isException && actingUser.role === 'sales_agent') {
    throw {
      statusCode: 403,
      message: 'تم إصدار حساب تجريبي لهذا الرقم مسبقاً خلال السنة (لم يُستخدم). يمكن لقائد الفريق فقط إضافته كاستثناء جديد لنفس الرقم.',
      code: 'DUMMY_TRIAL_EXCEPTION_LEADER_ONLY'
    };
  }

  // Expire & deactivate any previous unused dummy trials for this phone before issuing the TL exception
  if (isException) {
    const oldIds = priorTrials.map((t) => t._id);
    const oldUserIds = priorTrials.map((t) => t.userId).filter(Boolean);
    await Company.updateMany(
      { _id: { $in: oldIds } },
      { $set: { subscriptionStatus: 'expired', accountStatus: 'removed', isDeleted: true, deletedAt: new Date() } }
    );
    if (oldUserIds.length > 0) {
      await User.updateMany(
        { _id: { $in: oldUserIds } },
        { $set: { accountStatus: 'deactivated' }, $inc: { tokenVersion: 1 } }
      );
    }
  }

  const suffix = crypto.randomBytes(3).toString('hex');
  const loginEmail = `trial-${suffix}@asher-jobs.trial`;
  const tempPassword = `Demo@${crypto.randomInt(1000, 9999)}`;
  const passwordHash = await bcrypt.hash(tempPassword, 10);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + TWO_HOURS_MS);

  const user = await User.create({
    fullName: companyName,
    email: loginEmail,
    phone: norm.local,
    phoneNormalized: norm.normalized,
    passwordHash,
    role: 'company',
    accountType: 'company',
    accountStatus: 'active',
    mustChangePassword: false
  });

  const company = await Company.create({
    userId: user._id,
    companyName,
    contactPerson: companyName,
    email: loginEmail,
    phone: norm.local,
    phoneNormalized: norm.normalized,
    accountType: 'company',
    verificationMethod: 'manual',
    verificationStatus: 'Approved',
    approvedAt: now,
    approvedBy: actingUser._id,
    accountStatus: 'active',
    mustChangePassword: false,
    subscriptionPlan: 'Basic',
    subscriptionStatus: 'active',
    subscriptionStartDate: now,
    subscriptionEndDate: expiresAt,
    subscriptionPriceEgp: 0,
    monthlyPriceEgp: 0,
    paymentMethod: 'free',
    searchLimit: 1,
    exportLimit: 1,
    viewLimit: 1,
    searchesUsed: 0,
    exportsUsed: 0,
    viewsUsed: 0,
    createdByAdmin: actingUser.role === 'admin' ? actingUser._id : null,
    createdBySalesUserId: actingUser._id,
    assignedToSalesUserId: actingUser._id,
    salesTeamId: actingUser.salesTeamId || null,
    isDummyTrial: true,
    dummyTrialPhoneNormalized: norm.normalized,
    dummyTrialExpiresAt: expiresAt,
    dummyTrialUsed: false,
    dummyTrialUsedAt: null,
    dummyTrialCreatedBySalesUserId: actingUser._id,
    dummyTrialTeamId: actingUser.salesTeamId || null,
    dummyTrialIsException: isException,
    dummyTrialLeaderSeenAt: actingUser.role === 'sales_leader' ? now : null,
    dummyTrialNotes: notes
  });

  // Notify Super Admin immediately
  const team = actingUser.salesTeamId ? await SalesTeam.findById(actingUser.salesTeamId).select('name').lean() : null;
  const repLabel = actingUser.fullName || actingUser.email || actingUser.phone || 'عضو مبيعات';
  const expiresStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit'
  }).format(expiresAt);

  await AdminNotification.create({
    type: 'DUMMY_TRIAL_CREATED',
    priority: isException ? 'high' : 'medium',
    title: isException
      ? `استثناء حساب تجريبي (ساعتين): ${norm.local}`
      : `حساب تجريبي جديد (ساعتين / استخدام واحد): ${norm.local}`,
    message: `قام ${repLabel}${team?.name ? ` (${team.name})` : ''} بإنشاء حساب تجريبي للعميل (${companyName} — ${norm.local})${isException ? ' [استثناء قائد فريق لرقم لم يُستخدم]' : ''}. صالح لاستخدام واحد حتى ${expiresStr}.`,
    status: 'unread'
  }).catch(() => {});

  return {
    trial: {
      _id: company._id,
      companyName: company.companyName,
      phone: company.phone,
      expiresAt,
      isException,
      used: false
    },
    credentials: {
      email: loginEmail,
      phone: company.phone,
      tempPassword,
      expiresAt
    }
  };
}

async function listDummyTrialAccounts(actingUser, { teamId = '' } = {}) {
  const filter = { isDummyTrial: true };
  if (actingUser.role === 'admin') {
    if (teamId) filter.dummyTrialTeamId = teamId;
  } else if (actingUser.role === 'sales_leader') {
    filter.dummyTrialTeamId = actingUser.salesTeamId;
  } else {
    filter.dummyTrialCreatedBySalesUserId = actingUser._id;
  }

  const items = await Company.find(filter)
    .populate('dummyTrialCreatedBySalesUserId', 'fullName role email phone')
    .populate('dummyTrialTeamId', 'name')
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();

  const now = Date.now();
  return items.map((c) => {
    const expired = c.dummyTrialExpiresAt && new Date(c.dummyTrialExpiresAt).getTime() < now;
    const used = Boolean(c.dummyTrialUsed) || (c.searchesUsed || 0) >= 1;
    let trialStatus = 'active';
    if (used) trialStatus = 'used';
    else if (expired || c.isDeleted || c.subscriptionStatus === 'expired') trialStatus = 'expired';
    return {
      _id: c._id,
      companyName: c.companyName,
      phone: c.phone,
      email: c.email,
      notes: c.dummyTrialNotes || '',
      createdBy: c.dummyTrialCreatedBySalesUserId || null,
      team: c.dummyTrialTeamId || null,
      createdAt: c.createdAt,
      expiresAt: c.dummyTrialExpiresAt,
      used,
      usedAt: c.dummyTrialUsedAt,
      isException: Boolean(c.dummyTrialIsException),
      leaderSeenAt: c.dummyTrialLeaderSeenAt,
      trialStatus
    };
  });
}

async function markDummyTrialsSeen(actingUser) {
  if (actingUser.role === 'sales_leader') {
    await Company.updateMany(
      { isDummyTrial: true, dummyTrialTeamId: actingUser.salesTeamId, dummyTrialLeaderSeenAt: null },
      { $set: { dummyTrialLeaderSeenAt: new Date() } }
    );
  }
  return { success: true };
}

// ============================================================================
// COMPANY PASSWORD RESET BY ASSIGNED SALES REP / LEADER
// (Strictly for companies subscribed with the person resetting the password;
//  notifies both Team Leader and Super Admin immediately)
// ============================================================================
async function resetCompanyPasswordBySales(actingUser, companyId, req = null) {
  if (!mongoose.Types.ObjectId.isValid(companyId)) {
    throw { statusCode: 400, message: 'معرف الشركة غير صحيح.', code: 'INVALID_ID' };
  }

  const company = await Company.findById(companyId);
  if (!company || company.isDeleted || company.isDummyTrial) {
    throw { statusCode: 404, message: 'حساب الشركة غير موجود.', code: 'COMPANY_NOT_FOUND' };
  }

  const isAdmin = actingUser.role === 'admin';
  const isOwner = Boolean(company.assignedToSalesUserId && String(company.assignedToSalesUserId) === String(actingUser._id));
  if (!isAdmin && !isOwner) {
    throw {
      statusCode: 403,
      message: 'يمكنك فقط إعادة تعيين كلمة المرور للشركات المشتركة معك أنت.',
      code: 'NOT_SUBSCRIBED_WITH_YOU'
    };
  }

  const companyUser = await User.findById(company.userId).select('+tokenVersion');
  if (!companyUser) {
    throw { statusCode: 404, message: 'حساب دخول الشركة غير موجود.', code: 'USER_NOT_FOUND' };
  }

  const tempPassword = `Temp@${crypto.randomInt(1000, 9999)}`;
  const passwordHash = await bcrypt.hash(tempPassword, 10);

  companyUser.passwordHash = passwordHash;
  companyUser.mustChangePassword = true;
  companyUser.loginFailedCount = 0;
  companyUser.loginLockedUntil = null;
  companyUser.tokenVersion = (companyUser.tokenVersion || 0) + 1;
  await companyUser.save();

  company.mustChangePassword = true;
  await company.save();

  const teamId = company.salesTeamId || actingUser.salesTeamId || null;
  const team = teamId ? await SalesTeam.findById(teamId).select('name').lean() : null;
  const repLabel = actingUser.fullName || actingUser.email || actingUser.phone || 'عضو مبيعات';
  const roleLabel = actingUser.role === 'sales_leader' ? 'قائد فريق' : actingUser.role === 'admin' ? 'المدير العام' : 'مندوب مبيعات';

  // Log for Team Leader notification & audit trail (never store plaintext password!)
  await SalesPasswordResetLog.create({
    companyId: company._id,
    companyName: company.companyName || '',
    companyPhone: company.phone || '',
    companyEmail: company.email || '',
    resetByUserId: actingUser._id,
    resetByRole: actingUser.role,
    teamId,
    leaderSeenAt: actingUser.role === 'sales_leader' || actingUser.role === 'admin' ? new Date() : null
  }).catch(() => {});

  // Notify Super Admin immediately
  await AdminNotification.create({
    type: 'SALES_COMPANY_PASSWORD_RESET',
    priority: 'medium',
    title: `إعادة تعيين كلمة مرور شركة: ${company.companyName}`,
    message: `قام ${repLabel} (${roleLabel}${team?.name ? ` — ${team.name}` : ''}) بإعادة تعيين كلمة المرور لحساب الشركة (${company.companyName} — ${company.phone}). سيُلزم العميل بتغيير كلمة المرور فور تسجيل الدخول.`,
    status: 'unread'
  }).catch(() => {});

  await logActivity({
    actorId: actingUser._id,
    actorRole: actingUser.role,
    companyId: company._id,
    action: 'SALES_RESET_COMPANY_PASSWORD',
    entityType: 'Company',
    entityId: company._id,
    metadata: { companyName: company.companyName, teamId, resetBy: repLabel },
    req
  }).catch(() => {});

  return {
    company: {
      _id: company._id,
      companyName: company.companyName,
      email: company.email,
      phone: company.phone
    },
    credentials: {
      email: company.email,
      phone: company.phone,
      tempPassword
    }
  };
}

async function listSalesPasswordResets(actingUser, { teamId = '' } = {}) {
  const filter = {};
  if (actingUser.role === 'admin') {
    if (teamId) filter.teamId = teamId;
  } else if (actingUser.role === 'sales_leader') {
    filter.teamId = actingUser.salesTeamId;
  } else {
    filter.resetByUserId = actingUser._id;
  }

  return SalesPasswordResetLog.find(filter)
    .populate('resetByUserId', 'fullName role email phone')
    .populate('teamId', 'name')
    .sort({ createdAt: -1 })
    .limit(150)
    .lean();
}

async function markPasswordResetsSeen(actingUser) {
  if (actingUser.role === 'sales_leader') {
    await SalesPasswordResetLog.updateMany(
      { teamId: actingUser.salesTeamId, leaderSeenAt: null },
      { $set: { leaderSeenAt: new Date() } }
    );
  }
  return { success: true };
}

// ============================================================================
// SUPER ADMIN MANUAL SALES ADJUSTMENTS (Refunds / Missing / Unreflected Sales)
// ============================================================================
async function createManualAdjustment(adminUser, payload = {}, req = null) {
  if (!adminUser || adminUser.role !== 'admin') {
    throw { statusCode: 403, message: 'فقط المدير العام يمكنه تعديل أرقام المبيعات.', code: 'ADMIN_ONLY' };
  }

  assertValidObjectId(payload.salesUserId, 'معرف عضو المبيعات');
  const targetUser = await User.findById(payload.salesUserId).lean();
  if (!targetUser || !['sales_leader', 'sales_agent'].includes(targetUser.role)) {
    throw { statusCode: 404, message: 'عضو المبيعات غير موجود.', code: 'MEMBER_NOT_FOUND' };
  }
  if (!targetUser.salesTeamId) {
    throw { statusCode: 400, message: 'هذا العضو غير مرتبط بفريق مبيعات.', code: 'NO_TEAM' };
  }

  const direction = payload.direction === 'deduct' ? 'deduct' : 'add';
  const absAmount = parseSafeAmount(payload.amountEgp, 0);
  if (absAmount <= 0) {
    throw { statusCode: 400, message: 'يرجى إدخال قيمة موجبة أكبر من صفر للتعديل.', code: 'INVALID_AMOUNT' };
  }

  const reason = typeof payload.reason === 'string' ? sanitizeText(payload.reason, 400) : '';
  if (reason.length < 3) {
    throw { statusCode: 400, message: 'يرجى كتابة سبب واضح للتعديل (مثال: استرداد مبلغ أو عملية لم تظهر).', code: 'REASON_REQUIRED' };
  }

  const companyName = typeof payload.companyName === 'string' ? sanitizeText(payload.companyName, 140) : '';
  const companyPhone = typeof payload.companyPhone === 'string' ? sanitizeText(payload.companyPhone, 25) : '';

  let saleDateObj = new Date();
  if (typeof payload.adjustmentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.adjustmentDate.trim())) {
    const parsed = new Date(`${payload.adjustmentDate.trim()}T12:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) saleDateObj = parsed;
  }
  const parts = getCairoParts(saleDateObj);
  const signedAmount = direction === 'deduct' ? -absAmount : absAmount;

  const adjustment = await SalesSale.create({
    companyId: null,
    companyName: companyName || (direction === 'deduct' ? 'خصم / استرداد يدوي' : 'إضافة مبيعات يدوية'),
    companyPhone: companyPhone || '—',
    salesUserId: targetUser._id,
    salesRole: targetUser.role,
    teamId: targetUser.salesTeamId,
    createdByUserId: adminUser._id,
    saleType: direction === 'deduct' ? 'refund' : 'adjustment',
    paymentType: 'adjustment',
    planName: 'Adjustment',
    durationDays: 0,
    amountEgp: signedAmount,
    isManualAdjustment: true,
    adjustmentReason: reason,
    saleDate: saleDateObj,
    cairoDate: parts.cairoDate,
    cairoMonth: parts.cairoMonth,
    cairoQuarter: parts.cairoQuarter,
    cairoYear: parts.cairoYear,
    notes: reason
  });

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: direction === 'deduct' ? 'SALES_ADJUSTMENT_DEDUCT' : 'SALES_ADJUSTMENT_ADD',
    entityType: 'SalesSale',
    entityId: adjustment._id,
    metadata: {
      salesUserId: String(targetUser._id),
      salesUserName: targetUser.fullName,
      amountEgp: signedAmount,
      reason,
      cairoDate: parts.cairoDate
    },
    req
  }).catch(() => {});

  // If Super Admin adjusted a past (already closed) month, keep its archive snapshot synced
  if (parts.cairoMonth < getCairoParts().cairoMonth) {
    await archiveMonthSnapshot(parts.cairoMonth, { force: true, archivedBy: 'admin' }).catch(() => {});
  }

  return adjustment.toObject();
}

async function deleteManualAdjustment(adminUser, adjustmentId, req = null) {
  if (!adminUser || adminUser.role !== 'admin') {
    throw { statusCode: 403, message: 'فقط المدير العام يمكنه حذف التعديلات اليدوية.', code: 'ADMIN_ONLY' };
  }
  assertValidObjectId(adjustmentId, 'معرف التعديل');

  const doc = await SalesSale.findById(adjustmentId);
  if (!doc) throw { statusCode: 404, message: 'السجل غير موجود.', code: 'NOT_FOUND' };
  if (!doc.isManualAdjustment && doc.paymentType !== 'adjustment') {
    throw { statusCode: 400, message: 'يمكن حذف التعديلات اليدوية فقط من هنا.', code: 'NOT_ADJUSTMENT' };
  }

  await SalesSale.deleteOne({ _id: doc._id });

  if (doc.cairoMonth && doc.cairoMonth < getCairoParts().cairoMonth) {
    await archiveMonthSnapshot(doc.cairoMonth, { force: true, archivedBy: 'admin' }).catch(() => {});
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: 'SALES_ADJUSTMENT_DELETED',
    entityType: 'SalesSale',
    entityId: doc._id,
    metadata: { amountEgp: doc.amountEgp, reason: doc.adjustmentReason || doc.notes },
    req
  }).catch(() => {});

  return { deletedId: String(doc._id) };
}

async function deleteSaleByAdmin(adminUser, saleId, req = null) {
  if (!adminUser || adminUser.role !== 'admin') {
    throw { statusCode: 403, message: 'فقط المدير العام يمكنه حذف عمليات البيع.', code: 'ADMIN_ONLY' };
  }
  assertValidObjectId(saleId, 'معرف عملية البيع');

  const doc = await SalesSale.findById(saleId).populate('salesUserId', 'fullName role email phone');
  if (!doc) throw { statusCode: 404, message: 'عملية البيع غير موجودة.', code: 'NOT_FOUND' };

  const salesUserIdStr = String(doc.salesUserId?._id || doc.salesUserId || '');
  const salesUserName = doc.salesUserId?.fullName || '';

  await SalesSale.deleteOne({ _id: doc._id });

  // If the deleted sale was in a closed past month, re-sync that month's archive snapshot
  if (doc.cairoMonth && doc.cairoMonth < getCairoParts().cairoMonth) {
    await archiveMonthSnapshot(doc.cairoMonth, { force: true, archivedBy: 'admin' }).catch(() => {});
  }

  await logActivity({
    actorId: adminUser._id,
    actorRole: 'admin',
    action: doc.isManualAdjustment ? 'SALES_ADJUSTMENT_DELETED' : 'SALES_SALE_DELETED',
    entityType: 'SalesSale',
    entityId: doc._id,
    metadata: {
      salesUserId: salesUserIdStr,
      salesUserName,
      salesRole: doc.salesRole,
      teamId: String(doc.teamId || ''),
      companyId: doc.companyId ? String(doc.companyId) : null,
      companyName: doc.companyName,
      saleType: doc.saleType,
      paymentType: doc.paymentType,
      amountEgp: doc.amountEgp,
      cairoDate: doc.cairoDate,
      cairoMonth: doc.cairoMonth,
      reason: doc.adjustmentReason || doc.notes || ''
    },
    req
  }).catch(() => {});

  return {
    deletedId: String(doc._id),
    cairoMonth: doc.cairoMonth,
    salesUserId: salesUserIdStr,
    salesRole: doc.salesRole,
    amountEgp: doc.amountEgp
  };
}

// ============================================================================
// MONTHLY RESET & ARCHIVING (Africa/Cairo YYYY-MM snapshots)
// ============================================================================
function buildCompactSaleEntry(s) {
  return {
    saleId: String(s._id || ''),
    companyName: s.companyName || '',
    companyPhone: s.companyPhone || '',
    salesUserId: String(s.salesUserId?._id || s.salesUserId || ''),
    salesUserName: s.salesUserId?.fullName || '',
    salesRole: s.salesRole || '',
    saleType: s.saleType || '',
    paymentType: s.paymentType || '',
    planName: s.planName || '',
    durationDays: s.durationDays || 0,
    amountEgp: Number(s.amountEgp || 0),
    isManualAdjustment: Boolean(s.isManualAdjustment),
    adjustmentReason: s.adjustmentReason || '',
    cairoDate: s.cairoDate || '',
    saleDate: s.saleDate || null,
    notes: s.notes || ''
  };
}

function shapeArchiveForAgent(doc, agentIdStr) {
  const myAgent = (doc.agents || []).find((a) => String(a._id) === agentIdStr) || null;
  const mySales = (doc.salesSummary || []).filter((s) => String(s.salesUserId) === agentIdStr);
  if (!myAgent && mySales.length === 0) return null;

  return {
    _id: doc._id,
    teamId: doc.teamId,
    teamName: doc.teamName,
    cairoMonth: doc.cairoMonth,
    cairoQuarter: doc.cairoQuarter,
    cairoYear: doc.cairoYear,
    configSnapshot: doc.configSnapshot,
    archivedAt: doc.archivedAt,
    lastSyncedAt: doc.lastSyncedAt,
    archivedBy: doc.archivedBy,
    syncCount: doc.syncCount || 1,
    agent: myAgent || {
      _id: agentIdStr,
      paidSales: 0,
      paidDeals: 0,
      freeDeals: 0,
      newAccounts: 0,
      renewals: 0,
      baseCommission: 0,
      netGiftEarned: 0,
      totalEarnings: 0,
      targetAchieved: false,
      targetPct: 0
    },
    sales: mySales
  };
}

async function archiveMonthSnapshot(monthKey, { force = false, archivedBy = 'system' } = {}) {
  const currentCairoMonth = getCairoParts().cairoMonth;
  if (!isValidMonthKey(monthKey)) {
    throw { statusCode: 400, message: 'صيغة الشهر غير صالحة (يجب أن تكون YYYY-MM).', code: 'INVALID_MONTH' };
  }
  if (monthKey >= currentCairoMonth) {
    throw {
      statusCode: 400,
      message: 'لا يمكن أرشفة الشهر الحالي أو شهر مستقبلي. تتم الأرشفة تلقائياً للشهور المنتهية فقط.',
      code: 'MONTH_NOT_CLOSED'
    };
  }

  const [y, m] = monthKey.split('-').map(Number);
  const cairoQuarter = `${y}-Q${Math.ceil(m / 3)}`;
  const cairoYear = String(y);

  const [cfg, teams, monthSales] = await Promise.all([
    getSalesConfig(),
    SalesTeam.find({})
      .populate('teamLeaderId', 'fullName email phone accountStatus')
      .populate('memberIds', 'fullName email phone accountStatus')
      .sort({ createdAt: 1 })
      .lean(),
    SalesSale.find({ cairoMonth: monthKey })
      .populate('salesUserId', 'fullName role email phone')
      .sort({ saleDate: -1 })
      .lean()
  ]);

  if (teams.length === 0) {
    return { monthKey, created: 0, updated: 0, skipped: 0 };
  }

  const snapshots = await computeSnapshot(teams, monthSales, cfg, [monthKey]);
  const existingDocs = await SalesMonthlyArchive.find({ cairoMonth: monthKey }).lean();
  const existingByTeam = new Map(existingDocs.map((d) => [String(d.teamId), d]));

  const configSnapshot = {
    commissionRatePct: cfg.commissionRatePct,
    tlTeamOverrideRatePct: cfg.tlTeamOverrideRatePct,
    tlSoloBonusRatePct: cfg.tlSoloBonusRatePct,
    agentMonthlyTargetEgp: cfg.agentMonthlyTargetEgp,
    netGiftEgp: cfg.netGiftEgp
  };

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const now = new Date();

  for (const tSnap of snapshots) {
    const tIdStr = String(tSnap._id);
    const existing = existingByTeam.get(tIdStr);
    if (existing && !force) {
      skipped += 1;
      continue;
    }

    const teamSales = monthSales
      .filter((s) => String(s.teamId?._id || s.teamId) === tIdStr)
      .map(buildCompactSaleEntry);

    const payload = {
      teamName: tSnap.name,
      cairoQuarter,
      cairoYear,
      configSnapshot,
      totals: {
        agentsPaidSales: tSnap.agentsPaidSales,
        leaderOwnPaidSales: tSnap.leaderOwnPaidSales,
        totalTeamPaidSales: tSnap.totalTeamPaidSales,
        countedSalesForCommission: tSnap.countedSalesForCommission,
        totalDeals: tSnap.totalDeals,
        totalFreeDeals: tSnap.totalFreeDeals,
        totalNewAccounts: tSnap.totalNewAccounts,
        totalRenewals: tSnap.totalRenewals,
        totalCommissionsAndGifts: tSnap.totalCommissionsAndGifts,
        allAgentsHitTarget: Boolean(tSnap.allAgentsHitTarget)
      },
      leader: tSnap.leader || null,
      agents: tSnap.agents || [],
      salesSummary: teamSales,
      lastSyncedAt: now,
      archivedBy: archivedBy === 'admin' ? 'admin' : 'system'
    };

    if (existing) {
      await SalesMonthlyArchive.updateOne(
        { _id: existing._id },
        { $set: payload, $inc: { syncCount: 1 } }
      );
      updated += 1;
    } else {
      await SalesMonthlyArchive.updateOne(
        { teamId: tSnap._id, cairoMonth: monthKey },
        {
          $set: payload,
          $setOnInsert: {
            teamId: tSnap._id,
            cairoMonth: monthKey,
            archivedAt: now,
            syncCount: 1
          }
        },
        { upsert: true }
      );
      created += 1;
    }
  }

  return { monthKey, created, updated, skipped };
}

async function ensurePastMonthsArchived() {
  const currentCairoMonth = getCairoParts().cairoMonth;
  const prevMonth = getPreviousCairoMonth(currentCairoMonth);

  const [saleMonths, teamsCount] = await Promise.all([
    SalesSale.distinct('cairoMonth', { cairoMonth: { $lt: currentCairoMonth } }),
    SalesTeam.countDocuments({})
  ]);

  if (teamsCount === 0) return { archivedMonths: [] };

  const targetMonthsSet = new Set(
    (saleMonths || []).filter((m) => isValidMonthKey(m) && m < currentCairoMonth)
  );
  if (prevMonth && isValidMonthKey(prevMonth)) {
    targetMonthsSet.add(prevMonth);
  }

  const targetMonths = Array.from(targetMonthsSet).sort();
  if (targetMonths.length === 0) return { archivedMonths: [] };

  const existingPairs = await SalesMonthlyArchive.find(
    { cairoMonth: { $in: targetMonths } },
    { cairoMonth: 1, teamId: 1 }
  ).lean();

  const countsByMonth = new Map();
  for (const row of existingPairs) {
    countsByMonth.set(row.cairoMonth, (countsByMonth.get(row.cairoMonth) || 0) + 1);
  }

  const archivedMonths = [];
  for (const mKey of targetMonths) {
    if ((countsByMonth.get(mKey) || 0) < teamsCount) {
      await archiveMonthSnapshot(mKey, { force: false, archivedBy: 'system' });
      archivedMonths.push(mKey);
    }
  }

  return { archivedMonths };
}

async function listMonthlyArchives(actingUser, { month = '', teamId = '' } = {}) {
  const currentCairoMonth = getCairoParts().cairoMonth;
  const nextResetDate = getNextResetDate(currentCairoMonth);

  await ensurePastMonthsArchived();

  const cleanMonth = typeof month === 'string' ? month.trim() : '';
  if (cleanMonth && !isValidMonthKey(cleanMonth)) {
    throw { statusCode: 400, message: 'صيغة الشهر غير صالحة (مثال: 2026-11).', code: 'INVALID_MONTH' };
  }

  const baseFilter = {};
  if (actingUser.role === 'admin') {
    if (teamId) {
      assertValidObjectId(teamId, 'معرف الفريق');
      baseFilter.teamId = teamId;
    }
  } else {
    if (!actingUser.salesTeamId) {
      return {
        scope: actingUser.role === 'sales_leader' ? 'leader' : 'agent',
        currentCairoMonth,
        nextResetDate,
        availableMonths: [],
        archives: [],
        teams: []
      };
    }
    baseFilter.teamId = actingUser.salesTeamId;
  }

  const availableMonthsRaw = await SalesMonthlyArchive.distinct('cairoMonth', baseFilter);
  const availableMonths = (availableMonthsRaw || []).sort((a, b) => b.localeCompare(a));

  const query = { ...baseFilter };
  if (cleanMonth) query.cairoMonth = cleanMonth;

  const docs = await SalesMonthlyArchive.find(query)
    .sort({ cairoMonth: -1, teamName: 1 })
    .lean();

  // Strict server-side scoping for sales_agent: NEVER expose teammates or leader!
  if (actingUser.role === 'sales_agent') {
    const myIdStr = String(actingUser._id);
    const agentArchives = docs
      .map((d) => shapeArchiveForAgent(d, myIdStr))
      .filter(Boolean);
    const agentMonths = Array.from(new Set(agentArchives.map((a) => a.cairoMonth))).sort((a, b) => b.localeCompare(a));
    return {
      scope: 'agent',
      currentCairoMonth,
      nextResetDate,
      availableMonths: cleanMonth ? availableMonths : agentMonths,
      archives: agentArchives
    };
  }

  if (actingUser.role === 'sales_leader') {
    return {
      scope: 'leader',
      currentCairoMonth,
      nextResetDate,
      availableMonths,
      archives: docs
    };
  }

  const teams = await SalesTeam.find({}, { name: 1 }).sort({ name: 1 }).lean();
  return {
    scope: 'admin',
    currentCairoMonth,
    nextResetDate,
    availableMonths,
    teams,
    archives: docs
  };
}

module.exports = {
  getPlanMonthlyDefaults,
  billingMonthsToDays,
  getCairoParts,
  isValidMonthKey,
  getPreviousCairoMonth,
  getNextResetDate,
  shapeArchiveForAgent,
  archiveMonthSnapshot,
  ensurePastMonthsArchived,
  listMonthlyArchives,
  getSalesConfig,
  updateSalesConfig,
  listTeams,
  createTeam,
  updateTeam,
  deleteTeam,
  createSalesMember,
  updateSalesMember,
  removeSalesMemberFromTeam,
  normalizeCompanyNameKey,
  normalizeCompanyPhoneKey,
  buildCompanyGroups,
  listCompaniesForSalesLeader,
  checkCompanyByPhone,
  createPaidAccountBySales,
  renewPaidSubscriptionBySales,
  assignAccountToMember,
  getAgentFreeExceptionQuota,
  submitFreeExceptionRequest,
  reviewFreeExceptionRequest,
  listFreeExceptionRequests,
  createSalesLead,
  listSalesLeads,
  cancelSalesLead,
  createDummyTrialAccount,
  listDummyTrialAccounts,
  markDummyTrialsSeen,
  resetCompanyPasswordBySales,
  listSalesPasswordResets,
  markPasswordResetsSeen,
  createManualAdjustment,
  deleteManualAdjustment,
  deleteSaleByAdmin,
  getAnalytics,
  computeSnapshot
};
