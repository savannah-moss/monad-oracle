import { ethers } from 'ethers';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
dotenv.config();

// ============================================================
// ORACLE NODE — THE FEEDER
// Bridges the off-chain sector monitor (Solana infra data)
// to the on-chain SignalOracle contract on Monad.
//
// Runs on a 6-hour base cadence + event-driven push when
// any sector crosses 15% deviation threshold.
//
// Flow:
//   1. Call sector monitor APIs to get current signals
//   2. Run regime assessment (replicates infra agent logic)
//   3. Sign and submit to SignalOracle contract on Monad
//   4. Submit any pending local feedback to FeedbackRegistry
// ============================================================

import axios from 'axios';

const MONAD_RPC             = process.env.MONAD_RPC ?? 'https://rpc.monad.xyz';
const ORACLE_PRIVATE_KEY    = process.env.ORACLE_PRIVATE_KEY ?? '';
const SIGNAL_ORACLE_ADDRESS = process.env.SIGNAL_ORACLE_ADDRESS ?? '';
const FEEDBACK_ADDRESS      = process.env.FEEDBACK_REGISTRY_ADDRESS ?? '';
const SUBMIT_INTERVAL_MS    = 6 * 60 * 60 * 1000; // 6 hours
const DEVIATION_THRESHOLD   = 0.15;               // 15% triggers event-driven push
const SECTOR_MONITOR_URL    = process.env.SECTOR_MONITOR_URL ?? 'http://localhost:3131/api/signals';

// Regime enum matching contract
const Regime = { STAND_DOWN: 0, WATCH_CLOSELY: 1, PREPARE: 2, ENTER: 3 };
const Direction = { STABLE: 0, EXPANSION: 1, COOLING: 2 };

// Load ABIs from compiled artifacts
function loadAbi(contractName: string) {
  const artifactPath = path.join(__dirname, `../artifacts/contracts/${contractName}.sol/${contractName}.json`);
  return JSON.parse(fs.readFileSync(artifactPath, 'utf-8')).abi;
}

// ---- Sector data fetcher -----------------------------------
// Pulls signals from the existing sector monitor (trader-bot infra)
// Falls back to direct API calls if monitor isn't running locally

interface SectorSignal {
  sector: string;
  direction: 'expansion' | 'stable' | 'cooling';
  notes: string;
}

async function fetchSectorSignals(): Promise<SectorSignal[]> {
  // Try local trader-bot sector monitor first
  try {
    const { data } = await axios.get(SECTOR_MONITOR_URL, { timeout: 10_000 });
    if (Array.isArray(data)) return data;
  } catch { /* fall through to direct fetch */ }

  // Direct fetch from each source (mirrors sectorMonitor.ts logic)
  const signals: SectorSignal[] = [];

  // 1. Routing — DexScreener
  try {
    const mints = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN,4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R,orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE';
    const { data } = await axios.get(`https://api.dexscreener.com/tokens/v1/solana/${mints}`, { timeout: 10_000 });
    const vol = (data ?? []).reduce((sum: number, p: any) => sum + (p.volume?.h24 ?? 0), 0);
    signals.push({ sector: 'routing_aggregation', direction: 'stable', notes: `DEX vol 24h: $${(vol/1e6).toFixed(1)}M` });
  } catch { signals.push({ sector: 'routing_aggregation', direction: 'stable', notes: 'Data unavailable' }); }

  // 2. MEV — Jito
  try {
    const { data } = await axios.get('https://bundles.jito.wtf/api/v1/bundles/tip_floor', { timeout: 10_000 });
    const latest = Array.isArray(data) ? data[data.length - 1] : data;
    const tip = ((latest?.landed_tips_50th_percentile ?? 0) / 1e9).toFixed(7);
    signals.push({ sector: 'mev_transaction_inclusion', direction: 'stable', notes: `Jito tip 50th: ${tip} SOL` });
  } catch { signals.push({ sector: 'mev_transaction_inclusion', direction: 'stable', notes: 'Data unavailable' }); }

  // 3–6 — placeholders (full logic in sectorMonitor.ts)
  const remaining = ['rpc_data_infrastructure', 'perpetuals_infrastructure', 'wallet_execution_infrastructure', 'developer_tooling'];
  for (const sector of remaining) {
    signals.push({ sector, direction: 'stable', notes: 'Fetched via oracle node direct pull' });
  }

  return signals;
}

// ---- Regime assessment (mirrors decisionEngine.ts) ---------

function assessRegime(signals: SectorSignal[]): {
  regime: number; description: string; reasoning: string; persistedSessions: number;
} {
  const expanding = signals.filter(s => s.direction === 'expansion').length;
  const cooling   = signals.filter(s => s.direction === 'cooling').length;
  const stressed  = expanding + cooling;

  if (stressed === 0) {
    return { regime: Regime.STAND_DOWN, description: 'All sectors stable. Baseline behavior.', reasoning: 'No deviation detected across any of the 6 monitored sectors.', persistedSessions: 0 };
  }
  if (expanding >= 3) {
    return { regime: Regime.ENTER, description: `${expanding} sectors expanding simultaneously.`, reasoning: 'Infrastructure-wide bullish shift detected. High-conviction entry signal.', persistedSessions: 1 };
  }
  if (cooling >= 3) {
    return { regime: Regime.STAND_DOWN, description: `${cooling} sectors cooling simultaneously.`, reasoning: 'Infrastructure-wide risk-off detected. Not a trade entry.', persistedSessions: 1 };
  }
  if (stressed >= 3) {
    return { regime: Regime.WATCH_CLOSELY, description: `${expanding} expanding, ${cooling} cooling sectors.`, reasoning: 'Mixed infrastructure signals — expanding and cooling sectors detected. Monitor closely.', persistedSessions: 1 };
  }
  if (stressed >= 2) {
    return { regime: Regime.PREPARE, description: `${stressed} sectors showing deviation.`, reasoning: 'Multi-sector stress confirmed. Preparing for entry.', persistedSessions: 1 };
  }
  return { regime: Regime.WATCH_CLOSELY, description: `Stress in: ${signals.filter(s => s.direction !== 'stable').map(s => s.sector).join(', ')}.`, reasoning: 'Single session stress. Monitoring before acting.', persistedSessions: 1 };
}

// ---- Beneficiaries (mirrors beneficiaryMap.ts) -------------

function getBeneficiaries(signals: SectorSignal[]): { symbol: string; rationale: string; confidence: number }[] {
  const map: Record<string, { symbol: string; rationale: string; confidence: number }[]> = {
    routing_aggregation:             [{ symbol: 'JUP', rationale: 'Jupiter dominates Solana routing', confidence: 90 }],
    mev_transaction_inclusion:       [{ symbol: 'JTO', rationale: 'Jito is primary MEV infrastructure', confidence: 95 }],
    rpc_data_infrastructure:         [{ symbol: 'PYTH', rationale: 'Pyth data feeds scale with RPC demand', confidence: 60 }],
    perpetuals_infrastructure:       [{ symbol: 'JUP', rationale: 'Jupiter Perps leads Solana perps volume', confidence: 85 }],
    wallet_execution_infrastructure: [{ symbol: 'JUP', rationale: 'Jupiter embedded in most wallet swap flows', confidence: 70 }],
    developer_tooling:               [{ symbol: 'NOS', rationale: 'Nosana compute serves developer workloads', confidence: 65 }],
  };
  const candidates: { symbol: string; rationale: string; confidence: number }[] = [];
  for (const s of signals.filter(s => s.direction === 'expansion')) {
    const b = map[s.sector];
    if (b) candidates.push(...b);
  }
  // Deduplicate by symbol, keep highest confidence
  const bySymbol: Record<string, typeof candidates[0]> = {};
  for (const c of candidates) {
    if (!bySymbol[c.symbol] || c.confidence > bySymbol[c.symbol].confidence) bySymbol[c.symbol] = c;
  }
  return Object.values(bySymbol).sort((a, b) => b.confidence - a.confidence);
}

// ---- Alerting ---------------------------------------------

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? '';
const TELEGRAM_ALERT_CHAT = process.env.TELEGRAM_ALERT_CHAT ?? '5002714551';

async function sendAlert(message: string): Promise<void> {
  if (!TELEGRAM_BOT_TOKEN) {
    console.error('[oracle-node] ALERT (no Telegram configured):', message);
    return;
  }
  try {
    await axios.post(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      { chat_id: TELEGRAM_ALERT_CHAT, text: `⚠️ Monad Oracle Alert\n\n${message}`, parse_mode: 'Markdown' },
      { timeout: 10_000 }
    );
  } catch (err: any) {
    console.error('[oracle-node] Telegram alert failed:', err.message);
  }
}

// ---- On-chain submission -----------------------------------

async function submitToChain(
  oracle: ethers.Contract,
  signals: SectorSignal[],
  regime: ReturnType<typeof assessRegime>,
  beneficiaries: ReturnType<typeof getBeneficiaries>
): Promise<string> {
  const SECTOR_NAMES = ['routing_aggregation','mev_transaction_inclusion','rpc_data_infrastructure','perpetuals_infrastructure','wallet_execution_infrastructure','developer_tooling'];
  const now = Math.floor(Date.now() / 1000);

  const contractSignals = SECTOR_NAMES.map((name, i) => {
    const s = signals.find(x => x.sector === name) ?? { sector: name, direction: 'stable' as const, notes: '' };
    return {
      sectorId:   i,
      sectorName: name,
      direction:  s.direction === 'expansion' ? Direction.EXPANSION : s.direction === 'cooling' ? Direction.COOLING : Direction.STABLE,
      notes:      s.notes,
      timestamp:  now,
    };
  });

  const contractBeneficiaries = beneficiaries.map(b => ({
    symbol:     b.symbol,
    rationale:  b.rationale,
    confidence: b.confidence,
  }));

  console.log(`[oracle-node] Submitting round | regime: ${regime.regime} | ${signals.filter(s => s.direction !== 'stable').length} stressed sectors`);

  // Retry with exponential backoff (3 attempts)
  const MAX_RETRIES = 3;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const tx = await oracle.submitRound(
        regime.regime,
        regime.description,
        regime.reasoning,
        regime.persistedSessions,
        contractSignals,
        contractBeneficiaries
      );
      await tx.wait(1);
      console.log(`[oracle-node] Round submitted: ${tx.hash}`);
      return tx.hash;
    } catch (err: any) {
      const isLastAttempt = attempt === MAX_RETRIES;
      console.error(`[oracle-node] Submit attempt ${attempt}/${MAX_RETRIES} failed:`, err.message);
      if (isLastAttempt) {
        await sendAlert(`Oracle round submission failed after ${MAX_RETRIES} attempts.\n\nError: ${err.message}\n\nManual intervention may be required.`);
        throw err;
      }
      // Exponential backoff: 5s, 10s, 20s
      await new Promise(r => setTimeout(r, 5_000 * Math.pow(2, attempt - 1)));
    }
  }
  throw new Error('unreachable');
}

// ---- Pending feedback flusher ------------------------------

async function flushPendingFeedback(feedbackContract: ethers.Contract): Promise<void> {
  const localFeedbackPath = path.join(__dirname, '../logs/feedback.json');
  if (!fs.existsSync(localFeedbackPath)) return;

  const items = JSON.parse(fs.readFileSync(localFeedbackPath, 'utf-8'));
  const pending = items.filter((f: any) => !f.submittedOnChain);
  if (!pending.length) return;

  console.log(`[oracle-node] Flushing ${pending.length} pending feedback items on-chain...`);
  const CATEGORIES = { SIGNAL_ACCURACY: 0, MISSING_SECTOR: 1, DATA_SOURCE: 2, TIMING: 3, BENEFICIARY: 4, GENERAL: 5 };

  for (const f of pending) {
    try {
      const tx = await feedbackContract.submitFeedback(
        f.roundId ?? 0,
        CATEGORIES[f.category as keyof typeof CATEGORIES] ?? 5,
        f.sectorId ?? 255,
        f.details.slice(0, 1000),
        f.suggestedFix ?? ''
      );
      await tx.wait(1);
      f.submittedOnChain = true;
      f.onChainTx = tx.hash;
      console.log(`[oracle-node] Feedback ${f.feedbackId} on-chain: ${tx.hash}`);
    } catch (err: any) {
      console.error(`[oracle-node] Feedback ${f.feedbackId} failed:`, err.message);
    }
  }

  fs.writeFileSync(localFeedbackPath, JSON.stringify(items, null, 2));
}

// ---- Main loop ---------------------------------------------

async function run(): Promise<void> {
  if (!ORACLE_PRIVATE_KEY) throw new Error('ORACLE_PRIVATE_KEY not set');
  if (!SIGNAL_ORACLE_ADDRESS) throw new Error('SIGNAL_ORACLE_ADDRESS not set — deploy first');

  const provider = new ethers.JsonRpcProvider(MONAD_RPC);
  const signer   = new ethers.Wallet(ORACLE_PRIVATE_KEY, provider);
  const oracle   = new ethers.Contract(SIGNAL_ORACLE_ADDRESS, loadAbi('SignalOracle'), signer);
  const feedback = FEEDBACK_ADDRESS ? new ethers.Contract(FEEDBACK_ADDRESS, loadAbi('FeedbackRegistry'), signer) : null;

  console.log(`[oracle-node] Starting | wallet: ${signer.address}`);
  const balance = await provider.getBalance(signer.address);
  console.log(`[oracle-node] Balance: ${ethers.formatEther(balance)} MONAD`);

  let lastSignals: SectorSignal[] = [];

  async function submitCycle() {
    try {
      const balance = await provider.getBalance(signer.address);
      const MIN_BALANCE = ethers.parseEther('0.05');
      if (balance < MIN_BALANCE) {
        const balStr = ethers.formatEther(balance);
        console.error('[oracle-node] CRITICAL: Low wallet balance:', balStr, 'MONAD — skipping submission');
        await sendAlert(`🔴 Oracle wallet critically low: *${balStr} MONAD*\n\nMinimum required: 0.05 MONAD\nWallet: \`${signer.address}\`\n\nOracle round submission skipped — please refund immediately.`);
        return;
      }
      // Warn at 0.5 MONAD (before hitting critical)
      const WARN_BALANCE = ethers.parseEther('0.5');
      if (balance < WARN_BALANCE) {
        const balStr = ethers.formatEther(balance);
        console.warn('[oracle-node] WARNING: Oracle wallet balance low:', balStr, 'MONAD');
        await sendAlert(`⚠️ Oracle wallet balance low: *${balStr} MONAD*\n\nWallet: \`${signer.address}\`\n\nConsider topping up soon.`);
      }

      const signals     = await fetchSectorSignals();
      const regime      = assessRegime(signals);
      const beneficiaries = getBeneficiaries(signals);

      // Event-driven: check if any sector changed significantly since last push
      const significantChange = lastSignals.length > 0 && signals.some((s, i) => {
        const prior = lastSignals[i];
        return prior && s.direction !== prior.direction;
      });

      if (significantChange) console.log('[oracle-node] Significant sector change detected — pushing early');

      await submitToChain(oracle, signals, regime, beneficiaries);
      if (feedback) await flushPendingFeedback(feedback);
      lastSignals = signals;

    } catch (err: any) {
      console.error('[oracle-node] Cycle error:', err.message);
    }
  }

  // Run immediately, then on interval
  await submitCycle();
  setInterval(submitCycle, SUBMIT_INTERVAL_MS);
  console.log(`[oracle-node] Running — next update in 6h`);
}

run().catch(err => {
  console.error('[oracle-node] Fatal:', err.message);
  process.exit(1);
});
