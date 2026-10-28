import type { Amount } from './contracts';
export function formatAmount(value: Amount): string {
 if (!/^-?\d+$/.test(value.atoms) || !Number.isInteger(value.scale) || value.scale < 0 || value.scale > 30) throw new Error('Invalid amount contract');
 const negative = value.atoms.startsWith('-');
 const digits = BigInt(value.atoms).toString().replace('-', '').padStart(value.scale + 1, '0');
 const whole = (value.scale ? digits.slice(0, -value.scale) : digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
 return `${negative ? '−' : ''}${whole}${value.scale ? '.' + digits.slice(-value.scale) : ''}`;
}
export function validAmount(input: string, scale: number): boolean {
 if (!Number.isInteger(scale) || scale < 0 || scale > 30 || !/^\d+(\.\d+)?$/.test(input)) return false;
 const [whole, fraction = ''] = input.split('.');
 return fraction.length <= scale && BigInt(whole + fraction.padEnd(scale, '0')) > 0n;
}
