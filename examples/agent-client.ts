/**
 * x402-notify — a complete paid call, end to end.
 *
 *   PRIVATE_KEY=0x... npm run client
 *
 * The server speaks x402 v2. `wrapFetchWithPayment` from the official
 * `@x402/fetch` client reads the `PAYMENT-REQUIRED` header of the 402, signs an
 * EIP-3009 USDC authorization for exactly the quoted amount, and replays the
 * request with the `PAYMENT-SIGNATURE` header. You never write the retry loop.
 *
 * Both routes settle the payment before the message is sent (a delivered message
 * cannot be unsent), so a request the server then rejects is still charged.
 *
 * Fund the key with Base Sepolia USDC: https://faucet.circle.com
 *
 * Prefer the Solana rail? See the commented section at the bottom — the same
 * 402 challenge carries a Solana accept.
 */

import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.NOTIFY_URL ?? "http://localhost:4025";

function decodeReceipt(header: string | null): unknown {
  return header ? decodePaymentResponseHeader(header) : null;
}

async function main(): Promise<void> {
  // ── Step 1: see the challenge ─────────────────────────────────────────────
  // A plain fetch with no payment shows what the server wants. Both rails are
  // always listed; a client picks whichever wallet it holds.
  const unpaid = await fetch(new URL("/telegram", BASE_URL), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({"chatId":"123456789","text":"Deploy finished - all 412 tests green.","parseMode":"Markdown","silent":false}) });
  const header = unpaid.headers.get("PAYMENT-REQUIRED");
  if (unpaid.status === 402 && header) {
    const challenge = decodePaymentRequiredHeader(header);
    console.log("402 challenge — accepted rails:");
    for (const a of challenge.accepts) {
      console.log(`  ${a.network.padEnd(42)} ${a.amount.padStart(8)} atomic USDC → ${a.payTo}`);
    }
    console.log();
  }

  const key = process.env.PRIVATE_KEY as `0x${string}` | undefined;
  if (!key) {
    console.error("Set PRIVATE_KEY to a Base Sepolia key holding testnet USDC (https://faucet.circle.com).");
    console.error("Without it this script can only show the 402 challenge above.");
    process.exit(1);
  }

  // ── Step 2: pay and get the artifact ──────────────────────────────────────
  const client = new x402Client().register("eip155:*", new ExactEvmScheme(privateKeyToAccount(key)));
  const payFetch = wrapFetchWithPayment(fetch, client);

  // Ping a Telegram chat — $0.002
  const tgRes = await payFetch(new URL("/telegram", BASE_URL).toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: process.env.TELEGRAM_CHAT_ID ?? "123456789",
      text: "Deploy finished - all 412 tests green.",
    }),
  });
  const tg = (await tgRes.json()) as {
    source: string;
    delivered: boolean;
    messageId: number;
    chat: { id: string | number; type: string };
    dryRunReason?: string;
  };
  console.log(`\ntelegram (source: ${tg.source}, delivered: ${tg.delivered})`);
  console.log(`  message ${tg.messageId} in ${tg.chat.type} chat ${tg.chat.id}`);
  if (tg.dryRunReason) console.log(`  note: ${tg.dryRunReason}`);
  console.log("receipt:", decodeReceipt(tgRes.headers.get("PAYMENT-RESPONSE")));

  // Email, with the SMTP acceptance receipt — $0.002
  const mailRes = await payFetch(new URL("/email", BASE_URL).toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: process.env.NOTIFY_TEST_EMAIL ?? "dana@example.com",
      subject: "Deploy finished",
      text: "All 412 tests green. Released v2.4.0 to production.",
    }),
  });
  const mail = (await mailRes.json()) as {
    source: string;
    delivered: boolean;
    accepted: string[];
    rejected: string[];
    receipt: { messageId: string; smtpResponse: string; smtpCode: number | null };
    dryRunReason?: string;
  };
  console.log(`\nemail (source: ${mail.source}, delivered: ${mail.delivered})`);
  console.log(`  accepted: ${mail.accepted.join(", ") || "none"}`);
  if (mail.rejected.length) console.log(`  rejected: ${mail.rejected.join(", ")}`);
  console.log(`  message-id: ${mail.receipt.messageId}`);
  console.log(`  smtp:       ${mail.receipt.smtpResponse}`);
  if (mail.dryRunReason) console.log(`  note: ${mail.dryRunReason}`);
  console.log("receipt:", decodeReceipt(mailRes.headers.get("PAYMENT-RESPONSE")));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Paying on Solana instead
 * ─────────────────────────────────────────────────────────────────────────────
 * The same 402 challenge also carries a Solana accept, for example on Devnet:
 *
 *   {
 *     "scheme": "exact",
 *     "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
 *     "amount": "2000",
 *     "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",   // USDC mint
 *     "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
 *     "maxTimeoutSeconds": 120,
 *     "extra": { "feePayer": "<the facilitator's fee payer>" }
 *   }
 *
 * Register the official SVM scheme next to (or instead of) the EVM one; the
 * client picks whichever rail it has a signer for. The facilitator's fee payer
 * covers the SOL network fee, so the agent's wallet needs only USDC.
 *
 *   import { ExactSvmScheme } from "@x402/svm/exact/client";
 *   import { createKeyPairSignerFromBytes } from "@solana/kit";
 *   import { base58 } from "@scure/base";
 *
 *   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
 *   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
 *   const payFetch = wrapFetchWithPayment(fetch, client);
 *
 * In a browser, @three-ws/x402-payment-modal handles the wallet side for both
 * rails; the server mounts its Solana helpers at /api/x402-checkout.
 *
 * And the raw dual-rail 402 body, for reference (the PAYMENT-REQUIRED header is
 * the base64 of the same object):
 *
 *   $ curl -s -X POST http://localhost:4025/telegram \
 *     -H 'Content-Type: application/json' \
 *     -d '{"chatId":"123456789","text":"Deploy finished - all 412 tests green."}'
 *   {
 *     "x402Version": 2,
 *     "error": "PAYMENT-SIGNATURE header is required",
 *     "resource": {
 *       "url": "http://localhost:4025/telegram",
 *       "description": "Deliver one Telegram message — message id and chat returned in-response",
 *       "mimeType": "application/json",
 *       "serviceName": "x402-notify"
 *     },
 *     "accepts": [
 *       {
 *         "scheme": "exact",
 *         "network": "eip155:84532",
 *         "amount": "2000",
 *         "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
 *         "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
 *         "maxTimeoutSeconds": 120,
 *         "extra": {
 *           "name": "USDC",
 *           "version": "2"
 *         }
 *       },
 *       {
 *         "scheme": "exact",
 *         "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
 *         "amount": "2000",
 *         "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
 *         "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
 *         "maxTimeoutSeconds": 120,
 *         "extra": {
 *           "feePayer": "<the facilitator's fee payer>"
 *         }
 *       }
 *     ],
 *     "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
 *   }
 */
