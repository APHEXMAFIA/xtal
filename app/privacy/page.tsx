import Link from "next/link";
import { Brand } from "@/components/brand";
import { SUPPORT_EMAIL, SUPPORT_HREF } from "@/lib/support";

export default function Privacy() {
  return <>
    <header className="profile-topbar"><Brand /></header>
    <main className="profile-main">
      <Link className="profile-back" href="/">← Back to XTAL</Link>
      <h1>Privacy</h1>
      <p>XTAL is an invitation-only game with fake credits and no cash value. It is intended for players aged 13 and over in the United States.</p>
      <h2>Account and game information</h2>
      <p>Signing up asks for an invite code, a public username and a password. Choose a username that does not identify you. Signup does not ask for a real name, school, personal email, phone number or payment information. Passwords are stored as hashes by the sign-in provider.</p>
      <p>XTAL stores account and session information, invitation redemption, queue position and admission, balances, holdings, trade receipts and season results. Other signed-in players can see usernames, season returns, ranks and completed trade counts on leaderboards. Your detailed receipts, cash and holdings are available to your account and the operator, rather than other players.</p>
      <h2>Service providers and request records</h2>
      <p>Supabase provides sign-in and database storage. Vercel hosts the app. Those services process requests and can hold IP addresses, browser information, timestamps and request logs. The app uses a keyed hash of an IP address for signup rate limiting; this does not mean the providers never hold the IP address.</p>
      <p>XTAL does not install advertising or analytics trackers. Support email uses iCloud Mail. If you email support, your email address, message and any information you include are part of that correspondence.</p>
      <h2>Cookies and browser storage</h2>
      <p>Sign-in cookies keep your session. A separate random browser token helps the operator spot shared accounts. It is not a device fingerprint and is not used for advertising. The token cookie can last one year; shared-browser records are scheduled for removal after 30 days without use.</p>
      <p>Browser storage keeps interface preferences, the last catch-up notice shown and up to 1,500 Portfolio balance observations for each account and season on this browser. These observations can remain after sign-out. Clear local history in Portfolio to remove the current account’s saved series; recording can begin again while you use XTAL. Browser site-data controls can remove all XTAL browser storage. On a shared device, sign out when finished.</p>
      <p>Before sending a trade, this browser saves its account-scoped order intent, amount, minimum output and recovery reference. An unresolved order record remains after navigation, reload or sign-out and blocks new orders in this browser. It contains no password or invitation code. Clearing site data removes this protection; do not clear an unresolved order to retry it. Contact Support if its result cannot be confirmed.</p>
      <h2>Retention and account removal</h2>
      <p>Accounts and game records are kept to run the game. We have not set a fixed deletion period for retained accounting records, support correspondence or provider logs. Provider log and backup retention has not yet been confirmed.</p>
      <p>To request account removal, email <a href={SUPPORT_HREF}>{SUPPORT_EMAIL}</a> with your username and a description of your request. Never send a password or invitation code. Account ownership must be verified before removal.</p>
      <p>The account-removal process removes or replaces sign-in and profile identifiers and clears active sessions. Pseudonymized accounting records, including balances, holdings, ledger entries and invitation redemption references, can remain linked to an internal random identifier so past accounting and conservation checks continue to work. Removing an account does not erase every historical game record or provider log.</p>
      <h2>Support</h2>
      <p>For player support or privacy questions, contact <a href={SUPPORT_HREF}>{SUPPORT_EMAIL}</a>. Include your username and describe the issue. Do not send passwords or invitation codes.</p>
      <p><Link href="/rules">Read the game rules</Link>.</p>
    </main>
  </>;
}
