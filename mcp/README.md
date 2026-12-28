# XTAL MCP server

Lets Claude (or any MCP client) read your XTAL market and trade on your account, and gives bot code the same
thing as a small library. It signs in as you and uses the website's own API, so fees, trade limits, cooldowns,
pauses and the one-trade-per-2-seconds limit all apply. XT is game money.

Needs Node 22.18 or newer. The rules allow one account per person, so run bots on your own account.

## Set up

```bash
cd mcp
npm install
cp .env.example .env    # then put your XTAL username and password in .env
```

Connect Claude Code (use the full path to this folder):

```bash
claude mcp add xtal -s user -- node /full/path/to/xtal-market/mcp/src/server.ts
```

Or in the Claude desktop app, Settings → Developer → Edit Config, then restart the app:

```json
{ "mcpServers": { "xtal": { "command": "node", "args": ["/full/path/to/xtal-market/mcp/src/server.ts"] } } }
```

## Talk to it

- "What's the market doing?"
- "Show me the last hour of the top coin."
- "What would 10 XT of that coin get me?"
- "Buy 10 XT of it." / "Sell all of it."
- "How am I doing on the leaderboard?"

| Tool | Does |
| --- | --- |
| `get_market` | Prices, your cash, holdings, rank, rules, warned big moves |
| `get_price_history` | One coin over 10m, 30m, 1h, 1d or 7d |
| `get_leaderboard` | Season standings |
| `get_my_trades` | Your latest 50 trades |
| `get_quote` | What a trade would get, without trading |
| `place_trade` | Trades for real; refuses a price more than 1% worse than the quote unless you allow more |

## Watch Claude think and act

A page on your own computer where you give Claude orders and see its thinking, every tool it runs and what
came back. Add `ANTHROPIC_API_KEY` to `mcp/.env` next to your XTAL sign-in, then:

```bash
npm run view            # then open the link it prints
```

- Claude can only look until you tick **Allow real trades**.
- **Stop** ends the reply and blocks any trade not yet sent.
- Each message costs API credit; the token count is at the top of the page.
- The default model is `claude-opus-5-6` with summarized thinking (`CLAUDE_MODEL` changes it). The model returns a
  summary of its thinking, not the raw text.
- The page answers only to this computer, and only through the printed link: the code after `#` changes on every start.

## Write a bot

```ts
import { fromEnv } from './src/xtal.ts';

const xtal = fromEnv(); // signs in with mcp/.env
const { coins } = await xtal.market();
await xtal.trade('buy', coins[0].symbol, '5'); // 5 XT
await xtal.trade('sell', coins[0].symbol, 'all');
```

`npm run watch` runs [examples/watch.ts](examples/watch.ts), which only reads. Errors carry a `code` such as
`SELL_COOLDOWN` or `INSUFFICIENT_CASH`. If a reply to a trade is lost, the library asks the server what
happened and never sends the order a second time.

`npm test` and `npm run typecheck` check this folder.
