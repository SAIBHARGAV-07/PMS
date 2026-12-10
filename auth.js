const bcrypt = require('bcryptjs');
const cookieParser = require('cookie-parser');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const TOKEN_TTL_SECONDS = 15 * 60;
const COOKIE_NAME = 'stocknova_admin';
const isProduction = process.env.NODE_ENV === 'production';
const username = process.env.ADMIN_USERNAME;
const passwordHash = process.env.ADMIN_PASSWORD_HASH;
const tokenSecret = process.env.AUTH_TOKEN_SECRET;
const configuredSameSite = (process.env.AUTH_COOKIE_SAME_SITE || 'lax').toLowerCase();

if (!username || username.trim() !== username || username.length > 64) {
  throw new Error('ADMIN_USERNAME must be configured and contain at most 64 characters');
}
if (!passwordHash || !/^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/.test(passwordHash)) {
  throw new Error('ADMIN_PASSWORD_HASH must be a valid bcrypt hash');
}
const bcryptCost = Number(passwordHash.slice(4, 6));
if (bcryptCost < 10 || bcryptCost > 15) {
  throw new Error('ADMIN_PASSWORD_HASH must use a bcrypt cost between 10 and 15');
}
if (!tokenSecret || Buffer.byteLength(tokenSecret, 'utf8') < 32) {
  throw new Error('AUTH_TOKEN_SECRET must contain at least 32 bytes');
}
if (!['strict', 'lax', 'none'].includes(configuredSameSite)) {
  throw new Error('AUTH_COOKIE_SAME_SITE must be Strict, Lax, or None');
}
if (configuredSameSite === 'none' && !isProduction) {
  throw new Error('SameSite=None cookies require production HTTPS');
}

const cookieOptions = Object.freeze({
  httpOnly: true,
  secure: isProduction,
  sameSite: configuredSameSite,
  path: '/'
});

function isAllowedOrigin(origin, allowedOrigins) {
  if (allowedOrigins.has(origin)) {
    return true;
  }
  if (!isProduction) {
    try {
      const hostname = new URL(origin).hostname;
      return hostname === 'localhost' || hostname === '127.0.0.1';
    } catch {
      return false;
    }
  }
  return false;
}

function sendUnauthorized(res) {
  return res.status(401).json({
    success: false,
    message: 'Authentication is required.'
  });
}

function clearAuthCookie(res) {
  res.clearCookie(COOKIE_NAME, cookieOptions);
}

function authenticate(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE_NAME];
  if (!token) {
    return sendUnauthorized(res);
  }

  try {
    const payload = jwt.verify(token, tokenSecret, {
      algorithms: ['HS256'],
      audience: 'stocknova-admin',
      issuer: 'stocknova'
    });
    if (typeof payload !== 'object' || payload.sub !== username || typeof payload.csrfToken !== 'string') {
      clearAuthCookie(res);
      return sendUnauthorized(res);
    }
    req.auth = payload;
    return next();
  } catch {
    clearAuthCookie(res);
    return sendUnauthorized(res);
  }
}

function optionalAuthentication(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE_NAME];
  if (!token) {
    req.auth = null;
    return next();
  }

  try {
    const payload = jwt.verify(token, tokenSecret, {
      algorithms: ['HS256'],
      audience: 'stocknova-admin',
      issuer: 'stocknova'
    });
    if (typeof payload === 'object' && payload.sub === username && typeof payload.csrfToken === 'string') {
      req.auth = payload;
    } else {
      req.auth = null;
      clearAuthCookie(res);
    }
  } catch {
    req.auth = null;
    clearAuthCookie(res);
  }
  return next();
}

function requireCsrf(req, res, next, allowedOrigins) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  const origin = req.get('Origin');
  if ((isProduction && (!origin || !allowedOrigins.has(origin)))
      || (origin && !isAllowedOrigin(origin, allowedOrigins))) {
    return res.status(403).json({ success: false, message: 'Request origin is not allowed.' });
  }

  const supplied = req.get('X-CSRF-Token') || '';
  const expected = req.auth && req.auth.csrfToken;
  const suppliedBuffer = Buffer.from(supplied, 'utf8');
  const expectedBuffer = Buffer.from(expected || '', 'utf8');
  if (!expected || suppliedBuffer.length !== expectedBuffer.length
      || !timingSafeEqual(suppliedBuffer, expectedBuffer)) {
    return res.status(403).json({ success: false, message: 'A valid CSRF token is required.' });
  }
  return next();
}

function createLoginLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    handler(req, res) {
      res.status(429).json({
        success: false,
        message: 'Too many login attempts. Please try again later.'
      });
    }
  });
}

function registerAuthRoutes(app, allowedOrigins) {
  app.use(cookieParser());

  app.post('/api/auth/login', createLoginLimiter(), async (req, res, next) => {
    const body = req.body;
    if (!body || typeof body.username !== 'string' || typeof body.password !== 'string'
        || !body.username.trim() || !body.password
        || body.username.length > 64 || Buffer.byteLength(body.password, 'utf8') > 72) {
      return res.status(400).json({
        success: false,
        message: 'Provide a username and a password of no more than 72 UTF-8 bytes.'
      });
    }

    try {
      const matchesPassword = await bcrypt.compare(body.password, passwordHash);
      if (body.username.trim() !== username || !matchesPassword) {
        return res.status(401).json({ success: false, message: 'Invalid username or password.' });
      }

      const csrfToken = randomBytes(32).toString('base64url');
      const token = jwt.sign(
        { csrfToken },
        tokenSecret,
        {
          algorithm: 'HS256',
          subject: username,
          audience: 'stocknova-admin',
          issuer: 'stocknova',
          expiresIn: TOKEN_TTL_SECONDS
        }
      );
      res.cookie(COOKIE_NAME, token, {
        ...cookieOptions,
        maxAge: TOKEN_TTL_SECONDS * 1000
      });
      return res.json({
        success: true,
        authenticated: true,
        expiresIn: TOKEN_TTL_SECONDS
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/auth/status', optionalAuthentication, (req, res) => {
    res.json({
      success: true,
      authenticated: Boolean(req.auth),
      ...(req.auth ? {
        csrfToken: req.auth.csrfToken,
        expiresAt: req.auth.exp
      } : {})
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const origin = req.get('Origin');
    if ((isProduction && (!origin || !allowedOrigins.has(origin)))
        || (origin && !isAllowedOrigin(origin, allowedOrigins))) {
      return res.status(403).json({ success: false, message: 'Request origin is not allowed.' });
    }
    clearAuthCookie(res);
    return res.json({ success: true, message: 'Logged out successfully.' });
  });
}

module.exports = {
  authenticate,
  isAllowedOrigin,
  optionalAuthentication,
  registerAuthRoutes,
  requireCsrf
};
