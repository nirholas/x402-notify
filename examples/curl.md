# Raw HTTP walkthrough — x402-notify

The full 402 → pay → 200 flow with nothing but `curl`. Start the server first:

```bash
npm run dev   # http://localhost:4025
```

## 0. Free routes need no payment

```bash
curl -s http://localhost:4025/health
curl -s http://localhost:4025/.well-known/x402
```

## 1. Ask without paying → `402`

```bash
curl -i -X POST http://localhost:4025/telegram \
  -H 'Content-Type: application/json' \
  -d '{"chatId":"123456789","text":"Deploy finished - all 412 tests green."}'
```

```http
HTTP/1.1 402 Payment Required
Content-Type: application/json
PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Miwi…
```

The `PAYMENT-REQUIRED` header is the base64 of the same object the body carries:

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

**Both rails, one challenge.** Pick either entry:

- the `eip155:84532` (Base Sepolia) entry → sign an EIP-3009 USDC authorization
- the `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (Solana Devnet) entry → sign an SPL `transferChecked`

Networks are CAIP-2 ids. With `NETWORK=base` they are `eip155:8453` (Base) and
`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` (Solana mainnet).

`amount` is in USDC atomic units (6 decimals), so `"2000"` = `$0.002`.

## 2a. Pay on Base (EVM)

The EIP-3009 signature is produced by your wallet, so this step isn't a `curl`. The payload you base64-encode into `PAYMENT-SIGNATURE` is an x402 v2 `PaymentPayload` that echoes the entry you picked in `accepted`:

```json
{
  "x402Version": 2,
  "resource": { "url": "http://localhost:4025/telegram", … },
  "accepted": { <the eip155:84532 entry from accepts> },
  "payload": {
    "signature": "0x…",
    "authorization": {
      "from": "0xYourWallet",
      "to": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "value": "2000",
      "validAfter": "0",
      "validBefore": "1893456000",
      "nonce": "0x…"
    }
  }
}
```

```bash
PAYMENT=$(printf '%s' "$PAYLOAD_JSON" | base64 -w0)
```

In practice let [`@x402/fetch`](https://www.npmjs.com/package/@x402/fetch) build it — see [`agent-client.ts`](agent-client.ts).

## 2b. Pay on Solana

Solana wallets sign serialized transactions, so the server builds one:

```bash
# Save the Solana accept from step 1 (feePayer is whatever the 402 carried)
ACCEPT='{"scheme":"exact","network":"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1","amount":"2000","asset":"4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU","payTo":"WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW","maxTimeoutSeconds":120,"extra":{"feePayer":"FEE_PAYER_FROM_THE_402"}}'

# Build the unsigned transfer
curl -s -X POST 'http://localhost:4025/api/x402-checkout?action=prepare' \
  -H 'content-type: application/json' \
  -d "{\"accept\": $ACCEPT, \"buyer\": \"YOUR_BASE58_PUBKEY\"}"
# → { "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "tx_base64": "…", "recent_blockhash": "…" }

# …sign tx_base64 in your wallet, then wrap it…
curl -s -X POST 'http://localhost:4025/api/x402-checkout?action=encode' \
  -H 'content-type: application/json' \
  -d "{\"accept\": $ACCEPT, \"signed_tx_base64\": \"SIGNED_TX\", \"resource_url\": \"http://localhost:4025/telegram\"}"
# → { "x_payment": "…" }   (an x402 v2 payload: send it as PAYMENT-SIGNATURE)
PAYMENT='<the x_payment value>'
```

The `feePayer` is the facilitator's fee payer: it pays the SOL network fee, so you only need USDC.

## 3. Retry with the header → `200`

```bash
curl -sD - -H "PAYMENT-SIGNATURE: $PAYMENT" -X POST http://localhost:4025/telegram \
  -H 'Content-Type: application/json' \
  -d '{"chatId":"123456789","text":"Deploy finished - all 412 tests green.","parseMode":"Markdown"}'
```

```http
HTTP/1.1 200 OK
PAYMENT-RESPONSE: eyJzdWNjZXNzIjp0cnVlLCJ0cmFuc2FjdGlvbiI6…
```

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

Decode the receipt header:

```bash
echo "$RESPONSE_HEADER" | base64 -d
# {"success":true,"transaction":"0x…","network":"eip155:84532","payer":"0x…"}
```

The body's `payment` field has the rail, network, payer, amount and asset. Both routes settle the payment before the message is sent (a delivered message cannot be unsent), so a request rejected after payment (400, delivery_rejected, 502) is still charged.

## Other routes

### `POST /email` — $0.002

```bash
curl -s -H "PAYMENT-SIGNATURE: $PAYMENT" -X POST http://localhost:4025/email \
  -H 'Content-Type: application/json' \
  -d '{
    "to": ["dana@example.com"],
    "subject": "Deploy finished",
    "text": "All 412 tests green. Released v2.4.0 to production."
  }'
```

## Errors you may hit

| Body `error` | HTTP | Fix |
|---|---|---|
| `missing_chat_id` | 400 | `POST /telegram` called without `chatId` |
| `missing_text` | 400 | `POST /telegram` called without `text` |
| `text_too_long` | 400 | Telegram text exceeds 4,096 characters |
| `missing_recipient` | 400 | `POST /email` called without `to` |
| `invalid_recipient` | 400 | An address in `to`, `cc` or `bcc` isn't a valid email address |
| `too_many_recipients` | 400 | More than 50 addresses in one field |
| `missing_subject` | 400 | `POST /email` called without `subject` |
| `missing_body` | 400 | `POST /email` called with neither `text` nor `html` |
| `delivery_rejected` | 400 | Telegram or the SMTP server refused the message — the message quotes the provider's exact reason |
| `upstream_error` | 502 | The provider was unreachable or failed unexpectedly |
| `facilitator_unreachable` | 502 | The facilitator is down or unreachable — retry; you were not charged |
| (402 with a settlement error) | 402 | The payment verified but did not settle; you were not charged and got no artifact |
