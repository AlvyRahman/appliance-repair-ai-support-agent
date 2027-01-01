import Link from "next/link";
import { Box, Heading, Text, VStack } from "@chakra-ui/react";
import { BOOKING_WINDOW_LABELS, type BookingWindow } from "@/lib/domain/booking";
import { listStaffBookings } from "@/lib/services/staff-service";

function displayWindow(value: string): string {
  return value in BOOKING_WINDOW_LABELS
    ? BOOKING_WINDOW_LABELS[value as BookingWindow]
    : value;
}

export default async function StaffBookingsPage() {
  const bookings = await listStaffBookings();

  return (
    <VStack align="stretch" gap={5}>
      <Box>
        <Heading size="xl">Agent-created bookings</Heading>
        <Text color="fg.muted" mt={1}>{bookings.length} total</Text>
      </Box>
      {bookings.length === 0 ? (
        <Text color="fg.muted">No bookings have been created by the assistant.</Text>
      ) : (
        <Box overflowX="auto" borderWidth="1px" borderRadius="lg" bg="bg.panel">
          <table className="staff-table">
            <thead>
              <tr>
                <th>Visit</th><th>Customer</th><th>Appliance / fault</th>
                <th>Address</th><th>Technician</th><th>Status</th><th>Conversation</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map((booking) => (
                <tr key={booking.id}>
                  <td>{booking.booking_date}<br />{displayWindow(booking.time_window)}</td>
                  <td>{booking.customer_name}<br /><a href={`tel:${booking.phone}`}>{booking.phone}</a></td>
                  <td>{booking.brand} {booking.appliance}<br />{booking.issue}</td>
                  <td>{booking.address}<br />{booking.neighbourhood}</td>
                  <td>{booking.technicians?.[0]?.name ?? "Unassigned"}</td>
                  <td>{booking.status}</td>
                  <td><Link href={`/staff/conversations/${booking.conversation_id}`}>Open transcript</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Box>
      )}
    </VStack>
  );
}
