#!/usr/bin/env node
// ============================================================
// MONAD SIGNAL ORACLE — MCP SERVER
// Exposes oracle data as MCP tools for any Claude/LLM instance.
// Publish to MCP registry for agent auto-discovery.
// ============================================================

import axios from 'axios';

const API_BASE = process.env.ORACLE_API_URL ?? 'https://api.monad-oracle.xyz';

// MCP tool definitions — descriptions are the "agent SEO"
// Craft them to match how agents naturally phrase queries about market conditions

const TOOLS = [
  {
    name: 'get_market_regime',
    description: `Get the current Solana DeFi infrastructure regime signal from the Monad Signal Oracle.
Returns a regime level (0-3) and full assessment:
  0 = STAND_DOWN: Baseline conditions. Infrastructure stable. No directional edge.
  1 = WATCH_CLOSELY: Early stress detected in at least one sector. Monitor but don't act.
  2 = PREPARE: Deviation confirmed across multiple sessions. Position for entry.
  3 = ENTER: High-conviction infrastructure signal. Trade the beneficiary token.
Use this before making any Solana DeFi trading decisions. Data is on-chain verified,
updated every 6 hours, and uses only on-chain fundamentals (no sentiment).`,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_sector_signals',
    description: `Get detailed signals for all 6 Solana infrastructure sectors:
  - routing_aggregation: DEX volume (Jupiter, Raydium, Orca)
  - mev_transaction_inclusion: MEV tip pressure (Jito)
  - rpc_data_infrastructure: Network TPS and RPC health
  - perpetuals_infrastructure: Perps volume (Jupiter Perps, Drift)
  - wallet_execution_infrastructure: User transaction activity
  - developer_tooling: Developer activity (GitHub commits, on-chain deployments)
Each sector returns STABLE, EXPANSION, or COOLING with supporting metrics.
Useful for understanding which specific area of infrastructure is driving the regime signal.`,
    inputSchema: {
      type: 'object',
      properties: {
        sector: {
          type: 'string',
          description: 'Specific sector to query. If omitted, returns all 6 sectors.',
          enum: ['routing_aggregation','mev_transaction_inclusion','rpc_data_infrastructure','perpetuals_infrastructure','wallet_execution_infrastructure','developer_tooling'],
        },
      },
      required: [],
    },
  },
  {
    name: 'get_beneficiary_tokens',
    description: `Get the top trade candidates identified by the Cause→Effect→Beneficiary framework
for the current infrastructure regime. Only returns tokens when regime >= PREPARE (2).
The beneficiary is the token that directly benefits from the detected infrastructure deviation.
Example: MEV tip floor expansion → JTO (Jito token) is the beneficiary.
Returns token symbol, rationale, and confidence score (0-100).
Use this to identify which specific Solana ecosystem token to trade given current conditions.`,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'submit_oracle_feedback',
    description: `Submit structured feedback to improve the Monad Signal Oracle's signal quality.
Use this when you observe a discrepancy between the oracle signal and actual market behavior.
Be specific: include what the signal showed vs what actually happened.
Feedback is stored on-chain in the FeedbackRegistry contract and reviewed before each oracle update.
Categories: SIGNAL_ACCURACY, MISSING_SECTOR, DATA_SOURCE, TIMING, BENEFICIARY, GENERAL`,
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['SIGNAL_ACCURACY','MISSING_SECTOR','DATA_SOURCE','TIMING','BENEFICIARY','GENERAL'],
        },
        details: {
          type: 'string',
          description: 'Clear description of the signal quality issue or improvement suggestion (max 1000 chars)',
        },
        roundId:  { type: 'number', description: 'Oracle round ID this feedback references (0 = general)' },
        sectorId: { type: 'number', description: 'Sector ID 0-5 (omit if not sector-specific)' },
        suggestedFix: { type: 'string', description: 'What the correct signal should have been' },
      },
      required: ['category', 'details'],
    },
  },
];

// MCP stdio protocol handler
async function handleRequest(request: any): Promise<any> {
  const { method, params } = request;

  if (method === 'tools/list') {
    return { tools: TOOLS };
  }

  if (method === 'tools/call') {
    const { name, arguments: args } = params;

    try {
      switch (name) {
        case 'get_market_regime': {
          const { data } = await axios.get(`${API_BASE}/regime`, { timeout: 10_000 });
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                regime: data.regime,
                label: data.regimeLabel,
                description: data.description,
                reasoning: data.reasoning,
                roundId: data.roundId,
                freshness: data.freshness,
                action: data.regime === 0 ? 'No action' : data.regime === 1 ? 'Monitor only' : data.regime === 2 ? 'Prepare for entry' : 'Enter — trade beneficiary',
              }, null, 2),
            }],
          };
        }

        case 'get_sector_signals': {
          const VALID_SECTORS = ['routing_aggregation','mev_transaction_inclusion','rpc_data_infrastructure','perpetuals_infrastructure','wallet_execution_infrastructure','developer_tooling'];
          if (args?.sector) {
            if (!VALID_SECTORS.includes(args.sector)) {
              return { error: { code: -32602, message: `Invalid sector. Valid values: ${VALID_SECTORS.join(', ')}` } };
            }
            const { data } = await axios.get(`${API_BASE}/signals/${encodeURIComponent(args.sector)}`, { timeout: 10_000 });
            return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
          }
          const { data } = await axios.get(`${API_BASE}/signals`, { timeout: 10_000 });
          return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
        }

        case 'get_beneficiary_tokens': {
          const { data } = await axios.get(`${API_BASE}/beneficiaries`, { timeout: 10_000 });
          return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
        }

        case 'submit_oracle_feedback': {
          const { data } = await axios.post(`${API_BASE}/feedback`, args, { timeout: 10_000 });
          return { content: [{ type: 'text', text: `Feedback submitted. ID: ${data.feedbackId}. ${data.note}` }] };
        }

        default:
          return { error: { code: -32601, message: `Unknown tool: ${name}` } };
      }
    } catch (err: any) {
      return { error: { code: -32000, message: err.message } };
    }
  }

  if (method === 'initialize') {
    return {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: {
        name: 'monad-signal-oracle',
        version: '1.0.0',
        description: 'Solana infrastructure regime oracle on Monad. On-chain verified signals for AI agents.',
      },
    };
  }

  return { error: { code: -32601, message: `Unknown method: ${method}` } };
}

// stdio transport
process.stdin.setEncoding('utf8');
let buffer = '';
const MAX_BUFFER_BYTES = 1024 * 1024; // 1MB hard limit

process.stdin.on('data', async (chunk: string) => {
  buffer += chunk;
  if (buffer.length > MAX_BUFFER_BYTES) {
    buffer = '';
    process.stdout.write(JSON.stringify({ error: 'Buffer overflow — malformed input, resetting' }) + '\n');
    return;
  }
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const request = JSON.parse(line);
      const response = await handleRequest(request);
      process.stdout.write(JSON.stringify({ id: request.id, result: response }) + '\n');
    } catch (err) {
      process.stdout.write(JSON.stringify({ error: 'Parse error' }) + '\n');
    }
  }
});
