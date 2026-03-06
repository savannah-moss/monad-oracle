import { ethers } from 'hardhat';
import * as fs from 'fs';

// ============================================================
// DEPLOY SCRIPT
// Deploys SignalOracle + FeedbackRegistry to Monad.
// Saves addresses to deployed.json for use by oracle node + API.
// ============================================================

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log(`Deploying from: ${deployer.address}`);

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Balance: ${ethers.formatEther(balance)} MONAD`);

  // Oracle node address — the wallet that submits signal data on-chain
  // In production this is a dedicated hot wallet, not the deployer
  const oracleNodeAddress = process.env.ORACLE_NODE_ADDRESS ?? deployer.address;
  console.log(`Oracle node: ${oracleNodeAddress}`);

  // Deploy SignalOracle
  console.log('\nDeploying SignalOracle...');
  const SignalOracle = await ethers.getContractFactory('SignalOracle');
  const oracle = await SignalOracle.deploy(oracleNodeAddress);
  await oracle.waitForDeployment();
  const oracleAddress = await oracle.getAddress();
  console.log(`SignalOracle deployed: ${oracleAddress}`);

  // Deploy FeedbackRegistry
  console.log('\nDeploying FeedbackRegistry...');
  const FeedbackRegistry = await ethers.getContractFactory('FeedbackRegistry');
  const feedback = await FeedbackRegistry.deploy(oracleAddress);
  await feedback.waitForDeployment();
  const feedbackAddress = await feedback.getAddress();
  console.log(`FeedbackRegistry deployed: ${feedbackAddress}`);

  // Save addresses
  const deployed = {
    network: (await ethers.provider.getNetwork()).name,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    signalOracle: oracleAddress,
    feedbackRegistry: feedbackAddress,
    oracleNode: oracleNodeAddress,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
  };

  fs.writeFileSync('deployed.json', JSON.stringify(deployed, null, 2));
  console.log('\nDeployment saved to deployed.json');
  console.log(JSON.stringify(deployed, null, 2));

  // Verify public trial is active
  const trialExpiry = await (oracle as any).subscriptionExpiry(ethers.ZeroAddress);
  console.log(`\nPublic trial active until: ${new Date(Number(trialExpiry) * 1000).toISOString()}`);
  console.log('\nNext step: set SIGNAL_ORACLE_ADDRESS and FEEDBACK_REGISTRY_ADDRESS in .env, then run: npm run oracle-node');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
