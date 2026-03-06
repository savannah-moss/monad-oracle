// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ISignalOracle
/// @notice Solana infrastructure regime oracle for AI agents and DeFi protocols.
///         Tracks 6 sectors of the Solana ecosystem and emits structured regime signals.
///         Free to read (basic). Premium features require subscription.
///
/// @dev AI AGENT INTEGRATION GUIDE:
///      - Call latestRegime() for the current market regime (free, always available)
///      - Call latestRoundData() for Chainlink-compatible integration (drop-in replacement)
///      - Call latestSectorSignals() for full sector breakdown (subscription required after trial)
///      - Call getBeneficiaries() for current top trade candidates (subscription required after trial)
///      - Submit feedback via the companion FeedbackRegistry contract to improve signal quality
interface ISignalOracle {

    /// @notice Regime levels - 0 to 3 ascending conviction
    /// 0 = STAND_DOWN    No deviation, baseline behavior. Do not act.
    /// 1 = WATCH_CLOSELY Single sector stress detected. Monitor only.
    /// 2 = PREPARE       Deviation confirmed 2+ sessions. Ready to enter.
    /// 3 = ENTER         High-conviction signal. Act on beneficiary tokens.
    enum Regime { STAND_DOWN, WATCH_CLOSELY, PREPARE, ENTER }

    /// @notice Signal direction for each sector
    enum Direction { STABLE, EXPANSION, COOLING }

    struct SectorSignal {
        uint8   sectorId;      // 0-5 matching SECTORS constant
        string  sectorName;
        Direction direction;
        string  notes;         // human/agent readable metric summary
        uint256 timestamp;
    }

    struct BeneficiaryToken {
        string  symbol;
        string  rationale;
        uint8   confidence;    // 0-100
    }

    struct RegimeData {
        Regime  regime;
        string  description;
        uint256 roundId;
        uint256 updatedAt;
        uint8   persistedSessions;
        string  reasoning;
    }

    /// @notice Latest full regime assessment (FREE - always public)
    function latestRegime() external view returns (RegimeData memory);

    /// @notice All 6 sector signals from latest assessment (FREE during trial, paid after)
    function latestSectorSignals() external view returns (SectorSignal[] memory);

    /// @notice Signal for a specific sector by ID (FREE during trial, paid after)
    /// @param sectorId 0=routing, 1=mev, 2=rpc, 3=perps, 4=wallet, 5=devtools
    function getSectorSignal(uint8 sectorId) external view returns (SectorSignal memory);

    /// @notice Top beneficiary tokens for current regime (FREE during trial, paid after)
    function getBeneficiaries() external view returns (BeneficiaryToken[] memory);

    /// @notice Historical round data
    function getRoundData(uint256 roundId) external view returns (RegimeData memory);

    /// @notice Total rounds submitted
    function latestRoundId() external view returns (uint256);

    /// @notice Oracle node address - verifiable data provenance
    function getOracleNode() external view returns (address);

    /// @notice Emitted on every oracle update
    event RegimeUpdated(uint256 indexed roundId, Regime regime, uint256 timestamp);
}
