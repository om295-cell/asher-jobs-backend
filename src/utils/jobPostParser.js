const axios = require('axios');
const { normalizeEgyptianPhone } = require('./phoneNormalizer');

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/**
 * Convert Arabic-Indic / Persian numerals to ASCII digits 0-9.
 */
function toAsciiDigits(str = '') {
  return String(str)
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));
}

/**
 * Identify Egyptian mobile network carrier from local 11-digit number.
 */
function detectEgyptianCarrier(localPhone) {
  if (!localPhone || localPhone.length < 3) return '';
  const prefix = localPhone.slice(0, 3);
  if (prefix === '010') return 'Vodafone';
  if (prefix === '011') return 'Etisalat (e&)';
  if (prefix === '012') return 'Orange';
  if (prefix === '015') return 'WE';
  return '';
}

/**
 * Detect obviously fake / dummy Egyptian mobile numbers (e.g. 01100000000, 01511111111, 01222225555, 01012345678).
 * Returns { isSuspicious: boolean, reason: string }
 */
function checkFakePhonePattern(localPhone) {
  const digits = toAsciiDigits(localPhone).replace(/\D/g, '');
  if (!/^01[0125][0-9]{8}$/.test(digits)) {
    return { isSuspicious: true, reason: 'invalid_format' };
  }

  const tail = digits.slice(3); // 8 digits after 01X

  // All 8 trailing digits identical (e.g. 01100000000, 01511111111)
  if (/^(\d)\1{7}$/.test(tail)) {
    return { isSuspicious: true, reason: 'all_same_digits' };
  }

  // 6 or more identical consecutive digits anywhere in the number
  if (/(\d)\1{5,}/.test(digits)) {
    return { isSuspicious: true, reason: 'too_many_repeated_digits' };
  }

  // 5 or more identical consecutive digits at the end OR two separate runs of 4+ identical digits (e.g. 01222225555)
  const fourPlusRuns = tail.match(/(\d)\1{3,}/g) || [];
  if (fourPlusRuns.length >= 2) {
    return { isSuspicious: true, reason: 'multiple_repeated_blocks' };
  }

  // Unique digits in the entire 8-digit tail <= 2 (e.g. 01222225555, 01010101010, 01212121212)
  const uniqueTail = new Set(tail.split(''));
  if (uniqueTail.size <= 2) {
    return { isSuspicious: true, reason: 'too_few_unique_digits' };
  }

  // Simple repeating 2-digit or 3-digit cycle across tail (e.g. 01023232323)
  if (/^(\d{2})\1{3}$/.test(tail) || /^(\d{3})\1{2}/.test(tail)) {
    return { isSuspicious: true, reason: 'repeating_pattern' };
  }

  // Strict ascending or descending sequences of length >= 6 in tail (e.g. 01012345678, 01098765432)
  let asc = 1;
  let desc = 1;
  for (let i = 1; i < digits.length; i++) {
    const prev = Number(digits[i - 1]);
    const curr = Number(digits[i]);
    if (curr === prev + 1) {
      asc++;
      desc = 1;
    } else if (curr === prev - 1) {
      desc++;
      asc = 1;
    } else {
      asc = 1;
      desc = 1;
    }
    if (asc >= 6 || desc >= 6) {
      return { isSuspicious: true, reason: 'sequential_digits' };
    }
  }

  return { isSuspicious: false, reason: '' };
}

/**
 * Extract Egyptian mobile numbers from raw job post text (prioritizing WhatsApp-adjacent ones).
 */
function extractPhoneNumbers(rawText) {
  const ascii = toAsciiDigits(rawText);
  const candidates = [];
  const seen = new Set();

  // First catch wa.me / api.whatsapp.com links
  const waLinkRegex = /(?:wa\.me\/|api\.whatsapp\.com\/send\?(?:[^"'\s]*&)?phone=)\+?([0-9]{10,15})/gi;
  let m;
  while ((m = waLinkRegex.exec(ascii)) !== null) {
    const norm = normalizeEgyptianPhone(m[1]);
    if (norm.isValid && !seen.has(norm.normalized)) {
      seen.add(norm.normalized);
      candidates.push({
        raw: m[0],
        local: norm.local,
        normalized: norm.normalized,
        carrier: detectEgyptianCarrier(norm.local),
        priority: 3,
        isSuspicious: checkFakePhonePattern(norm.local).isSuspicious
      });
    }
  }

  // Catch Egyptian mobile patterns with optional spaces/dashes/dots between digits
  const phoneRegex = /(?:\+?20|0020)?[\s\-\.]?0?(1[0125])(?:[\s\-\.]?\d){8}\b/g;
  while ((m = phoneRegex.exec(ascii)) !== null) {
    const rawMatch = m[0].trim();
    const digitsOnly = rawMatch.replace(/\D/g, '');
    // Reject overly long numbers accidentally sliced from IBAN/IDs
    const norm = normalizeEgyptianPhone(digitsOnly);
    if (!norm.isValid || seen.has(norm.normalized)) continue;

    // Score proximity to WhatsApp / contact keywords
    const start = Math.max(0, m.index - 45);
    const end = Math.min(ascii.length, m.index + rawMatch.length + 45);
    const context = ascii.slice(start, end).toLowerCase();
    let priority = 1;
    if (/whatsapp|whats|wa\.me|واتس|واتساب|الواتس/.test(context)) {
      priority = 3;
    } else if (/تواصل|للتواصل|ارسال|إرسال|cv|السي في|hr|اتصال|موبايل|هاتف|تليفون|call|contact|phone/.test(context)) {
      priority = 2;
    }

    seen.add(norm.normalized);
    candidates.push({
      raw: rawMatch,
      local: norm.local,
      normalized: norm.normalized,
      carrier: detectEgyptianCarrier(norm.local),
      priority,
      isSuspicious: checkFakePhonePattern(norm.local).isSuspicious
    });
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates;
}

/**
 * Extract email addresses from raw text.
 */
function extractEmails(rawText) {
  const regex = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
  const matches = rawText.match(regex) || [];
  const seen = new Set();
  const emails = [];
  for (const email of matches) {
    const lower = email.toLowerCase().trim();
    if (!seen.has(lower)) {
      seen.add(lower);
      emails.push(lower);
    }
  }
  return emails;
}

const NOISE_LINE_REGEX = new RegExp(
  [
    /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/.source,
    /^https?:\/\//i.source,
    /wa\.me/i.source,
    /(الراتب|المرتب|راتب|مرتب|salary|package|egp|ج\.م|جنيه|بدل|مواصلات|سكن|تأمين|تامين|حوافز|تارغت|عمولة|ارباح|أرباح)/i.source,
    /(المكان|العنوان|موقع|المنطقة|location|address|area|العاشر من رمضان|10th of ramadan|المنطقة الصناعية|المنطقه الصناعيه|الشرقية|الشرقيه|مدينة|مدينه|طريق)/i.source,
    /(للتواصل|التواصل|ارسال|إرسال|أرسل|ارسل|يرجى إرسال|برجاء ارسال|السيرة الذاتية|السيره الذاتيه|سي في|send your|send cv|apply via|apply now|contact us|whatsapp|واتساب|واتس|إيميل|ايميل|بريد|email|e-mail|tel:|phone:|mobile:|call:|hr@)/i.source,
    /(الشروط|المتطلبات|المؤهلات|المهام|المميزات|المزايا|مواعيد العمل|ساعات العمل|الشيفت|شفتات|الإجازات|الاجازات|خبرة لا تقل|خبره لا تقل|حديث التخرج|ذكور فقط|إناث فقط|اناث فقط|السن|الموقف من التجنيد|تجنيد|requirements|qualifications|benefits|working hours|shift|responsibilities|experience:|age:|gender:|degree:)/i.source,
    /(تعلن شركة|تعلن شركه|شركة كبرى|شركه كبرى|مصنع كبير|مصنع يعمل في|مجموعة شركات|بالتوفيق|شكراً|شكرا|يرجى ذكر المسمى|مع كتابة المسمى|please mention|subject line|kindly send)/i.source
  ].join('|'),
  'i'
);

const TITLE_HEADER_PREFIX = /^(?:مطلوب\s*(?:للعمل|فوراً|فورا|عاجل|بشكل عاجل|تعيين|شغل)?|وظيفة|وظيفه|وظائف(?:\s+شاغرة|\s+خالية|\s+فورية)?|مسمى وظيفي|المسمى الوظيفي|تعلن\s+.{0,40}\s+عن\s+حاجتها\s+إلى|نبحث عن|job\s*title|position|vacancy|hiring|we are hiring|open positions?|available positions?|needed)\s*[:\-–—]?\s*/i;

const BULLET_PREFIX = /^[\s•●▪▸►◆◇★☆✔✅☑✓✨🔥🚀📌📍🔹🔸➤➢\-–—\*\#]+|\s*^\d+\s*[\-\.\)\/]\s*/;

const LIKELY_ROLE_KEYWORDS = /(مهندس|محاسب|فني|مشرف|مدير|مسؤول|مسئول|أخصائي|اخصائي|منسق|مندوب|سائق|عامل|عمال|أمين مخزن|امين مخزن|مخازن|سكرتير|سكرتيرة|استقبال|خدمة عملاء|مبيعات|تسويق|مشتريات|جودة|انتاج|إنتاج|صيانة|صيانه|كهرباء|ميكانيكا|لحام|تشغيل|سلامة|سلامه|موارد بشرية|موارد بشريه|مبرمج|مطور|مصمم|أمن|امن|نظافة|بوفيه|كيميائي|طبيب|صيدلي|مترجم|مساعد|نائب|رئيس|مدخل بيانات|كنترول|تخطيط|لوجستيات|شحن|تصدير|استيراد|engineer|accountant|technician|supervisor|manager|specialist|coordinator|driver|operator|worker|hr|sales|marketing|purchasing|procurement|quality|qa|qc|production|maintenance|electrical|mechanical|storekeeper|warehouse|secretary|receptionist|customer service|developer|designer|analyst|assistant|safety|hse|chemist|logistics|planning|clerk|data entry|cashier|representative|officer|director|head of|team lead|executive|admin)/i;

function cleanCandidateTitle(line) {
  let cleaned = line
    .replace(BULLET_PREFIX, '')
    .replace(TITLE_HEADER_PREFIX, '')
    .replace(/[\(\[]\s*(عدد|العدد|مطلوب عدد|qty|count)\s*[:\-]?\s*\d+\s*[\)\]]/gi, '')
    .replace(/^\d+\s*[\-\.\)\/]\s*/, '')
    .replace(/[•●▪▸►◆◇★☆✔✅☑✓✨🔥🚀📌📍🔹🔸➤➢]+/g, ' ')
    .replace(/[:\-–—\|]+$/g, '')
    .replace(/^[:\-–—\|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Drop trailing phone/email glued to the same line
  cleaned = cleaned
    .replace(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '')
    .replace(/(?:\+?20|0020)?\s*0?1[0125][\s\-\.]?\d[\s\-\.]?\d[\s\-\.]?\d[\s\-\.]?\d[\s\-\.]?\d[\s\-\.]?\d[\s\-\.]?\d[\s\-\.]?\d/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}

/**
 * Extract job title(s) from raw Arabic/English recruitment post text.
 */
function extractJobTitles(rawText) {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const found = [];
  const seen = new Set();

  const pushTitle = (rawTitle) => {
    const t = cleanCandidateTitle(rawTitle);
    if (!t || t.length < 3 || t.length > 90) return;
    // Exclude pure numbers or punctuation
    if (!/[a-zA-Z\u0600-\u06FF]{2,}/.test(t)) return;
    // Exclude obvious noise if it still snuck through
    if (NOISE_LINE_REGEX.test(t) && !LIKELY_ROLE_KEYWORDS.test(t)) return;
    // Avoid whole paragraphs (> 10 words)
    if (t.split(/\s+/).length > 10) return;

    const key = t.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(t);
    }
  };

  for (const line of lines) {
    // Skip lines that are clearly pure phone/email/URLs
    const asciiLine = toAsciiDigits(line);
    if (/^[\s\+\-\(\)\d]+$/.test(asciiLine)) continue;
    if (/^https?:\/\//i.test(line) || /wa\.me/i.test(line)) continue;

    // Check if the line starts with an explicit hiring/title marker
    const isExplicitTitleLine = TITLE_HEADER_PREFIX.test(line.replace(BULLET_PREFIX, ''));
    const isBulletLine = BULLET_PREFIX.test(line);

    if (isExplicitTitleLine) {
      const remainder = line.replace(BULLET_PREFIX, '').replace(TITLE_HEADER_PREFIX, '').trim();
      // Skip if remainder is empty (header line like "الوظائف المطلوبة:")
      if (!remainder) continue;
      // Split comma / slash / "و" separated multiple roles only when short & explicit
      if (remainder.includes('،') || (remainder.includes('/') && remainder.length < 80)) {
        remainder.split(/[،,\/]+/).forEach((part) => pushTitle(part));
      } else {
        pushTitle(remainder);
      }
      continue;
    }

    // Skip noise sections unless explicitly mentioning a role on a bullet
    if (NOISE_LINE_REGEX.test(line)) continue;

    if (isBulletLine && LIKELY_ROLE_KEYWORDS.test(line)) {
      pushTitle(line);
      continue;
    }

    if (LIKELY_ROLE_KEYWORDS.test(line) && line.split(/\s+/).length <= 7) {
      pushTitle(line);
    }
  }

  return found.slice(0, 20);
}

/**
 * Honestly checks whether a normalized Egyptian mobile number is reachable on WhatsApp.
 * - If process.env.WHATSAPP_CHECK_API_URL is configured, queries it directly.
 * - Otherwise, validates format + carrier and marks honestly as 'unverified' so the
 *   admin can verify in 1 click using the wa.me link.
 */
async function checkWhatsAppStatus(normalizedPhone) {
  if (!normalizedPhone) {
    return { status: 'none', note: 'لا يوجد رقم واتساب في المنشور', carrier: '' };
  }

  const norm = normalizeEgyptianPhone(normalizedPhone);
  if (!norm.isValid) {
    return { status: 'not_working', note: 'صيغة رقم الهاتف غير صحيحة', carrier: '' };
  }

  const carrier = detectEgyptianCarrier(norm.local);
  const fakeCheck = checkFakePhonePattern(norm.local);
  if (fakeCheck.isSuspicious) {
    return {
      status: 'not_working',
      note: 'نمط الرقم يبدو غير حقيقي أو مكرر — يرجى المراجعة اليدوية',
      carrier
    };
  }

  // Optional external verification API (configurable via env without changing code)
  const checkApiUrl = process.env.WHATSAPP_CHECK_API_URL;
  if (checkApiUrl) {
    try {
      const resp = await axios.post(
        checkApiUrl,
        { phone: norm.normalized.replace('+', '') },
        {
          timeout: 6000,
          headers: process.env.WHATSAPP_CHECK_API_TOKEN
            ? { Authorization: `Bearer ${process.env.WHATSAPP_CHECK_API_TOKEN}` }
            : {}
        }
      );
      const exists = resp.data?.exists ?? resp.data?.existsWhatsapp ?? resp.data?.onWhatsApp;
      if (typeof exists === 'boolean') {
        return {
          status: exists ? 'verified' : 'not_working',
          note: exists
            ? 'تم التحقق تلقائياً: الرقم مسجل ويعمل على واتساب'
            : 'تم التحقق تلقائياً: الرقم غير مسجل على واتساب',
          carrier
        };
      }
    } catch (err) {
      return {
        status: 'unverified',
        note: `تعذر التحقق التلقائي مؤقتاً (${carrier}). يمكنك التحقق مباشرة عبر فتح واتساب.`,
        carrier
      };
    }
  }

  return {
    status: 'unverified',
    note: `صيغة مصرية صحيحة (${carrier}) — يرجى التأكد يدوياً عبر زر التحقق في واتساب أو ربط خدمة التحقق.`,
    carrier
  };
}

/**
 * Full extraction pipeline for a pasted job post.
 */
async function extractJobPostData(rawText) {
  const text = String(rawText || '').trim();
  const phones = extractPhoneNumbers(text);
  const emails = extractEmails(text);
  const jobTitles = extractJobTitles(text);

  const primaryPhone = phones[0] || null;
  const primaryEmail = emails[0] || '';

  let whatsappCheck = { status: 'none', note: '', carrier: '' };
  if (primaryPhone) {
    whatsappCheck = await checkWhatsAppStatus(primaryPhone.normalized);
  }

  let contactType = 'whatsapp';
  if (primaryPhone && primaryEmail) contactType = 'both';
  else if (primaryEmail) contactType = 'email';
  else if (primaryPhone) contactType = 'whatsapp';

  return {
    jobTitles,
    whatsappNumber: primaryPhone ? primaryPhone.local : '',
    whatsappNormalized: primaryPhone ? primaryPhone.normalized : '',
    whatsappCarrier: primaryPhone ? primaryPhone.carrier : '',
    whatsappCheckStatus: whatsappCheck.status,
    whatsappCheckNote: whatsappCheck.note,
    allPhones: phones,
    email: primaryEmail,
    allEmails: emails,
    contactType
  };
}

/**
 * Build a ready-to-forward post replacing contact info (phones, wa.me links, emails)
 * with the generated Asher Jobs smart application link.
 */
function buildFormattedPostText(originalText, applyUrl) {
  let out = toAsciiDigits(originalText || '');
  // Remove wa.me / api.whatsapp.com links
  out = out.replace(/https?:\/\/(?:wa\.me|api\.whatsapp\.com)\S*/gi, '').trim();
  // Remove emails
  out = out.replace(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '').trim();
  // Remove Egyptian mobile numbers
  out = out.replace(/(?:\+?20|0020)?[\s\-\.]?0?1[0125](?:[\s\-\.]?\d){8}\b/g, '').trim();
  // Drop dangling contact label lines left empty after removing phone/email
  const cleanedLines = out
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      return !/^(?:أو\s+)?(?:للتواصل(?:\s+واتساب|\s+واتس|\s+فون|\s+هاتفياً|\s+تليفونياً|\s+على)?|التواصل(?:\s+عبر)?|واتساب|واتس(?:\s*اب)?|whatsapp|إرسال السيرة الذاتية(?:\s+على)?|ارسال السيره الذاتيه(?:\s+على)?|أرسل السيرة الذاتية(?:\s+على)?|ارسل السي في(?:\s+على)?|send(?:\s+your)?\s+cv(?:\s+to)?|apply\s+(?:via|at|on)|contact(?:\s+us)?(?:\s+via|\s+on)?|email|e-mail|بريد إلكتروني|ايميل|إيميل)\s*[:\-–—]*$/i.test(t);
    })
    .join('\n');

  // Collapse excess empty lines
  out = cleanedLines.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  return `${out}\n\n━━━━━━━━━━━━━━\n📩 للتقديم المباشر على الوظيفة:\n${applyUrl}`;
}

module.exports = {
  toAsciiDigits,
  detectEgyptianCarrier,
  checkFakePhonePattern,
  extractPhoneNumbers,
  extractEmails,
  extractJobTitles,
  checkWhatsAppStatus,
  extractJobPostData,
  buildFormattedPostText
};
