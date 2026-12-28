// A starting point for a bot: prints prices every 15 seconds. It only reads.
// To trade, call xtal.trade('buy', 'SYMBOL', '5') or xtal.trade('sell', 'SYMBOL', 'all').
// Note: a running bot counts as a player watching, so the market keeps moving while it runs.
import { fromEnv } from '../src/xtal.ts';

const xtal = fromEnv();
for (;;) {
  try {
    const market = await xtal.market();
    console.log(market.time, market.coins.map((c) => `${c.symbol} ${c.price}`).join('  '), `cash ${market.you.cash}`);
  } catch (error) {
    console.error((error as Error).message);
  }
  await new Promise((done) => setTimeout(done, 15_000));
}
