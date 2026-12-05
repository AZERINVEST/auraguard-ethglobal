# 30-Second Judge Verification Guide

1. **Hedera Testnet (HCS + HTS):**
   - Open HCS Topic `0.0.11716884` on HashScan (`seq #1` = autonomous 5 HBAR Smart DCA, `seq #2` = blocked 25 HBAR overspend).
   - Verify HTS token `AGV` (`0.0.11716887`) and vault `0.0.11716885`.
2. **Bloxchain Protocol (Sepolia):**
   - Open `0xd5fa57100A798521Fee816FB1E83f003f004eF04` on Sepolia Etherscan.
   - Verify Owner allowed request/cancel vs AI Agent `RestrictedOwner` (`0x5f16a21a`) revert.
3. **ENSv2 Agent Fleet (Sepolia):**
   - Verify `auraguard-ai.eth`, `analyst.auraguard-ai.eth`, and `executor.auraguard-ai.eth` creation & ENSIP-26/31 batch tx hashes in `README.md`.
4. **Local Syntax Check:** run `npm test`.
