# API reference — x402-notify

Base URL: `http://localhost:4025` locally, or your deployment's origin.

All paid routes answer `402` when called without a `PAYMENT-SIGNATURE` header. The service speaks x402 v2: the 402 carries the `PaymentRequired` object in the `PAYMENT-REQUIRED` header (base64) and as the body, and lists **both** payment rails. See [tutorial.md](tutorial.md) for the end-to-end flow and [agents.md](agents.md) for the agent integration.

---

## `POST /telegram`

**$0.002** · Deliver one Telegram message to a chat, group or channel.

Posts through a Telegram bot. `chatId` is a numeric chat id (negative for groups) or an `@channelusername` the bot administers. Returns the permanent `messageId` and the chat as Telegram resolved it — type, title and username — so an agent can act on the message it just sent.

`parseMode` is `Markdown`, `MarkdownV2` or `HTML`; omit it for plain text. `silent: true` delivers without a notification sound.

### Request body

```json
{
  "chatId": "123456789",
  "text": "Deploy finished - all 412 tests green.",
  "parseMode": "Markdown",
  "silent": false
}
```

### Example

```bash
curl -s -X POST http://localhost:4025/telegram \
  -H 'Content-Type: application/json' \
  -d '{"chatId":"123456789","text":"Deploy finished - all 412 tests green.","parseMode":"Markdown"}'
```

### Response `200`

`{messageId, chat, deliveredAt}` — the message id and the chat Telegram resolved, usable later to reply to or edit the message. This route settles the payment **before** it runs, so the `payment` field carries the settled `transaction`, and an error below is still charged.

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

### Errors

`400 missing_chat_id` / `missing_text` for an incomplete request. `400 text_too_long` above Telegram's 4,096-character single-message limit. `400 delivery_rejected` when Telegram refuses — the message quotes Telegram's own `description`, usually "chat not found" (wrong id) or "bot was blocked by the user". With no token configured you get `200` with `delivered: false` and a `dryRunReason`, never a false success.

**Charged:** payment settles before the handler runs, so every 4xx and 5xx here (and every dry-run `200`) is returned after the payment has been taken. Only a failed settlement (a `402`, or `settlement_error` when the facilitator cannot be reached) or an unreachable facilitator at verification is free, and nothing is sent then. Validate the request on the client first.

---

## `POST /email`

**$0.002** · Relay one email over SMTP and return the server's acceptance receipt.

Relays through any SMTP server and returns the strongest delivery evidence SMTP offers: the literal reply the receiving server gave when it took responsibility for the message. `to`, `cc` and `bcc` accept a single address, a comma-separated string, or an array (up to 50 each). Provide `text`, `html`, or both — the receiving client picks.

A multi-recipient send is one call and one payment. `accepted` and `rejected` split the recipient list the way the server actually answered, so a partial acceptance is visible rather than hidden behind a single boolean.

### Request body

```json
{
  "to": [
    "dana@example.com"
  ],
  "subject": "Deploy finished",
  "text": "All 412 tests green. Released v2.4.0 to production.",
  "from": "Acme Alerts <alerts@acme.example>"
}
```

### Example

```bash
curl -s -X POST http://localhost:4025/email \
  -H 'Content-Type: application/json' \
  -d '{
    "to": ["dana@example.com"],
    "subject": "Deploy finished",
    "text": "All 412 tests green. Released v2.4.0 to production."
  }'
```

### Response `200`

the SMTP acceptance receipt — raw `250 …` response, reply code, Message-ID, host — plus accepted/rejected recipients and the envelope as sent. This route settles the payment **before** it runs, so the `payment` field carries the settled `transaction`, and an error below is still charged.

```json
{
  "source": "fixture",
  "channel": "email",
  "delivered": false,
  "receipt": {
    "messageId": "<51ecc5.x402-notify@acme.example>",
    "smtpResponse": "250 2.0.0 OK (dry run — SMTP_HOST is not configured)",
    "smtpCode": 250,
    "host": "",
    "acceptedAt": "2026-08-07T12:00:00.000Z"
  },
  "accepted": [
    "dana@example.com"
  ],
  "rejected": [],
  "envelope": {
    "from": "Acme Alerts <alerts@acme.example>",
    "to": [
      "dana@example.com"
    ]
  },
  "subject": "Deploy finished",
  "bodyBytes": 51,
  "dryRunReason": "SMTP_HOST is not set, so no mail was relayed. The request was validated exactly as a live send would be, and this is the receipt shape you will get once SMTP is configured.",
  "payment": {
    "success": true,
    "rail": "solana",
    "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    "transaction": "5xkQ…",
    "payer": "9wFh…",
    "amount": "2000",
    "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    "resource": "http://localhost:4025/email"
  }
}
```

### Errors

`400 missing_recipient` / `missing_subject` / `missing_body` for an incomplete request. `400 invalid_recipient` names the offending address. `400 too_many_recipients` above 50 per field. `400 delivery_rejected` when the server answers 5xx — the message carries the server's own reply line, so you can see whether it was a bad mailbox or a rejected sender. `502 upstream_error` when the server is unreachable; you were charged for the attempt, so the error names the host and the failure.

---

## Free routes

### `GET /health`

```json
{
  "ok": true,
  "service": "x402-notify",
  "channels": { "telegram": "fixture", "email": "fixture" },
  "rails": [
    { "rail": "evm", "network": "eip155:84532" },
    { "rail": "solana", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" }
  ]
}
```

### `GET /.well-known/x402`

The discovery manifest, built from the running server's config. Every resource entry carries its price and an `accepts` array with both rails (CAIP-2 networks). This is what [x402scan.com](https://x402scan.com), the x402 Bazaar and [agentic.market](https://agentic.market) index.

---

## The 402 challenge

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

The `PAYMENT-REQUIRED` header is the base64 of the same object. Networks are CAIP-2 ids: `eip155:84532` is Base Sepolia and `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` is Solana Devnet (the defaults); with `NETWORK=base` they are `eip155:8453` and `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`. `extensions.bazaar` describes how to call the route and what it returns.

Amounts are USDC atomic units (6 decimals): `"2000"` is `$0.002`.

## Settlement receipt

Successful paid responses carry `PAYMENT-RESPONSE`, the facilitator's settlement as base64 JSON:

```json
{
  "success": true,
  "transaction": "0x…",
  "network": "eip155:84532",
  "payer": "0x…"
}
```

The response body's `payment` field holds the payment as the route saw it (`rail`, `network`, `payer`, `amount`, `asset`, `resource`, `transaction`). On routes that settle first, it is the settled hash.

If settlement fails, the answer is a 402 (with the failed settlement in `PAYMENT-RESPONSE`) and no artifact.

## Error codes

| Code | HTTP | Meaning |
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
| `no_payment_rail` | 500 | Neither rail is configured on this instance |
| `facilitator_unreachable` | 502 | The facilitator could not be reached to verify the payment |
| `settlement_error` | 502 | Routes that settle first: the payment verified but the facilitator could not be reached to settle it; the route did not run |
