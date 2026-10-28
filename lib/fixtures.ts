import type { MarketTicker } from "./market";
// Local-only visual fixtures based on the approved prototype. No wallet or players.
export const demoTickers: MarketTicker[] = [
  {
    id: "brick",
    symbol: "BRICK",
    name: "Brick by Brick",
    price: { atoms: "1284", scale: 4, unit: "CR" },
    seasonChange: "+12.84",
    status: "open",
    sampleTrend: [
      54, 52, 56, 43, 48, 46, 32, 37, 28, 30, 18, 22, 14, 17, 9, 12, 5,
    ],
  },
  {
    id: "void",
    symbol: "VOID",
    name: "Absolutely Nothing",
    price: { atoms: "862", scale: 4, unit: "CR" },
    seasonChange: "−4.72",
    status: "open",
    sampleTrend: [
      12, 17, 15, 25, 20, 30, 24, 35, 32, 38, 45, 39, 48, 46, 54, 50, 57,
    ],
  },
  {
    id: "moss",
    symbol: "MOSS",
    name: "Slow Growth Club",
    price: { atoms: "1146", scale: 4, unit: "CR" },
    seasonChange: "+8.36",
    status: "open",
    sampleTrend: [
      58, 52, 55, 46, 47, 40, 45, 36, 34, 39, 27, 25, 28, 17, 21, 12, 8,
    ],
  },
  {
    id: "bolt",
    symbol: "BOLT",
    name: "Questionable Energy",
    price: { atoms: "1532", scale: 4, unit: "CR" },
    seasonChange: "+21.08",
    status: "open",
    sampleTrend: [
      60, 59, 43, 50, 42, 46, 35, 40, 19, 28, 24, 17, 23, 12, 16, 8, 4,
    ],
  },
  {
    id: "dust",
    symbol: "DUST",
    name: "It Was Worth Something",
    price: { atoms: "728", scale: 4, unit: "CR" },
    seasonChange: "−9.14",
    status: "open",
    sampleTrend: [
      8, 13, 10, 22, 17, 25, 30, 25, 38, 35, 44, 40, 48, 55, 50, 58, 60,
    ],
  },
  {
    id: "orbit",
    symbol: "ORBIT",
    name: "Going in Circles",
    price: { atoms: "1068", scale: 4, unit: "CR" },
    seasonChange: "+3.21",
    status: "open",
    sampleTrend: [
      48, 43, 47, 38, 31, 40, 33, 28, 36, 29, 22, 30, 23, 17, 20, 11, 13,
    ],
  },
];

// Curated only for visual preview. Not measured trading activity or a ranking.
export const demoPopularIds = ["brick", "bolt", "orbit"];
