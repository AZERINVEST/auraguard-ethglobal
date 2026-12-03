import "dotenv/config";
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const RPC_URL = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const PARENT_NAME = "auraguard-ai.eth";
const ANALYST_SUB = `analyst.${PARENT_NAME}`;
const EXECUTOR_SUB = `executor.${PARENT_NAME}`;

const ENSV2_TEST_USDC = "0x240b0316Df57887DBBE58b586508b19e633a14aa";
const ENSV2_REGISTRAR = "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3";

const BLOXCHAIN_GOVERNED_ACCOUNT = "0xd5fa57100A798521Fee816FB1E83f003f004eF04";
const HEDERA_HCS_TOPIC = "0.0.11716884";
const HEDERA_VAULT_ACCOUNT = "0.0.11716885";
const HEDERA_HTS_TOKEN = "0.0.11716887";

function ensCli(args) {
  const fullArgs = [
    "-y",
    "https://pkg.pr.new/ensdomains/ens-cli/@ensdomains/cli@main",
    ...args,
    "--chain",
    "sepolia",
    "--rpc",
    RPC_URL,
    "--format",
    "json",
  ];
  const raw = execFileSync("npx", fullArgs, {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

function extractTx(obj) {
  if (!obj) return null;
  if (obj.to && obj.data) return { to: obj.to, data: obj.data, value: obj.value ? BigInt(obj.value) : 0n };
  if (obj.transaction?.to && obj.transaction?.data) {
    return {
      to: obj.transaction.to,
      data: obj.transaction.data,
      value: obj.transaction.value ? BigInt(obj.transaction.value) : 0n,
    };
  }
  if (obj.tx?.to && obj.tx?.data) {
    return {
      to: obj.tx.to,
      data: obj.tx.data,
      value: obj.tx.value ? BigInt(obj.tx.value) : 0n,
    };
  }
  return null;
}

async function sendEnsCalldata(walletClient, publicClient, label, cliOut) {
  const tx = extractTx(cliOut);
  if (!tx) {
    console.log(`[${label}] No tx to send (already deployed/set).`);
    return null;
  }
  const hash = await walletClient.sendTransaction({
    to: tx.to,
    data: tx.data,
    value: tx.value,
  });
  console.log(`[${label}] Tx submitted: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`[${label}] Confirmed in block ${receipt.blockNumber} (${receipt.status})`);
  return hash;
}

async function main() {
  const ownerAccount = privateKeyToAccount(process.env.OWNER_PRIVATE_KEY);
  const agentAccount = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY);

  const publicClient = createPublicClient({
    chain: sepolia,
    transport: http(RPC_URL, { timeout: 30000 }),
  });

  const ownerWallet = createWalletClient({
    account: ownerAccount,
    chain: sepolia,
    transport: http(RPC_URL, { timeout: 30000 }),
  });

  console.log("=== AuraGuard ENSv2 Agent Fleet Registration (Sepolia) ===");
  console.log("Owner:", ownerAccount.address);
  console.log("Agent:", agentAccount.address);

  const txLog = {};

  // 1. Deploy ENSv2 OwnedResolver for owner
  console.log("\n[1/7] Deploying ENSv2 OwnedResolver...");
  const resolverOut = ensCli(["resolver", "deploy", ownerAccount.address]);
  const resolverAddress =
    resolverOut.predictedAddress || resolverOut.resolver || resolverOut.address;
  console.log("OwnedResolver address:", resolverAddress, "alreadyDeployed:", !!resolverOut.alreadyDeployed);
  if (!resolverOut.alreadyDeployed) {
    txLog.deployResolver = await sendEnsCalldata(ownerWallet, publicClient, "deployResolver", resolverOut);
  }

  // 2. Deploy ENSv2 UserRegistry Subregistry for auraguard-ai.eth
  console.log("\n[2/7] Deploying ENSv2 UserRegistry Subregistry...");
  const subregOut = ensCli(["subregistry", "deploy", PARENT_NAME, "--deployer", ownerAccount.address]);
  const subregistryAddress =
    subregOut.predictedAddress || subregOut.subregistry || subregOut.address;
  console.log("Subregistry address:", subregistryAddress, "alreadyDeployed:", !!(subregOut.alreadyDeployed || subregOut.alreadySet));
  if (!subregOut.alreadyDeployed && !subregOut.alreadySet) {
    txLog.deploySubregistry = await sendEnsCalldata(ownerWallet, publicClient, "deploySubregistry", subregOut);
  }

  // 3. Check availability & register auraguard-ai.eth on ENSv2 Sepolia (if still available)
  const avail = ensCli(["available", PARENT_NAME]);
  if (avail.available) {
    console.log(`\n[3/7] Minting ENSv2 Sepolia test USDC & approving registrar for ${PARENT_NAME}...`);
    const erc20Abi = parseAbi([
      "function mint(address to, uint256 amount) external",
      "function approve(address spender, uint256 amount) external returns (bool)",
    ]);
    const mintAmount = 10_000_000n; // 10.000000 test USDC

    const mintHash = await ownerWallet.writeContract({
      address: ENSV2_TEST_USDC,
      abi: erc20Abi,
      functionName: "mint",
      args: [ownerAccount.address, mintAmount],
    });
    await publicClient.waitForTransactionReceipt({ hash: mintHash });
    txLog.mintTestUsdc = mintHash;
    console.log("Minted 10 test USDC:", mintHash);

    const approveHash = await ownerWallet.writeContract({
      address: ENSV2_TEST_USDC,
      abi: erc20Abi,
      functionName: "approve",
      args: [ENSV2_REGISTRAR, mintAmount],
    });
    await publicClient.waitForTransactionReceipt({ hash: approveHash });
    txLog.approveUsdc = approveHash;
    console.log("Approved ENSv2 registrar:", approveHash);

    console.log(`\n[4/7] Committing ENSv2 registration for ${PARENT_NAME}...`);
    const commitOut = ensCli([
      "register",
      "commit",
      PARENT_NAME,
      "--owner",
      ownerAccount.address,
      "--resolver",
      resolverAddress,
      "--subregistry",
      subregistryAddress,
    ]);
    const secret = commitOut.secret;
    const duration = String(commitOut.duration || 31536000);
    txLog.registerCommit = await sendEnsCalldata(ownerWallet, publicClient, "registerCommit", commitOut);

    console.log("Waiting 65 seconds for ENSv2 commit maturity...");
    await new Promise((r) => setTimeout(r, 65000));

    console.log(`\n[5/7] Revealing ENSv2 registration for ${PARENT_NAME}...`);
    const revealOut = ensCli([
      "register",
      "reveal",
      PARENT_NAME,
      "--owner",
      ownerAccount.address,
      "--secret",
      secret,
      "--duration",
      duration,
      "--resolver",
      resolverAddress,
      "--subregistry",
      subregistryAddress,
      "--payment-token",
      ENSV2_TEST_USDC,
    ]);
    txLog.registerReveal = await sendEnsCalldata(ownerWallet, publicClient, "registerReveal", revealOut);
  } else {
    console.log(`\n[3-5/7] ${PARENT_NAME} is already registered — proceeding to subnames & ENSIP-26 records.`);
  }

  // 6. Set parent records (auraguard-ai.eth -> Bloxchain Governed Account + ENSIP-26/31 metadata)
  console.log(`\n[6/7] Setting ENSIP-26 & ENSIP-31 records on ${PARENT_NAME} + spawning agent subnames...`);
  const parentBatch = [
    { type: "address", address: BLOXCHAIN_GOVERNED_ACCOUNT, coinType: 60 },
    {
      type: "text",
      key: "description",
      value: "AuraGuard Governed Multi-Agent DeFi Treasury — Bloxchain Guardrails + Hedera Smart DCA + ENSv2 Identity",
    },
    { type: "text", key: "url", value: "https://azerinvest.github.io/auraguard-ethglobal/" },
    {
      type: "text",
      key: "agent-context",
      value: JSON.stringify({
        role: "treasury-root",
        governedAccount: BLOXCHAIN_GOVERNED_ACCOUNT,
        hederaHcsAuditTopic: HEDERA_HCS_TOPIC,
        hederaVault: HEDERA_VAULT_ACCOUNT,
        hederaToken: HEDERA_HTS_TOKEN,
        policy: { maxAutonomousHbar: 10, maxVolatilityPct: 15, timelockSec: 86400 },
      }),
    },
    { type: "text", key: "agent-endpoint[mcp]", value: "https://azerinvest.github.io/auraguard-ethglobal/agent-card.json" },
    { type: "text", key: "payment-preferences", value: "eip155:11155111/erc20:0x240b0316Df57887DBBE58b586508b19e633a14aa,hedera:testnet/native:hbar" },
  ];
  const parentSetOut = ensCli([
    "set",
    "batch",
    PARENT_NAME,
    "--resolver",
    resolverAddress,
    "--data",
    JSON.stringify(parentBatch),
  ]);
  txLog.setParentRecords = await sendEnsCalldata(ownerWallet, publicClient, "setParentRecords", parentSetOut);

  // Create subname 1: analyst.auraguard-ai.eth
  const subAnalystOut = ensCli([
    "subname",
    "create",
    ANALYST_SUB,
    "--owner",
    ownerAccount.address,
    "--resolver",
    resolverAddress,
  ]);
  txLog.createAnalystSubname = await sendEnsCalldata(ownerWallet, publicClient, "createAnalystSubname", subAnalystOut);

  const analystBatch = [
    { type: "address", address: ownerAccount.address, coinType: 60 },
    {
      type: "text",
      key: "agent-context",
      value: JSON.stringify({
        role: "market-analyst",
        strategy: "volatility-adjusted-smart-dca",
        oracle: "coingecko-live-api",
        reportsTo: EXECUTOR_SUB,
      }),
    },
    { type: "text", key: "agent-endpoint[a2a]", value: "https://azerinvest.github.io/auraguard-ethglobal/agents/analyst.json" },
  ];
  const analystSetOut = ensCli([
    "set",
    "batch",
    ANALYST_SUB,
    "--resolver",
    resolverAddress,
    "--data",
    JSON.stringify(analystBatch),
  ]);
  txLog.setAnalystRecords = await sendEnsCalldata(ownerWallet, publicClient, "setAnalystRecords", analystSetOut);

  // Create subname 2: executor.auraguard-ai.eth
  const subExecutorOut = ensCli([
    "subname",
    "create",
    EXECUTOR_SUB,
    "--owner",
    ownerAccount.address,
    "--resolver",
    resolverAddress,
  ]);
  txLog.createExecutorSubname = await sendEnsCalldata(ownerWallet, publicClient, "createExecutorSubname", subExecutorOut);

  const executorBatch = [
    { type: "address", address: agentAccount.address, coinType: 60 },
    {
      type: "text",
      key: "agent-context",
      value: JSON.stringify({
        role: "risk-guardian-executor",
        bloxchainRole: "BROADCASTER_ROLE",
        governedAccount: BLOXCHAIN_GOVERNED_ACCOUNT,
        hederaHcsAuditTopic: HEDERA_HCS_TOPIC,
      }),
    },
    { type: "text", key: "agent-endpoint[mcp]", value: "https://azerinvest.github.io/auraguard-ethglobal/agents/executor.json" },
    { type: "text", key: "payment-preferences", value: "hedera:testnet/hts:0.0.11716887" },
  ];
  const executorSetOut = ensCli([
    "set",
    "batch",
    EXECUTOR_SUB,
    "--resolver",
    resolverAddress,
    "--data",
    JSON.stringify(executorBatch),
  ]);
  txLog.setExecutorRecords = await sendEnsCalldata(ownerWallet, publicClient, "setExecutorRecords", executorSetOut);

  // 7. Live ENSv2 resolution verification!
  console.log("\n[7/7] Verifying LIVE ENSv2 resolution across all 3 names...");
  const resolvedParent = ensCli(["whois", PARENT_NAME]);
  const resolvedParentAddr = ensCli(["get", "address", PARENT_NAME]);
  const resolvedParentCtx = ensCli(["get", "text", PARENT_NAME, "--key", "agent-context"]);
  const resolvedAnalystAddr = ensCli(["get", "address", ANALYST_SUB]);
  const resolvedExecutorAddr = ensCli(["get", "address", EXECUTOR_SUB]);
  const resolvedExecutorCtx = ensCli(["get", "text", EXECUTOR_SUB, "--key", "agent-context"]);

  console.log("LIVE RESOLVED:", PARENT_NAME, "->", resolvedParentAddr.address || resolvedParentAddr);
  console.log("LIVE RESOLVED:", ANALYST_SUB, "->", resolvedAnalystAddr.address || resolvedAnalystAddr);
  console.log("LIVE RESOLVED:", EXECUTOR_SUB, "->", resolvedExecutorAddr.address || resolvedExecutorAddr);

  const proofs = {
    generatedAt: new Date().toISOString(),
    network: "sepolia",
    ensVersion: "v2",
    parentName: PARENT_NAME,
    subnames: [ANALYST_SUB, EXECUTOR_SUB],
    resolverAddress,
    subregistryAddress,
    transactions: Object.fromEntries(
      Object.entries(txLog).map(([k, h]) => [
        k,
        h ? { hash: h, url: `https://sepolia.etherscan.io/tx/${h}` } : null,
      ])
    ),
    liveResolution: {
      parentWhois: resolvedParent,
      parentAddress: resolvedParentAddr,
      parentAgentContext: resolvedParentCtx,
      analystAddress: resolvedAnalystAddr,
      executorAddress: resolvedExecutorAddr,
      executorAgentContext: resolvedExecutorCtx,
    },
  };

  fs.mkdirSync(path.resolve("data"), { recursive: true });
  fs.writeFileSync(path.resolve("data/ens-proofs.json"), JSON.stringify(proofs, null, 2));
  console.log("\n✅ All ENSv2 Sepolia proofs saved to data/ens-proofs.json");
}

main().catch((err) => {
  console.error("ENSv2 Error:", err);
  process.exit(1);
});
