# Tutorial — x402-notify

From `git clone` to a paid call returning a real artifact, then to mainnet.

## 1. Install

```bash
git clone https://github.com/nirholas/x402-notify
cd x402-notify
npm install
```

Node `^22.20.0 || >=24.5.0` is required (the server uses the built-in `fetch`).

## 2. Configure (optional)

```bash
cp .env.example .env
```

Every value already has a working default, so you can skip this entirely. The two you'll eventually want to change:

```bash
PAY_TO_ADDRESS=0xYourEvmAddress            # where USDC on Base lands
SOLANA_PAY_TO_ADDRESS=YourSolanaAddress    # where USDC on Solana lands
```

Left unset, the server uses the suite's own receive addresses and says so on startup:

```
note: using suite default payTo — set PAY_TO_ADDRESS/SOLANA_PAY_TO_ADDRESS to receive funds yourself
```

### Live delivery (optional, per channel)

**Telegram** — message [@BotFather](https://t.me/botfather), send `/newbot`, copy the token:

```bash
TELEGRAM_BOT_TOKEN=123456789:AAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

**Email** — any SMTP server will do:

```bash
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=you@gmail.com
SMTP_PASS=your-app-password        # not your login password
SMTP_FROM="Acme Alerts <you@gmail.com>"
```

Each channel is independent. `GET /health` reports both:

```json
{ "channels": { "telegram": "live", "email": "fixture" } }
```

## 3. Run the server

```bash
npm run dev
```

```
x402-notify listening on http://localhost:4025
  data source: fixture
  payment rails:
    evm     eip155:84532                             → 0x40252CFDF8B20Ed757D61ff157719F33Ec332402
    solana  solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1  → WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW
    facilitator: https://x402.org/facilitator
  paid routes:
    POST /telegram           $0.002
    POST /email              $0.002
  free routes: GET /health, GET /.well-known/x402
```

Check it's alive — `/health` is free:

```bash
curl -s http://localhost:4025/health
```

## 4. Your first 402

Call a paid route with no payment:

```bash
curl -i -X POST http://localhost:4025/telegram \
  -H 'Content-Type: application/json' \
  -d '{"chatId":"123456789","text":"Deploy finished - all 412 tests green."}'
```

You get `HTTP/1.1 402 Payment Required` with a `PAYMENT-REQUIRED` header (base64) and the same object as the body, listing **both** rails:

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "http://localhost:4025/telegram",
    "description": "Deliver one Telegram message — message id and chat returned in-response",
    "mimeType": "application/json",
    "serviceName": "x402-notify"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "eip155:84532",
      "amount": "2000",
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "maxTimeoutSeconds": 120,
      "extra": {
        "name": "USDC",
        "version": "2"
      }
    },
    {
      "scheme": "exact",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      "amount": "2000",
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "maxTimeoutSeconds": 120,
      "extra": {
        "feePayer": "<the facilitator's fee payer>"
      }
    }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

Read it as: *"pay $0.002 of USDC to one of these two addresses, on whichever chain you prefer, then ask again."* `amount` is in atomic units — USDC has 6 decimals, so `"2000"` is `$0.002`. Networks are CAIP-2 ids: `eip155:84532` is Base Sepolia and `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` is Solana Devnet, the defaults. `extensions.bazaar` tells an agent how to call the route and what comes back.

## 5. Pay for it

### EVM (Base) — `@x402/fetch`

The included client does the whole dance. Give it a funded key:

```bash
# A Base Sepolia key with testnet USDC. Faucet: https://faucet.circle.com
export PRIVATE_KEY=0xYourTestnetPrivateKey
npm run client
```

`wrapFetchWithPayment` from the official `@x402/fetch` client catches the 402, reads the `PAYMENT-REQUIRED` header, signs an EIP-3009 USDC authorization for the amount quoted, and replays the request with the `PAYMENT-SIGNATURE` header. You never write the retry loop.

Both routes settle the payment before the message is sent (a delivered message cannot be unsent), so a request rejected after payment (400, delivery_rejected, 502) is still charged.

### Solana

A Solana wallet signs a serialized SPL transfer rather than typed data, so the server exposes two helpers:

```bash
# 1. Ask for the transaction that satisfies the Solana accept
curl -s -X POST 'http://localhost:4025/api/x402-checkout?action=prepare' \
  -H 'content-type: application/json' \
  -d '{"accept": <the solana entry from the 402 body>, "buyer": "<your base58 pubkey>"}'
# → { "tx_base64": "...", "recent_blockhash": "..." }

# 2. Sign tx_base64 with your wallet, then wrap it into a PAYMENT-SIGNATURE value
curl -s -X POST 'http://localhost:4025/api/x402-checkout?action=encode' \
  -H 'content-type: application/json' \
  -d '{"accept": <same accept>, "signed_tx_base64": "<signed>", "resource_url": "<resource.url from the 402>"}'
# → { "x_payment": "..." }
```

Then retry the original request with `PAYMENT-SIGNATURE: <x_payment>`. In a browser, [`@three-ws/x402-payment-modal`](https://www.npmjs.com/package/@three-ws/x402-payment-modal) does all of this from a single `<button>`.

## 6. Read the artifact

```json
{
  "source": "fixture",
  "channel": "telegram",
  "delivered": false,
  "messageId": 188435,
  "chat": {
    "id": 123456789,
    "type": "private",
    "title": null,
    "username": null
  },
  "deliveredAt": "2026-08-07T12:00:00.000Z",
  "textLength": 38,
  "parseMode": "Markdown",
  "silent": false,
  "dryRunReason": "TELEGRAM_BOT_TOKEN is not set, so no message was sent. The request was validated exactly as a live send would be, and this is the receipt shape you will get once a token is configured.",
  "payment": {
    "success": true,
    "rail": "evm",
    "network": "eip155:84532",
    "transaction": "0x9c1f…",
    "payer": "0xA11ce…",
    "amount": "2000",
    "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    "resource": "http://localhost:4025/telegram"
  }
}
```

Two things to notice:

- **The artifact is in the body.** There's no job id to poll and no webhook to wait for — the thing you paid for is right there.
- **`payment` is your receipt.** It says which rail you paid on, who paid, and how much. The route settles before it runs, so `transaction` is the settled hash or signature; the `PAYMENT-RESPONSE` header (`{ success, transaction, network, payer }`) carries the same settlement. Log it; it's your proof of purchase.

Two fields decide everything an agent needs to know:

- **`delivered`** — `true` only when the message actually left. A dry run is `false` and carries `dryRunReason`.
- **`receipt.smtpResponse`** (email) — the literal line the receiving server returned, e.g. `250 2.0.0 OK 1738012345 x1-20020a05 - gsmtp`. That's the strongest delivery evidence SMTP offers, and it's yours in the response body.

For Telegram, `messageId` plus `chat.id` is a permanent handle: an agent can use it later to edit, reply to, or delete the message it sent.

## 7. Go to mainnet

Testnet USDC is fine for development. For real money:

```bash
NETWORK=base                                   # Base mainnet; Solana follows (mainnet)
# FACILITATOR_URL defaults to https://facilitator.payai.network on mainnet
# (x402.org settles only Base Sepolia and Solana Devnet)
SOLANA_RPC_URL=https://your-dedicated-rpc      # the public RPC is rate-limited
PAY_TO_ADDRESS=0xYourEvmAddress
SOLANA_PAY_TO_ADDRESS=YourSolanaAddress
```

Then deploy anywhere that runs Node, set `PUBLIC_BASE_URL` to your public origin so the 402 `resource` field is right, and submit that origin to [x402scan.com](https://x402scan.com) / the x402 Bazaar / [agentic.market](https://agentic.market) — they read `/.well-known/x402` and list you automatically.

## Next

- [API reference](api.md) — every parameter and response field
- [For AI agents](agents.md) — discovery, MCP, and the skill.md contract
- [`examples/curl.md`](https://github.com/nirholas/x402-notify/blob/main/examples/curl.md) — the raw HTTP walkthrough
