# Mathematical Stock Exchange 2026

A real-time, multi-team live auditorium event platform built with **Next.js (App Router)**, **Supabase (Auth, PostgreSQL, Realtime, RPCs)**, **Framer Motion**, and **mathjs**.

## Routes & Roles

| Route | Role | Purpose |
| :--- | :--- | :--- |
| `/` | Public | Landing page |
| `/login` | Host | Supabase email/password sign-in |
| `/host` | Host | Live pacing desk, team & PIN manager, question editor, score ledger, CSV exports |
| `/participant` | Teams | Mobile-first trading terminal (PIN login, live clues, `BOOM`/`CRASH`/`STALE` ticket, reveal breakdown) |
| `/presentation` | Projector | Full-screen auditorium view with QR join code, animated `mathjs` curve reveal, and closing podium |

## Event Pacing Rules

1. **Clues 1–3:** Released sequentially by the host; timer remains stopped and trading stays in standby.
2. **Clue 4:** Automatically unlocks submissions and starts the authoritative server-synced countdown timer.
3. **Clues 5+ (optional):** Released while the countdown continues uninterrupted.
4. **Close & Reveal:** Rounds auto-close via `close_question_if_expired` when the server deadline expires (or manually via **End Question**). **Reveal Answer** runs `reveal_and_score_question` idempotently inside PostgreSQL.
5. **Scoring:** Direction payoff (`shares × |Pₜ − P₀|`), fixed `STALE` override (`+250` / `-100`), accuracy tiers, and non-submission penalty (`-100`). Balances may go negative; teams at `≤ 0` can still submit `0` shares to earn accuracy bonuses and recover.

## Environment Variables

Copy `.env.local` values into your hosting provider (never commit `.env.local`):

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` *(server-only)*
- `NEXT_PUBLIC_APP_URL` *(set to your deployed Vercel URL so the `/presentation` QR code points to the live app)*
- Plus any host-auth / team-session signing secret present in your `.env.local`

## Database Setup & Migrations

Run the initial schema, `supabase/seed.sql`, and migrations in order inside the Supabase SQL Editor:

1. `supabase/migrations/20261219_002_clue4_timer.sql`
2. `supabase/migrations/20261219_003_scoring_hardening.sql`
3. `supabase/migrations/20261219_004_realtime_sync_autoclose.sql`

## Verification Commands

```bash
npx tsc --noEmit          # Type-check
npm test                  # 26 Vitest unit, concurrency & 3-round lifecycle tests
npm run test:sim          # Live Supabase 20-team concurrency & idempotency simulation
npm run test:audit        # Static security scan, RLS/RPC audit & 3-round live check
npm run build             # Production Next.js build