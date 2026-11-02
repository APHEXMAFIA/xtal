import Link from "next/link";
import { Brand } from "@/components/brand";
export default function Rules() {
  return (
    <>
      <header className="profile-topbar">
        <Brand />
      </header>
      <main className="profile-main">
        <Link className="profile-back" href="/">
          ← Back to Market
        </Link>
        <h1>Rules</h1>
        <p>XTAL is an invitation-only trading game for players aged 13 and over in the United States. XT credits and coins have no cash value. There are no payments or cash prizes.</p>
        <h2>Orders and fees</h2>
        <p>Buy with XT credits or sell coins you hold. A buy amount is the cash you spend, not a coin count. Prices shown per coin are indicative: your order changes the pool price, so the execution price can differ.</p>
        <p>Each trade has a 1% fee, rounded up to the next 0.01 XT, and a minimum value of 1 XT. A sale of your exact entire holding may be below the minimum, but must still return XT after fees and obey cooldowns and trade limits. Very small holdings may not return any XT. The maximum is the greater of 5% of the coin’s pool cash or 50 XT. The trade form shows the current maximum, fee and estimated amount received.</p>
        <p>Review the quote before confirming. Confirmation allows up to 2% less output than the estimate. If the price moves beyond that, review a new quote. An unconfirmed outcome must be checked against your receipts before placing another order.</p>
        <h2>Cooldowns and pauses</h2>
        <p>You must wait five minutes after your latest buy of a coin before selling it. Another buy starts that holding’s cooldown again. The trade form shows when you can sell.</p>
        <p>A trade that moves a coin’s price at least 25% from its reference price over five minutes triggers a three-minute pause on player trading in that coin. The triggering trade stands. The engine can still move its price during the pause.</p>
        <h2>Market movement</h2>
        <p>
          Trades and the market engine both move prices. While players are watching, the engine checks for moves in 15-second steps. Activity, daily moods and larger rising or falling events affect movement. A quiet period can produce one catch-up move when someone returns. Prices can move sharply; gains are not guaranteed.
        </p>
        <p>Charts connect recorded observations and may group activity into time buckets. Dashed segments identify catch-up moves. A ticker’s percentage and chart colour describe the selected time window. A price can fall on its latest update and still be up over that window. If the window’s reference price is missing, its change is unavailable.</p>
        <h2>Accounts and seasons</h2>
        <p>One account per person. Extra accounts are removed.</p>
        <p>XTAL keeps a random note in this browser to spot shared accounts. It isn't used for anything else.</p>
        <p>
          Seasons reset Sundays at 6 PM Pacific. Each new season starts eligible players with 50 XT. Return rankings value your cash plus selling each full holding after fees and price impact. The leaderboard also supports completed trade count; it does not show other players’ wealth.
        </p>
        <p>Temporary beta access ends November 1, 2026 at 6 PM Pacific. Public entry opens November 2, 2026 at 7 AM Pacific, after the fresh season is ready. Queued players enter in order; reaching zero on the countdown alone does not grant access.</p>
        <p><Link href="/privacy">Privacy and account-removal information</Link>.</p>
      </main>
    </>
  );
}
