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
        <p>XTAL is a fake-money trading game. No real money.</p>
        <p>
          Prices also drift a little between trades, like a real market. Nobody
          controls the direction.
        </p>
        <p>
          Rankings use percent return and full-position sell values after fees.
          Seasons reset Sundays at 6 PM Pacific.
        </p>
      </main>
    </>
  );
}
