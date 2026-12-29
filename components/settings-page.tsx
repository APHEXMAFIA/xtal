"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { PrismLink } from "./prism-link";
import { AgentKeysCard } from "./agent-keys-card";
import { OwnerControls } from "./owner-controls";
import { formatRank, formatReturn, type PlayerProfile } from "@/lib/profile";
import { SUPPORT_HREF } from "@/lib/support";
import { useInterfacePreferences } from "./preferences-provider";
import {
  DEFAULT_PREFERENCES,
  preferenceAmountError,
  type InterfacePreferences,
} from "@/lib/preferences";
export function SettingsPage({
  preview,
  username,
  accountProfile,
}: {
  preview: boolean;
  username?: string;
  accountProfile?: PlayerProfile;
}) {
  const { preferences, ready, warning, save, reset } =
    useInterfacePreferences();
  const [draft, setDraft] = useState<InterfacePreferences>({
    ...DEFAULT_PREFERENCES,
  });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(preferences);
  const baseline = useRef(preferences);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const initialized = useRef(false);
  const locked = useRef(false);
  const confirmation = useRef<HTMLDialogElement>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (
      ready &&
      (!initialized.current ||
        JSON.stringify(draftRef.current) === JSON.stringify(baseline.current))
    ) {
      setDraft({ ...preferences });
      initialized.current = true;
    }
    baseline.current = preferences;
  }, [ready, preferences]);
  function edit(patch: Partial<InterfacePreferences>) {
    setDraft((value) => ({ ...value, ...patch }));
    setMessage("");
    setError("");
    setChecked(false);
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (locked.current || !ready) return;
    setChecked(true);
    if (preferenceAmountError(draft.defaultBuyAmount)) {
      amountInput.current?.focus();
      return;
    }
    locked.current = true;
    setPending(true);
    setMessage("");
    setError("");
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    const succeeded = save(draft);
    if (succeeded) setMessage("Saved in this browser.");
    else
      setError(
        "Changes were not saved. Try again when browser storage is available.",
      );
    setPending(false);
    locked.current = false;
  }
  async function confirmReset() {
    if (locked.current) return;
    confirmation.current?.close();
    locked.current = true;
    setPending(true);
    setMessage("");
    setError("");
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    if (reset()) {
      setDraft({ ...DEFAULT_PREFERENCES });
      setChecked(false);
      setMessage("Interface preferences reset in this browser.");
    } else
      setError(
        "Preferences were not reset. Your saved settings have not changed.",
      );
    setPending(false);
    locked.current = false;
  }
  return (
    <div className="settings-page">
      <a className="skip-link" href="#settings-main">
        Skip to content
      </a>
      <header className="profile-topbar">
        <Brand preview={preview} />
        <div className="topbar-end">
          <AccountControl
            preview={preview}
            username={username}
            active="settings"
          />
          {preview && <span className="demo-indicator">Demo</span>}
        </div>
      </header>
      <main id="settings-main" className="profile-main settings-main">
        <Link className="profile-back" href={preview ? "/?preview=1" : "/"}>
          ← Back to Market
        </Link>
        <div className="settings-heading">
          <div>
            <h1>Settings</h1>
            <p className="secondary">
              Your account and how XTAL looks in this browser.
            </p>
          </div>
        </div>
        {!preview && !username ? (
          <section className="profile-state">
            <h2>Account settings unavailable</h2>
            <p>
              Sign-in is not connected yet. Account-scoped preferences are
              unavailable.
            </p>
            <Link href="/sign-in" className="button">
              Sign in
            </Link>
          </section>
        ) : (
          <>
            <section
              className="settings-account-card"
              aria-label="Account overview"
            >
              <span className="account-initial" aria-hidden="true">
                {username?.slice(0, 2).toUpperCase()}
              </span>
              <div>
                <h2>{username}</h2>
                <Link href={preview ? "/profile?preview=1" : "/profile"}>
                  View Profile →
                </Link>
              </div>
              {accountProfile?.currentSeason && (
                <dl>
                  <div>
                    <dt>Season rank</dt>
                    <dd>{formatRank(accountProfile.currentSeason.rank)}</dd>
                  </div>
                  <div>
                    <dt>Season return</dt>
                    <dd>
                      {formatReturn(accountProfile.currentSeason.returnBps)}
                    </dd>
                  </div>
                </dl>
              )}
            </section>
            <p className="settings-scope-note">
              Preferences apply to{" "}
              {preview
                ? "this browser’s demo account"
                : "your account in this browser"}
              . They do not sync across devices.
            </p>
            {!ready ? (
              <p role="status">Loading preferences…</p>
            ) : (
              <>
                <form onSubmit={submit} noValidate className="settings-form">
                  <fieldset disabled={pending}>
                    <legend className="sr-only">Interface preferences</legend>
                    <section className="settings-section">
                      <h2>Trading</h2>
                      <label htmlFor="default-buy">Default trade amount</label>
                      <p id="default-buy-help">
                        Optional cash amount for new Buy forms. Sell amounts
                        stay empty. Saving never places a trade.
                      </p>
                      <div className="settings-amount">
                        <input
                          ref={amountInput}
                          id="default-buy"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          autoComplete="off"
                          placeholder="No default"
                          maxLength={64}
                          value={draft.defaultBuyAmount}
                          onChange={(event) =>
                            edit({ defaultBuyAmount: event.target.value })
                          }
                          aria-invalid={
                            checked &&
                            !!preferenceAmountError(draft.defaultBuyAmount)
                          }
                          aria-describedby="default-buy-help default-buy-error"
                        />
                        <span>XT</span>
                      </div>
                      <p
                        className="field-error"
                        id="default-buy-error"
                        role="alert"
                      >
                        {checked
                          ? preferenceAmountError(draft.defaultBuyAmount)
                          : null}
                      </p>
                      <p className="settings-hint">
                        Positive whole XT amounts only. Leave blank to start new
                        Buy forms with an empty amount.
                      </p>
                    </section>
                    <section className="settings-section">
                      <h2>Charts</h2>
                      <label htmlFor="default-chart-range">
                        Default chart range
                      </label>
                      <p id="chart-range-help">
                        Use this window when opening Market or a ticker preview.
                      </p>
                      <select
                        id="default-chart-range"
                        aria-describedby="chart-range-help"
                        value={draft.defaultChartRange ?? 60}
                        onChange={(e) =>
                          edit({
                            defaultChartRange: Number(e.target.value) as
                              | 10
                              | 60
                              | 1440,
                          })
                        }
                      >
                        <option value="10">10 minutes</option>
                        <option value="60">1 hour</option>
                        <option value="1440">1 day</option>
                      </select>
                    </section>
                    <section className="settings-section">
                      <h2>Display</h2>
                      <label htmlFor="accent-colour">Accent colour</label>
                      <p id="accent-help">
                        Colours selected items, focus rings and main buttons.
                        Gains stay green and losses red.
                      </p>
                      <select
                        id="accent-colour"
                        aria-describedby="accent-help"
                        value={draft.accent ?? "graphite"}
                        onChange={(e) =>
                          edit({
                            accent: e.target.value as "graphite" | "blue",
                          })
                        }
                      >
                        <option value="graphite">Graphite</option>
                        <option value="blue">Blue</option>
                      </select>
                      <label htmlFor="display-density">Market layout</label>
                      <p id="density-help">
                        Compact spacing fits more market cards on screen.
                      </p>
                      <select
                        id="display-density"
                        aria-describedby="density-help"
                        value={draft.density ?? "comfortable"}
                        onChange={(e) =>
                          edit({
                            density: e.target.value as
                              | "comfortable"
                              | "compact",
                          })
                        }
                      >
                        <option value="comfortable">Comfortable</option>
                        <option value="compact">Compact</option>
                      </select>
                    </section>
                    <section className="settings-section">
                      <h2>Motion</h2>
                      <label htmlFor="motion-preference">Reduced motion</label>
                      <p id="motion-help">
                        Use the operating-system preference, or reduce interface
                        and chart motion in this browser.
                      </p>
                      <select
                        id="motion-preference"
                        value={draft.motion}
                        onChange={(event) =>
                          edit({
                            motion: event.target
                              .value as InterfacePreferences["motion"],
                          })
                        }
                        aria-describedby="motion-help"
                      >
                        <option value="system">Follow system preference</option>
                        <option value="reduce">Reduce motion</option>
                      </select>
                    </section>
                  </fieldset>
                  <div className="settings-save">
                    <button className="button" disabled={pending || !dirty}>
                      {pending ? "Saving…" : "Save changes"}
                    </button>
                    <button
                      type="button"
                      className="button secondary-button"
                      disabled={pending || !dirty}
                      onClick={() => {
                        setDraft({ ...preferences });
                        setError("");
                        setChecked(false);
                        setMessage("Changes discarded.");
                      }}
                    >
                      Discard changes
                    </button>
                    <p role="status">
                      {pending
                        ? "Saving preferences…"
                        : dirty
                          ? "Unsaved changes"
                          : message}
                    </p>
                  </div>
                  {error && (
                    <p className="field-error" role="alert">
                      {error}
                    </p>
                  )}
                  {warning && (
                    <p className="settings-warning" role="status">
                      {warning}
                    </p>
                  )}
                </form>
                {!preview && <PrismLink />}
                {!preview && <AgentKeysCard />}
                {!preview && <OwnerControls />}
                <section
                  className="settings-resources"
                  aria-labelledby="privacy-support-title"
                >
                  <h2 id="privacy-support-title">Privacy and support</h2>
                  <div>
                    <Link href="/privacy">Privacy and account removal →</Link>
                    <Link href="/rules">Game rules →</Link>
                    <a href={SUPPORT_HREF}>Contact Support →</a>
                  </div>
                  <p>
                    For support or removal requests, include your username and
                    describe your request. Never send a password or invitation
                    code.
                  </p>
                </section>
                <section className="settings-reset">
                  <h2>Reset preferences</h2>
                  <p>
                    Restore the default trade, chart, display and motion
                    preferences. This does not reset cash, holdings, trades, or
                    season results.
                  </p>
                  <button
                    className="button secondary-button"
                    disabled={pending}
                    onClick={() => confirmation.current?.showModal()}
                  >
                    Reset preferences
                  </button>
                </section>
              </>
            )}
            <dialog
              className="settings-confirm"
              ref={confirmation}
              aria-labelledby="reset-title"
              aria-describedby="reset-description"
            >
              <h2 id="reset-title">Reset interface preferences?</h2>
              <p id="reset-description">
                Only this browser’s interface preferences{" "}
                {preview ? "for the demo account" : "for your account"} will be
                cleared. Cash, holdings, trades, and season results will not
                change.
              </p>
              <div className="settings-confirm-actions">
                <button
                  className="button secondary-button"
                  autoFocus
                  onClick={() => confirmation.current?.close()}
                >
                  Cancel
                </button>
                <button className="button" onClick={() => void confirmReset()}>
                  Reset preferences
                </button>
              </div>
            </dialog>
          </>
        )}
      </main>
    </div>
  );
}
