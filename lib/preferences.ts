import { amountIssue } from "./market";
export type InterfacePreferences = {
  defaultBuyAmount: string;
  motion: "system" | "reduce";
  defaultChartRange?: 10 | 60 | 1440;
  density?: "comfortable" | "compact";
  accent?: "graphite" | "blue";
  sidebar: "expanded" | "collapsed";
};
export const DEFAULT_PREFERENCES: InterfacePreferences = {
  defaultBuyAmount: "",
  motion: "system",
  sidebar: "expanded",
  defaultChartRange: 60,
  density: "comfortable",
  accent: "graphite",
};
export const DEMO_PREFERENCE_SCOPE = "demo:orbit";
export type PreferenceStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;
export function preferenceKey(scope: string) {
  return `xtal:interface-preferences:v1:${encodeURIComponent(scope)}`;
}
export function preferenceAmountError(value: string) {
  return value === "" ? null : amountIssue(value);
}
export function validPreferences(
  value: unknown,
): value is InterfacePreferences {
  if (!value || typeof value !== "object") return false;
  const p = value as InterfacePreferences;
  return (
    typeof p.defaultBuyAmount === "string" &&
    !preferenceAmountError(p.defaultBuyAmount) &&
    (p.motion === "system" || p.motion === "reduce") &&
    (p.defaultChartRange === undefined || [10,60,1440].includes(p.defaultChartRange)) &&
    (p.density === undefined || p.density === "comfortable" || p.density === "compact") &&
    (p.accent === undefined || p.accent === "graphite" || p.accent === "blue") &&
    (p.sidebar === "expanded" || p.sidebar === "collapsed")
  );
}
export function readPreferences(
  storage: PreferenceStorage,
  scope: string,
): { preferences: InterfacePreferences; warning: string } {
  try {
    const raw = storage.getItem(preferenceKey(scope));
    if (raw === null)
      return { preferences: { ...DEFAULT_PREFERENCES }, warning: "" };
    const record = JSON.parse(raw);
    if (record.version !== 1 || !validPreferences(record.preferences))
      throw new Error("Invalid stored preferences");
    return { preferences: record.preferences, warning: "" };
  } catch {
    return {
      preferences: { ...DEFAULT_PREFERENCES },
      warning: "Saved preferences could not be read. Defaults are in use.",
    };
  }
}
export function writePreferences(
  storage: PreferenceStorage,
  scope: string,
  preferences: InterfacePreferences,
) {
  if (!validPreferences(preferences)) throw new Error("Invalid preferences");
  storage.setItem(
    preferenceKey(scope),
    JSON.stringify({ version: 1, preferences }),
  );
}
export function clearPreferences(storage: PreferenceStorage, scope: string) {
  storage.removeItem(preferenceKey(scope));
}
