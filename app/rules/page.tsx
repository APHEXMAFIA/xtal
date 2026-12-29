import Link from "next/link";
import { Brand } from "@/components/brand";
import { SCHOOL_NOTICE, SCHOOL_NOTICE_TITLE } from "@/lib/school-notice";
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
        <section id="school-hours" className="rules-notice" aria-labelledby="school-hours-title">
          <h2 id="school-hours-title">{SCHOOL_NOTICE_TITLE}</h2>
          {SCHOOL_NOTICE.map((line) => <p key={line}>{line}</p>)}
        </section>
        <p>XTAL is an invitation-only trading game for players aged 13 and over in the United States. XT credits and coins have no cash value. There are no payments or cash prizes.</p>
        <h2>Orders and fees</h2>
        <p>Buy with XT credits or sell coins you hold. A buy amount is the cash you spend, not a coin count. Prices shown per coin are indicative: your order changes the pool price, so the execution price can differ.</p>
        <p>Each trade has a 1% fee, rounded up to the next 0.01 XT, and a minimum value of 1 XT. The maximum is the greater of 5% of the coin’s pool cash or 50 XT. The trade form shows the current maximum, fee and estimated amount received.</p>
        <p>Buy now and Sell now place the order in one press. It fills only if you get no more than 2% less than the estimate. If the price has moved beyond that, nothing trades and you can press again at the new price. An unconfirmed outcome must be checked against your receipts before placing another order.</p>
        <h2>Market hours</h2>
        <p>XTAL is closed on school days (Monday to Friday) from 7:45 AM to 2:15 PM Pacific. While it is closed, nobody can trade and prices do not move; the market picks up where it left off at 2:15 PM.</p>
        <h2>Cooldowns and pauses</h2>
        <p>You must wait two minutes after your latest buy of a coin before selling it. Another buy starts that holding’s cooldown again. The trade form shows when you can sell.</p>
        <p>A trade that moves a coin’s price at least 25% from its reference price over five minutes triggers a three-minute pause on player trading in that coin. The triggering trade stands. The engine can still move its price during the pause.</p>
        <h2>Market movement</h2>
        <p>
          Trades and the market engine both move prices. Prices keep moving whether or not anyone is playing: the engine checks for moves in 15-second steps around the clock, except while XTAL is closed or paused. Coins drift toward hidden targets that change every few hours, and the engine only moves money between the coins’ pools, so one coin’s engine rise is paid for by the others. Each coin can have up to two big moves a day: after 2:15 PM Pacific on school days, and between 8 AM and 9 PM Pacific on weekends. Each is announced about 5 minutes ahead, with its direction hidden. If the engine is interrupted for more than 5 minutes, one catch-up move of at most 5% per coin happens when it resumes. Prices can move sharply; gains are not guaranteed.
        </p>
        <p>Charts connect recorded observations and may group activity into time buckets. Dashed segments identify catch-up moves. A ticker’s percentage and chart colour describe the selected time window. A price can fall on its latest update and still be up over that window. If the window’s reference price is missing, its change is unavailable.</p>
        <h2>Accounts and seasons</h2>
        <p>One account per person. Extra accounts are removed.</p>
        <p>XTAL keeps a random note in this browser to spot shared accounts. It isn't used for anything else.</p>
        <p>
          Seasons reset Sundays at 6 PM Pacific. Each new season starts eligible players with 50 XT. Return rankings value your cash plus selling each full holding after fees and price impact. The leaderboard also ranks by completed trade count, and there is an available-cash ranking; holdings stay private.
        </p>
        <p><strong>Comeback cash.</strong> If your cash plus the sale value of your coins falls below 10 XT, once per Pacific day you can top it back up to 10 XT from your Portfolio. The top-up counts as starting money for your season return.</p>
        <p><Link href="/privacy">Privacy and account-removal information</Link>.</p>
      </main>
    </>
  );
}
