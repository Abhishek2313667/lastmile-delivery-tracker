# Last-Mile Delivery Tracker

A delivery management platform with role-based auth (customer / delivery agent / admin), an
admin-configurable rate calculation engine, agent auto-assignment, and an immutable order
tracking timeline with email notifications on every status change.

## Tech Stack

- **Backend**: Node.js, Express, SQLite (`better-sqlite3`), JWT auth, `bcryptjs`, `nodemailer`
- **Frontend**: Vanilla HTML/CSS/JS single-page app (no build step required) — served as static
  files by the same Express server
- **Database**: SQLite (file-based, zero setup; swap to Postgres trivially since all access goes
  through plain SQL in `src/db.js` and the route/lib files)

SQLite was chosen over Postgres so the whole app runs with `npm install && npm start` and no
external database service is required for local development or grading. The schema (see below)
is plain relational SQL and ports to Postgres with minimal syntax changes if needed.

## Project Structure

```
backend/
  src/
    schema.sql           # DB schema (tables, constraints, indexes)
    db.js                 # SQLite connection + schema bootstrap
    seed.js                # Seeds an admin, 2 agents, 1 customer, zones, rate cards
    server.js              # Express app entrypoint
    middleware/auth.js      # JWT verification + role guard
    lib/
      zoneDetection.js      # Pincode/area -> zone lookup
      rateEngine.js          # Volumetric weight, rate card lookup, charge calculation
      autoAssign.js           # Nearest-available-agent assignment logic
      notifications.js         # Email sending (or log-only) on status change
    routes/
      auth.js                  # register / login
      admin.js                  # zones, zone-areas, rate cards, COD surcharge, agents, order list
      orders.js                  # quote, create, view, assign, status update, reschedule
frontend/
  index.html, styles.css, api.js, app.js   # SPA (no framework, no build step)
```

## Setup Guide

### 1. Install dependencies

```bash
cd backend
npm install
cp .env.example .env
# edit .env if you want real email sending (optional - app works without it)
```

### 2. Initialize and seed the database

The schema is auto-applied on first run (`db.js` runs `schema.sql` on startup). To seed demo
data (admin, agents, a customer, zones, rate cards, COD surcharges):

```bash
npm run seed
```

This creates:

| Role     | Email                       | Password     |
|----------|------------------------------|--------------|
| Admin    | admin@lastmile.test          | Admin@123    |
| Agent    | ravi.agent@lastmile.test     | Agent@123    |
| Agent    | sunita.agent@lastmile.test   | Agent@123    |
| Customer | customer@lastmile.test       | Customer@123 |

It also seeds 3 zones (Gurugram Central, Delhi South, Noida), pincode mappings, intra/inter-zone
rate cards for both B2B and B2C, and COD surcharge amounts — all editable afterwards from the
Admin UI.

### 3. Run the app

```bash
npm start
```

Server runs on `http://localhost:4000` and also serves the frontend at the same URL (Express
serves `../frontend` as static files, with a catch-all route to `index.html` for the SPA).

### 4. Deploying

Any Node host works (Render, Railway, Fly.io, a VM). Key points:
- Set `JWT_SECRET` to a long random string in production.
- SQLite's file (`data.sqlite`) needs a **persistent disk** — on platforms with ephemeral
  filesystems (e.g. Vercel serverless functions), either attach a persistent volume (Render/Railway
  both support this) or swap `better-sqlite3` for a `pg` connection pointed at a managed Postgres
  instance (the SQL in `schema.sql`/routes is intentionally vanilla so this swap is mechanical).
- Run `npm run seed` once after first deploy to create the admin login.
- Optionally configure `SMTP_*` env vars for real email delivery (any free-tier SMTP works: Gmail
  with an App Password, Brevo, Mailtrap, SendGrid). Without SMTP configured, notifications are
  still generated and stored in the `notifications` table (status `skipped`) so the rest of the
  app (including the tracking timeline) works fully without an email provider.

## Rate Calculation Logic

Implemented in `backend/src/lib/rateEngine.js`. Steps, run on every quote and on order creation:

1. **Zone detection** (`zoneDetection.js`): pickup and drop addresses are matched against the
   admin-configured `zone_areas` table — first by exact pincode, then by a fuzzy substring match
   on area name if no pincode hit. If a pincode/area has no zone mapping, the quote fails with a
   clear error asking the admin to configure it (no silent defaults).
2. **Volumetric weight**: `(L × B × H in cm) ÷ 5000`.
3. **Billed weight**: `max(actual_weight_kg, volumetric_weight_kg)`.
4. **Rate card lookup**:
   - If pickup zone == drop zone → use that zone's **intra-zone** rate card for the order's
     `order_type` (B2B/B2C).
   - If pickup zone != drop zone → look for an **inter-zone** rate card for that exact zone pair
     (checked in both directions) and `order_type`. If none exists, fall back to the order type's
     `is_default` inter-zone rate card (a catch-all configured by the admin). If neither exists,
     the quote fails rather than guessing a price.
5. **Charge** = `base_charge + (per_kg_rate × billed_weight) + cod_surcharge`, where
   `cod_surcharge` is looked up from the `cod_surcharges` table for the order's type and is `0`
   for Prepaid orders.

Nothing in this calculation is hardcoded — `base_charge`, `per_kg_rate`, and `cod_surcharge` all
come from admin-managed tables, editable via the Admin UI / `/api/admin/*` endpoints.

The customer (or admin, when creating on behalf of a customer) always sees this full breakdown via
`POST /api/orders/quote` **before** confirming the order with `POST /api/orders`.

## Auto-Assignment Logic

Implemented in `backend/src/lib/autoAssign.js`, triggered by `POST /api/orders/:id/assign`
(admin can also pass an explicit `agent_id` to assign manually instead).

1. Look for **available** agents whose home `zone_id` matches the order's pickup zone.
2. If any are found and have a known `current_lat`/`current_lng`, rank them by haversine distance
   from the pickup point and pick the nearest.
3. If no agent has location data, just pick the first available in-zone agent.
4. If **no** in-zone agent is available, fall back to the citywide pool of all available agents
   (again preferring the nearest by distance if coordinates are known).
5. If still none, the assignment fails with `409` so the admin can react (e.g. wait, or onboard
   more agents) — orders are never silently left unassigned without an explicit signal.

Once assigned, the agent's `status` flips to `busy` so they aren't double-booked; it flips back to
`available` automatically when they mark an order `Delivered` or `Failed`, or when a customer
reschedules a failed delivery (freeing the agent for reassignment).

## Order Status Lifecycle & Immutable Tracking History

States: `Created → Assigned → Picked Up → In Transit → Out for Delivery → Delivered`, with
`Failed` reachable from any in-transit state, `Rescheduled` reachable only from `Failed`, and
`Cancelled` reachable from early states. Valid transitions are enforced in `orders.js`
(`VALID_TRANSITIONS`) for **agent**-driven updates; **admin** overrides bypass the transition table
entirely (per the spec: "Admin can ... override any order status") but every transition — agent or
admin — is still appended to `order_status_history` with a timestamp and the acting user's id/role.
That table is insert-only (no UPDATE/DELETE routes exist for it), giving an immutable audit trail.

## Failed Delivery & Reschedule Flow

1. Agent marks an order `Failed` → status history logs it, customer gets an email notification,
   and the agent is freed up (`status` → `available`).
2. Customer calls `POST /api/orders/:id/reschedule` with a `new_scheduled_date` (only allowed while
   status is `Failed`). This logs the old/new dates in the `reschedules` table, clears the order's
   `agent_id`, and moves status to `Rescheduled`.
3. Admin (or a future scheduled job) calls `POST /api/orders/:id/assign` again — `Rescheduled` is a
   valid source state for assignment — which re-runs auto-assignment (or manual pick) and moves the
   order back to `Assigned` for the new attempt.

## Notifications

`lib/notifications.js` sends an email (via `nodemailer`, any SMTP) on every status change, using a
per-status template. If `SMTP_HOST` isn't configured, it still logs the would-be email to the
`notifications` table with `status = 'skipped'` — useful for grading/demoing without needing real
SMTP credentials. (SMS is not wired up by default since most free SMS gateways require business
verification; the `notifications` table's `channel` column is ready to extend to `'sms'` with a
provider like Twilio's trial API if needed.)

## API Reference

All endpoints are under `/api`. Authenticated routes require `Authorization: Bearer <token>`.

### Auth
| Method | Path | Role | Description |
|---|---|---|---|
| POST | `/auth/register` | public | Register as a customer |
| POST | `/auth/login` | public | Returns `{ token, user }` |

### Orders
| Method | Path | Role | Description |
|---|---|---|---|
| POST | `/orders/quote` | any authenticated | Preview charge without creating an order |
| POST | `/orders` | customer, admin | Create an order (admin must pass `customer_id`) |
| GET | `/orders/mine` | customer | List own orders |
| GET | `/orders/assigned-to-me` | agent | List orders assigned to the logged-in agent |
| GET | `/orders/:id` | owner customer / assigned agent / admin | Order detail + full tracking timeline |
| POST | `/orders/:id/assign` | admin | Body `{ agent_id? }` — manual or auto-assign |
| POST | `/orders/:id/status` | agent, admin | Body `{ status, note? }` — agent restricted to valid transitions; admin can override freely |
| POST | `/orders/:id/reschedule` | customer, admin | Body `{ new_scheduled_date }` — only while `Failed` |

### Admin
| Method | Path | Description |
|---|---|---|
| GET/POST | `/admin/zones` | List / create zones |
| GET/POST | `/admin/zone-areas` | List / create pincode-or-area → zone mappings |
| GET/POST | `/admin/rate-cards` | List / create intra/inter-zone rate cards per order type |
| DELETE | `/admin/rate-cards/:id` | Remove a rate card |
| GET/PUT | `/admin/cod-surcharges` / `/admin/cod-surcharges/:order_type` | View / set COD surcharge |
| GET/POST | `/admin/agents` | List agents / onboard a new agent |
| GET | `/admin/orders` | List all orders, filterable by `?status=&zone_id=&agent_id=` |

## Database Schema

See `backend/src/schema.sql` for the full DDL. Summary:

- `users` — all roles (customer/agent/admin) in one table, `role` column discriminates.
- `zones`, `zone_areas` — admin-defined delivery regions and the pincode/area strings mapped to them.
- `rate_cards` — intra/inter-zone rates per order type (`base_charge`, `per_kg_rate`); a special
  `is_default` row per order type acts as the inter-zone fallback.
- `cod_surcharges` — flat COD surcharge per order type.
- `agents` — 1:1 with a `users` row of role `agent`; tracks home `zone_id`, `status`, and last known
  lat/lng for distance-based auto-assignment.
- `orders` — full order record including computed volumetric/billed weight and charge breakdown.
- `order_status_history` — append-only audit trail of every status change.
- `reschedules` — log of reschedule requests (old/new date, who requested it).
- `notifications` — log of every notification attempt and its delivery status.

## Known Limitations / Next Steps

- SMS notifications are stubbed (table is ready, provider integration isn't wired in).
- Agent live-location updates are a single lat/lng field set at seed/creation time; a production
  version would add a `PATCH /api/agents/me/location` endpoint for agents to ping their position.
- No automated test suite is included given the time box; `VALID_TRANSITIONS` and the rate engine
  are the highest-value places to add unit tests first.
