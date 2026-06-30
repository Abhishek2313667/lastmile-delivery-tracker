# System Design Write-Up — Last-Mile Delivery Tracker

## Rate Calculation Engine

The rate engine (`lib/rateEngine.js`) is built as a pure function pipeline so the same logic
backs both the pre-confirmation quote (`POST /orders/quote`) and the final charge persisted at
order creation — guaranteeing the price a customer sees never drifts from the price they're
charged. Inputs are package dimensions, actual weight, order type, payment type, and the two
detected zone IDs.

The pipeline computes volumetric weight as `(L×B×H)/5000` and bills on `max(actual, volumetric)`,
matching standard courier-industry practice (penalizing low-density, bulky packages that occupy
more truck space than their weight implies). It then resolves a rate card: same-zone shipments use
an intra-zone card; cross-zone shipments first look for a rate configured for that exact zone pair
(checked in both directions, since a pair's price is normally symmetric), and only fall back to a
single admin-configured "default inter-zone" rate if no specific pair exists. This two-tier lookup
lets an admin price high-traffic corridors precisely while still covering the long tail of zone
combinations with one fallback row, rather than requiring an N×N matrix of rate cards. Charge is
`base_charge + per_kg_rate × billed_weight`, plus a flat COD surcharge looked up by order type when
`payment_type = COD`. Every coefficient (`base_charge`, `per_kg_rate`, `cod surcharge amount`)
lives in the `rate_cards` / `cod_surcharges` tables, edited through admin endpoints — there is no
hardcoded pricing logic. If a quote can't be resolved (missing zone mapping or missing rate card),
the engine throws a descriptive error rather than guessing, since silently defaulting pricing is a
worse failure mode than blocking the order and surfacing a clear admin action item.

## Zone Detection Approach

Zones are admin-defined logical regions (e.g. "Gurugram Central"), decoupled from any specific
geocoding provider so the system doesn't depend on a paid maps API. Detection (`lib/zoneDetection.js`)
is a two-step lookup: first an exact match on a normalized pincode against the `zone_areas` table
(the reliable, structured signal), then — if no pincode is given or it isn't mapped — a fallback
substring match of known area names against the free-text address. This keeps onboarding simple
(an admin maps a handful of pincodes to a zone) while still degrading gracefully for addresses
that arrive without a clean pincode. The tradeoff is that fuzzy area matching can mis-detect an
address that happens to contain a substring shared with another area name; in production this
would be replaced or augmented with a geocoding API call resolving to lat/lng and a polygon/radius
zone lookup, but pincode + area-string matching is sufficient for an MVP and keeps zone detection
fully testable without external dependencies or API costs.

## Auto-Assignment Logic

Agent assignment (`lib/autoAssign.js`) prioritizes operational efficiency over raw proximity:
it first restricts the candidate pool to **available** agents whose home zone matches the order's
pickup zone, since same-zone agents already know the area and minimize empty-leg travel between
deliveries. Within that pool, if agents have a known last-reported lat/lng, a haversine
distance calculation picks the truly nearest one; otherwise it falls back to first-available,
which is an acceptable approximation when granular GPS data isn't present. Only if the in-zone
pool is empty does the algorithm widen to a citywide pool of all available agents — this two-tier
fallback prevents an order from being stuck unassigned just because one zone is temporarily
agent-light, while still preferring local agents the vast majority of the time. An admin can
always override with a manual `agent_id`, and assignment is idempotent against agent
double-booking because an agent's status flips to `busy` the moment they're assigned and only
flips back to `available` on `Delivered`/`Failed`/reschedule.

## Failed Delivery Handling

A failed attempt is modeled as a first-class state transition, not a side flag: an agent marking
`Failed` triggers (a) an immutable history entry with timestamp and actor, (b) a customer email
notification, and (c) immediate release of the assigned agent back to the available pool so they
aren't blocked from new deliveries while waiting on a reschedule. The customer-initiated
reschedule endpoint is intentionally only reachable from the `Failed` state (enforced server-side,
not just in the UI) to prevent customers from arbitrarily rewriting delivery dates mid-flight. A
reschedule clears `agent_id` and logs the old/new dates in a dedicated `reschedules` table
(distinct from the general status history, since a reschedule carries extra structured data — the
date pair and requester — worth querying independently). The order re-enters the assignment flow
from a `Rescheduled` state, reusing the exact same auto-assignment logic as a fresh order, so
there's no parallel "retry" code path to maintain separately from the primary happy path. This
keeps the failure flow auditable end-to-end while reusing as much of the core state machine as
possible, rather than building bespoke retry plumbing.
