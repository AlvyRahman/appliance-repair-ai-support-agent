/**
 * Deterministic safety classifier for emergency customer messages.
 * Runs before model/tool execution so dangerous cases get an immediate grounded reply.
 * Never provides repair instructions for gas appliances, sealed refrigeration systems, or live electrical parts.
 */

export type SafetyKind = "gas" | "water_leak" | "burning_smoke" | "fire" | "electric_shock";

const ELECTRIC_SHOCK_PATTERNS = [
  /\b(electric(al)?\s+shock|electrocut(e|ed|ion)|shocked\s+me|got\s+shocked)\b/i,
];

const FIRE_PATTERNS = [
  /\b(on\s+fire|caught\s+fire|flames?\b|there('?s|\s+is)\s+a\s+fire|(^|\W)fire(\W|$))\b/i,
];

const GAS_PATTERNS = [
  /\b(smell\s+gas|smell\s+of\s+gas|gas\s+smell|gas\s+leak|leaking\s+gas|natural\s+gas|propane\s+leak)\b/i,
];

const BURNING_SMOKE_PATTERNS = [
  /\b(burning\s+smell|smell\s+burning|smoke|smoking|smouldering|smoldering)\b/i,
];

const WATER_LEAK_PATTERNS = [
  /\b(water\s+leak|leaking\s+water|water\s+leaking|flood(ing)?|water\s+everywhere|pouring\s+water)\b/i,
];

export function detectSafetyIssue(message: string): SafetyKind | null {
  const text = (message ?? "").trim();
  if (!text) return null;

  // Most urgent/explicit first.
  if (ELECTRIC_SHOCK_PATTERNS.some((p) => p.test(text))) return "electric_shock";
  if (FIRE_PATTERNS.some((p) => p.test(text))) return "fire";
  if (GAS_PATTERNS.some((p) => p.test(text))) return "gas";
  if (BURNING_SMOKE_PATTERNS.some((p) => p.test(text))) return "burning_smoke";
  if (WATER_LEAK_PATTERNS.some((p) => p.test(text))) return "water_leak";
  return null;
}

export const SAFETY_REPLIES: Record<SafetyKind, string> = {
  gas:
    "This sounds like a gas emergency. Please leave the building now, avoid switches and flames, and call the gas emergency line or 911 from outside. " +
    "Tidewell does not repair gas appliances and I can’t book a Tidewell visit for a gas leak or gas smell.",
  water_leak:
    "I’m sorry you’re dealing with this. For a water leak, please turn off the water supply valve to the appliance if you can. " +
    "Only unplug the appliance if the plug is safely reachable and dry. " +
    "Once it’s safe, I can help arrange an eligible Tidewell visit — if you’d like, share your appliance type and neighbourhood (Harlow Bay area) and I’ll explain the next step. " +
    "For urgent help, you can also call our office on (555) 010-0100.",
  burning_smoke:
    "Please put safety first. Unplug the appliance or switch it off at the breaker, and do not use it. " +
    "If there is fire, call 911 right away. " +
    "Once it’s safe, I can help arrange an eligible Tidewell visit — if you’d like, share your appliance type and neighbourhood and I’ll explain the next step. " +
    "For urgent help, you can also call our office on (555) 010-0100.",
  fire:
    "If there is a fire, please call 911 immediately and get to safety. " +
    "Do not try to repair the appliance. Once everyone is safe, if you need help with an eligible Tidewell appliance, our office can advise on (555) 010-0100.",
  electric_shock:
    "I’m sorry to hear that. If anyone was hurt, please get medical help first (call emergency services if needed). " +
    "Keep the appliance unplugged and do not use it. " +
    "Please contact our office on (555) 010-0100 so the team can assist you safely. I can’t provide electrical repair instructions.",
};

export function getSafetyReply(kind: SafetyKind): string {
  return SAFETY_REPLIES[kind];
}
