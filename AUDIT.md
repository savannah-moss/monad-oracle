# Monad Signal Oracle — Security & Architecture Audit

**Date:** 2026-03-05  
**Auditor:** Savannah Moss (OpenClaw AI)  
**Scope:** Full codebase — Solidity contracts, oracle node, REST API, MCP server  
**Commit:** point-in-time, no git history available

---

## Executive Summary

The Monad Signal Oracle is a well-structured oracle product with clean code and good developer documentation. However, several serious issues need to be resolved before mainnet launch:

- **2 CRITICAL** findings (one breaks the subscription business model entirely; one is a fundamental oracle trust assumption)
- **6 HIGH** findings (rate limiting, upgrade path, fund security, file-based state, access control dead code)
- **8 MEDIUM** findings (economic, logic, and operational issues)
- **5 LOW** findings
- **4 INFO** findings

The most urgent issues are the broken API-layer subscription enforcement (CRITICAL-1) and the single-node oracle trust model (CRITICAL-2). These are architectural, not cosmetic.

---

## Findings

### CRITICAL-1 — API Subscription Bypass / Broken Subscription Model

**File:** `api/src/server.ts`, lines 89–93; `contracts/SignalOracle.sol`, line 51–57  
**Severity:** CRITICAL

The `checkAccess()` function in the API server is dead code that always returns `true`:

```typescript
// api/src/server.ts:89-93
function checkAccess(req: express.Request, res: express.Response): boolean {
  // TODO: verify subscriber address has active contract subscription
  // For now, honor the trial period set at contract level
  return true; // contract enforces access on-chain; API is a convenience layer
}
```

This function is never even called — the API calls the contract methods directly. The problem is the contract's `hasPremiumAccess` modifier checks `msg.sender`:

```solidity
// contracts/SignalOracle.sol:51-57
modifier hasPremiumAccess() {
    require(
        subscriptionExpiry[msg.sender] >= block.timestamp ||
        subscriptionExpiry[address(0)] >= block.timestamp, // public trial
        "Subscription required..."
    );
    _;
}
```

When the REST API calls these view functions, `msg.sender` is `address(0)` (ethers.js read-only provider calls). This means:

- **During trial period:** `subscriptionExpiry[address(0)]` is set → all API premium endpoints work for everyone (correct behavior, but bypasses per-user trial)
- **After trial expires:** `subscriptionExpiry[address(0)]` is zero → **all API premium endpoints fail with a revert for every caller**, regardless of whether they've subscribed and paid

**Impact:** After 30 days, the `/signals`, `/beneficiaries`, and `/history` API endpoints become permanently broken. Paid subscribers who call the API get the same "Subscription required" error as non-subscribers. The subscription revenue model does not function at the API layer.

**Fix:** Pass the subscriber's wallet address in a header (e.g., `X-Subscriber-Address`) and use `ethers.Contract.connect(provider).callStatic.latestSectorSignals({ from: subscriberAddress })` or check `hasAccess(address)` before delegating. Better: use a signed message from the subscriber wallet to prove identity.

---

### CRITICAL-2 — Single Trusted Oracle Node With No Validation

**File:** `contracts/SignalOracle.sol`, lines 71–94; `oracle-node/src/index.ts`  
**Severity:** CRITICAL

The entire oracle system is secured by a single EOA (`oracleNode`). There is no:
- Multi-signature requirement on submissions
- Time-delay/dispute window
- Multiple independent sources for cross-validation
- Any on-chain data sanity checks (price bounds, deviation limits, etc.)

```solidity
// contracts/SignalOracle.sol:71
modifier onlyOracleNode() {
    require(msg.sender == oracleNode, "Not oracle node");
    _;
}
```

If the oracle node private key is compromised, leaked, or the server is backdoored, an attacker can submit arbitrary regime data (including ENTER signals for STAND_DOWN conditions) to all subscribers, causing them to make incorrect trades. The oracle node holds the entire trust assumption of the system.

**Impact:** A single key compromise is a complete system compromise. AI agents trading on ENTER signals from a compromised oracle could suffer significant losses.

**Fix:** Require M-of-N oracle node signatures before accepting a round. Even a simple 2-of-3 aggregation would dramatically improve security. Alternatively, implement a challenge period: submission is pending for N blocks and can be disputed by a committee. Add on-chain sanity checks (e.g., regime can't jump from 0 to 3 in one round).

---

### HIGH-1 — No Rate Limiting on Feedback Endpoint

**File:** `api/src/server.ts`, lines 173–186  
**Severity:** HIGH

The `POST /feedback` endpoint has no rate limiting, authentication, or spam protection:

```typescript
// api/src/server.ts:173
app.post('/feedback', async (req, res) => {
  // ...writes to logs/feedback.json with no rate limiting
  log.push({ feedbackId, roundId, category, sectorId, details, ... });
  fs.writeFileSync(logPath, JSON.stringify(log, null, 2));
```

An attacker can flood this endpoint with thousands of requests, causing:
1. The `feedback.json` file to grow unboundedly (disk exhaustion)
2. The oracle node's `flushPendingFeedback()` to attempt thousands of on-chain transactions (draining the oracle wallet)
3. Denial of service to legitimate feedback submitters

**Fix:** Implement express-rate-limit middleware (or nginx rate limiting). Add basic IP-level throttle: 5 requests/minute per IP. Optionally require a signed message from the submitter's wallet to prevent anonymous spam.

---

### HIGH-2 — No Contract Upgrade Path

**File:** `contracts/SignalOracle.sol`  
**Severity:** HIGH

The contract is not upgradeable (no proxy pattern, no migration hook). If bugs are discovered post-deployment — including CRITICAL-1 above — the only fix is deploying a new contract and migrating all subscribers manually. All existing subscriptions are non-transferable between contract addresses.

**Impact:** Bug discovered post-mainnet = redeploy + lose all subscriber state + require all integrators to update contract addresses.

**Fix:** For testnet, this is acceptable. For mainnet, use OpenZeppelin's UUPS or TransparentUpgradeableProxy, with the upgrade key behind a multi-sig. Alternatively, build in a `migrate()` function that can forward state to a new contract address (less safe but simpler).

---

### HIGH-3 — Oracle Wallet Depletion: Silent Failure With No Alert

**File:** `oracle-node/src/index.ts`, lines 168–175  
**Severity:** HIGH

The oracle node checks its balance once at startup:

```typescript
// oracle-node/src/index.ts:168-170
const balance = await provider.getBalance(signer.address);
console.log(`[oracle-node] Balance: ${ethers.formatEther(balance)} MONAD`);
```

But there is no pre-submission balance check, no low-balance alert, and no circuit breaker. If the wallet runs dry mid-operation:

```typescript
// oracle-node/src/index.ts:130
} catch (err: any) {
  console.error('[oracle-node] Cycle error:', err.message);
}
```

The error is silently swallowed. The oracle stops submitting rounds. Subscribers receive stale data with no indication that the oracle is frozen. This is a business-critical silent failure.

**Fix:** Check balance before each submission cycle. Alert (webhook, telegram, PagerDuty) if balance < 0.05 MONAD. Refuse to exit silently — implement health endpoint that reflects last successful submission timestamp. Subscribers can check data freshness via `updatedAt` field.

---

### HIGH-4 — `feedback.json` Is a Non-Crash-Safe Single State Store

**File:** `api/src/server.ts`, lines 179–184; `oracle-node/src/index.ts`, lines 135–155  
**Severity:** HIGH

Feedback state is stored in a single JSON file that is read-then-write with `fs.writeFileSync`:

```typescript
// api/src/server.ts:179-184
const log = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf-8')) : [];
log.push({ feedbackId, ... });
fs.writeFileSync(logPath, JSON.stringify(log, null, 2));
```

Problems:
1. **Race condition:** Concurrent API requests can read the same stale file, both write, and one overwrites the other — losing feedback items
2. **Corruption on crash:** If the process crashes during `writeFileSync`, the file may be partially written (truncated JSON), causing all subsequent reads to throw a parse error and crash the service permanently
3. **No backup:** There's no second copy, no WAL, no recovery path

**Fix:** Use a proper SQLite database (better-sqlite3 is synchronous and crash-safe). At minimum, write to a temp file and `fs.renameSync` atomically. Add try/catch around `JSON.parse` with fallback to `[]`.

---

### HIGH-5 — `withdraw()` Uses `.transfer()` Which Can Fail for Contract Owners

**File:** `contracts/SignalOracle.sol`, line 190  
**Severity:** HIGH

```solidity
// contracts/SignalOracle.sol:190
function withdraw() external onlyOwner {
    payable(owner).transfer(address(this).balance);
}
```

`.transfer()` forwards only 2300 gas. If `owner` is a multisig wallet (Gnosis Safe) or any contract that requires >2300 gas in its receive/fallback, this will revert permanently. Subscription revenue (MONAD) would be locked in the contract with no recovery path.

**Fix:**
```solidity
function withdraw() external onlyOwner {
    (bool ok, ) = payable(owner).call{value: address(this).balance}("");
    require(ok, "Withdraw failed");
}
```

---

### HIGH-6 — `checkAccess()` Is Dead Code; API Has No Access Gate

**File:** `api/src/server.ts`, lines 89–93, 97, 108, 120, 131  
**Severity:** HIGH (overlaps with CRITICAL-1 but distinct issue)

`checkAccess()` is defined but never called on any route handler. The premium endpoints `/signals`, `/signals/:sector`, `/beneficiaries` proceed directly to contract calls without consulting it. Access control at the API tier is completely absent. Even if the API-layer subscription check were implemented, it would need to be wired to the actual endpoints.

**Fix:** Call `checkAccess()` (once properly implemented) at the top of each premium route handler before making contract calls.

---

### MEDIUM-1 — Excess ETH Not Refunded in `subscribe()`

**File:** `contracts/SignalOracle.sol`, lines 157–162  
**Severity:** MEDIUM

```solidity
function subscribe() external payable {
    require(msg.value >= subscriptionPrice, "Insufficient payment");
    // ... subscriptionPrice is e.g. 0.01 ether
    // msg.value - subscriptionPrice is never refunded
```

Users who send `0.05 MONAD` instead of `0.01 MONAD` lose `0.04 MONAD` silently.

**Fix:**
```solidity
if (msg.value > subscriptionPrice) {
    payable(msg.sender).call{value: msg.value - subscriptionPrice}("");
}
```

---

### MEDIUM-2 — Missing Events for Admin Operations

**File:** `contracts/SignalOracle.sol`, lines 186–192  
**Severity:** MEDIUM

`setSubscriptionPrice()` and `extendPublicTrial()` modify critical state but emit no events. This breaks off-chain monitoring and auditability.

```solidity
function setSubscriptionPrice(uint256 _price) external onlyOwner {
    subscriptionPrice = _price; // no event
}
```

**Fix:** Add `event SubscriptionPriceUpdated(uint256 oldPrice, uint256 newPrice)` and `event PublicTrialExtended(uint256 newExpiry)`.

---

### MEDIUM-3 — `assessRegime()` Conflates Expansion and Cooling

**File:** `oracle-node/src/index.ts`, lines 83–95  
**Severity:** MEDIUM

```typescript
const expanding = signals.filter(s => s.direction === 'expansion').length;
const cooling   = signals.filter(s => s.direction === 'cooling').length;
const stressed  = expanding + cooling;

if (stressed >= 3) {
    return { regime: Regime.ENTER, ... };
```

3 sectors simultaneously cooling (market crash / pullback) is treated the same as 3 sectors expanding (bullish breakout) → both produce `ENTER` signal. This is likely wrong. A system-wide cooling event is a risk-off scenario, not a trade entry.

**Fix:** Separate expansion and cooling logic. ENTER should probably only fire on coordinated expansion (or user-configurable). Add a `direction` field to the regime output so subscribers can distinguish the regime type.

---

### MEDIUM-4 — `fetchSectorSignals()` Silently Returns "Stable" on All API Failures

**File:** `oracle-node/src/index.ts`, lines 51–77  
**Severity:** MEDIUM

```typescript
} catch { signals.push({ sector: 'routing_aggregation', direction: 'stable', notes: 'Data unavailable' }); }
```

If DexScreener, Jito, and other APIs are all down, the oracle submits 6× STABLE → STAND_DOWN regime to the chain. This is a "fail safe to stable" behavior, which hides outages and can mask real events if the data source is temporarily unreliable.

Additionally, sectors 3–6 in the direct-fetch fallback are hardcoded placeholders:
```typescript
// oracle-node/src/index.ts:75-78
const remaining = ['rpc_data_infrastructure', 'perpetuals_infrastructure', 'wallet_execution_infrastructure', 'developer_tooling'];
for (const sector of remaining) {
    signals.push({ sector, direction: 'stable', notes: 'Fetched via oracle node direct pull' });
}
```

These sectors never carry real data in fallback mode.

**Fix:** Track API fetch failures per sector. If a data source is unavailable, skip the submission cycle (don't publish stale/absent data as if it were real). Log and alert on consecutive failures.

---

### MEDIUM-5 — Error Message Leakage in API Responses

**File:** `api/src/server.ts`, lines 80, 102, 114, 126, 136  
**Severity:** MEDIUM

```typescript
} catch (err: any) {
    res.status(500).json({ error: err.message });
}
```

Raw ethers.js error messages can expose: RPC endpoint URLs, contract revert reasons with internal contract state, stack traces, and environment details. This is an information disclosure risk.

**Fix:** Log the full error server-side. Return a generic user-facing message: `{ error: "Contract call failed", code: "CONTRACT_ERROR" }`.

---

### MEDIUM-6 — Concurrent Write Race Condition on `feedback.json`

**File:** `api/src/server.ts`, lines 175–184  
**Severity:** MEDIUM

Two concurrent `POST /feedback` requests will both read the same stale file (before either write completes), both append their item at index `log.length`, producing the same `feedbackId`, and then race to overwrite — one write silently lost.

**Fix:** Implement a mutex/write lock (e.g., `proper-lockfile` npm package), or switch to SQLite as mentioned in HIGH-4.

---

### MEDIUM-7 — No Input Validation on Feedback Category/SectorId in API

**File:** `api/src/server.ts`, lines 173–186  
**Severity:** MEDIUM

The API accepts any `category` string and `sectorId` number without validation:

```typescript
const { roundId = 0, category, sectorId = 255, details, suggestedFix = '', submitterAddress } = req.body;
// category is not validated
// sectorId is not range-checked (should be 0-5 or 255)
```

The oracle node handles invalid categories with a fallback:
```typescript
CATEGORIES[f.category as keyof typeof CATEGORIES] ?? 5
```
But invalid data still pollutes the feedback log. A sectorId of `9999` would be submitted on-chain where the contract has no explicit check (FeedbackRegistry accepts any uint8).

**Fix:** Validate `category` against enum values and `sectorId` against 0–5 or 255 before writing to file.

---

### MEDIUM-8 — `getTopFeedback()` O(n²) Bubble Sort Is a Gas DoS Vector

**File:** `contracts/FeedbackRegistry.sol`, lines 76–95  
**Severity:** MEDIUM

```solidity
// Bubble sort — O(n²)
for (uint256 i = 0; i < all.length; i++) {
    for (uint256 j = i + 1; j < all.length; j++) {
        if (all[j].upvotes > all[i].upvotes) {
```

This loads ALL feedback into memory and performs a bubble sort on-chain. With enough feedback items (e.g., 500+ after spam), this call will hit the block gas limit and permanently revert. `getTopFeedback()` becomes permanently unavailable.

**Fix:** Move sorting off-chain. Return feedback items in storage order and let the API/client sort. Or use a doubly-linked list with an insertion-sort structure to maintain sorted order on-write. At minimum, add a hard cap: `require(_feedbackCount <= MAX_FEEDBACK, "Feedback limit reached")`.

---

### LOW-1 — No Transaction Retry Logic; Silent Skip on Failure

**File:** `oracle-node/src/index.ts`, lines 125–130  
**Severity:** LOW

```typescript
} catch (err: any) {
    console.error('[oracle-node] Cycle error:', err.message);
}
```

If `submitToChain()` throws (network timeout, nonce issue, insufficient gas), the entire cycle is silently skipped. There's no retry, no alerting, and no record that a submission was attempted. The next cycle (6 hours later) will try again from scratch.

**Fix:** Implement exponential backoff with 3 retries per cycle. Distinguish between transient errors (RPC timeout → retry) and permanent errors (contract revert → skip + alert).

---

### LOW-2 — No Pre-Submission Balance Check

**File:** `oracle-node/src/index.ts`  
**Severity:** LOW

The oracle wallet balance is checked once at startup. There's no pre-flight balance check before each `submitRound()` call. If gas costs are higher than expected and balance drops to zero between cycles, submissions fail silently (caught by the catch block).

**Fix:** Add minimum balance check at the start of `submitCycle()`. If balance < `minBalanceThreshold`, skip submission and alert.

---

### LOW-3 — Sectors 3–6 Return Placeholder Data in Fallback Mode

**File:** `oracle-node/src/index.ts`, lines 74–78  
**Severity:** LOW

The direct-fetch fallback path (used when the local sector monitor isn't running) only has real implementations for sectors 0 (DexScreener) and 1 (Jito MEV). Sectors 2–5 always return:
```typescript
{ sector, direction: 'stable', notes: 'Fetched via oracle node direct pull' }
```
This is misleading — it implies data was fetched when it was not.

---

### LOW-4 — MCP Server Does Not Sanitize `sector` Parameter Before URL Construction

**File:** `mcp/src/server.ts`, lines 85–89  
**Severity:** LOW

```typescript
if (args?.sector) {
    const { data } = await axios.get(`${API_BASE}/signals/${args.sector}`, { timeout: 10_000 });
```

The `sector` value from LLM tool arguments is used directly in URL construction. A malicious or confused LLM could supply `../regime` or `mev_transaction_inclusion/../../../etc` as the sector, hitting unintended API paths. While this can't reach the filesystem (it's a URL, not a file path), it could hit unintended API endpoints on the same server.

**Fix:** Validate `args.sector` against the known enum before constructing the URL.

---

### LOW-5 — MCP Stdin Buffer Grows Unboundedly on Malformed Input

**File:** `mcp/src/server.ts`, lines 105–117  
**Severity:** LOW

```typescript
process.stdin.on('data', async (chunk: string) => {
    buffer += chunk; // grows without bound
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
```

If a client sends a stream of data without newlines (malformed or adversarial), `buffer` will grow until the process runs out of memory and crashes.

**Fix:** Add a max buffer size check: if `buffer.length > MAX_BUFFER_BYTES`, clear the buffer and emit a parse error.

---

### INFO-1 — CORS Is Intentionally Wide Open

**File:** `api/src/server.ts`, lines 16–22  
**Severity:** INFO

```typescript
res.setHeader('Access-Control-Allow-Origin', '*');
```

Comment says intentional for agent access. Acceptable for a public read API. Note that browser-based DeFi frontends calling this API should be aware their users' interactions (including which subscriptions they have) are not protected.

---

### INFO-2 — `startedAt` Returns Same Value as `updatedAt` in Chainlink Interface

**File:** `contracts/SignalOracle.sol`, lines 200–209  
**Severity:** INFO

```solidity
return (
    uint80(_latestRoundId),
    int256(uint256(r.regime)),
    r.updatedAt,   // startedAt = updatedAt (incorrect semantically)
    r.updatedAt,
    uint80(_latestRoundId)
);
```

Chainlink's `startedAt` should represent when the round started (i.e., when data collection began). Protocols that check the delta between `startedAt` and `updatedAt` as a staleness indicator will always get 0. This is semantically incorrect though not a security issue.

---

### INFO-3 — No Two-Step Ownership Transfer

**File:** `contracts/SignalOracle.sol`  
**Severity:** INFO

The contract uses a simple `owner` variable with direct assignment (`owner = msg.sender` in constructor). There's no `transferOwnership` / `acceptOwnership` pattern. A typo in `setOracleNode` or a future `transferOwnership` could permanently lock admin access.

**Fix:** Implement OpenZeppelin's `Ownable2Step`.

---

### INFO-4 — Hardcoded Chain ID May Be Wrong for Testnet Deploy

**File:** `api/src/server.ts`, line 30  
**Severity:** INFO

```typescript
const ORACLE_CHAIN_ID = 41454;
```

This is hardcoded as Monad Mainnet. The README says the next step is testnet deploy. If Monad testnet uses a different chain ID, the API will report incorrect chain info. Should be derived from `process.env.CHAIN_ID` or fetched from the provider.

---

## Summary Table

| ID | Severity | Component | Issue |
|----|----------|-----------|-------|
| CRITICAL-1 | CRITICAL | API | Subscription model broken at API layer — `msg.sender` is address(0) for API reads |
| CRITICAL-2 | CRITICAL | Architecture | Single oracle node with full trust — one key compromise = system compromise |
| HIGH-1 | HIGH | API | No rate limiting on `/feedback` POST — wallet drain + disk exhaustion vector |
| HIGH-2 | HIGH | Contract | No upgrade path — bugs are permanent post-deployment |
| HIGH-3 | HIGH | Oracle Node | Wallet depletion causes silent oracle freeze with no alerting |
| HIGH-4 | HIGH | API/Oracle | `feedback.json` is non-crash-safe; concurrent write race; no recovery |
| HIGH-5 | HIGH | Contract | `withdraw()` uses `.transfer()` — fails if owner is a smart wallet |
| HIGH-6 | HIGH | API | `checkAccess()` is dead code; premium endpoint access gates are non-existent |
| MEDIUM-1 | MEDIUM | Contract | Excess ETH not refunded in `subscribe()` |
| MEDIUM-2 | MEDIUM | Contract | Missing events for `setSubscriptionPrice()` and `extendPublicTrial()` |
| MEDIUM-3 | MEDIUM | Oracle Node | `assessRegime()` treats cooling and expansion identically — 3× cooling → ENTER |
| MEDIUM-4 | MEDIUM | Oracle Node | API failures silently produce STABLE; sectors 3–6 always placeholder |
| MEDIUM-5 | MEDIUM | API | Raw error messages leaked in 500 responses |
| MEDIUM-6 | MEDIUM | API | Concurrent write race on `feedback.json` — silent data loss |
| MEDIUM-7 | MEDIUM | API | No validation of `category` or `sectorId` in feedback endpoint |
| MEDIUM-8 | MEDIUM | Contract | `getTopFeedback()` O(n²) bubble sort — permanent DoS at scale |
| LOW-1 | LOW | Oracle Node | No tx retry logic; failed cycles silently skipped |
| LOW-2 | LOW | Oracle Node | No pre-submission balance check per cycle |
| LOW-3 | LOW | Oracle Node | Sectors 3–6 return placeholder in fallback mode |
| LOW-4 | LOW | MCP | `sector` param not validated before URL construction |
| LOW-5 | LOW | MCP | stdin buffer grows unboundedly on malformed input |
| INFO-1 | INFO | API | CORS `*` is intentional but worth noting |
| INFO-2 | INFO | Contract | `startedAt` equals `updatedAt` in Chainlink interface |
| INFO-3 | INFO | Contract | No two-step ownership transfer |
| INFO-4 | INFO | API | Chain ID hardcoded; will be wrong on testnet |

---

## Priority Fixes Before Testnet Deploy

1. **CRITICAL-1:** Fix the API subscription model — pass subscriber address in header and check `hasAccess(address)` on-chain before serving premium endpoints.
2. **HIGH-5:** Change `withdraw()` to use `.call{value:}` pattern.
3. **MEDIUM-8:** Remove or cap `getTopFeedback()` on-chain sort — gas DoS risk.
4. **HIGH-1:** Add rate limiting to `/feedback` endpoint.
5. **MEDIUM-1:** Refund excess payment in `subscribe()`.
6. **MEDIUM-2:** Add missing events.
7. **HIGH-4:** Add crash-safe JSON write (atomic rename) at minimum; migrate to SQLite before mainnet.
8. **MEDIUM-3:** Fix `assessRegime()` to distinguish expansion vs cooling regime types.
9. **HIGH-3:** Add balance monitoring and alerts.
10. **CRITICAL-2:** Document the trust model explicitly; plan multi-sig oracle aggregation for mainnet.

---

## Potential Upgrades (Beyond Security)

1. **Multi-oracle aggregation:** M-of-N signatures from independent oracle nodes before a round is finalized. This is the most impactful resilience improvement.
2. **Data freshness guard in contract:** Add `require(block.timestamp - _rounds[_latestRoundId].updatedAt < MAX_STALENESS, "Oracle stale")` to view functions.
3. **Proxy upgrade pattern (UUPS):** Enable post-deployment bug fixes without losing subscriber state.
4. **Two-step ownership (Ownable2Step):** Prevents accidental ownership loss.
5. **Subscription NFT/transferable:** Allow subscriptions to be held in wallet and potentially traded, enabling a secondary market.
6. **Historical signal compression:** Storing full string data on-chain per round will become expensive. Consider emitting strings as events (cheaper) and only storing summary hashes on-chain.
7. **SQLite for feedback:** Replace `feedback.json` with better-sqlite3 for crash safety and concurrent access.
8. **Health endpoint on oracle node:** Expose HTTP endpoint showing last submission time, current balance, and recent error count for monitoring.
9. **Regime direction distinction:** Separate EXPANSION-driven ENTER from COOLING-driven ENTER at the contract level.
10. **Per-address feedback cooldown:** Add `mapping(address => uint256) public lastFeedbackTime` with 1-hour cooldown in `FeedbackRegistry`.

---

*Generated by Savannah Moss (OpenClaw AI). Not a substitute for a professional smart contract audit before mainnet deployment. Recommend engaging a dedicated security firm (Trail of Bits, OpenZeppelin, Halborn) for the contract layer prior to mainnet launch.*
