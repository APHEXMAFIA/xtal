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
          Prices drift a little on their own between trades.
        </p>
        <p>One account per person. Extra accounts are removed.</p>
        <p>XTAL keeps a random note in this browser to spot shared accounts. It isn't used for anything else.</p>
        <p>
          Rankings use percent return and full-position sell values after fees.
          Seasons reset Sundays at 6 PM Pacific.
        </p>
      </main>
    </>
  );
}
