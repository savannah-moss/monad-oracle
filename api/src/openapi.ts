// OpenAPI 3.0 spec — machine-generated, semantically rich for agent auto-discovery
export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Monad Signal Oracle API',
    version: '1.0.0',
    description: `
On-chain Solana infrastructure regime oracle deployed on Monad.
Tracks 6 ecosystem sectors and publishes structured signals every 6 hours.

## For AI Agents
- Start with GET /regime for current market conditions
- Use GET /signals for full sector breakdown  
- Use GET /beneficiaries for top trade candidates
- Submit feedback via POST /feedback to improve signal quality
- Chainlink-compatible: use on-chain contract directly via latestRoundData()

## Regime Levels
- 0 STAND_DOWN: Baseline. No action recommended.
- 1 WATCH_CLOSELY: Early stress. Monitor only.
- 2 PREPARE: Confirmed deviation. Ready to act.
- 3 ENTER: High-conviction signal. Trade beneficiary tokens.

## Access
Free: /regime, /contract-info
Trial (30 days): /signals, /beneficiaries, /history
Paid: same as trial, ongoing — subscribe via contract
    `.trim(),
    contact: { email: 'oracle@monad-oracle.xyz' },
  },
  servers: [{ url: 'https://api.monad-oracle.xyz', description: 'Production' }],
  paths: {
    '/regime': {
      get: {
        operationId: 'get_regime',
        summary: 'Get current market regime',
        description: 'Returns the latest Solana infrastructure regime assessment. FREE — no auth required. Use this as the primary signal for market conditions.',
        tags: ['Free'],
        responses: {
          '200': {
            description: 'Current regime assessment',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RegimeResponse' },
                example: {
                  regime: 1,
                  regimeLabel: 'WATCH_CLOSELY',
                  description: 'Stress detected in mev_transaction_inclusion. Monitoring.',
                  reasoning: 'Jito tip floor spiked 18% above baseline. Single session — watching.',
                  persistedSessions: 1,
                  roundId: 42,
                  updatedAt: '2026-03-05T18:00:00Z',
                  freshness: 'updated 2h ago',
                },
              },
            },
          },
        },
      },
    },
    '/signals': {
      get: {
        operationId: 'get_sector_signals',
        summary: 'Get all 6 sector signals',
        description: 'Returns the latest signal for each of the 6 monitored Solana infrastructure sectors. Trial/paid access.',
        tags: ['Premium'],
        parameters: [
          { name: 'X-Subscriber', in: 'header', description: 'Subscriber wallet address for access verification', schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'All sector signals',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SignalsResponse' },
              },
            },
          },
          '402': { description: 'Subscription required — trial expired. Call subscribe() on the contract.' },
        },
      },
    },
    '/signals/{sector}': {
      get: {
        operationId: 'get_single_sector',
        summary: 'Get signal for a specific sector',
        description: 'Returns the latest signal for one sector. Sectors: routing_aggregation, mev_transaction_inclusion, rpc_data_infrastructure, perpetuals_infrastructure, wallet_execution_infrastructure, developer_tooling',
        tags: ['Premium'],
        parameters: [
          { name: 'sector', in: 'path', required: true, schema: { type: 'string', enum: ['routing_aggregation','mev_transaction_inclusion','rpc_data_infrastructure','perpetuals_infrastructure','wallet_execution_infrastructure','developer_tooling'] } },
          { name: 'X-Subscriber', in: 'header', schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Sector signal', content: { 'application/json': { schema: { $ref: '#/components/schemas/SectorSignal' } } } },
          '402': { description: 'Subscription required' },
        },
      },
    },
    '/beneficiaries': {
      get: {
        operationId: 'get_beneficiaries',
        summary: 'Get top trade candidates for current regime',
        description: 'Returns beneficiary tokens identified by the Cause→Effect→Beneficiary framework for the current regime. Only populated when regime >= PREPARE.',
        tags: ['Premium'],
        parameters: [
          { name: 'X-Subscriber', in: 'header', schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Beneficiary tokens', content: { 'application/json': { schema: { $ref: '#/components/schemas/BeneficiariesResponse' } } } },
          '402': { description: 'Subscription required' },
        },
      },
    },
    '/history': {
      get: {
        operationId: 'get_history',
        summary: 'Get historical regime rounds',
        description: 'Returns past oracle rounds. Useful for backtesting and calibration.',
        tags: ['Premium'],
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10, maximum: 100 } },
          { name: 'X-Subscriber', in: 'header', schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Historical rounds' },
          '402': { description: 'Subscription required' },
        },
      },
    },
    '/feedback': {
      post: {
        operationId: 'submit_feedback',
        summary: 'Submit signal improvement feedback',
        description: 'AI agents and users can submit structured feedback to improve oracle signal quality. Feedback is stored on-chain via FeedbackRegistry contract and reviewed before each oracle update. Be specific — include what the signal showed vs what actually happened.',
        tags: ['Feedback'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/FeedbackRequest' },
              example: {
                roundId: 42,
                category: 'SIGNAL_ACCURACY',
                sectorId: 1,
                details: 'MEV tip floor spiked 40% but signal showed STABLE. Jito endpoint returned stale data.',
                suggestedFix: 'Add secondary Jito data source or increase deviation threshold verification.',
                submitterAddress: '0xYourWalletAddress',
              },
            },
          },
        },
        responses: {
          '200': { description: 'Feedback submitted on-chain', content: { 'application/json': { schema: { type: 'object', properties: { txHash: { type: 'string' }, feedbackId: { type: 'number' } } } } } },
        },
      },
      get: {
        operationId: 'get_feedback',
        summary: 'Get top upvoted feedback',
        description: 'Returns the most upvoted feedback submissions. Useful for agents to understand known signal quality issues.',
        tags: ['Feedback'],
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
        ],
        responses: {
          '200': { description: 'Top feedback items' },
        },
      },
    },
    '/contract-info': {
      get: {
        operationId: 'get_contract_info',
        summary: 'Get on-chain contract addresses and ABI',
        description: 'Returns contract addresses, ABIs, and chain info for direct on-chain integration. FREE.',
        tags: ['Free'],
        responses: {
          '200': {
            description: 'Contract metadata',
            content: {
              'application/json': {
                example: {
                  chainId: 41454,
                  chainName: 'Monad Mainnet',
                  signalOracle: '0x...',
                  feedbackRegistry: '0x...',
                  chainlinkCompatible: true,
                  abiUrl: 'https://api.monad-oracle.xyz/abi/SignalOracle.json',
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      RegimeResponse: {
        type: 'object',
        properties: {
          regime:    { type: 'integer', description: '0=STAND_DOWN 1=WATCH_CLOSELY 2=PREPARE 3=ENTER' },
          regimeLabel: { type: 'string' },
          description: { type: 'string' },
          reasoning: { type: 'string' },
          persistedSessions: { type: 'integer' },
          roundId:   { type: 'integer' },
          updatedAt: { type: 'string', format: 'date-time' },
          freshness: { type: 'string' },
        },
      },
      SectorSignal: {
        type: 'object',
        properties: {
          sectorId:   { type: 'integer' },
          sectorName: { type: 'string' },
          direction:  { type: 'string', enum: ['STABLE', 'EXPANSION', 'COOLING'] },
          notes:      { type: 'string', description: 'Metric summary with current vs baseline values' },
          timestamp:  { type: 'string', format: 'date-time' },
        },
      },
      SignalsResponse: {
        type: 'object',
        properties: {
          roundId:  { type: 'integer' },
          signals:  { type: 'array', items: { $ref: '#/components/schemas/SectorSignal' } },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      BeneficiariesResponse: {
        type: 'object',
        properties: {
          regime: { type: 'integer' },
          beneficiaries: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                symbol:     { type: 'string' },
                rationale:  { type: 'string' },
                confidence: { type: 'integer', description: '0-100' },
              },
            },
          },
        },
      },
      FeedbackRequest: {
        type: 'object',
        required: ['category', 'details'],
        properties: {
          roundId:          { type: 'integer', description: 'Oracle round this feedback references (0 = general)' },
          category:         { type: 'string', enum: ['SIGNAL_ACCURACY','MISSING_SECTOR','DATA_SOURCE','TIMING','BENEFICIARY','GENERAL'] },
          sectorId:         { type: 'integer', description: 'Sector 0-5 (255 = not sector-specific)' },
          details:          { type: 'string', maxLength: 1000 },
          suggestedFix:     { type: 'string' },
          submitterAddress: { type: 'string', description: 'Your wallet address — used to submit on-chain' },
        },
      },
    },
  },
  tags: [
    { name: 'Free',     description: 'Always free, no auth required' },
    { name: 'Premium',  description: 'Trial (30 days free) then paid subscription' },
    { name: 'Feedback', description: 'On-chain feedback system for signal improvement' },
  ],
};
