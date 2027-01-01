import { existsSync } from "node:fs";
import assert from "node:assert/strict";

if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

async function main() {
  const { checkServiceEligibility, checkAvailability, createBookingForConversation } =
    await import("../src/lib/services/booking-service");
  const { createConversation } =
    await import("../src/lib/services/conversation-service");
  const { createClient } =
    await import("@supabase/supabase-js");
  const { createBookingInputSchema, bookingEligibilityInputSchema } =
    await import("../src/lib/validation/booking");

  assert.throws(() => createBookingInputSchema.parse({
    customerName: "Test Customer",
    phone: "5550101234",
    email: undefined,
    address: "1 Main Street",
    neighbourhood: "Eastgate",
    appliance: "washing machine",
    brand: "Tidewell Test",
    issue: "not draining",
    requestedDate: "2026-12-02",
    preferredWindow: "morning",
    bookingType: "standard",
    customerConfirmed: false,
    idempotencyKey: "key",
  }), "Short idempotency key should be rejected");

  const schemaResult = bookingEligibilityInputSchema.parse({
    appliance: "washing machines",
    brand: "LG",
    neighbourhood: "Eastgate",
  });
  assert.equal(schemaResult.appliance, "washing machines");

  const gas = await checkServiceEligibility({
    appliance: "gas oven",
    brand: "Bosch",
    neighbourhood: "Eastgate",
  });
  assert.equal(gas.eligible, false);
  assert(gas.reasons.some((reason) => /gas/i.test(reason)));
  console.log("PASS gas appliance is ineligible");

  const brand = await checkServiceEligibility({
    appliance: "built-in oven",
    brand: "Vellmar",
    neighbourhood: "Eastgate",
  });
  assert.equal(brand.eligible, false);
  assert(brand.reasons.some((reason) => /Vellmar/i.test(reason)));
  console.log("PASS Vellmar appliance is ineligible");

  const dunmore = await checkServiceEligibility({
    appliance: "washing machine",
    brand: "LG",
    neighbourhood: "Dunmore",
  });
  assert.equal(dunmore.eligible, false);
  assert(dunmore.reasons.some((reason) => /Dunmore/i.test(reason)));
  console.log("PASS Dunmore is ineligible");

  const sunday = await checkAvailability({
    appliance: "washing machine",
    neighbourhood: "Eastgate",
    requestedDate: "2026-12-06",
    preferredWindow: "morning",
    bookingType: "standard",
  });
  assert.equal(sunday.availableSlots.length, 0);
  assert(sunday.reasons.length >= 0);
  console.log("PASS Sunday has no available booking slot");

  const closed = await checkAvailability({
    appliance: "washing machine",
    neighbourhood: "Eastgate",
    requestedDate: "2026-12-25",
    preferredWindow: "morning",
    bookingType: "standard",
  });
  assert.equal(closed.availableSlots.length, 0);
  console.log("PASS closure date has no available booking slot");

  const conv = await createConversation();
  const notConfirmed = await createBookingForConversation({
    conversationId: conv.id,
    input: createBookingInputSchema.parse({
      customerName: "Test Customer",
      phone: "5550101234",
      address: "1 Main Street, Eastgate",
      neighbourhood: "Eastgate",
      appliance: "washing machine",
      brand: "LG",
      issue: "Machine is not draining",
      requestedDate: "2026-12-02",
      preferredWindow: "morning",
      bookingType: "standard",
      customerConfirmed: false,
      idempotencyKey: "booking-no-confirmation-key",
    }),
  });
  assert.equal(notConfirmed.ok, false);
  assert.equal(notConfirmed.error, "confirmation_required");
  console.log("PASS booking is rejected before customer confirmation");

  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  await db.from("messages").delete().eq("conversation_id", conv.id);
  await db.from("conversations").delete().eq("id", conv.id);

  console.log("All booking tests passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
