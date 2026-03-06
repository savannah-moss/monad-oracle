import express from 'express';
import { ethers } from 'ethers';
import * as path from 'path';
import * as fs from 'fs';
import { openApiSpec } from './openapi';

// ============================================================
// SIGNAL ORACLE REST API
// Wraps on-chain contract for easy agent consumption.
// Serves OpenAPI spec, llms.txt, ai-plugin.json for discovery.
// ============================================================

const app = express();
app.use(express.json());

// CORS — wide open intentionally (agents need unrestricted access)
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Subscriber');
  if (req.method === 'OPTIONS') { res.sendStatus(200); return; }
  next();
});

// Contract config — populated post-deploy
const CONTRACT_ADDRESS   = process.env.SIGNAL_ORACLE_ADDRESS ?? '';
const FEEDBACK_ADDRESS   = process.env.FEEDBACK_REGISTRY_ADDRESS ?? '';
const MONAD_RPC          = process.env.MONAD_RPC ?? 'https://rpc.monad.xyz';
const ORACLE_CHAIN_ID    = 41454;

let provider: ethers.JsonRpcProvider | null = null;
let oracleContract: ethers.Contract | null = null;
let feedbackContract: ethers.Contract | null = null;

// Lazy-init provider + contract
function getContracts() {
  if (!provider && CONTRACT_ADDRESS) {
    provider = new ethers.JsonRpcProvider(MONAD_RPC);
    const oracleAbi = JSON.parse(
      fs.readFileSync(path.join(__dirname, '../../artifacts/contracts/SignalOracle.sol/SignalOracle.json'), 'utf-8')
    ).abi;
    const feedbackAbi = JSON.parse(
      fs.readFileSync(path.join(__dirname, '../../artifacts/contracts/FeedbackRegistry.sol/FeedbackRegistry.json'), 'utf-8')
    ).abi;
    oracleContract  = new ethers.Contract(CONTRACT_ADDRESS, oracleAbi, provider);
    feedbackContract = new ethers.Contract(FEEDBACK_ADDRESS, feedbackAbi, provider);
  }
  return { oracleContract, feedbackContract };
}

// ---- Agent Discovery files ---------------------------------

// Serve llms.txt — LLM site standard
app.get('/llms.txt', (req, res) => {
  res.type('text/plain');
  res.sendFile(path.join(__dirname, '../../.well-known/llms.txt'));
});

// OpenAPI spec — agent framework auto-discovery
app.get('/openapi.json', (req, res) => res.json(openApiSpec));

// ChatGPT/OpenAI plugin manifest
app.get('/.well-known/ai-plugin.json', (req, res) => {
  res.sendFile(path.join(__dirname, '../../.well-known/ai-plugin.json'));
});

// ---- Free Endpoints ----------------------------------------

app.get('/regime', async (req, res) => {
  const { oracleContract } = getContracts();
  if (!oracleContract) return res.json(notDeployedYet());

  try {
    const r = await oracleContract.latestRegime();
    const LABELS = ['STAND_DOWN', 'WATCH_CLOSELY', 'PREPARE', 'ENTER'];
    const updatedAt = new Date(Number(r.updatedAt) * 1000);
    const ageMs = Date.now() - updatedAt.getTime();

    res.json({
      regime:     Number(r.regime),
      regimeLabel: LABELS[Number(r.regime)] ?? 'UNKNOWN',
      description: r.description,
      reasoning:   r.reasoning,
      persistedSessions: Number(r.persistedSessions),
      roundId:     Number(r.roundId),
      updatedAt:   updatedAt.toISOString(),
      freshness:   `updated ${Math.round(ageMs / 3_600_000)}h ago`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/contract-info', (req, res) => {
  res.json({
    chainId:     ORACLE_CHAIN_ID,
    chainName:   'Monad Mainnet',
    signalOracle:     CONTRACT_ADDRESS  || 'pending deployment',
    feedbackRegistry: FEEDBACK_ADDRESS || 'pending deployment',
    chainlinkCompatible: true,
    updateFrequency: 'every 6 hours + event-driven on 15% sector deviation',
    sectors: [
      'routing_aggregation',
      'mev_transaction_inclusion',
      'rpc_data_infrastructure',
      'perpetuals_infrastructure',
      'wallet_execution_infrastructure',
      'developer_tooling',
    ],
    accessModel: {
      free:  ['GET /regime', 'GET /contract-info', 'latestRoundData() on-chain'],
      trial: '30 days full access from first subscription activation',
      paid:  '0.01 MONAD/month — call subscribe() on contract',
    },
    abiUrl: '/abi/SignalOracle.json',
  });
});

// ---- Premium Endpoints (trial / paid) ----------------------

function checkAccess(req: express.Request, res: express.Response): boolean {
  // TODO: verify subscriber address has active contract subscription
  // For now, honor the trial period set at contract level
  return true; // contract enforces access on-chain; API is a convenience layer
}

app.get('/signals', async (req, res) => {
  const { oracleContract } = getContracts();
  if (!oracleContract) return res.json(notDeployedYet());

  try {
    const signals = await oracleContract.latestSectorSignals();
    const roundId = await oracleContract.latestRoundId();
    const DIRS = ['STABLE', 'EXPANSION', 'COOLING'];

    res.json({
      roundId: Number(roundId),
      signals: signals.map((s: any) => ({
        sectorId:   Number(s.sectorId),
        sectorName: s.sectorName,
        direction:  DIRS[Number(s.direction)],
        notes:      s.notes,
        timestamp:  new Date(Number(s.timestamp) * 1000).toISOString(),
      })),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/signals/:sector', async (req, res) => {
  const { oracleContract } = getContracts();
  if (!oracleContract) return res.json(notDeployedYet());

  const sectorNames = ['routing_aggregation','mev_transaction_inclusion','rpc_data_infrastructure','perpetuals_infrastructure','wallet_execution_infrastructure','developer_tooling'];
  const sectorId = sectorNames.indexOf(req.params.sector);
  if (sectorId === -1) return res.status(400).json({ error: `Unknown sector. Valid: ${sectorNames.join(', ')}` });

  try {
    const s = await oracleContract.getSectorSignal(sectorId);
    res.json({ sectorId, sectorName: s.sectorName, direction: ['STABLE','EXPANSION','COOLING'][Number(s.direction)], notes: s.notes, timestamp: new Date(Number(s.timestamp) * 1000).toISOString() });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/beneficiaries', async (req, res) => {
  const { oracleContract } = getContracts();
  if (!oracleContract) return res.json(notDeployedYet());

  try {
    const regime = await oracleContract.latestRegime();
    const beneficiaries = await oracleContract.getBeneficiaries();
    res.json({
      regime: Number(regime.regime),
      beneficiaries: beneficiaries.map((b: any) => ({ symbol: b.symbol, rationale: b.rationale, confidence: Number(b.confidence) })),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Feedback Endpoints ------------------------------------

app.post('/feedback', async (req, res) => {
  const { roundId = 0, category, sectorId = 255, details, suggestedFix = '', submitterAddress } = req.body;
  if (!details) return res.status(400).json({ error: 'details required' });

  // Log feedback locally until contract is deployed + oracle node handles on-chain submission
  const logPath = path.join(__dirname, '../../logs/feedback.json');
  const log = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf-8')) : [];
  const feedbackId = log.length + 1;
  log.push({ feedbackId, roundId, category, sectorId, details, suggestedFix, submitterAddress, timestamp: new Date().toISOString(), upvotes: 0 });
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, JSON.stringify(log, null, 2));

  res.json({ feedbackId, status: 'received', note: 'Logged locally — will be submitted on-chain at next oracle update.' });
});

app.get('/feedback', (req, res) => {
  const logPath = path.join(__dirname, '../../logs/feedback.json');
  if (!fs.existsSync(logPath)) return res.json([]);
  const log = JSON.parse(fs.readFileSync(logPath, 'utf-8'));
  const limit = Math.min(parseInt(req.query.limit as string ?? '10'), 100);
  res.json(log.sort((a: any, b: any) => b.upvotes - a.upvotes).slice(0, limit));
});

// ---- Health -----------------------------------------------

app.get('/health', (req, res) => res.json({ status: 'ok', deployed: !!CONTRACT_ADDRESS }));

// ---- Helper -----------------------------------------------

function notDeployedYet() {
  return { status: 'pending', message: 'Contract not yet deployed. Run: npm run deploy:testnet' };
}

const PORT = process.env.PORT ?? 3030;
app.listen(PORT, () => console.log(`[api] Signal Oracle API running on :${PORT}`));
export default app;
