"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  DEFAULT_PREFERENCES,
  readPreferences,
  writePreferences,
  clearPreferences,
  preferenceKey,
  type InterfacePreferences,
  type PreferenceStorage,
} from "@/lib/preferences";
type PreferencesContext = {
  preferences: InterfacePreferences;
  ready: boolean;
  warning: string;
  save: (next: InterfacePreferences) => boolean;
  reset: () => boolean;
};
const Preferences = createContext<PreferencesContext>({
  preferences: DEFAULT_PREFERENCES,
  ready: false,
  warning: "",
  save: () => false,
  reset: () => false,
});
export function PreferencesProvider({
  scope,
  storageBlocked = false,
  children,
}: {
  scope: string | null;
  storageBlocked?: boolean;
  children: React.ReactNode;
}) {
  const [preferences, setPreferences] = useState<InterfacePreferences>({
    ...DEFAULT_PREFERENCES,
  });
  const [ready, setReady] = useState(false);
  const [warning, setWarning] = useState("");
  const storage = useCallback((): PreferenceStorage => {
    if (storageBlocked) throw new Error("Storage unavailable");
    return window.localStorage;
  }, [storageBlocked]);
  useEffect(() => {
    function read() {
      if (!scope) {
        setPreferences({ ...DEFAULT_PREFERENCES });
        setReady(true);
        return;
      }
      try {
        const result = readPreferences(storage(), scope);
        setPreferences(result.preferences);
        setWarning(result.warning);
      } catch {
        setPreferences({ ...DEFAULT_PREFERENCES });
        setWarning("Browser storage is unavailable. Changes cannot be saved.");
      }
      setReady(true);
    }
    read();
    function changed(event: StorageEvent) {
      if (event.key === null || event.key === preferenceKey(scope || ""))
        read();
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [scope, storage]);
  useEffect(() => {
    document.documentElement.dataset.motion = preferences.motion;
    document.documentElement.dataset.density = preferences.density ?? "comfortable";
    document.documentElement.dataset.accent = preferences.accent ?? "graphite";
    return () => {
      delete document.documentElement.dataset.motion;
      delete document.documentElement.dataset.density;
      delete document.documentElement.dataset.accent;
    };
  }, [preferences.motion, preferences.density, preferences.accent]);
  const save = useCallback(
    (next: InterfacePreferences) => {
      if (!scope || !ready) return false;
      try {
        writePreferences(storage(), scope, next);
        setPreferences({ ...next });
        setWarning("");
        return true;
      } catch {
        setWarning(
          "Preferences could not be saved. Browser storage may be blocked or full.",
        );
        return false;
      }
    },
    [scope, ready, storage],
  );
  const reset = useCallback(() => {
    if (!scope || !ready) return false;
    try {
      clearPreferences(storage(), scope);
      setPreferences({ ...DEFAULT_PREFERENCES });
      setWarning("");
      return true;
    } catch {
      setWarning(
        "Preferences could not be reset. Browser storage may be unavailable.",
      );
      return false;
    }
  }, [scope, ready, storage]);
  return (
    <Preferences.Provider value={{ preferences, ready, warning, save, reset }}>
      {children}
    </Preferences.Provider>
  );
}
export function useInterfacePreferences() {
  return useContext(Preferences);
}
