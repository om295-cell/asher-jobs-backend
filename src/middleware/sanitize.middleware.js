/**
 * OWASP A03: Injection, XSS & Prototype Pollution Prevention Middleware
 * Sanitizes req.body, req.query, and req.params against:
 * 1. Prototype Pollution (blocks __proto__, constructor, prototype)
 * 2. NoSQL Injection (blocks keys starting with '$' or containing '.')
 * 3. XSS / Code Execution (loops stripping script/style/iframe/HTML tags,
 *    event handlers, null bytes, and obfuscated javascript:/vbscript:/data:text/html URIs)
 * 4. Deep-nesting stack-overflow DoS (caps recursion depth)
 */

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 20;

function stripDangerousContent(input) {
  if (typeof input !== 'string') return input;

  // Strip null bytes & non-printable control chars (preserve \t, \n, \r)
  let clean = input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // Loop tag removal so nested payloads like <scr<script>ipt> cannot re-form
  let prev;
  let guard = 0;
  do {
    prev = clean;
    clean = clean
      .replace(/<(script|style|iframe|object|embed|svg|math|form|link|meta)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, '');
    guard += 1;
  } while (clean !== prev && guard < 5);

  // Remove dangerous URI schemes even with inserted whitespace/tabs
  clean = clean
    .replace(/j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/gi, '')
    .replace(/v\s*b\s*s\s*c\s*r\s*i\s*p\s*t\s*:/gi, '')
    .replace(/d\s*a\s*t\s*a\s*:\s*text\/html/gi, '')
    .replace(/\bon[a-z]+\s*=/gi, '');

  return clean;
}

function sanitizeObject(target, depth = 0) {
  if (depth > MAX_DEPTH) {
    return null;
  }

  if (!target || typeof target !== 'object') {
    return typeof target === 'string' ? stripDangerousContent(target) : target;
  }

  if (Array.isArray(target)) {
    return target.slice(0, 5000).map((item) => sanitizeObject(item, depth + 1));
  }

  const clean = {};
  for (const [key, value] of Object.entries(target)) {
    // Block prototype pollution and NoSQL operator injection keys
    if (BLOCKED_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
      continue;
    }

    if (value && typeof value === 'object') {
      clean[key] = sanitizeObject(value, depth + 1);
    } else if (typeof value === 'string') {
      clean[key] = stripDangerousContent(value);
    } else {
      clean[key] = value;
    }
  }

  return clean;
}

function sanitizeInput(req, res, next) {
  try {
    if (req.body && typeof req.body === 'object') {
      req.body = sanitizeObject(req.body, 0);
    }
    if (req.query && typeof req.query === 'object') {
      req.query = sanitizeObject(req.query, 0);
    }
    if (req.params && typeof req.params === 'object') {
      req.params = sanitizeObject(req.params, 0);
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Strictly validates that a value is a plain string (rejecting objects/arrays/booleans),
 * sanitizes it against XSS/code injection, trims it, and caps its length.
 */
function sanitizeText(value, maxLen = 255) {
  if (typeof value !== 'string') return '';
  return stripDangerousContent(value).trim().slice(0, maxLen);
}

/**
 * Helper to safely escape user input before using in Mongo RegExp
 */
function escapeRegex(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  sanitizeInput,
  sanitizeText,
  stripDangerousContent,
  escapeRegex
};
