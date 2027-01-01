import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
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
  const { createBookingInputSchema, bookingEligibilityInputSchema } =
    await import("../src/lib/validation/booking");
  const { getSupabaseAdmin } = await import("../src/lib/db/supabase");
  const { getBookingFeeDetails } = await import("../src/lib/domain/booking");
  const db = getSupabaseAdmin();

  assert.deepEqual(getBookingFeeDetails("standard", false, 25), {
    diagnosticFeeWaived: false,
    travelFee: 25,
    sameDaySurchargeApplies: false,
  });
  assert.deepEqual(getBookingFeeDetails("warranty", false, 25), {
    diagnosticFeeWaived: true,
    travelFee: 0,
    sameDaySurchargeApplies: false,
  });
  assert.deepEqual(getBookingFeeDetails("warranty", true, 25), {
    diagnosticFeeWaived: true,
    travelFee: 0,
    sameDaySurchargeApplies: true,
  });
  console.log("PASS warranty fee waivers and same-day surcharge disclosure");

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
  const fixtureBookingIds: string[] = [];
  try {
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

    const areaResult = await db
      .from("service_areas")
      .select("id")
      .eq("neighbourhood", "Eastgate")
      .eq("active", true)
      .single();
    assert.ifError(areaResult.error);

    const coverageResult = await db
      .from("technician_coverage")
      .select("technician_id,technicians!inner(id,name,active)")
      .eq("service_area_id", areaResult.data.id)
      .eq("appliance_type", "washing machine");
    assert.ifError(coverageResult.error);

    const eligibleTechnicians = (coverageResult.data ?? [])
      .map((row) => {
        const technician = row.technicians as unknown as {
          id: string;
          name: string;
          active: boolean;
        } | null;
        return technician?.active
          ? { id: technician.id, name: technician.name }
          : null;
      })
      .filter((technician): technician is { id: string; name: string } => technician !== null);
    const technicianIds = eligibleTechnicians.map((technician) => technician.id);
    assert(technicianIds.length > 0, "Expected an active Eastgate washing-machine technician");

    const availabilityResult = await db
      .from("technician_availability")
      .select("technician_id,max_jobs")
      .in("technician_id", technicianIds)
      .eq("weekday", 3)
      .eq("time_window", "morning");
    assert.ifError(availabilityResult.error);
    const availability = availabilityResult.data ?? [];
    assert(availability.length > 0, "Expected a technician with Wednesday morning availability");
    const availableIds = availability.map((row) => row.technician_id);
    const candidates = eligibleTechnicians.filter((technician) =>
      availableIds.includes(technician.id),
    );

    const [existingBookingsResult, scheduledOrdersResult] = await Promise.all([
      db
        .from("bookings")
        .select("technician_id")
        .eq("booking_date", "2026-12-02")
        .eq("time_window", "morning")
        .eq("status", "confirmed")
        .in("technician_id", candidates.map((technician) => technician.id)),
      db
        .from("orders")
        .select("technician")
        .eq("scheduled_date", "2026-12-02")
        .eq("time_window", "8:00-12:00")
        .eq("status", "scheduled"),
    ]);
    assert.ifError(existingBookingsResult.error);
    assert.ifError(scheduledOrdersResult.error);

    const bookingsByTechnician = new Map<string, number>();
    for (const booking of existingBookingsResult.data ?? []) {
      bookingsByTechnician.set(
        booking.technician_id,
        (bookingsByTechnician.get(booking.technician_id) ?? 0) + 1,
      );
    }
    const scheduledOrdersByTechnician = new Map<string, number>();
    for (const order of scheduledOrdersResult.data ?? []) {
      const technicianName = order.technician?.trim().toLowerCase();
      if (!technicianName) continue;
      scheduledOrdersByTechnician.set(
        technicianName,
        (scheduledOrdersByTechnician.get(technicianName) ?? 0) + 1,
      );
    }

    const fixturePrefix = `booking-capacity-test-${randomUUID()}`;
    const fixtureBookings = availability.flatMap((row) => {
      const technician = candidates.find((candidate) => candidate.id === row.technician_id);
      if (!technician) return [];
      const alreadyUsed =
        (bookingsByTechnician.get(technician.id) ?? 0) +
        (scheduledOrdersByTechnician.get(technician.name.toLowerCase()) ?? 0);
      const remaining = Math.max(0, Number(row.max_jobs) - alreadyUsed);
      return Array.from({ length: remaining }, (_, index) => ({
        conversation_id: conv.id,
        customer_name: "Booking Capacity Test",
        phone: "5550100000",
        address: "1 Test Street, Eastgate",
        neighbourhood: "Eastgate",
        service_area_id: areaResult.data.id,
        appliance: "washing machine",
        brand: "Test",
        issue: "Automated capacity test fixture",
        booking_date: "2026-12-02",
        time_window: "morning" as const,
        technician_id: technician.id,
        status: "confirmed" as const,
        idempotency_key: `${fixturePrefix}-${technician.id}-${index}`,
      }));
    });

    if (fixtureBookings.length > 0) {
      const inserted = await db
        .from("bookings")
        .insert(fixtureBookings)
        .select("id");
      assert.ifError(inserted.error);
      fixtureBookingIds.push(...(inserted.data ?? []).map((booking) => booking.id));
      assert.equal(fixtureBookingIds.length, fixtureBookings.length);
    }

    const fullSlot = await checkAvailability({
      appliance: "washing machine",
      neighbourhood: "Eastgate",
      requestedDate: "2026-12-02",
      preferredWindow: "morning",
      bookingType: "standard",
    });
    assert.equal(fullSlot.eligible, true);
    assert.equal(fullSlot.availableSlots.length, 0);
    console.log("PASS capacity-full slot is not reported as available");
  } finally {
    const cleanupErrors: string[] = [];
    if (fixtureBookingIds.length > 0) {
      const { error } = await db.from("bookings").delete().in("id", fixtureBookingIds);
      if (error) cleanupErrors.push(`booking fixtures: ${error.message}`);
    }
    const { error: messagesError } = await db.from("messages").delete().eq("conversation_id", conv.id);
    if (messagesError) cleanupErrors.push(`conversation messages: ${messagesError.message}`);
    const { error: conversationError } = await db.from("conversations").delete().eq("id", conv.id);
    if (conversationError) cleanupErrors.push(`conversation: ${conversationError.message}`);
    if (cleanupErrors.length > 0) {
      throw new Error(`Failed to clean up booking test data (${cleanupErrors.join("; ")})`);
    }
  }

  console.log("All booking tests passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
