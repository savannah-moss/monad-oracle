// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./interfaces/ISignalOracle.sol";
import "./interfaces/IAggregatorV3.sol";

/// @title SignalOracle
/// @notice Solana infrastructure regime oracle. Publishes sector signals and regime
///         assessments on-chain, signed and submitted by the trusted oracle node.
///
/// @dev CHAINLINK COMPATIBILITY: implements IAggregatorV3Interface.
///      latestRoundData() returns regime as int256 (0=STAND_DOWN, 1=WATCH, 2=PREPARE, 3=ENTER).
///      Drop-in replacement for any system already integrated with Chainlink.
///
/// @dev AI AGENT USAGE:
///      Free (no auth):  latestRegime(), latestRoundData()
///      Trial / Paid:    latestSectorSignals(), getSectorSignal(), getBeneficiaries()
///      Feedback:        Use companion FeedbackRegistry contract
///
/// @custom:agent-seo Solana DeFi regime, infrastructure signals, MEV, DEX routing,
///      RPC health, perpetuals, wallet execution, developer activity, Chainlink compatible,
///      AI agent oracle, autonomous trading signals, sector analysis
contract SignalOracle is ISignalOracle, IAggregatorV3Interface {

    // ---- State -------------------------------------------------

    address public owner;
    address public oracleNode;

    uint256 private _latestRoundId;

    /// @dev roundId -> RegimeData
    mapping(uint256 => RegimeData) private _rounds;

    /// @dev roundId -> sector signals (6 per round)
    mapping(uint256 => SectorSignal[]) private _signals;

    /// @dev roundId -> beneficiaries
    mapping(uint256 => BeneficiaryToken[]) private _beneficiaries;

    // Subscription: address -> trial expiry or paid expiry (unix timestamp)
    // address(0) = public free tier always available
    mapping(address => uint256) public subscriptionExpiry;

    uint256 public constant TRIAL_DURATION = 30 days;
    uint256 public subscriptionPrice = 0.01 ether; // MONAD per month, adjustable

    // Sector name constants (for discoverability)
    string[6] public SECTORS = [
        "routing_aggregation",
        "mev_transaction_inclusion",
        "rpc_data_infrastructure",
        "perpetuals_infrastructure",
        "wallet_execution_infrastructure",
        "developer_tooling"
    ];

    // ---- Events (RegimeUpdated inherited from ISignalOracle) ---

    event SubscriptionActivated(address indexed subscriber, uint256 expiry);
    event OracleNodeUpdated(address indexed newNode);
    event SubscriptionPriceUpdated(uint256 oldPrice, uint256 newPrice);
    event PublicTrialExtended(uint256 newExpiry);

    // ---- Modifiers ---------------------------------------------

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier onlyOracleNode() {
        require(msg.sender == oracleNode, "Not oracle node");
        _;
    }

    modifier hasPremiumAccess() {
        require(
            subscriptionExpiry[msg.sender] >= block.timestamp ||
            subscriptionExpiry[address(0)] >= block.timestamp, // public trial
            "Subscription required - call subscribe() or trial has expired"
        );
        _;
    }

    // ---- Constructor -------------------------------------------

    constructor(address _oracleNode) {
        owner = msg.sender;
        oracleNode = _oracleNode;
        // Activate public trial for 30 days from deployment
        subscriptionExpiry[address(0)] = block.timestamp + TRIAL_DURATION;
        emit SubscriptionActivated(address(0), subscriptionExpiry[address(0)]);
    }

    // ---- Oracle Node: Submit Data ------------------------------

    /// @notice Oracle node submits a new regime assessment with sector signals
    /// @dev Only callable by the trusted oracle node address
    function submitRound(
        Regime regime,
        string calldata description,
        string calldata reasoning,
        uint8 persistedSessions,
        SectorSignal[] calldata signals,
        BeneficiaryToken[] calldata beneficiaries
    ) external onlyOracleNode {
        require(signals.length == 6, "Must submit all 6 sector signals");

        _latestRoundId++;
        uint256 roundId = _latestRoundId;

        _rounds[roundId] = RegimeData({
            regime: regime,
            description: description,
            roundId: roundId,
            updatedAt: block.timestamp,
            persistedSessions: persistedSessions,
            reasoning: reasoning
        });

        for (uint i = 0; i < signals.length; i++) {
            _signals[roundId].push(signals[i]);
        }
        for (uint i = 0; i < beneficiaries.length; i++) {
            _beneficiaries[roundId].push(beneficiaries[i]);
        }

        emit RegimeUpdated(roundId, regime, block.timestamp);
    }

    // ---- Free Public Reads ------------------------------------

    /// @notice Latest regime - ALWAYS FREE
    function latestRegime() external view override returns (RegimeData memory) {
        return _rounds[_latestRoundId];
    }

    function latestRoundId() external view override returns (uint256) {
        return _latestRoundId;
    }

    function getOracleNode() external view override returns (address) {
        return oracleNode;
    }

    // ---- Premium Reads (trial / paid) -------------------------

    /// @notice All 6 sector signals - trial/paid
    function latestSectorSignals() external view override hasPremiumAccess returns (SectorSignal[] memory) {
        return _signals[_latestRoundId];
    }

    /// @notice Single sector signal by ID - trial/paid
    function getSectorSignal(uint8 sectorId) external view override hasPremiumAccess returns (SectorSignal memory) {
        require(sectorId < 6, "Invalid sector ID (0-5)");
        SectorSignal[] storage signals = _signals[_latestRoundId];
        for (uint i = 0; i < signals.length; i++) {
            if (signals[i].sectorId == sectorId) return signals[i];
        }
        revert("Sector signal not found");
    }

    /// @notice Beneficiary tokens - trial/paid
    function getBeneficiaries() external view override hasPremiumAccess returns (BeneficiaryToken[] memory) {
        return _beneficiaries[_latestRoundId];
    }

    /// @notice Historical round data - trial/paid
    function getRoundData(uint256 roundId) external view override hasPremiumAccess returns (RegimeData memory) {
        return _rounds[roundId];
    }

    // ---- Subscriptions ----------------------------------------

    /// @notice Activate a 30-day subscription
    function subscribe() external payable {
        require(msg.value >= subscriptionPrice, "Insufficient payment");
        uint256 currentExpiry = subscriptionExpiry[msg.sender];
        uint256 base = currentExpiry > block.timestamp ? currentExpiry : block.timestamp;
        subscriptionExpiry[msg.sender] = base + 30 days;
        emit SubscriptionActivated(msg.sender, subscriptionExpiry[msg.sender]);
        if (msg.value > subscriptionPrice) {
            (bool refunded, ) = payable(msg.sender).call{value: msg.value - subscriptionPrice}("");
            require(refunded, "Refund failed");
        }
    }

    /// @notice Check if an address has active premium access
    function hasAccess(address subscriber) external view returns (bool) {
        return subscriptionExpiry[subscriber] >= block.timestamp ||
               subscriptionExpiry[address(0)] >= block.timestamp;
    }

    // ---- Chainlink AggregatorV3 Interface (FREE) ---------------

    function decimals() external pure override returns (uint8) { return 0; }

    function description() external pure override returns (string memory) {
        return "Solana Infrastructure Regime Oracle | 0=STAND_DOWN 1=WATCH 2=PREPARE 3=ENTER";
    }

    function version() external pure override returns (uint256) { return 1; }

    function latestRoundData() external view override returns (
        uint80 roundId, int256 answer, uint256 startedAt,
        uint256 updatedAt, uint80 answeredInRound
    ) {
        RegimeData memory r = _rounds[_latestRoundId];
        return (
            uint80(_latestRoundId),
            int256(uint256(r.regime)),
            r.updatedAt,
            r.updatedAt,
            uint80(_latestRoundId)
        );
    }

    function getRoundData(uint80 _roundId) external view override returns (
        uint80 roundId, int256 answer, uint256 startedAt,
        uint256 updatedAt, uint80 answeredInRound
    ) {
        RegimeData memory r = _rounds[_roundId];
        return (
            _roundId,
            int256(uint256(r.regime)),
            r.updatedAt,
            r.updatedAt,
            _roundId
        );
    }

    // ---- Admin ------------------------------------------------

    function setOracleNode(address _node) external onlyOwner {
        oracleNode = _node;
        emit OracleNodeUpdated(_node);
    }

    function setSubscriptionPrice(uint256 _price) external onlyOwner {
        uint256 oldPrice = subscriptionPrice;
        subscriptionPrice = _price;
        emit SubscriptionPriceUpdated(oldPrice, _price);
    }

    function extendPublicTrial(uint256 durationDays) external onlyOwner {
        uint256 current = subscriptionExpiry[address(0)];
        uint256 base = current > block.timestamp ? current : block.timestamp;
        subscriptionExpiry[address(0)] = base + (durationDays * 1 days);
        emit PublicTrialExtended(subscriptionExpiry[address(0)]);
    }

    function withdraw() external onlyOwner {
        (bool ok, ) = payable(owner).call{value: address(this).balance}("");
        require(ok, "Withdraw failed");
    }
}
