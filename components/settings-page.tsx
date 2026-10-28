"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { useInterfacePreferences } from "./preferences-provider";
import {
  DEFAULT_PREFERENCES,
  preferenceAmountError,
  type InterfacePreferences,
} from "@/lib/preferences";
export function SettingsPage({
  preview,
  username,
}: {
  preview: boolean;
  username?: string;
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
        <h1>Settings</h1>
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
                <form onSubmit={submit} noValidate>
                  <fieldset disabled={pending}>
                    <legend className="sr-only">Interface preferences</legend>
                    <section className="settings-section">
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
                        <span>CR</span>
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
                        Positive whole cash units only. Leave blank to keep the
                        existing default.
                      </p>
                    </section>
                    <section className="settings-section">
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
                    <section className="settings-section">
                      <label htmlFor="sidebar-preference">
                        Desktop sidebar
                      </label>
                      <p id="sidebar-help">
                        Remember your navigation layout. The mobile menu remains
                        available in either state.
                      </p>
                      <select
                        id="sidebar-preference"
                        value={draft.sidebar}
                        onChange={(event) =>
                          edit({
                            sidebar: event.target
                              .value as InterfacePreferences["sidebar"],
                          })
                        }
                        aria-describedby="sidebar-help"
                      >
                        <option value="expanded">Expanded</option>
                        <option value="collapsed">Collapsed</option>
                      </select>
                    </section>
                  </fieldset>
                  <div className="settings-save">
                    <button className="button" disabled={pending || !dirty}>
                      {pending ? "Saving…" : "Save changes"}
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
                <section className="settings-reset">
                  <h2>Reset preferences</h2>
                  <p>
                    Restore the default amount, motion, and sidebar preferences.
                    This does not reset cash, holdings, trades, or season
                    results.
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
