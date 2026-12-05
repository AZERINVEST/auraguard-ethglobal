# 🛡️ AuraGuard — Governed Multi-Agent DeFi Treasury

**ETHGlobal Agentic Markets (Building from Scratch)**  
Uniting **Hedera Testnet (HCS + HTS Smart DCA)**, **ENSv2 Agent Identity (Sepolia ENSIP-26 / ENSIP-31)**, and **Bloxchain Protocol On-Chain Guardrails (Sepolia)** into one verifiable, human-in-the-loop autonomous DeFi treasury.

🔗 **Live Interactive Demo (GitHub Pages):** https://azerinvest.github.io/auraguard-ethglobal/  
🪪 **ENSv2 Root Namespace:** `auraguard-ai.eth` (`analyst.auraguard-ai.eth`, `executor.auraguard-ai.eth`)

---

## 🏗️ Architecture

```mermaid
flowchart LR
  Oracle["Live CoinGecko Price & Volatility API"] --> Analyst["analyst.auraguard-ai.eth\n(MarketAnalystAgent)"]
  ENS["ENSv2 Sepolia (ENSIP-26 / ENSIP-31)\nPolicy, Capabilities & Payment Prefs"] --> Executor["executor.auraguard-ai.eth\n(RiskGuardianExecutorAgent)"]
  Analyst -->|"Smart DCA Proposal"| Executor
  Executor -->|"Within Cap (<=10 HBAR)"| Hedera["Hedera Testnet\nAtomic HBAR -> AGV HTS Deposit"]
  Executor -->|"Every Decision (APPROVED / BLOCKED)"| HCS["Hedera Consensus Service\nTopic 0.0.11716884"]
  Executor -->|"Overspend / Escalation"| Blox["Bloxchain Governed Account\n0xd5fa...eF04 (Sepolia)"]
  Blox -->|"AI Agent Escalation Blocked"| Revert["On-Chain Revert:\nRestrictedOwner (0x5f16a21a)"]
  Blox -->|"Human Owner Review-Before-Settle"| Owner["Human Owner Role\n24h Timelock + Cancel"]
```

---

## ✅ Verified On-Chain Proofs (Zero Mocks)

> **Oracle Fallback Transparency:** `src/hedera-agent.mjs` fetches live prices from CoinGecko (`source: "coingecko-live-api"`). If CoinGecko is temporarily unreachable, it falls back to a clearly labeled snapshot (`source: "coingecko-fallback-snapshot"`) and writes the exact `source` field into the immutable Hedera HCS audit log.

### 1. Hedera Testnet — Smartest DeFi Agent (`src/hedera-agent.mjs`)
- **HCS Immutable Decision Audit Topic:** [`0.0.11716884`](https://hashscan.io/testnet/topic/0.0.11716884)
  - Sequence `#1`: `DEFI_ACTION_EXECUTED` (`APPROVED_AUTONOMOUS`, 5 HBAR Smart DCA)
  - Sequence `#2`: `DEFI_ACTION_BLOCKED_BY_GUARDRAIL` (`BLOCKED_REQUIRES_HUMAN_APPROVAL`, 25 HBAR overspend)
- **DeFi Treasury Vault Account:** [`0.0.11716885`](https://hashscan.io/testnet/account/0.0.11716885)
- **HTS Vault Share Token (`AGV`):** [`0.0.11716887`](https://hashscan.io/testnet/token/0.0.11716887)
- **Atomic DeFi Execution (`5 HBAR → 5.00 AGV`):** [`0.0.11693828@1796320748.651980392`](https://hashscan.io/testnet/transaction/0.0.11693828@1796320748.651980392)

### 2. ParticleCS / Bloxchain Protocol — Governed Account on Sepolia (`src/bloxchain-guard.mjs`)
Built strictly with `@bloxchain/contracts` (`v2.0.0`) and `@bloxchain/sdk` (`v2.0.2`) using official Sepolia deployment addresses (`BasicFactory`: `0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8`).
- **Deployed Governed Account (`BasicAccount`):** [`0xd5fa57100A798521Fee816FB1E83f003f004eF04`](https://sepolia.etherscan.io/address/0xd5fa57100A798521Fee816FB1E83f003f004eF04)
  - Mint Tx: [`0x4452e9c4...b6aec`](https://sepolia.etherscan.io/tx/0x4452e9c43214fb9703a9ab7a6a72002f2d32b62089539237741910f3f0bb6aec)
  - Treasury Funded (`0.002 Sepolia ETH`): [`0xbb70403e...75815`](https://sepolia.etherscan.io/tx/0xbb70403e3d75752ae7c70c36a2deeb3467b2a10cf5575720dc84fa3dea775815)
- **Multi-Actor Separation of Powers (verified on-chain via `RuntimeRBAC`):**
  - `OWNER_ROLE`: `0xbfce878829F727702C6a50e29502Ed2f642983Ad` (Human Reviewer)
  - `BROADCASTER_ROLE`: `0x5a585871e5e374A8714CFAE7e2A5681B8fA459a8` (AI Agent — `OWNER_ROLE = false`)
  - `RECOVERY`: `0x591B8C2354746F9F0ee94DbdBaA029eF22f9F0eA` (Cold Recovery Guardian)
- **✅ Allowed Action (Review-Before-Settle):**
  - Owner `updateBroadcasterRequest()`: [`0x07ca8f06...3f8d0b`](https://sepolia.etherscan.io/tx/0x07ca8f064b42453223c3b5b46c7f836b454d0c9d1ec5f99036636630953f8d0b)
  - Owner `updateBroadcasterCancellation()`: [`0xaf74e4cd...fafaad`](https://sepolia.etherscan.io/tx/0xaf74e4cd3ad7dbc3d194e324729301639d8d389a026d36a475fb2fc9ddfafaad)
- **🛑 Rejected Action (Enforced On-Chain):**
  - AI Agent (`BROADCASTER_ROLE`) attempted `updateBroadcasterRequest()` → reverted on-chain with `RestrictedOwner(0x5a58...59a8, 0xbfce...83Ad)` (`0x5f16a21a`), decoded via `@bloxchain/sdk`'s `explainError()`.

### 3. ENSv2 — AI Agent Fleet Identity on Sepolia (`src/ens-v2-agents.mjs`)
Built with ENS Labs' agent-native `ens-cli` on native **ENSv2 Sepolia** (`OwnedResolver`: `0xFA9D1A433f3f30206fc54Ed2686e70D45B81884B`, `UserRegistry Subregistry`: `0x5066BFe50ebc582b50E31fF8Af7c15ba727d14B0`).
- **Root Namespace:** `auraguard-ai.eth` → resolves to Bloxchain Governed Account `0xd5fa57100A798521Fee816FB1E83f003f004eF04`
  - Commit Tx: [`0xf33fe1ce...ba1da05`](https://sepolia.etherscan.io/tx/0xf33fe1cee8a3b8e0b56a5c599a0715c98085e272b457e388c60a16513ba1da05)
  - Reveal Tx: [`0xd0cfb803...9b59bdb`](https://sepolia.etherscan.io/tx/0xd0cfb8034159b711dfaac8ca2a69ed3f20bf9a914c968af24259eefc39b59bdb)
  - ENSIP-26 / ENSIP-31 Batch Tx: [`0x2c4640f8...5e037aeb`](https://sepolia.etherscan.io/tx/0x2c4640f8e221292c55e15770cd04bd43d3ffaa70c0ecafa498c7bf675e037aeb)
- **Agent Subname #1:** `analyst.auraguard-ai.eth` → `0xbfce878829F727702C6a50e29502Ed2f642983Ad` (`agent-context`, `agent-endpoint[a2a]`)
  - Create Tx: [`0x71e2282c...50402e5`](https://sepolia.etherscan.io/tx/0x71e2282ca189b0d0bf8638f590b1ad59b485235c400837d932c1b36e250402e5)
- **Agent Subname #2:** `executor.auraguard-ai.eth` → `0x5a585871e5e374A8714CFAE7e2A5681B8fA459a8` (`agent-context`, `agent-endpoint[mcp]`, `payment-preferences`)
  - Create Tx: [`0x5f4f839d...265501b`](https://sepolia.etherscan.io/tx/0x5f4f839d380f21116b55a9d564c855e019951112962afcebc575c0368265501b)

---

## 🚀 Quickstart

```bash
git clone https://github.com/AZERINVEST/auraguard-ethglobal.git
cd auraguard-ethglobal
npm install

# Configure .env (see .env.example)
# 1. Run Hedera Smart DeFi Agent + HCS Audit Logger
node src/hedera-agent.mjs

# 2. Deploy/Verify Bloxchain Governed Account + Allowed & Rejected Proofs
node src/bloxchain-guard.mjs

# 3. Register/Resolve ENSv2 Agent Fleet on Sepolia
node src/ens-v2-agents.mjs
```

---

## 📝 Builder Feedback Note (Bloxchain Protocol)
During Sepolia deployment on Glamsterdam (`cloneBloxObserved: ~76.7M gas`), public RPCs like PublicNode cap `eth_call` below 76M gas causing pre-flight `simulateContract` to revert with `OperationFailed()`. Using `@bloxchain/sdk`'s built-in `simulationMode: "skip"` after verifying on Tenderly allowed clean deterministic minting in one tx (`0x4452e9c4...b6aec`). Completed the official Bloxchain Builder Feedback Form.
