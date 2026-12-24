const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const User = require('../src/models/user.model');
const { createAccountService } = require('../src/services/account.service');
const { createAuthController } = require('../src/controllers/auth.controller');
const { createAuthRouter } = require('../src/routes/auth.routes');
const { createApp } = require('../src/app');
const { createRateLimiter } = require('../src/middleware/rateLimit.middleware');

/**
 * In-memory atomic Mongo-compatible collection stub that simulates:
 * - Covered B-tree index queries (tracks last filter, projection, lean, maxTimeMS)
 * - Atomic storage-level unique constraints throwing Mongo E11000 on race writes
 * - O(1) estimatedDocumentCount
 */
function createAtomicUserModelStub() {
  const docs = [];
  const usernameIndex = new Map();
  const emailIndex = new Map();
  const recordedQueries = [];
  let seq = 1;

  function applyProjection(doc, projection = {}) {
    const out = {};
    const keys = Object.keys(projection);
    if (keys.length === 0) {
      return { ...doc };
    }
    for (const key of keys) {
      if (projection[key] === 1 && key in doc) {
        out[key] = doc[key];
      }
    }
    if (projection._id !== 0 && !('_id' in out)) {
      out._id = doc._id;
    }
    return out;
  }

  return {
    _docs: docs,
    _queries: recordedQueries,

    findOne(filter, projection) {
      const meta = {
        filter,
        projection,
        usedLean: false,
        maxTimeMs: null,
      };
      recordedQueries.push(meta);

      const query = {
        lean() {
          meta.usedLean = true;
          return query;
        },
        maxTimeMS(ms) {
          meta.maxTimeMs = ms;
          return query;
        },
        async exec() {
          // Simulate tiny async DB I/O tick so concurrent requests interleave.
          await new Promise((resolve) => setImmediate(resolve));

          let match = null;
          if (filter.usernameNormalized !== undefined) {
            match = usernameIndex.get(filter.usernameNormalized) || null;
          } else if (filter.email !== undefined) {
            match = emailIndex.get(filter.email) || null;
          }
          return match ? applyProjection(match, projection) : null;
        },
        then(resolve, reject) {
          return query.exec().then(resolve, reject);
        },
      };

      return query;
    },

    async create(payload) {
      // Simulate async round-trip after pre-check so concurrent signups collide here.
      await new Promise((resolve) => setImmediate(resolve));

      const usernameNormalized = payload.usernameNormalized || payload.username.trim().toLowerCase();
      const email = payload.email.trim().toLowerCase();

      if (usernameIndex.has(usernameNormalized)) {
        const err = new Error(`E11000 duplicate key error collection: users index: usernameNormalized_1 dup key: { usernameNormalized: "${usernameNormalized}" }`);
        err.code = 11000;
        err.keyPattern = { usernameNormalized: 1 };
        err.keyValue = { usernameNormalized };
        throw err;
      }

      if (emailIndex.has(email)) {
        const err = new Error(`E11000 duplicate key error collection: users index: email_1 dup key: { email: "${email}" }`);
        err.code = 11000;
        err.keyPattern = { email: 1 };
        err.keyValue = { email };
        throw err;
      }

      const doc = {
        _id: `user_${seq++}`,
        username: payload.username,
        usernameNormalized,
        email,
        passwordHash: payload.passwordHash,
        createdAt: new Date().toISOString(),
      };

      docs.push(doc);
      usernameIndex.set(usernameNormalized, doc);
      emailIndex.set(email, doc);
      return doc;
    },

    estimatedDocumentCount() {
      return {
        maxTimeMS() {
          return Promise.resolve(docs.length);
        },
        then(resolve, reject) {
          return Promise.resolve(docs.length).then(resolve, reject);
        },
      };
    },
  };
}

async function startTestServer(options = {}) {
  const UserModel = options.UserModel || createAtomicUserModelStub();
  const service = createAccountService({ UserModel, queryTimeoutMs: 1000 });
  const controller = createAuthController(service);
  const rateLimiter = createRateLimiter({
    windowMs: 60000,
    maxRequests: options.maxRequests || 5000,
    maxClients: options.maxClients || 100,
  });
  const authRouter = createAuthRouter({ controller, rateLimiter });
  const app = createApp({ authRouter });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    UserModel,
    rateLimiter,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('User schema enforces unique indexes, normalization, and hides passwordHash', async () => {
  const indexes = User.schema.indexes();
  const indexedFields = indexes.map(([fields, opts]) => ({ fields, unique: Boolean(opts.unique) }));

  assert.ok(
    indexedFields.some((idx) => idx.fields.usernameNormalized === 1 && idx.unique),
    'usernameNormalized must have a unique index'
  );
  assert.ok(
    indexedFields.some((idx) => idx.fields.email === 1 && idx.unique),
    'email must have a unique index'
  );

  assert.equal(User.schema.path('passwordHash').options.select, false);

  const doc = new User({
    username: '  Anurag_99  ',
    email: '  Anurag.Dev@Example.COM  ',
    passwordHash: 'salt:hash',
  });
  await doc.validate();

  assert.equal(doc.username, 'Anurag_99');
  assert.equal(doc.usernameNormalized, 'anurag_99');
  assert.equal(doc.email, 'anurag.dev@example.com');
});

test('Availability check uses covered index projections (_id: 0), lean(), and maxTimeMS', async () => {
  const UserModel = createAtomicUserModelStub();
  const service = createAccountService({ UserModel, queryTimeoutMs: 1500 });

  const res = await service.checkAvailability({
    username: 'Alice_01',
    email: 'Alice@Example.com',
  });

  assert.equal(res.available, true);
  assert.equal(res.username.available, true);
  assert.equal(res.email.available, true);
  assert.equal(typeof res.tookMs, 'number');

  assert.equal(UserModel._queries.length, 2);
  const [usernameQuery, emailQuery] = UserModel._queries;

  assert.deepEqual(usernameQuery.filter, { usernameNormalized: 'alice_01' });
  assert.deepEqual(usernameQuery.projection, { _id: 0, usernameNormalized: 1 });
  assert.equal(usernameQuery.usedLean, true);
  assert.equal(usernameQuery.maxTimeMs, 1500);

  assert.deepEqual(emailQuery.filter, { email: 'alice@example.com' });
  assert.deepEqual(emailQuery.projection, { _id: 0, email: 1 });
  assert.equal(emailQuery.usedLean, true);
  assert.equal(emailQuery.maxTimeMs, 1500);
});

test('Concurrent signups for the exact same username allow strictly 1 winner and return 409 for all others', async () => {
  const ctx = await startTestServer();
  try {
    const attempts = 50;
    const requests = Array.from({ length: attempts }, (_, i) =>
      fetch(`${ctx.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: i % 2 === 0 ? 'FlashUser' : 'flashuser',
          email: `user${i}@example.com`,
          password: 'StrongPassword123',
        }),
      }).then(async (r) => ({ status: r.status, body: await r.json() }))
    );

    const results = await Promise.all(requests);
    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);

    assert.equal(created.length, 1, 'Exactly one concurrent signup should succeed');
    assert.equal(conflicts.length, attempts - 1, 'All competing signups must receive 409 Conflict');
    assert.equal(ctx.UserModel._docs.length, 1);

    for (const conflict of conflicts) {
      assert.equal(conflict.body.error, 'ACCOUNT_CONFLICT');
      assert.equal(conflict.body.field, 'username');
    }
  } finally {
    await ctx.close();
  }
});

test('Concurrent signups for the exact same email allow strictly 1 winner and return 409 for all others', async () => {
  const ctx = await startTestServer();
  try {
    const attempts = 25;
    const requests = Array.from({ length: attempts }, (_, i) =>
      fetch(`${ctx.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: `unique_user_${i}`,
          email: 'SameEmail@Example.COM',
          password: 'StrongPassword123',
        }),
      }).then(async (r) => ({ status: r.status, body: await r.json() }))
    );

    const results = await Promise.all(requests);
    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);

    assert.equal(created.length, 1);
    assert.equal(conflicts.length, attempts - 1);
    assert.equal(ctx.UserModel._docs.length, 1);
    assert.ok(conflicts.every((c) => c.body.field === 'email'));
  } finally {
    await ctx.close();
  }
});

test('GET and POST /api/auth/check report independent username & email availability', async () => {
  const ctx = await startTestServer();
  try {
    const signupRes = await fetch(`${ctx.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'TakenName',
        email: 'taken@example.com',
        password: 'StrongPassword123',
      }),
    });
    assert.equal(signupRes.status, 201);

    const checkTaken = await fetch(
      `${ctx.baseUrl}/api/auth/check?username=takenname&email=fresh@example.com`
    ).then((r) => r.json());

    assert.equal(checkTaken.available, false);
    assert.equal(checkTaken.username.available, false);
    assert.equal(checkTaken.email.available, true);

    const checkPost = await fetch(`${ctx.baseUrl}/api/auth/check-availability`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'brand_new_name' }),
    });
    assert.equal(checkPost.status, 200);
    const postBody = await checkPost.json();
    assert.equal(postBody.available, true);
    assert.equal(postBody.username.available, true);
    assert.equal(postBody.email, undefined);
  } finally {
    await ctx.close();
  }
});

test('Input validation and payload limit guard against oversized or invalid requests', async () => {
  const ctx = await startTestServer();
  try {
    const invalidUsername = await fetch(`${ctx.baseUrl}/api/auth/check?username=a`);
    assert.equal(invalidUsername.status, 400);

    const missingFields = await fetch(`${ctx.baseUrl}/api/auth/check`);
    assert.equal(missingFields.status, 400);

    const oversizedPayload = await fetch(`${ctx.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'valid_user',
        email: 'valid@example.com',
        password: 'Password123',
        junk: 'x'.repeat(20 * 1024),
      }),
    });
    assert.equal(oversizedPayload.status, 413);
  } finally {
    await ctx.close();
  }
});

test('Bounded-memory rate limiter strictly caps tracked clients to prevent OOM', () => {
  const maxClients = 50;
  const limiter = createRateLimiter({
    windowMs: 60000,
    maxRequests: 10,
    maxClients,
  });

  for (let i = 0; i < 500; i += 1) {
    const req = { ip: `10.0.${Math.floor(i / 255)}.${i % 255}` };
    const res = { setHeader() {} };
    limiter(req, res, () => {});
  }

  assert.ok(
    limiter._clients.size <= maxClients,
    `Expected tracked clients <= ${maxClients}, got ${limiter._clients.size}`
  );
});

test('Stats endpoint uses O(1) estimatedDocumentCount and exposes bounded process memory', async () => {
  const ctx = await startTestServer();
  try {
    const res = await fetch(`${ctx.baseUrl}/api/auth/stats`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.estimatedAccounts, 0);
    assert.equal(typeof body.memory.rssMB, 'number');
    assert.equal(typeof body.memory.heapUsedMB, 'number');
  } finally {
    await ctx.close();
  }
});
