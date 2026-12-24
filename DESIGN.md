# Design Document: 10 Billion Accounts Availability & Atomic Signup Backend

## 1. Problem Statement & Goals

During signup at billion-account scale, a system must answer **"Is this username or email already taken?"** and register new accounts under three strict constraints:

1. **Millisecond lookups** — availability checks must avoid full-collection scans and regex queries.
2. **Race-condition safety (zero double-claiming)** — two users submitting the exact same username or email at the same millisecond (including different casing such as `Alice` vs `alice`) must never both succeed.
3. **Bounded `O(1)` Node.js memory** — the API server must never load account lists or oversized probabilistic filters into RAM and run out of memory (OOM).

**Non-goals for this implementation:** Docker orchestration, external Redis/Kafka clusters, or multi-region sharded infrastructure deployment. The backend is intentionally kept simple using **Node.js + Express + MongoDB (Mongoose)**.

---

## 2. Architecture Overview

```mermaid
flowchart LR
    Client["Client / Angular UI"] --> Express["Express App (16kb body cap)"]
    Express --> RL["Bounded Rate Limiter (LRU Map)"]
    RL --> Val["Input Validator (regex + length)"]
    Val --> Ctrl["auth.controller.js"]
    Ctrl --> Svc["account.service.js"]
    Svc -->|"Covered IXSCAN (O(log N))"| IdxU[("Unique Index: usernameNormalized")]
    Svc -->|"Covered IXSCAN (O(log N))"| IdxE[("Unique Index: email")]
    Svc -->|"scrypt + Atomic Create (E11000 -> 409)"| Col[("MongoDB: accounts collection")]
```

### Repository Structure

```text
billion-accounts-backend/
├── src/
│   ├── config/database.js              # Bounded Mongoose connection pool & health
│   ├── models/user.model.js            # Schema, normalization hook, unique B-tree indexes
│   ├── controllers/auth.controller.js  # Thin HTTP request/response handlers
│   ├── services/account.service.js     # Covered lookups, scrypt hashing, atomic E11000 mapping
│   ├── routes/auth.routes.js           # Availability, signup, and stats routes
│   ├── middleware/
│   │   ├── validate.middleware.js      # Strict input format & max-length guards
│   │   ├── rateLimit.middleware.js     # Memory-bounded LRU fixed-window limiter
│   │   └── error.middleware.js         # Centralized 400/404/409/413/503/500 responses
│   └── app.js                          # Express app factory (no port binding)
├── tests/account.test.js               # Unit & simulated concurrency test suite (node:test)
├── server.js                           # Connects DB, awaits User.init(), starts HTTP listener
├── .env / .env.example                 # Runtime configuration & pool/limit bounds
├── package.json                        # Scripts: start, dev, test
├── DESIGN.md                           # This document
└── chat-history.html                   # Complete AI conversation export (secrets redacted)
```

---

## 3. Data Model & Indexing Strategy

Collection: `accounts` (explicitly named in `src/models/user.model.js` to avoid colliding with any existing `users` collection in a shared database).

| Field | Type | Constraints / Index | Purpose |
| :--- | :--- | :--- | :--- |
| `username` | `String` | required, trimmed, 3–30 chars | Preserves user display casing (e.g. `Anurag_99`) |
| `usernameNormalized` | `String` | required, **unique B-tree index**, lowercase | Canonical lookup & uniqueness key (`anurag_99`) |
| `email` | `String` | required, **unique B-tree index**, lowercase | Canonical lookup & uniqueness key |
| `passwordHash` | `String` | required, `select: false` | `salt:scryptDerivedKey` (excluded from default reads) |
| `createdAt` / `updatedAt` | `Date` | `timestamps: true` | Audit timestamps |

- `versionKey: false` avoids storing `__v` on every document.
- A `pre('validate')` hook trims and lowercases `usernameNormalized` and `email` so even direct model writes stay normalized.

---

## 4. How the Three Core Requirements Are Satisfied

### 4.1 Millisecond Availability Lookups

- **Exact equality over regex:** Case-insensitive checks such as `{ $regex: /^alice$/i }` cannot use standard B-tree indexes efficiently. Normalizing inputs to lowercase turns every check into an `O(log N)` exact point lookup.
- **Parallel single-key queries instead of `$or`:** Checking both username and email runs two parallel `findOne` calls with `Promise.all`. Each hits its own unique B-tree index directly and independently reports whether `username`, `email`, or both are taken.
- **Covered index queries:** Both lookups project only the indexed field and exclude `_id`:
  ```js
  UserModel.findOne({ usernameNormalized }, { _id: 0, usernameNormalized: 1 })
    .lean()
    .maxTimeMS(timeoutMs);

  UserModel.findOne({ email: normalizedEmail }, { _id: 0, email: 1 })
    .lean()
    .maxTimeMS(timeoutMs);
  ```
  In MongoDB, when both the filter and projection are satisfied by the index and `_id` is excluded (`_id: 0`), the query runs as a **covered index scan** (`totalDocsExamined: 0`) without fetching the full document.
- **Strict timeout:** `.maxTimeMS(QUERY_TIMEOUT_MS)` (default `2000 ms`) prevents runaway queries from pinning workers or memory.

### 4.2 Race-Condition Safety (Same-Second Concurrent Signups)

Checking availability before inserting is a classic TOCTOU (time-of-check to time-of-use) race condition if relied on alone. This backend combines a fast optimization with storage-level mutual exclusion:

```mermaid
sequenceDiagram
    participant A as User A ("Alice")
    participant B as User B ("alice")
    participant API as Express / account.service.js
    participant DB as MongoDB Unique Index

    A->>API: POST /api/auth/signup
    B->>API: POST /api/auth/signup
    par Fast pre-check (avoids wasted scrypt CPU)
        API->>DB: Covered lookup "alice"
        DB-->>API: null (available)
    and
        API->>DB: Covered lookup "alice"
        DB-->>API: null (available)
    end
    Note over API: Both hash passwords concurrently via async scrypt
    A->>DB: User.create({ usernameNormalized: "alice", ... })
    B->>DB: User.create({ usernameNormalized: "alice", ... })
    DB-->>A: Commit succeeds -> HTTP 201 Created
    DB-->>B: E11000 duplicate key -> HTTP 409 Conflict (field: "username")
```

- On startup, `server.js` calls `await User.init()` **before** `app.listen()` so unique indexes are guaranteed active before the first signup request arrives.
- If `User.create()` throws MongoDB error code `11000` (or `11001`), `account.service.js` inspects `keyPattern`, `keyValue`, and message fallback to return a structured `ConflictError` (`HTTP 409`) identifying whether `username` or `email` collided.
- Existing taken accounts are still caught early by the pre-check before running `crypto.scrypt`, protecting CPU under contention.

### 4.3 Constant Bounded Memory (Preventing OOM)

| Approach for 10B Accounts | Approximate Node.js RAM | Risk |
| :--- | :--- | :--- |
| JS `Set` of 10B strings | Hundreds of GB | Immediate OOM crash |
| Single 1% FP Bloom filter in RAM | ~11.4 GB (`9.6 bits/key`) | Exceeds default Node heap |
| **MongoDB disk-backed B-tree index (this design)** | **O(1) per request** | Flat heap regardless of row count |

Additional memory guards:
- **No full-collection reads or unbounded caches:** Zero in-memory user sets or stale negative caches (which also ensures direct MongoDB edits stay immediately consistent).
- **Bounded DB connection pool:** `DB_MAX_POOL_SIZE=50`, `DB_MIN_POOL_SIZE=5`.
- **Small request body cap:** `express.json({ limit: '16kb' })` rejects oversized bodies with `413 Payload Too Large`.
- **O(1) account count:** `GET /api/auth/stats` uses `User.estimatedDocumentCount()` (metadata read) rather than scanning every document with `countDocuments({})`.
- **LRU-bounded rate limiter:** `src/middleware/rateLimit.middleware.js` caps tracked client IPs at `RATE_LIMIT_MAX_CLIENTS` (default `10000`), evicting expired entries first and oldest entries next so enumeration traffic cannot leak memory.

---

## 5. API Specification

| Method & Path | Alias | Description | Status Codes |
| :--- | :--- | :--- | :--- |
| `GET /health` | — | DB connectivity, memory usage, uptime | `200`, `503` |
| `GET /api/auth/check?username=&email=` | `/check-availability` | Independent availability check + `tookMs` | `200`, `400`, `429`, `503` |
| `POST /api/auth/check` | `/check-availability` | Same check via JSON body (keeps emails out of URL logs) | `200`, `400`, `429`, `503` |
| `POST /api/auth/signup` | `/register` | Atomic account creation with `scrypt` hashing | `201`, `400`, `409`, `413`, `429`, `503` |
| `GET /api/auth/stats` | — | `estimatedAccounts` (`O(1)`) and Node RSS/heap MB | `200`, `503` |

### Sample Responses

**Check availability (`200 OK`):**
```json
{
  "available": false,
  "tookMs": 1.42,
  "username": {
    "value": "Anurag_99",
    "normalized": "anurag_99",
    "available": false
  },
  "email": {
    "value": "fresh@example.com",
    "available": true
  }
}
```

**Conflict during signup or race condition (`409 Conflict`):**
```json
{
  "error": "ACCOUNT_CONFLICT",
  "message": "Username is already taken",
  "field": "username",
  "conflicts": ["username"]
}
```

---

## 6. Security & Reliability Notes

- **Password hashing:** Built-in `node:crypto` `scrypt` with a 16-byte random salt per user (runs asynchronously on libuv threadpool so availability checks are not blocked).
- **Input validation:** Early regex and length validation (`username`: 3–30 chars `[a-zA-Z0-9_.-]`, `email`: ≤254 chars, `password`: 8–128 chars) prevents bloated B-tree index keys and invalid DB calls.
- **Hardening:** `x-powered-by` disabled, `passwordHash` excluded from queries (`select: false`), production error responses hide stack traces, and `.env` is ignored in `.gitignore`.

---

## 7. Production Roadmap for Actual 10 Billion Records

While the single-node Mongoose design enforces the right indexing, atomicity, and memory invariants, hosting **10 billion real accounts** in production requires horizontal scaling beyond a single MongoDB Atlas `M0` cluster:

1. **Sharding & Cross-Shard Uniqueness:** In a sharded MongoDB cluster, unique indexes must include the shard key prefix. At 10B scale, enforce global uniqueness on both `usernameNormalized` and `email` using two dedicated lookup collections sharded by `{ usernameNormalized: 1 }` and `{ email: 1 }` respectively (plus a short reservation / transactional workflow when creating the primary user document).
2. **Same-Region Deployment:** Colocating the Node.js API and MongoDB shards inside the same VPC/region removes public internet RTT (Atlas remote round-trips typically add 30–100+ ms compared to ~1–3 ms local/VPC index lookups).
3. **Distributed Rate Limiting & Caching:** Move rate limiting from the bounded per-process `Map` to Redis/edge gateway, and optionally place a sharded Redis/Bloom tier in front of hot read traffic for known-taken names.
4. **Operational Indexes & Connection Governance:** Set `autoIndex: false` in production and manage index builds via controlled migrations; size `DB_MAX_POOL_SIZE` across container replicas to stay under shard connection limits.

---

## 8. Verification

Automated suite in `tests/account.test.js` (`npm test` via Node's built-in test runner):

- Schema enforces unique indexes on `usernameNormalized` and `email`, normalizes inputs, and hides `passwordHash`.
- `checkAvailability` issues covered projections (`{ _id: 0, ... }`) with `.lean()` and `.maxTimeMS()`.
- **50 simultaneous signups** for the same username (mixed casing) produce strictly **1 × `201 Created`** and **49 × `409 Conflict`**.
- **25 simultaneous signups** for the same email produce strictly **1 × `201 Created`** and **24 × `409 Conflict`**.
- `GET`/`POST` availability checks, input validation (`400`), oversized payload cap (`413`), LRU rate-limiter client cap, and `O(1)` stats endpoint all pass (`8/8`).

*Note:* The automated unit suite uses an atomic in-memory Mongoose-compatible model stub (simulating `E11000` unique-index collisions and covered projections). End-to-end startup connectivity and unique index verification (`User.init()`) were also run live against the configured MongoDB Atlas cluster.
