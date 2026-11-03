import Link from "next/link";
import { Brand } from "@/components/brand";

// Shown for unknown addresses, and for /operator while the staff panel is off (still a 404 response).
export default function NotFound() {
  return (
    <div className="profile-page">
      <header className="profile-topbar">
        <Brand />
      </header>
      <main className="profile-main">
        <section className="empty-state">
          <h1>Page not found</h1>
          <p>This address doesn&apos;t exist in XTAL.</p>
          <Link className="button" href="/">
            Go to Market
          </Link>
        </section>
      </main>
    </div>
  );
}
