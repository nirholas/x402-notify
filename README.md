# x402-notify

x402-notify is a TypeScript Express service that sends one Telegram bot message or one SMTP email per request and returns the delivery receipt in the response, charging $0.002 per message in USDC over x402 (HTTP 402) on Base or Solana. It sends nothing until you configure a bot token or an SMTP server; until then each channel runs as a labelled dry run.

`POST /telegram` posts through a Telegram bot and returns the message id, the chat Telegram resolved and the delivery time. `POST /email` relays over SMTP and returns the server's acceptance line (for example `250 2.0.0 OK ...`), the Message-ID, the accepted and rejected recipients and the envelope. The payment receipt comes back in the same body as the delivery receipt.

**Dry run by default.** With no `TELEGRAM_BOT_TOKEN` the Telegram channel validates the request, sends nothing and answers `200` with `source: "fixture"`, `delivered: false` and a `dryRunReason`. With no `SMTP_HOST` the email channel does the same, with a made-up `250` line in the receipt. The paywall does not know about dry runs, so **a dry-run call is still charged**. Each channel switches to live independently when its variable is set, and `GET /health` reports which is which.

## Install and run

Needs Node `^22.20.0 || >=24.5.0`.

```bash
git clone https://github.com/nirholas/x402-notify && cd x402-notify
npm install
cp .env.example .env     # optional, every value has a default
npm run dev              # http://localhost:4025
```

An unpaid call returns the `402` challenge with both rails:

```bash
curl -i -X POST http://localhost:4025/telegram \
  -H 'Content-Type: application/json' \
  -d '{"chatId":"123456789","text":"Deploy finished, all tests green."}'
```

The paid call, from a Base Sepolia wallet holding test USDC ([faucet](https://faucet.circle.com)):

```bash
PRIVATE_KEY=0x... npm run client
```

## Payment requirements

Both routes cost `$0.002` (2000 atomic USDC). The service speaks x402 v2: the unpaid response is `402` with the `PaymentRequired` object (`x402Version: 2`) in the `PAYMENT-REQUIRED` header (base64) and as the body, scheme `exact`, `maxTimeoutSeconds: 120`, CAIP-2 network ids and one `accepts` entry per rail. The client retries with a `PAYMENT-SIGNATURE` header and gets the settlement in `PAYMENT-RESPONSE`; v1 clients that send `X-PAYMENT` get a 402 asking them to upgrade. Read from `src/payments.ts` and `src/x402.ts`:

| Rail | Network (default) | Override |
|---|---|---|
| EVM | `eip155:84532` (Base Sepolia) | `NETWORK=base` (or `eip155:8453`) for Base mainnet |
| Solana | follows `NETWORK`: `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (Devnet) with Base Sepolia, `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` (mainnet) with Base | `SOLANA_NETWORK=devnet` or `mainnet-beta` (or a CAIP-2 id) |

Both rails default to testnets. One facilitator, `FACILITATOR_URL`, settles both: `https://x402.org/facilitator` when both rails are testnets (it settles only Base Sepolia and Solana Devnet), `https://facilitator.payai.network` otherwise (free, no key). At startup the server reads the facilitator's `/supported` list and leaves out any rail it cannot settle. `payTo` defaults to the suite's public receive addresses (`PAY_TO_ADDRESS`, `SOLANA_PAY_TO_ADDRESS`); the server prints a note at startup while either is the suite default. The Solana fee payer is the facilitator's, read from its `/supported` list, so a buyer needs USDC but no SOL.

Both routes settle the payment before the route handler runs (they are marked `settleFirst` in `src/server.ts`): a delivered message cannot be unsent, so the money has to move first. If settlement fails, the answer is a 402 and nothing is sent.

## API

| Route | Price | Body | Returns |
|---|---|---|---|
| `POST /telegram` | $0.002 | `chatId` and `text` required; `parseMode` (`Markdown`, `MarkdownV2`, `HTML`), `silent`, `disableWebPagePreview` optional | `messageId`, `chat`, `deliveredAt`, `textLength`, `delivered`, `source`, `payment` |
| `POST /email` | $0.002 | `to`, `subject` and one of `text` or `html` required; `from`, `replyTo`, `cc`, `bcc` optional | `receipt` (`smtpResponse`, `smtpCode`, `messageId`, `host`, `acceptedAt`), `accepted`, `rejected`, `envelope`, `delivered`, `source`, `payment` |
| `GET /health` | free | none | `{ok, service, channels: {telegram, email}, rails}` |
| `GET /.well-known/x402` | free | none | Discovery manifest |

Limits enforced by the code: Telegram `text` at most 4096 characters; email at most 50 addresses in each of `to`, `cc` and `bcc`, subject at most 998 characters, JSON body at most 512 KB. Field reference: [docs/api.md](docs/api.md), [skill.md](skill.md), [openapi.json](openapi.json).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4025` | Listen port |
| `TELEGRAM_BOT_TOKEN` | unset (dry run) | Live Telegram delivery; free from @BotFather |
| `TELEGRAM_BASE_URL` | `https://api.telegram.org` | Self-hosted Bot API server |
| `SMTP_HOST` | unset (dry run) | Live email relay |
| `SMTP_PORT`, `SMTP_SECURE` | `587` (STARTTLS), implicit TLS on `465` | Connection mode |
| `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | unset | SMTP credentials and default From address |
| `PAY_TO_ADDRESS`, `SOLANA_PAY_TO_ADDRESS` | suite public receive addresses | Where fees are paid |
| `NETWORK`, `SOLANA_NETWORK` | `base-sepolia`; Solana follows `NETWORK` (Devnet) | Payment networks |
| `FACILITATOR_URL` | x402.org on testnets, PayAI on mainnet | One facilitator for both rails; it also supplies the Solana fee payer |
| `PUBLIC_BASE_URL` | request host | Base of the `resource` URL in the 402 |

To find a Telegram `chatId`, message your bot, then read `result[].message.chat.id` from `https://api.telegram.org/bot<TOKEN>/getUpdates`. For a channel use `@channelusername` and make the bot an admin.

## FAQ

### What is x402-notify?

A pay-per-message notification service for agents. An agent that needs to ping a Telegram chat or send an email pays $0.002 in USDC for that one message and gets the provider's receipt back in the same response, with no account and no subscription.

### Does it actually send messages?

Only after you configure it. A fresh install is a dry run on both channels: it validates the request, sends nothing and says so with `delivered: false`, `source: "fixture"` and a `dryRunReason`. Set `TELEGRAM_BOT_TOKEN` for live Telegram, `SMTP_HOST` for live email. Live Telegram sets `delivered: true`; live email sets it when the server accepted at least one recipient.

### Am I charged for a dry run or a rejected request?

Yes to both. Both routes settle payment before the handler runs, because a sent message cannot be taken back, so a missing field (`400`), a Telegram or SMTP refusal (`400 delivery_rejected`) and an unreachable provider (`502 upstream_error`) are charged like a success. The cases that are not charged are a failed settlement (`402`), an unreachable facilitator during settlement (`502 settlement_error`) or verification (`502 facilitator_unreachable`); nothing is sent in those cases. Check `GET /health` for `channels` before paying, and validate the request on the client.

### What does the email receipt prove?

That the SMTP server you configured accepted the message for delivery, quoting its own reply line and Message-ID. It is not proof the recipient read it, or that it reached an inbox. Rejected recipients are listed in `rejected`.

### Can a caller choose the From address or the chat?

Yes. `from` and `replyTo` in an email request override the configured sender, subject to what your SMTP server allows, and `chatId` can be any chat the bot can post to. Anyone who pays can use your bot and your SMTP account, so run it on credentials you are willing to expose to paying callers.

### Which SMTP servers work?

Any server nodemailer can reach: `SMTP_HOST` with `SMTP_PORT` (default 587 with STARTTLS, 465 for implicit TLS), optional `SMTP_USER` and `SMTP_PASS`. Without credentials it tries an unauthenticated relay.

### Which networks do I pay on, and which are real money?

USDC on Base (Base Sepolia, `eip155:84532`, by default) or Solana (Devnet by default; mainnet when `NETWORK=base`). Both default to test networks, so a first run moves no real money. The default `payTo` addresses belong to the suite, not to you, so set your own before charging anyone.

### Does it have a test suite?

No. `npm run typecheck` runs `tsc --noEmit`, and `npm run client` runs a paid call against a running server.

## More

Agent-facing docs: [skill.md](skill.md), `GET /.well-known/x402` on a running server, [examples/mcp-tool.md](examples/mcp-tool.md), [examples/curl.md](examples/curl.md). For a browser checkout, the optional `@three-ws/x402-payment-modal` package reads the 402 challenge and drives the wallet flow for both rails. Docs site: [nirholas.github.io/x402-notify](https://nirholas.github.io/x402-notify/) ([tutorial](https://nirholas.github.io/x402-notify/tutorial.md), [API](https://nirholas.github.io/x402-notify/api.md), [agents](https://nirholas.github.io/x402-notify/agents.md)). Part of the [x402 Suite](https://github.com/nirholas/x402-suite). Contact: nichxbt@gmail.com.

## License

[Apache-2.0](LICENSE)

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=nirholas/x402-notify&type=Date)](https://www.star-history.com/#nirholas/x402-notify&Date)

<!-- three.ws:growth -->
## Support the project

If x402-notify saves you time, **[star it on GitHub](https://github.com/nirholas/x402-notify)**. Stars are how other developers and AI agents find the repositories worth trusting, and they cost you one click.

Know someone who would use it? [Post on X](https://twitter.com/intent/tweet?text=x402-notify%3A%20Real%20message%20delivery%20per-message%3A%20Telegram%20bot%20messages%20and%20SMTP%20email%20with%20delivery%20receipts&url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-notify) · [Share on Bluesky](https://bsky.app/intent/compose?text=x402-notify%3A%20Real%20message%20delivery%20per-message%3A%20Telegram%20bot%20messages%20and%20SMTP%20email%20with%20delivery%20receipts%20https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-notify) · [Share on LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-notify) · [Submit to Hacker News](https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-notify&t=x402-notify%3A%20Real%20message%20delivery%20per-message%3A%20Telegram%20bot%20messages%20and%20SMTP%20email%20with%20delivery%20receipts) · [Share on Reddit](https://www.reddit.com/submit?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-notify&title=x402-notify%3A%20Real%20message%20delivery%20per-message%3A%20Telegram%20bot%20messages%20and%20SMTP%20email%20with%20delivery%20receipts)

## Built for AI agents too

Coding agents and LLM tooling can read this repo directly: [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt), [llms-full.txt](./llms-full.txt). Point an agent at `https://github.com/nirholas/x402-notify` and it has the context it needs.

## More from the same author

- [All repositories by nirholas](https://github.com/nirholas/nirholas#readme): the full catalog, grouped by topic
- [three.ws](https://three.ws): the platform for 3D AI agents with Solana wallets, a skill marketplace and x402 payments
- Questions or ideas: [open an issue](https://github.com/nirholas/x402-notify/issues) or [start a discussion](https://github.com/nirholas/x402-notify/discussions)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nirholas/x402-notify)](https://github.com/nirholas/x402-notify/graphs/contributors)

<!-- /three.ws:growth -->

<!-- nirholas:watermark -->

---

<p align="center">
  Built by <a href="https://github.com/nirholas"><b>nirholas</b></a> · <a href="https://x.com/nichxbt">@nichxbt</a> · <a href="https://github.com/nirholas">github.com/nirholas</a>
</p>

<!-- /nirholas:watermark -->
