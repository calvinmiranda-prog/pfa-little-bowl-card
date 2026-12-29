# PFA Little Bowl — donor refund capability design (review draft)

Status: design only. No endpoint, schema migration, database change, deployment, payment activation or PR merge is authorised by this document.

## Decision

A donor refund request must be authorised by possession of a high-entropy, opaque bearer capability issued with the donation request. A payment transaction UUID, Razorpay order/payment ID, receipt number, donor name, phone or email is not proof of authority.

The capability is not a refund reason. The donor is never asked to explain the request. PFA's approved rule remains: anyone who requests a refund is to be repaid without being asked why.

## Why a capability is necessary

- Donor phone and email are optional, so they cannot be used as mandatory identity or recovery factors.
- The public request endpoint returns a request UUID. UUID secrecy alone is not an adequate refund authorisation mechanism.
- The current refund RPC accepts a payment transaction ID and request-key hash. It is a trusted backend primitive, not safe to expose directly to a public route.
- Publicly accepting a Razorpay payment ID, order ID, payment transaction UUID or acknowledgement number would permit guessing, enumeration or social-engineering attempts against someone else's donation.

## Proposed issue and storage flow

1. When the browser creates a donation request, it generates a cryptographically random 32-byte capability (256 bits) using the Web Crypto API. Encode it as base64url without padding.
2. Keep the capability in sessionStorage only, under a key scoped to the request idempotency key. Never place it in a URL, query string, fragment, analytics event, referrer, log or donor communication.
3. Submit the capability in the JSON body of the existing POST /api/donations/requests request. The API validates exact base64url length/format and hashes the decoded 32 bytes with SHA-256.
4. Extend the atomic database intake function to persist only the hash in a private capability table, bound to exactly one sponsor-day or flexible-donation request. Enforce one capability per request and uniqueness of the hash. Do not store the raw token.
5. The same idempotent intake retry must use the same capability value. The capability must be included in the idempotency payload digest, so a changed capability cannot be substituted under an existing key. The browser retains it in memory for retries during the current page session; if the page is closed or reloaded, it cannot be reconstructed from the hash.
6. Show the donor a one-time post-submission notice to retain the capability safely. Do not show it in a URL or expose it in the public acknowledgement number. A later UI may offer a user-initiated copy/download action; no email/SMS delivery is assumed.
7. Do not impose an expiry until PFA expressly approves a refund-request time limit. The current approved policy contains no such limit.

The token is a bearer secret: anyone who obtains it can request a refund for that donation. The UI must warn donors to keep it private. The server must use HTTPS, strict origin checks, request rate limits, no-store responses and redacted logging.

## Public refund request flow

- Add a dedicated POST /api/donations/refund-requests route. It accepts only the capability in the request body and a fresh UUID Idempotency-Key; it must not accept payment IDs, request UUIDs, amount, currency, refund reason or donor contact fields.
- Validate the token format, hash it server-side, and pass only the hash plus a server-generated request-key hash to a narrow database function.
- The database function validates the capability hash, resolves the bound donation request, and locks rows in the established order: donation request -> payment transaction -> refund request.
- It must accept only a verified paid transaction. It must not infer payment from browser checkout success or a client-provided reference.
- It requests one full refund for the exact ledger amount and INR currency. No partial refund and no reason field.
- Duplicate submissions with the same idempotency key return the same refund-request status. A different key cannot create a second refund for the same payment.
- Public responses reveal only a generic accepted/pending status and a non-sensitive refund reference. Invalid capability, missing payment and ineligible payment should have indistinguishable public errors to reduce information leakage.
- Do not return donor information, internal UUIDs, provider IDs, provider error payloads or database details.
- Rate-limit by IP and capability hash, use constant-time hash comparison where application-level comparison is needed, and avoid logging the token or request body.

## Payment and offline handling

- Razorpay online refunds continue through the existing separate refund worker, stable provider idempotency key, webhook confirmation and reconciliation. A donor request only creates a ledger request; it never calls Razorpay synchronously.
- A refund is complete only after exact full-amount provider processed evidence. Pending, failed, timeout or uncertain outcomes remain visible to PFA staff for follow-up; they do not erase PFA's repayment obligation.
- Direct SBI UPI, bank transfer and cash refunds are not initiated by this gateway worker. They require an authenticated PFA staff workflow with recorded repayment evidence. The public online capability route must not pretend to initiate an SBI UPI refund.
- If multiple verified payments are ever linked to one donation request, fail closed into manual review rather than selecting one automatically.

## Lost capability

Because only the hash is stored, PFA cannot recover or reissue the original capability from the database. Donors who lose it must use an authenticated PFA-admin-assisted process. That process must verify the original donation/payment using internal records and must not rely solely on a public acknowledgement number or optional phone/email. Do not add a weak public recovery endpoint.

## Required implementation and test gates

- Extend the intake validator, API writer, intake SQL function and tests atomically.
- Verify 32-byte cryptographic entropy, exact encoding, malformed-token rejection and no raw-token persistence.
- Test same-key/same-payload replay, same-key/different-token rejection and concurrent retries.
- Test capability bound to the correct request type and request; cross-request and random-token attempts fail closed.
- Test no payment, unpaid payment, failed payment, already-refunded payment, multiple paid payments and offline payment.
- Test duplicate refund requests, same-key replay, changed-key duplicate, IP/token throttling and generic error responses.
- Test that the token never appears in URLs, logs, analytics, server errors or acknowledgement delivery.
- Test that no donor reason or contact field is required.
- Test with fictional data in disposable PostgreSQL before any production review.

## Release boundary

This is not a production approval. The existing PR remains draft/unmerged. Do not apply SQL to the PFA Supabase project, create a Render service, configure live Razorpay credentials/webhooks, alter the public page, change DNS, or activate payments without the appropriate separate release approval.
