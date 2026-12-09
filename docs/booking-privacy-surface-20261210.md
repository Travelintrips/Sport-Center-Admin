# Booking privacy surface review — 10 December 2026

## Scope and authorization contract

This review covers the six Gym booking paths (Admin/Admin Lapangan/anonymous guest, each PIN/VIS) and the adjacent booking/payment/invoice endpoints that could bypass their privacy boundary. Admin Lapangan means the `admin_booking` account role. This is a bounded source and regression review, not a certification of every endpoint in the application.

A guest receives a signed `booking-read-v1` capability at authorized creation or an existing authorized notification/proof-link issuance. It is scoped to one order, expires after 30 days, uses SESSION_SECRET without a default, and grants read access only. A separate `group_invoice` scope is required for a complete group invoice. A read request preserves the original guest ticket instead of renewing it.

Authenticated access uses the current active account and role, not caller-supplied phone, name, email, identity card, or stale JWT role claims. Existing shared operator access is preserved for owner/admin/super_admin/finance/admin_booking/staff; ordinary customers require persisted customerId or bookedByUserId ownership. The separate original upload_proof token remains the no-login proof-submission capability.

## Full-booking helper inventory

All 15 awaited `getBookingWithPayment` call sites in `routes/bookings.ts` were classified:

| Surface | Authorization after repair |
| --- | --- |
| GET /bookings/order/:orderNumber; GET /bookings/:id | Scoped ticket or current owner/operator; whole-group authorization before a group-inclusive response |
| PATCH /bookings/:id/dp; POST /bookings/verify-by-order | Current owner/operator; whole-group authorization before group mutation/serialization |
| GET /admin/bookings/receipt-number/:id | Existing admin middleware |
| PATCH /bookings/:id (three return paths) | Existing admin middleware |
| POST sync-company-invoice, fix-gym-people, check-in, fix-discount, verify; PATCH dates | Existing admin middleware |
| POST /admin/bookings/:id/resend-wa | Existing admin middleware |

Both awaited `getBookingFull` call sites in `routes/whatsapp.ts` are reached through existing action/review token validation. The original proof action can issue a read-only status ticket; an order number cannot retrieve that proof token.

## Adjacent bypass inventory

| Surface | Boundary and result |
| --- | --- |
| GET /wa/status/:order | Scoped read access; no proof-upload capability for a read-ticket-only guest |
| GET /wa/get-proof-token/:order | Current owner/operator only; unused, unexpired token selection |
| GET /wa/x904-identity | Current operational role; anonymous legacy POST identity lookup also denied |
| POST /wa/gym-name-route and publicGymGuest checkout | Anonymous opaque route preserved; no registry PIN, UID or display-name enumeration in route response |
| GET /wa/customer/check/:phone | Current account owner/operator; phone is not a credential |
| POST /wa/customer/register duplicate response | Does not return the existing customer's code |
| GET /bookings/:id/history, documentation, extend-options, QR/order | Scoped ticket or current owner/operator before private details |
| POST /payments, booking extend/documentation/reschedule, review; PATCH DP; POST verify-by-order/claim | Current authenticated ownership/operator boundary; read tickets cannot authorize writes |
| Paylabs create-payment and status/tradeNo | Current booking owner/operator before gateway action or local/provider payload disclosure; signed provider webhook unchanged |
| GET /my-bookings and /bookings/my | Persisted account ownership only; matching unverified email is insufficient |
| Single/group public invoice PDF | Scoped authorization; missing PDF uses generation with notifyCustomer:false |
| Calendar and availability | Existing availability projection; no customer contact, proof or full-booking serialization |
| Booking groups, corporate invoice/admin reports/WA routes | Existing admin/finance boundaries retained |
| /sync/bookings | Existing API-key boundary retained |
| /public/kwitansi and kwitansi-data | Existing separate signed kwitansi-token boundary retained; not converted to the new ticket lifetime |
| Public reviews and Paylabs config | Intentionally public review/config projections; no new booking detail authority |

## Payment display and invoice behavior

Public status deduplicates receipt IDs, sums positive confirmed receipts in integer cents, prefers valid confirmed replacement money over a rejected old receipt, and distinguishes partially_paid from fully paid. A newer pending receipt cannot erase already confirmed money. The booking state is displayed independently: a fully paid booking with an unresolved booking state tells the customer not to pay twice and to contact staff.

The SPA document and protected API reads use no-referrer/no-store controls where applicable. Booking/detail/proof/status navigation carries the valid ticket. Original no-login proof links remain usable. Old links containing only an order number deliberately stop at an explanatory ownership/proof-link recovery message.

PDF regeneration uses random UUID filenames and can store/render without sending customer email or WhatsApp messages. The authorized PDF endpoint still redirects to an unguessable storage URL; anyone separately given that URL can read it, and its storage lifetime is not the 30-day API-ticket lifetime.

## Validation and release boundary

The focused Node 22 Jest run passed 60/60 tests across five suites: booking tickets, canonical receipts, pure invoice generation, actual HTTP routers with isolated query fixtures, and X904 HTTP identity behavior. HTTP negatives cover raw IDs, wrong/expired/scoped capabilities, wrong or stale accounts, proof escalation, DP/verification, review, QR, and Paylabs ownership. The separate real PostgreSQL registration exercises actual guest multipart creation, confirmation, token nonrenewal, original proof links, both email-only ownership aliases, and replacement/DP receipts; final combined execution is reported by the parent release run.

No hosted changes, customer notifications, real bookings/payments, or device commands were performed by this patch verification.

Legacy predictable stored invoice objects remain a release gate. Read-only PROD metadata on 10 December 2026 01:34:22 WIB found invoice-pdfs public=true, 23 objects, and two currently referenced predictable SC invoice objects. That observation is storage metadata, not an anonymous HTTP fetch test. The migration owner must finish inventory, safe copy/DB-CAS/revocation/recovery validation, execute the approved migration, and verify old URLs are no longer available before claiming historical PDF exposure is closed.
