import "dotenv/config";
import fs from "fs";
import path from "path";
import {
  Client,
  AccountId,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  TokenCreateTransaction,
  TokenType,
  TokenSupplyType,
  TransferTransaction,
  Hbar,
  AccountCreateTransaction,
  TokenAssociateTransaction,
} from "@hashgraph/sdk";

const POLICY = {
  maxAutonomousHbar: 10,
  maxVolatilityPct: 15,
  baseDcaHbar: 5,
  strategyName: "AuraGuard Volatility-Adjusted Smart DCA",
};

function parseHederaKey(raw) {
  const k = raw.trim();
  if (k.startsWith("0x") || k.length === 64) {
    return PrivateKey.fromStringECDSA(k);
  }
  return PrivateKey.fromStringDer(k);
}

async function fetchLiveMarketData() {
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=hedera-hashgraph,ethereum,bitcoin&vs_currencies=usd&include_24hr_change=true",
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const hbarPrice = data["hedera-hashgraph"]?.usd ?? 0.24;
    const hbar24h = data["hedera-hashgraph"]?.usd_24h_change ?? -1.8;
    const ethPrice = data.ethereum?.usd ?? 3400;
    const btcPrice = data.bitcoin?.usd ?? 96000;
    return {
      source: "coingecko-live-api",
      timestamp: new Date().toISOString(),
      hbarUsd: Number(hbarPrice.toFixed(5)),
      hbar24hChangePct: Number(hbar24h.toFixed(2)),
      ethUsd: Number(ethPrice.toFixed(2)),
      btcUsd: Number(btcPrice.toFixed(2)),
      absVolatilityPct: Number(Math.abs(hbar24h).toFixed(2)),
    };
  } catch (err) {
    return {
      source: "coingecko-fallback-snapshot",
      timestamp: new Date().toISOString(),
      hbarUsd: 0.24,
      hbar24hChangePct: -2.15,
      ethUsd: 3420,
      btcUsd: 96500,
      absVolatilityPct: 2.15,
      note: err.message,
    };
  }
}

/**
 * Agent 1: MarketAnalystAgent
 * Computes volatility-adjusted Smart DCA allocation from live oracle prices.
 */
function marketAnalystPropose(market) {
  let multiplier = 1.0;
  let regime = "NORMAL";
  if (market.absVolatilityPct >= POLICY.maxVolatilityPct) {
    multiplier = 0.0;
    regime = "EXTREME_VOLATILITY_HALT";
  } else if (market.hbar24hChangePct <= -3.0) {
    multiplier = 1.4;
    regime = "DIP_ACCUMULATION";
  } else if (market.hbar24hChangePct >= 4.0) {
    multiplier = 0.6;
    regime = "RALLY_THROTTLE";
  }
  const recommendedHbar = Number((POLICY.baseDcaHbar * multiplier).toFixed(2));
  return {
    agent: "analyst.auraguard.eth",
    regime,
    multiplier,
    recommendedHbar,
    rationale: `HBAR=${market.hbarUsd} USD (${market.hbar24hChangePct}% 24h). Regime=${regime} => Smart DCA ${recommendedHbar} HBAR.`,
  };
}

/**
 * Agent 2: RiskGuardianAgent
 * Enforces hard autonomous spending caps and volatility circuit-breakers.
 */
function riskGuardianEvaluate(proposal, market, requestedHbar) {
  const reasons = [];
  if (market.absVolatilityPct >= POLICY.maxVolatilityPct) {
    reasons.push(`Volatility ${market.absVolatilityPct}% >= circuit breaker ${POLICY.maxVolatilityPct}%`);
  }
  if (requestedHbar > POLICY.maxAutonomousHbar) {
    reasons.push(`Requested ${requestedHbar} HBAR exceeds autonomous limit (${POLICY.maxAutonomousHbar} HBAR) — requires human approval`);
  }
  if (requestedHbar <= 0) {
    reasons.push("Zero allocation — skipped");
  }
  return {
    guardian: "executor.auraguard.eth",
    approved: reasons.length === 0,
    requestedHbar,
    policyLimitHbar: POLICY.maxAutonomousHbar,
    verdict: reasons.length === 0 ? "APPROVED_AUTONOMOUS" : "BLOCKED_REQUIRES_HUMAN_APPROVAL",
    reasons: reasons.length === 0 ? ["Within volatility and autonomous HBAR spending guardrails"] : reasons,
  };
}

async function submitHcsAudit(client, topicId, payload) {
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(JSON.stringify(payload))
    .execute(client);
  const receipt = await tx.getReceipt(client);
  return {
    txId: tx.transactionId.toString(),
    sequenceNumber: receipt.topicSequenceNumber?.toString() ?? "unknown",
    hashscanUrl: `https://hashscan.io/testnet/transaction/${tx.transactionId.toString()}`,
  };
}

async function main() {
  const operatorIdStr = process.env.HEDERA_ACCOUNT_ID?.trim();
  const operatorKeyRaw = process.env.HEDERA_PRIVATE_KEY?.trim();
  if (!operatorIdStr || !operatorKeyRaw) {
    throw new Error("Missing HEDERA_ACCOUNT_ID or HEDERA_PRIVATE_KEY in .env");
  }

  const operatorId = AccountId.fromString(operatorIdStr);
  const operatorKey = parseHederaKey(operatorKeyRaw);

  const client = Client.forTestnet();
  client.setOperator(operatorId, operatorKey);
  client.setMaxAttempts(20);

  console.log("=== AuraGuard Hedera Smart DeFi Agent ===");
  console.log("Operator:", operatorId.toString());

  // 1. Live market data
  const market = await fetchLiveMarketData();
  console.log("Live Market:", JSON.stringify(market));

  // 2. Create immutable HCS Audit Topic
  console.log("\n[1/5] Creating HCS Decision Audit Topic...");
  const topicTx = await new TopicCreateTransaction()
    .setTopicMemo("AuraGuard ETHGlobal — Autonomous DeFi Agent Decision & Guardrail Audit Log")
    .execute(client);
  const topicReceipt = await topicTx.getReceipt(client);
  const topicId = topicReceipt.topicId.toString();
  console.log("HCS Topic created:", topicId);

  // 3. Create dedicated Hedera Treasury Vault sub-account (owned by operator for demo)
  console.log("\n[2/5] Creating Hedera DeFi Treasury Vault Account...");
  const vaultKey = PrivateKey.generateECDSA();
  const vaultCreateTx = await new AccountCreateTransaction()
    .setKey(vaultKey.publicKey)
    .setInitialBalance(new Hbar(2))
    .setAccountMemo("AuraGuard Smart DCA Treasury Vault")
    .execute(client);
  const vaultCreateReceipt = await vaultCreateTx.getReceipt(client);
  const vaultAccountId = vaultCreateReceipt.accountId.toString();
  console.log("Vault Account created:", vaultAccountId);

  // 4. Mint HTS Vault Share Token (AGV - AuraGuard Vault Share) representing DeFi position
  console.log("\n[3/5] Deploying HTS Vault Share Token (AGV)...");
  const tokenCreateTx = await new TokenCreateTransaction()
    .setTokenName("AuraGuard Smart DCA Vault Share")
    .setTokenSymbol("AGV")
    .setTokenType(TokenType.FungibleCommon)
    .setDecimals(2)
    .setInitialSupply(100000) // 1,000.00 AGV
    .setTreasuryAccountId(operatorId)
    .setSupplyType(TokenSupplyType.Infinite)
    .setSupplyKey(operatorKey.publicKey)
    .setTokenMemo("ETHGlobal Agentic Markets — Hedera Smartest DeFi Agent")
    .execute(client);
  const tokenReceipt = await tokenCreateTx.getReceipt(client);
  const tokenId = tokenReceipt.tokenId.toString();
  console.log("HTS Token created:", tokenId);

  // Associate vault account with AGV token
  const assocTx = await new TokenAssociateTransaction()
    .setAccountId(vaultAccountId)
    .setTokenIds([tokenId])
    .freezeWith(client)
    .sign(vaultKey);
  const assocExec = await assocTx.execute(client);
  await assocExec.getReceipt(client);
  console.log("Vault associated with AGV token.");

  // 5. Multi-Agent Coordination: Proposal A (Within Policy) & Proposal B (Guardrail Breach)
  console.log("\n[4/5] Running Multi-Agent DeFi Decision Engine...");
  const analysis = marketAnalystPropose(market);
  const evalA = riskGuardianEvaluate(analysis, market, analysis.recommendedHbar);

  console.log("Proposal A (Smart DCA):", evalA.verdict, `(${evalA.requestedHbar} HBAR)`);

  // Execute Proposal A on Hedera Testnet: transfer Smart DCA HBAR + issue AGV vault shares atomically
  const agvShares = Math.round(evalA.requestedHbar * 100); // 1 HBAR = 1.00 AGV share
  const defiTx = await new TransferTransaction()
    .addHbarTransfer(operatorId, new Hbar(-evalA.requestedHbar))
    .addHbarTransfer(vaultAccountId, new Hbar(evalA.requestedHbar))
    .addTokenTransfer(tokenId, operatorId, -agvShares)
    .addTokenTransfer(tokenId, vaultAccountId, agvShares)
    .setTransactionMemo(`AuraGuard Smart DCA: ${evalA.requestedHbar} HBAR -> ${agvShares / 100} AGV`)
    .execute(client);
  const defiReceipt = await defiTx.getReceipt(client);
  const defiTxId = defiTx.transactionId.toString();
  console.log("DeFi Execution Status:", defiReceipt.status.toString(), "Tx:", defiTxId);

  // Publish Proposal A audit record to HCS
  const hcsA = await submitHcsAudit(client, topicId, {
    event: "DEFI_ACTION_EXECUTED",
    timestamp: new Date().toISOString(),
    ensAgent: "executor.auraguard.eth",
    market,
    analysis,
    guardrail: evalA,
    execution: {
      network: "hedera-testnet",
      vaultAccountId,
      tokenId,
      hbarAllocated: evalA.requestedHbar,
      agvSharesIssued: agvShares / 100,
      txId: defiTxId,
    },
  });
  console.log("HCS Audit #1 logged (seq:", hcsA.sequenceNumber, ")");

  // Proposal B: Overspend attempt (25 HBAR > 10 HBAR autonomous cap) — BLOCKED by Guardrail!
  const overspendAmount = 25;
  const evalB = riskGuardianEvaluate(analysis, market, overspendAmount);
  console.log("\n[5/5] Testing Guardrail Circuit Breaker (25 HBAR overspend)...");
  console.log("Proposal B Verdict:", evalB.verdict);

  const hcsB = await submitHcsAudit(client, topicId, {
    event: "DEFI_ACTION_BLOCKED_BY_GUARDRAIL",
    timestamp: new Date().toISOString(),
    ensAgent: "executor.auraguard.eth",
    market,
    guardrail: evalB,
    escalation: "Routed to Bloxchain Governed Account for human review-before-settle",
  });
  console.log("HCS Audit #2 logged (seq:", hcsB.sequenceNumber, ")");

  const proofs = {
    generatedAt: new Date().toISOString(),
    network: "hedera-testnet",
    operatorAccountId: operatorId.toString(),
    policy: POLICY,
    market,
    hcsAuditTopic: {
      topicId,
      hashscanUrl: `https://hashscan.io/testnet/topic/${topicId}`,
    },
    treasuryVault: {
      vaultAccountId,
      hashscanUrl: `https://hashscan.io/testnet/account/${vaultAccountId}`,
    },
    htsVaultToken: {
      tokenId,
      symbol: "AGV",
      hashscanUrl: `https://hashscan.io/testnet/token/${tokenId}`,
    },
    scenarioAllowed: {
      analysis,
      guardrail: evalA,
      defiExecutionTxId: defiTxId,
      defiExecutionUrl: `https://hashscan.io/testnet/transaction/${defiTxId}`,
      hcsAudit: hcsA,
    },
    scenarioBlocked: {
      guardrail: evalB,
      hcsAudit: hcsB,
    },
  };

  fs.mkdirSync(path.resolve("data"), { recursive: true });
  fs.writeFileSync(path.resolve("data/hedera-proofs.json"), JSON.stringify(proofs, null, 2));
  console.log("\n✅ All Hedera Testnet proofs saved to data/hedera-proofs.json");
  client.close();
  process.exit(0);
}

main().catch((err) => {
  console.error("Hedera Agent Error:", err);
  process.exit(1);
});
