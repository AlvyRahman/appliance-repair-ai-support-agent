# Tidewell Appliance Repair AI Support Agent

## What is this app?

This is a demo customer-support agent for a fictional appliance-repair company. It answers policy and troubleshooting questions using the company's knowledge base, verifies customers before order lookups, and checks service eligibility and appointment availability before creating a booking. Requests it cannot handle safely can be handed off to staff.

The app also includes a protected staff dashboard for reviewing conversations, bookings, handoffs, answer evidence, and pipeline trace IDs. Company and customer data in this repository are fictional.

## Features

- RAG-based answers grounded in approved company documents
- Order lookup with customer identity verification
- Appliance, brand, and service-area eligibility checks
- Appointment availability checks and validated booking creation
- Human handoff for unsupported or uncertain requests
- Protected staff views for conversations, bookings, and handoffs
- Structured pipeline diagnostics with trace IDs
- Golden-query RAG evaluation for retrieval quality
- Safety, privacy, and business-rule guardrails enforced by the backend

## Tech stack

- Next.js 16, React 19, and TypeScript
- Vercel AI SDK with Google Gemini for chat and embeddings
- Supabase PostgreSQL with pgvector
- Chakra UI and Zod

## Requirements

- Node.js 20.9 or newer and npm
- A Supabase project
- A Google Gemini API key

## Installation and local run

### 1. Clone and install dependencies

```bash
git clone https://github.com/AlvyRahman/appliance-repair-ai-support-agent.git
cd appliance-repair-ai-support-agent
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env.local
```

Set the following values in `.env.local`:

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon/public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key; server-only |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Gemini API key for chat and embeddings |
| `CONVERSATION_COOKIE_SECRET` | Random secret, at least 32 characters |
| `STAFF_LOGIN_PASSWORD` | Staff dashboard password, at least 16 characters |
| `STAFF_SESSION_SECRET` | Separate random secret, at least 32 characters |

Generate each signing secret separately:

```bash
openssl rand -hex 32
```

`BUSINESS_TIMEZONE`, `BUSINESS_DATE`, and `BUSINESS_TIME` control the business clock. See `.env.example` for defaults and optional chat rate-limit settings. Never commit `.env.local` or expose server-only secrets with a `NEXT_PUBLIC_` prefix.

### 3. Set up Supabase

From the repository root, authenticate and link the project:

```bash
npx --yes supabase@latest login
npx --yes supabase@latest link --project-ref <PROJECT_REF>
npx --yes supabase@latest db push --remote --include-seed
```

This applies the migrations in `supabase/migrations/` and the business configuration in `supabase/seed.sql`. Do not use `supabase db reset` against a hosted project.

### 4. Import sample orders and ingest knowledge

```bash
npm run import:orders
npm run ingest:docs
```

The order import loads the supplied historical data. Knowledge ingestion chunks approved documents and replaces the `knowledge_chunks` corpus, so run it only when you intend to refresh that corpus.

### 5. Start the app

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) for customer chat and [http://localhost:3000/staff](http://localhost:3000/staff) for the staff dashboard.

## Tests and RAG evaluation

There is no single aggregate `npm test` command. Run the relevant checks individually:

```bash
npm run lint
npx tsc --noEmit
npm run test:rag
npm run test:tool-loop
npm run test:booking
npm run test:staff-auth
```

Other focused scripts include `test:rls`, `test:chat`, `test:gemini`, `test:limits`, `test:parsers`, `test:orders`, and `test:handoff`. Integration tests may require configured Supabase and Gemini credentials.

Run the retrieval evaluation with:

```bash
npm run eval:rag
```

It checks golden queries for pricing, warranty, service areas, promotions, booking requirements, and an unrelated question. The report includes expected-section recall@5, fact coverage, supported-query hit@5, and no-evidence accuracy. It reads from the configured Supabase project and uses the embedding service; it does not call text generation or modify the corpus.

## Diagnostics

Chat API responses include an `X-Trace-Id`; new staff transcript replies also show the trace ID. Use it to correlate request, retrieval, tool, generation, and persistence events in server logs. Development logs can include retrieved chunks, stored chunks, and generated replies; treat them as sensitive. Production logs omit returned text.

## Deployment notes

Configure production environment variables in the hosting provider and use a separate Supabase project for previews. Apply migrations and seed data, import the intended order dataset, and ingest the knowledge corpus before directing customers to the deployment.

**Business clock:** the current implementation uses a fixed reference date (default `2026-12-01`); it does not advance automatically. This matches the demo scenario, but live booking availability requires resolving the business-clock behavior first.

## License

No license is currently specified. Add a license before granting permission for others to reuse this code.
