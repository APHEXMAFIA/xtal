// The ready-made questions the M5Stack can ask Claude. The device downloads this list, so adding or changing one here
// needs no new firmware. `text` is shown on its small screen: plain letters, at most 47 characters, at most 24 questions.
// `ask` is what Claude is told. Only these can be asked: the device sends an id, never text of its own.
export type DeviceQuestion = { id: string; text: string; ask: string };

export const DEVICE_QUESTIONS: readonly DeviceQuestion[] = [
  { id: "wallet", text: "How am I doing?", ask: "How is my wallet doing overall this season?" },
  { id: "best", text: "What's my best coin?", ask: "Of the coins I hold, which is doing best this season, and how much of my wallet is it?" },
  { id: "worst", text: "What's my worst coin?", ask: "Of the coins I hold, which is doing worst this season, and how much of my wallet is it?" },
  { id: "spread", text: "Am I too deep in one coin?", ask: "Is too much of my wallet in one coin? Name the biggest one and its share." },
  { id: "cash", text: "How much of my money is cash?", ask: "How much of my total worth is cash, and is that a careful or a bold mix?" },
  { id: "up", text: "What's up the most?", ask: "Which coins are up the most this season?" },
  { id: "down", text: "What's down the most?", ask: "Which coins are down the most this season?" },
  { id: "calm", text: "Which coins are calm?", ask: "Which coins have moved least this season?" },
  { id: "market", text: "Sum up the market", ask: "Sum up the whole market this season: mostly up, mostly down or mixed?" },
  { id: "watch", text: "What should I watch?", ask: "Which one coin looks most interesting to watch, and why?" },
  { id: "risky", text: "What's the risky pick?", ask: "Which one coin looks like the risky, exciting pick, and why?" },
  { id: "safe", text: "What's the safer pick?", ask: "Which one coin looks like the calmer pick, and why?" },
  { id: "roast", text: "Roast my wallet", ask: "Give my wallet a short, funny, friendly roast." },
];
