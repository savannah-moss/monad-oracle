// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title FeedbackRegistry
/// @notice On-chain feedback system for AI agents and users to submit signal improvement suggestions.
///         All feedback is public, immutable, and verifiable on-chain.
///
/// @dev AI AGENT USAGE:
///      Call submitFeedback() to report signal quality issues or suggest improvements.
///      Structured feedback helps the oracle node improve data sources and weights.
///      The oracle team reviews on-chain feedback before each major update.
///
/// @dev FEEDBACK CATEGORIES:
///      0 = SIGNAL_ACCURACY    Signal fired but market didn't follow
///      1 = MISSING_SECTOR     Important sector/metric not being tracked
///      2 = DATA_SOURCE        Specific data source is unreliable or stale
///      3 = TIMING             Signal came too late or too early
///      4 = BENEFICIARY        Wrong beneficiary token suggested for a sector
///      5 = GENERAL            General improvement suggestion
contract FeedbackRegistry {

    enum FeedbackCategory {
        SIGNAL_ACCURACY,
        MISSING_SECTOR,
        DATA_SOURCE,
        TIMING,
        BENEFICIARY,
        GENERAL
    }

    struct Feedback {
        uint256 id;
        address submitter;        // agent or user wallet
        uint256 oracleRoundId;    // which round this feedback references (0 = general)
        FeedbackCategory category;
        uint8   sectorId;         // 0-5, or 255 = not sector-specific
        string  details;          // structured description of the issue/suggestion
        string  suggestedFix;     // optional: what the correct signal should have been
        uint256 timestamp;
        uint256 upvotes;          // other agents can upvote feedback they agree with
    }

    // ---- State -------------------------------------------------

    uint256 private _feedbackCount;
    mapping(uint256 => Feedback) public feedbacks;
    mapping(uint256 => mapping(address => bool)) public hasUpvoted;

    address public oracleContract;

    // ---- Events ------------------------------------------------

    event FeedbackSubmitted(
        uint256 indexed feedbackId,
        address indexed submitter,
        FeedbackCategory category,
        uint256 oracleRoundId
    );
    event FeedbackUpvoted(uint256 indexed feedbackId, address indexed voter, uint256 totalUpvotes);

    // ---- Constructor -------------------------------------------

    constructor(address _oracleContract) {
        oracleContract = _oracleContract;
    }

    // ---- Submit Feedback ---------------------------------------

    /// @notice Submit structured feedback about an oracle signal
    /// @param oracleRoundId The round ID this feedback is about (0 = general)
    /// @param category Type of feedback (see FeedbackCategory enum)
    /// @param sectorId Sector this feedback applies to (255 = not sector-specific)
    /// @param details Clear description of the issue or suggestion
    /// @param suggestedFix What the correct signal should have been (optional)
    /// @dev AI agents: use this to report signal quality issues. Be specific.
    ///      Example details: "MEV tip floor spiked 40% but signal showed STABLE.
    ///      Jito endpoint may have returned stale data. Suggest adding Jito API fallback."
    function submitFeedback(
        uint256 oracleRoundId,
        FeedbackCategory category,
        uint8 sectorId,
        string calldata details,
        string calldata suggestedFix
    ) external returns (uint256 feedbackId) {
        require(bytes(details).length > 0, "Details required");
        require(bytes(details).length <= 1000, "Details too long (max 1000 chars)");

        _feedbackCount++;
        feedbackId = _feedbackCount;

        feedbacks[feedbackId] = Feedback({
            id: feedbackId,
            submitter: msg.sender,
            oracleRoundId: oracleRoundId,
            category: category,
            sectorId: sectorId,
            details: details,
            suggestedFix: suggestedFix,
            timestamp: block.timestamp,
            upvotes: 0
        });

        emit FeedbackSubmitted(feedbackId, msg.sender, category, oracleRoundId);
    }

    /// @notice Upvote feedback you agree with - helps prioritize improvements
    function upvote(uint256 feedbackId) external {
        require(feedbackId <= _feedbackCount && feedbackId > 0, "Invalid feedback ID");
        require(!hasUpvoted[feedbackId][msg.sender], "Already upvoted");
        hasUpvoted[feedbackId][msg.sender] = true;
        feedbacks[feedbackId].upvotes++;
        emit FeedbackUpvoted(feedbackId, msg.sender, feedbacks[feedbackId].upvotes);
    }

    // ---- Read --------------------------------------------------

    function getFeedback(uint256 feedbackId) external view returns (Feedback memory) {
        return feedbacks[feedbackId];
    }

    function totalFeedback() external view returns (uint256) {
        return _feedbackCount;
    }

    /// @notice Get top feedback by upvotes (simple linear scan - fine for low volume)
    function getTopFeedback(uint256 limit) external view returns (Feedback[] memory) {
        uint256 count = _feedbackCount < limit ? _feedbackCount : limit;
        Feedback[] memory result = new Feedback[](count);

        // Collect all, sort by upvotes (bubble sort - adequate for governance review)
        Feedback[] memory all = new Feedback[](_feedbackCount);
        for (uint256 i = 1; i <= _feedbackCount; i++) {
            all[i - 1] = feedbacks[i];
        }
        for (uint256 i = 0; i < all.length; i++) {
            for (uint256 j = i + 1; j < all.length; j++) {
                if (all[j].upvotes > all[i].upvotes) {
                    Feedback memory tmp = all[i];
                    all[i] = all[j];
                    all[j] = tmp;
                }
            }
        }
        for (uint256 i = 0; i < count; i++) {
            result[i] = all[i];
        }
        return result;
    }
}
