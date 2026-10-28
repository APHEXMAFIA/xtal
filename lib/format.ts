import type { Amount } from "./contracts";
export function formatAmount(value: Amount): string {
  if (
    !/^-?\d+$/.test(value.atoms) ||
    !Number.isInteger(value.scale) ||
    value.scale < 0 ||
    value.scale > 30
  )
    throw new Error("Invalid amount contract");
  const negative = value.atoms.startsWith("-");
  const digits = BigInt(value.atoms)
    .toString()
    .replace("-", "")
    .padStart(value.scale + 1, "0");
  const whole = (value.scale ? digits.slice(0, -value.scale) : digits).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ",",
  );
  return `${negative ? "−" : ""}${whole}${value.scale ? "." + digits.slice(-value.scale) : ""}`;
}
export function validAmount(input: string, scale: number): boolean {
  if (
    !Number.isInteger(scale) ||
    scale < 0 ||
    scale > 30 ||
    !/^\d+(\.\d+)?$/.test(input)
  )
    return false;
  const [whole, fraction = ""] = input.split(".");
  return (
    fraction.length <= scale && BigInt(whole + fraction.padEnd(scale, "0")) > 0n
  );
}

/** Display rounding only; never changes stored atoms, order inputs or settlement precision. */
export function formatRoundedAmount(value: Amount, places = 2): string {
  if (!Number.isInteger(places) || places < 0 || places > 30)
    throw new Error("Invalid display precision");
  // Validate through the exact formatter before rounding.
  formatAmount(value);
  if (value.scale <= places)
    return formatAmount({
      ...value,
      atoms: (
        BigInt(value.atoms) *
        10n ** BigInt(places - value.scale)
      ).toString(),
      scale: places,
    });
  const atoms = BigInt(value.atoms),
    negative = atoms < 0n,
    absolute = negative ? -atoms : atoms,
    divisor = 10n ** BigInt(value.scale - places);
  const rounded = (absolute + divisor / 2n) / divisor;
  return formatAmount({
    ...value,
    atoms: ((negative ? -1n : 1n) * rounded).toString(),
    scale: places,
  });
}
