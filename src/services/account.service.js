const crypto = require('node:crypto');
const { promisify } = require('node:util');
const User = require('../models/user.model');

const scryptAsync = promisify(crypto.scrypt);

class ConflictError extends Error {
  constructor(message, field, conflicts = [field]) {
    super(message);
    this.name = 'ConflictError';
    this.statusCode = 409;
    this.code = 'ACCOUNT_CONFLICT';
    this.field = field;
    this.conflicts = conflicts;
  }
}

function normalizeUsername(username) {
  return typeof username === 'string' ? username.trim().toLowerCase() : '';
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function getQueryTimeoutMs() {
  const parsed = Number.parseInt(process.env.QUERY_TIMEOUT_MS, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2000;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = await scryptAsync(password, salt, 64);
  return `${salt}:${derivedKey.toString('hex')}`;
}

function isDuplicateKeyError(err) {
  return Boolean(err && (err.code === 11000 || err.code === 11001));
}

function extractConflictField(err) {
  const patternKeys = err.keyPattern ? Object.keys(err.keyPattern) : [];
  const valueKeys = err.keyValue ? Object.keys(err.keyValue) : [];
  const keys = patternKeys.length > 0 ? patternKeys : valueKeys;

  if (keys.includes('email')) {
    return 'email';
  }
  if (keys.includes('usernameNormalized') || keys.includes('username')) {
    return 'username';
  }
  if (typeof err.message === 'string') {
    if (err.message.includes('email')) {
      return 'email';
    }
    if (err.message.includes('username')) {
      return 'username';
    }
  }
  return 'username';
}

function buildConflictFromError(err) {
  const field = extractConflictField(err);
  const label = field === 'email' ? 'Email' : 'Username';
  return new ConflictError(`${label} is already taken`, field, [field]);
}

function createAccountService({ UserModel = User, queryTimeoutMs } = {}) {
  const timeoutMs = queryTimeoutMs || getQueryTimeoutMs();

  /**
   * Check username and/or email availability in milliseconds using covered
   * B-tree index queries (`_id: 0` + indexed field projection).
   * Never loads user collections or unbounded caches into Node.js memory.
   */
  async function checkAvailability({ username, email }) {
    const startNs = process.hrtime.bigint();
    const normalizedUsername = normalizeUsername(username);
    const normalizedEmail = normalizeEmail(email);

    const [existingUsername, existingEmail] = await Promise.all([
      normalizedUsername
        ? UserModel.findOne(
            { usernameNormalized: normalizedUsername },
            { _id: 0, usernameNormalized: 1 }
          )
            .lean()
            .maxTimeMS(timeoutMs)
        : null,
      normalizedEmail
        ? UserModel.findOne(
            { email: normalizedEmail },
            { _id: 0, email: 1 }
          )
            .lean()
            .maxTimeMS(timeoutMs)
        : null,
    ]);

    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;

    const result = {
      available: true,
      tookMs: Number(elapsedMs.toFixed(2)),
    };

    if (normalizedUsername) {
      const usernameAvailable = !existingUsername;
      result.username = {
        value: username.trim(),
        normalized: normalizedUsername,
        available: usernameAvailable,
      };
      result.available = result.available && usernameAvailable;
    }

    if (normalizedEmail) {
      const emailAvailable = !existingEmail;
      result.email = {
        value: normalizedEmail,
        available: emailAvailable,
      };
      result.available = result.available && emailAvailable;
    }

    return result;
  }

  /**
   * Atomically creates a new user account without race conditions:
   * 1. Fast indexed pre-check avoids wasting CPU on scrypt if already taken.
   * 2. MongoDB unique indexes (`usernameNormalized`, `email`) enforce mutual
   *    exclusion on concurrent writes; E11000 is mapped cleanly to HTTP 409.
   */
  async function createAccount({ username, email, password }) {
    const startNs = process.hrtime.bigint();
    const trimmedUsername = username.trim();
    const normalizedUsername = normalizeUsername(trimmedUsername);
    const normalizedEmail = normalizeEmail(email);

    const availability = await checkAvailability({
      username: trimmedUsername,
      email: normalizedEmail,
    });

    const conflicts = [];
    if (availability.username && !availability.username.available) {
      conflicts.push('username');
    }
    if (availability.email && !availability.email.available) {
      conflicts.push('email');
    }

    if (conflicts.length > 0) {
      const message =
        conflicts.length === 2
          ? 'Username and email are already taken'
          : `${conflicts[0] === 'email' ? 'Email' : 'Username'} is already taken`;
      throw new ConflictError(message, conflicts[0], conflicts);
    }

    const passwordHash = await hashPassword(password);

    let createdUser;
    try {
      createdUser = await UserModel.create({
        username: trimmedUsername,
        usernameNormalized: normalizedUsername,
        email: normalizedEmail,
        passwordHash,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw buildConflictFromError(err);
      }
      throw err;
    }

    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;

    return {
      user: {
        id: createdUser._id,
        username: createdUser.username,
        email: createdUser.email,
        createdAt: createdUser.createdAt,
      },
      tookMs: Number(elapsedMs.toFixed(2)),
    };
  }

  /**
   * Uses O(1) collection metadata (`estimatedDocumentCount`) rather than
   * scanning all documents, plus live process memory metrics.
   */
  async function getAccountStats() {
    const estimatedAccounts = await UserModel.estimatedDocumentCount().maxTimeMS(
      timeoutMs
    );
    const mem = process.memoryUsage();
    return {
      estimatedAccounts,
      memory: {
        rssMB: Number((mem.rss / (1024 * 1024)).toFixed(2)),
        heapUsedMB: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
        heapTotalMB: Number((mem.heapTotal / (1024 * 1024)).toFixed(2)),
      },
    };
  }

  return {
    checkAvailability,
    createAccount,
    getAccountStats,
  };
}

const defaultService = createAccountService();

module.exports = {
  ...defaultService,
  createAccountService,
  normalizeUsername,
  normalizeEmail,
  hashPassword,
  ConflictError,
};
