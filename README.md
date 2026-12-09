# Air Mechanic

Air Mechanic is a static HTML/CSS/JavaScript frontend served by an Express API. MongoDB provides persistent storage for accounts, dashboard details, and appointment requests.

## Run locally

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env`.
3. Set `MONGODB_URI`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in `.env`. The owner password must be at least 12 characters. Set `SESSION_SECRET` to a long, random value; for example, generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
4. Start MongoDB locally or provide a reachable MongoDB URI.
5. Run `npm run dev` and open `http://localhost:5000`.

If you run without a configured owner account, the app creates a preview owner at `owner@airmechanic.example` with the password `AirMechanic!2026` so the owner workspace remains usable for local previews. The demo customer and partner accounts also work with the built-in preview password values. Owner accounts are not available through public registration. Configure `NODE_ENV=production` and a persistent `SESSION_SECRET` before deploying.

## Workspaces and data

- User registration creates an active customer account. Signed-in customers can submit requests associated with their account and review those requests under Appointments.
- Mechanic partner registration creates a pending account. An owner approves partner applications before they can sign in.
- Owners can review accounts, approve partners, assign active partners to appointments, and update appointment status.
- Partners can see only appointments assigned to them and mark assigned work In progress or Completed.
- Appointment tracking codes can be used to look up the public service status.
- `GET /api/health` reports whether the API is using MongoDB or temporary in-memory persistence.

If MongoDB is unavailable, the server starts in memory mode so the app remains usable for local previews. Account and appointment data in this mode is lost when the server stops. Use MongoDB for persistent data.
