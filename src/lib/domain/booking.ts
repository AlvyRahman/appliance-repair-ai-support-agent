export const BOOKING_WINDOWS = ["morning", "afternoon", "evening"] as const;
export type BookingWindow = (typeof BOOKING_WINDOWS)[number];

export const BOOKING_WINDOW_LABELS: Record<BookingWindow, string> = {
  morning: "08:00-12:00",
  afternoon: "12:00-16:00",
  evening: "16:00-19:00",
};

export const BOOKING_TYPES = ["standard", "warranty", "same_day"] as const;
export type BookingType = (typeof BOOKING_TYPES)[number];

export interface BookingFeeDetails {
  diagnosticFeeWaived: boolean;
  travelFee: number;
  sameDaySurchargeApplies: boolean;
}

export function getBookingFeeDetails(
  bookingType: BookingType,
  isSameDay: boolean,
  areaTravelFee: number,
): BookingFeeDetails {
  const isWarranty = bookingType === "warranty";
  return {
    diagnosticFeeWaived: isWarranty,
    travelFee: isWarranty ? 0 : areaTravelFee,
    sameDaySurchargeApplies: isSameDay,
  };
}

export const SUPPORTED_BOOKING_APPLIANCES = [
  "washing machine",
  "dryer",
  "dishwasher",
  "refrigerator",
  "freezer",
  "electric oven",
  "electric cooktop",
  "built-in microwave",
] as const;
export type SupportedBookingAppliance = (typeof SUPPORTED_BOOKING_APPLIANCES)[number];

export const UNSUPPORTED_APPLIANCE_REASONS: Array<{ pattern: RegExp; reason: string; code: string }> = [
  { pattern: /\bgas\b/i, reason: "Tidewell cannot repair gas appliances (no gas licence).", code: "gas_appliance" },
  { pattern: /\b(commercial|restaurant)\b/i, reason: "Tidewell does not repair commercial or restaurant equipment.", code: "commercial_equipment" },
  { pattern: /\b(countertop microwave|kettle|toaster|blender|coffee machine|small appliance)\b/i, reason: "Tidewell does not repair countertop microwaves or small appliances.", code: "small_appliance" },
  { pattern: /\b(air conditioning|air conditioner|ac\b|heating|ventilation|hvac)\b/i, reason: "Tidewell does not repair air conditioning, heating, or ventilation equipment.", code: "hvac" },
  { pattern: /\b(tv|television|electronics?)\b/i, reason: "Tidewell does not repair televisions or electronics.", code: "electronics" },
  { pattern: /\b(vellmar|osterby)\b/i, reason: "Tidewell cannot service Vellmar or Osterby premium built-in appliances (factory certification required).", code: "unsupported_brand" },
];

export function weekdayFromIsoDate(dateISO: string): number {
  // ISO weekday 1=Mon..7=Sun using UTC date parts (date-only string).
  const d = new Date(`${dateISO}T00:00:00Z`);
  const day = d.getUTCDay(); // 0 Sun
  return day === 0 ? 7 : day;
}

export function isValidIsoDate(dateISO: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return false;
  const d = new Date(`${dateISO}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dateISO;
}

export function addDaysIso(dateISO: string, days: number): string {
  const d = new Date(`${dateISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function compareIsoDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function diffDaysIso(later: string, earlier: string): number {
  const a = new Date(`${later}T00:00:00Z`).getTime();
  const b = new Date(`${earlier}T00:00:00Z`).getTime();
  return Math.round((a - b) / 86400000);
}
