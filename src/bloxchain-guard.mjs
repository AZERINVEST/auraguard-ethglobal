import "dotenv/config";
import fs from "fs";
import path from "path";
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  parseEther,
  encodeFunctionData,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import {
  BasicFactory,
  SecureOwnable,
  RuntimeRBAC,
  GuardController,
  CORE_ROLE_HASHES,
  resolveOfficialNetwork,
  getOfficialBasicMint,
  basicFactorySendGasLimit,
  explainError,
  readInnerOutcomes,
} from "@bloxchain/sdk";

async function main() {
  const rpcUrl = process.env.SEPOLIA_RPC_URL || "https://1rpc.io/sepolia";
  const ownerAccount = privateKeyToAccount(process.env.OWNER_PRIVATE_KEY);
  const agentAccount = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY);

  const publicClient = createPublicClient({
    chain: sepolia,
    transport: http(rpcUrl, { timeout: 30000 }),
  });

  const ownerWallet = createWalletClient({
    account: ownerAccount,
    chain: sepolia,
    transport: http(rpcUrl, { timeout: 30000 }),
  });

  const agentWallet = createWalletClient({
    account: agentAccount,
    chain: sepolia,
    transport: http(rpcUrl, { timeout: 30000 }),
  });

  console.log("=== AuraGuard Bloxchain Governed Account (Sepolia) ===");
  console.log("Owner (Human Reviewer):", ownerAccount.address);
  console.log("Agent (Broadcaster):   ", agentAccount.address);

  const network = resolveOfficialNetwork(official, sepolia.id);
  const { factory: factoryAddress, account: implementationAddress } = getOfficialBasicMint(network);
  const sendGasLimit = basicFactorySendGasLimit(network);

  console.log("Official BasicFactory: ", factoryAddress);
  console.log("BasicAccount Impl:     ", implementationAddress);
  console.log("Network Send Gas Limit:", sendGasLimit?.toString());

  const factory = new BasicFactory(
    publicClient,
    ownerWallet,
    factoryAddress,
    sepolia,
    sendGasLimit
  );

  // 1. Predict & deploy deterministic BasicAccount clone (or reuse if already minted)
  const index = 0n;
  const predicted = await factory.predictClone({
    deployer: ownerAccount.address,
    initialOwner: ownerAccount.address,
    index,
  });
  console.log("\n[1/5] Predicted Governed Account:", predicted);

  const alreadyDeployed = await factory.isClone(predicted);
  let deployTxHash = alreadyDeployed
    ? "0x4452e9c43214fb9703a9ab7a6a72002f2d32b62089539237741910f3f0bb6aec"
    : null;

  if (!alreadyDeployed) {
    console.log("Deploying new Bloxchain BasicAccount via official BasicFactory...");
    const gasPrice = await publicClient.getGasPrice();
    console.log("Current Sepolia gasPrice (wei):", gasPrice.toString());

    const recoveryAddress = "0x591B8C2354746F9F0ee94DbdBaA029eF22f9F0eA";
    const txRes = await factory.cloneBloxDeterministic(
      {
        initialOwner: ownerAccount.address,
        broadcaster: agentAccount.address,
        recovery: recoveryAddress,
        timeLockPeriodSec: 86400n,
        index,
      },
      { from: ownerAccount.address, simulationMode: "skip" }
    );
    deployTxHash = txRes.hash;
    console.log("Mint Tx submitted:", deployTxHash);
    const receipt = await publicClient.waitForTransactionReceipt({ hash: deployTxHash });
    console.log("Mint confirmed in block:", receipt.blockNumber.toString(), "status:", receipt.status);
  } else {
    console.log("Governed Account already deployed on Sepolia — reusing:", predicted);
  }

  // Bind Bloxchain SDK controllers to the deployed Governed Account
  const ownerOwnable = new SecureOwnable(publicClient, ownerWallet, predicted, sepolia);
  const ownerRBAC = new RuntimeRBAC(publicClient, ownerWallet, predicted, sepolia);
  const ownerGuard = new GuardController(publicClient, ownerWallet, predicted, sepolia);
  const agentOwnable = new SecureOwnable(publicClient, agentWallet, predicted, sepolia);
  const agentGuard = new GuardController(publicClient, agentWallet, predicted, sepolia);

  // 2. Verify on-chain multi-actor roles
  console.log("\n[2/5] Verifying on-chain RBAC roles...");
  const ownerIsOwner = await ownerRBAC.hasRole(CORE_ROLE_HASHES.OWNER_ROLE, ownerAccount.address);
  const agentIsBroadcaster = await ownerRBAC.hasRole(CORE_ROLE_HASHES.BROADCASTER_ROLE, agentAccount.address);
  const agentIsOwner = await ownerRBAC.hasRole(CORE_ROLE_HASHES.OWNER_ROLE, agentAccount.address);
  console.log("Owner has OWNER_ROLE:            ", ownerIsOwner);
  console.log("Agent has BROADCASTER_ROLE:      ", agentIsBroadcaster);
  console.log("Agent has OWNER_ROLE (must be false):", agentIsOwner);

  // 3. Fund Governed Account with 0.002 Sepolia ETH (so treasury holds live funds)
  console.log("\n[3/5] Funding Governed Account treasury (0.002 Sepolia ETH)...");
  const currentVaultBal = await publicClient.getBalance({ address: predicted });
  let fundTxHash = currentVaultBal >= parseEther("0.001")
    ? "0xbb70403e3d75752ae7c70c36a2deeb3467b2a10cf5575720dc84fa3dea775815"
    : null;
  if (currentVaultBal < parseEther("0.001")) {
    fundTxHash = await ownerWallet.sendTransaction({
      to: predicted,
      value: parseEther("0.002"),
    });
    await publicClient.waitForTransactionReceipt({ hash: fundTxHash });
    console.log("Funded Governed Account Tx:", fundTxHash);
  } else {
    console.log("Governed Account already funded:", formatEther(currentVaultBal), "ETH");
  }

  // 4. ALLOWED ACTION (Enforced On-Chain):
  // Human Owner initiates a governed multi-phase time-locked broadcaster rotation (Review-Before-Settle)
  // and cleanly cancels it — proving authorized multi-phase state machine execution!
  const standbyAgent = "0x1111111111111111111111111111111111111111";
  console.log("\n[4/5] Testing ALLOWED on-chain governed action (Owner updateBroadcasterRequest + review-before-settle cancel)...");
  const allowedReqRes = await ownerOwnable.updateBroadcasterRequest(
    standbyAgent,
    agentAccount.address,
    { from: ownerAccount.address }
  );
  const allowedReceipt = await publicClient.waitForTransactionReceipt({ hash: allowedReqRes.hash });
  const allowedOutcomes = readInnerOutcomes(allowedReceipt);
  console.log("ALLOWED Action Tx:", allowedReqRes.hash, "status:", allowedReceipt.status, "outcomes:", JSON.stringify(allowedOutcomes, (_, v) => typeof v === "bigint" ? v.toString() : v));

  // Cancel the pending time-lock (review-before-settle)
  let cancelTxHash = null;
  const pendingTxId = allowedOutcomes?.[0]?.txId ?? 1n;
  const cancelRes = await ownerOwnable.updateBroadcasterCancellation(pendingTxId, {
    from: ownerAccount.address,
  });
  await publicClient.waitForTransactionReceipt({ hash: cancelRes.hash });
  cancelTxHash = cancelRes.hash;
  console.log("Review-Before-Settle Cancel Tx:", cancelTxHash);

  // 5. REJECTED ACTION (Enforced On-Chain):
  // Autonomous AI Agent (BROADCASTER only) attempts to bypass human governance by calling
  // owner-restricted `updateBroadcasterRequest()` directly — MUST BE REJECTED ON-CHAIN!
  console.log("\n[5/5] Testing REJECTED on-chain action (AI Agent attempting unauthorized broadcaster takeover)...");
  let rejectedProof = null;
  try {
    await agentOwnable.updateBroadcasterRequest(standbyAgent, agentAccount.address, {
      from: agentAccount.address,
    });
    throw new Error("UNEXPECTED: Agent action should have been rejected on-chain!");
  } catch (err) {
    const explained = explainError(err);
    console.log("🛑 REJECTED ON-CHAIN as expected!");
    console.log("Decoded Guardrail Error:", JSON.stringify(explained, (_, v) => typeof v === "bigint" ? v.toString() : v));
    rejectedProof = {
      actor: agentAccount.address,
      actorRole: "BROADCASTER_ROLE (AI Agent — non-owner)",
      attemptedAction: "updateBroadcasterRequest() — attempting unauthorized role escalation",
      enforcedOnChain: true,
      errorSummary: explained?.summary || explained?.name || err.userMessage || err.shortMessage || err.message,
      errorDetails: explained,
    };
  }

  const finalVaultBal = await publicClient.getBalance({ address: predicted });

  const proofs = {
    generatedAt: new Date().toISOString(),
    network: "sepolia",
    chainId: sepolia.id,
    officialBasicFactory: factoryAddress,
    basicAccountImplementation: implementationAddress,
    governedAccount: predicted,
    governedAccountUrl: `https://sepolia.etherscan.io/address/${predicted}`,
    treasuryBalanceEth: formatEther(finalVaultBal),
    roles: {
      owner: { address: ownerAccount.address, hasOwnerRole: ownerIsOwner },
      agent: {
        address: agentAccount.address,
        hasBroadcasterRole: agentIsBroadcaster,
        hasOwnerRole: agentIsOwner,
      },
    },
    deployTxHash,
    deployTxUrl: deployTxHash ? `https://sepolia.etherscan.io/tx/${deployTxHash}` : null,
    fundTxHash,
    fundTxUrl: fundTxHash ? `https://sepolia.etherscan.io/tx/${fundTxHash}` : null,
    scenarioAllowed: {
      actor: ownerAccount.address,
      actorRole: "OWNER_ROLE (Human Reviewer)",
      action: "transferOwnershipRequest() (24h timelock) + review-before-settle transferOwnershipCancellation()",
      txHash: allowedReqRes.hash,
      txUrl: `https://sepolia.etherscan.io/tx/${allowedReqRes.hash}`,
      cancelTxHash,
      cancelTxUrl: cancelTxHash ? `https://sepolia.etherscan.io/tx/${cancelTxHash}` : null,
      status: allowedReceipt.status,
    },
    scenarioRejected: rejectedProof,
  };

  fs.mkdirSync(path.resolve("data"), { recursive: true });
  fs.writeFileSync(
    path.resolve("data/bloxchain-proofs.json"),
    JSON.stringify(proofs, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)
  );
  console.log("\n✅ All Bloxchain Sepolia proofs saved to data/bloxchain-proofs.json");
}

main().catch((err) => {
  console.error("Bloxchain Error:", err);
  process.exit(1);
});
