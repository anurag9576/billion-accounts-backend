# Account Checker Backend (10 Billion Accounts Scale)

Simple **Node.js + Express + MongoDB** backend (no Docker required) designed to check username and email availability in milliseconds, prevent concurrent race conditions on signup, and run in constant `O(1)` Node.js memory.

## How It Solves the 3 Challenges

1. **Millisecond Lookup at 10B Scale**
   - `usernameNormalized` and `email` are lowercased/trimmed before querying and backed by separate **unique B-tree indexes** (`O(log N)` point lookups — no regex scans, no `$or` table scans).
   - Availability queries use **covered index projections** (`{ _id: 0, usernameNormalized: 1 }` / `{ _id: 0, email: 1 }`) with `.lean()` and `maxTimeMS`, so MongoDB answers directly from the B-tree index without fetching full documents.

2. **Zero Race Conditions (No Double-Claiming at the Exact Same Second)**
   - Pre-check rejects already-taken names before password hashing (`crypto.scrypt`).
   - Final uniqueness is enforced atomically by MongoDB's unique indexes at the storage layer; simultaneous signups trigger `E11000` and cleanly return `409 Conflict` with the colliding field (`username` or `email`).

3. **Bounded `O(1)` Memory (No OOM)**
   - Zero full-collection loading and zero giant in-memory `Set`/Bloom caches in Node.js RAM.
   - Bounded MongoDB connection pool (`DB_MAX_POOL_SIZE`), strict `16kb` request body limit, `O(1)` `estimatedDocumentCount()`, and LRU-capped IP tracking in the rate limiter (`RATE_LIMIT_MAX_CLIENTS`).

## Setup & Run

1. Make sure MongoDB is running locally (or set `MONGO_URI` in `.env` to your MongoDB Atlas URI).
2. Install dependencies and start:
   ```bash
   npm install
   npm start
   ```
3. Run automated tests:
   ```bash
   npm test
   ```
