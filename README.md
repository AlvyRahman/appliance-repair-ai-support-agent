# Tidewell Appliance Repair AI Support Agent

A customer-support assistant for a fictional appliance-repair company. It uses retrieval-augmented generation (RAG) to answer questions from Tidewell's business documents, looks up existing orders after customer verification, and can check eligibility and availability before creating repair bookings. Requests that cannot be handled safely or reliably can be handed off to the office.

The project also includes a protected staff dashboard for reviewing conversations, handoffs, bookings, and answer evidence.

> **Project status:** Built as a take-home project/demo. Tidewell and its customer/order data are fictional. Do not use it as a production service without reviewing the security, privacy, operational and business requirements for your environment.

## Features

- **Grounded customer support:** Retrieves relevant company-document chunks from Supabase before generating answers.
- **Order lookup:** Imports the supplied order CSV and requires order identity verification before disclosing order information.
- **Repair booking:** Collects required details, checks service eligibility and technician availability, and creates a booking only after backend validation succeeds.
- **Human handoff:** Persists a handoff reason and summary when a request needs staff attention.
- **Staff dashboard:** Protected `/staff` view for conversations and transcripts, handoffs, bookings, and assistant evidence.
- **RAG evaluation:** Measures retrieval against a set of expected questions and facts.
- **Pipeline diagnostics:** Emits structured server-side events with trace IDs for retrieval, tools, generation and persistence.
- **Guardrails:** Applies deterministic business rules for eligibility, pricing, booking constraints, order privacy and safety. The LLM does not override backend rules.

## Tech stack

- Next.js 16 (App Router) and React 19
- TypeScript
- Vercel AI SDK with Google Gemini (`@ai-sdk/google`)
- Supabase (PostgreSQL, database functions and pgvector)
- Zod for validation
- Chakra UI v3
- `csv-parse` for order import

## Requirements

- Node.js **20.9 or newer** and npm
- A Supabase project
- A Google Gemini API key

## Run locally

### 1. Clone and install

```bash
git clone https://github.com/AlvyRahman/appliance-repair-ai-support-agent.git
cd appliance-repair-ai-support-agent
npm install
```

### 2. Configure environment variables

Copy the example file:

```bash
cp .env.example .env.local
```

Fill in the values in `.env.local`:

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon/public key; database access must be protected by RLS |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key, server-side only |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google Gemini API key used by the LLM and embedding integration |
| `BUSINESS_TIMEZONE` | IANA timezone used for business-time calculations; example: `UTC` |
| `BUSINESS_DATE` | Configurable business-date reference; example in `.env.example`: `2026-12-01` |
| `BUSINESS_TIME` | Configurable business-time reference in `HH:mm` format; example: `09:00` |
| `CONVERSATION_COOKIE_SECRET` | Secret for signed, HTTP-only conversation cookies; at least 32 characters |
| `STAFF_LOGIN_PASSWORD` | Password for the staff dashboard; at least 16 characters |
| `STAFF_SESSION_SECRET` | Secret for signed staff sessions; at least 32 characters |
| `CHAT_MAX_MESSAGE_LENGTH` | Optional maximum customer message length; default: `2000` |
| `CHAT_RATE_LIMIT_IP_MAX` | Optional request limit per IP in the configured window; default: `40` |
| `CHAT_RATE_LIMIT_CONVERSATION_MAX` | Optional request limit per conversation in the configured window; default: `20` |
| `CHAT_RATE_LIMIT_WINDOW_MINUTES` | Optional rate-limit window in minutes; default: `10` |

Generate random secrets locally, for example:

```bash
openssl rand -hex 32
```

Use separate random values for `CONVERSATION_COOKIE_SECRET` and `STAFF_SESSION_SECRET`. Set a strong, unique `STAFF_LOGIN_PASSWORD`.

**Important:** Never commit `.env.local`, expose the service-role key, or prefix server-only secrets with `NEXT_PUBLIC_`. The `NEXT_PUBLIC_` prefix makes a variable available to browser-side code.

### 3. Set up Supabase

1. Create a Supabase project.
2. Copy the project URL, anon key and service-role key into `.env.local`.
3. Apply the SQL migrations in `supabase/` to the project, including the required tables, policies, extensions and database functions used by the application.
4. Confirm that the database schema and vector-search function are installed before running the import or ingestion scripts.

Keep the service-role key on the server only. Do not disable row-level security to make local setup easier; use the repository's intended policies.

### 4. Import orders and ingest knowledge

After the database is configured and the environment variables are present, run:

```bash
npm run import:orders
npm run ingest:docs
```

- `import:orders` imports and normalizes the supplied `orders.csv` into the application database.
- `ingest:docs` reads the curated documents under `knowledge/`, chunks the content, creates embeddings and stores the searchable chunks in Supabase.

Run ingestion again when the curated knowledge documents change. The original documents remain the source material; the database contains their searchable chunks and embeddings.

### 5. Start the application

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

The protected staff dashboard is available at [http://localhost:3000/staff](http://localhost:3000/staff). Sign in using the `STAFF_LOGIN_PASSWORD` configured in `.env.local`.

## Available scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start the local development server |
| `npm run build` | Create a production build |
| `npm run start` | Start the production server after building |
| `npm run lint` | Run ESLint |
| `npm run import:orders` | Import and normalize order data |
| `npm run ingest:docs` | Ingest knowledge documents and embeddings |
| `npm run eval:rag` | Evaluate retrieval against the configured database and embedding service |
| `npm run test:rls` | Test anonymous database access/RLS behaviour |
| `npm run test:chat` | Run chat-flow tests |
| `npm run test:gemini` | Test Gemini integration |
| `npm run test:limits` | Test chat rate limits |
| `npm run test:parsers` | Test order-data parsers |
| `npm run test:orders` | Test order lookup behaviour |
| `npm run test:rag` | Test RAG safety behaviour |
| `npm run test:tool-loop` | Test the agent tool loop |
| `npm run test:handoff` | Test human handoff behaviour |
| `npm run test:booking` | Test booking behaviour |
| `npm run test:staff-auth` | Test staff authentication |

Most integration tests require the relevant environment variables and a configured Supabase project. `npm run eval:rag` evaluates retrieval only: it uses the configured database and embedding service, does not call text generation, and does not modify the knowledge corpus.

## How the application works

At a high level, a customer sends a message to the chat interface. The server retrieves relevant knowledge when the question needs company-document information, and the model can request supported backend tools for tasks such as order lookup, eligibility checks, availability checks, booking creation and handoff. The backend validates permissions and business rules before performing an operation. Conversation messages and operational records are persisted in Supabase.

The knowledge base is intended for company policies and reference material. Operational records such as orders, bookings and handoffs live in relational tables; they are not treated as RAG documents.

### Booking safeguards

A booking is not confirmed merely because the model proposes a date or slot. The backend validates the required customer details, supported appliance and service area, business closures, technician fit and capacity. The booking is confirmed to the customer only after the database operation succeeds. If reliable availability cannot be established, the request should be handed off rather than guessed.

### Order privacy

Customers must verify an order before receiving its details. Internal notes and staff-only information must not be exposed in customer responses. The CSV is an import source, not a live scheduling calendar.

## Diagnostics

Chat API responses include an `X-Trace-Id` header. Use that ID to correlate structured server log events across request handling, retrieval, tool execution, generation and persistence. The staff transcript also displays the trace ID for new replies.

In development, diagnostic output can include retrieved/stored chunk text and generated assistant text. Treat local development logs as sensitive. Production logs omit that returned text and retain diagnostic metadata. Prompts and user messages are not logged by the pipeline diagnostics described in the application.

## Deployment

The application is a Next.js project and can be deployed to a compatible Node.js hosting platform such as Vercel.

Before deploying:

1. Configure all required environment variables in the hosting platform's server-side environment settings.
2. Apply the Supabase schema and policies to the production project.
3. Import the intended order dataset and ingest the knowledge documents into the production database.
4. Set strong production-only staff and cookie secrets. Do not reuse development secrets.
5. Verify RLS, staff authentication, order verification, booking capacity checks and handoff behaviour.
6. Review provider quotas, data-processing terms, log retention and privacy requirements before using real customer information.

Do not use the example business clock values blindly for a live deployment. Configure the correct business timezone and date/time behaviour for the deployment environment.

## Business rules and project data

`DOMAIN_RULES.md` documents the fictional Tidewell operating rules used by the application, including supported appliances, service areas, pricing, booking constraints, order verification, warranty, safety and escalation. The curated files under `knowledge/` are the RAG source documents. `orders.csv` is sample historical order data used by the import workflow.

All company names, customer records, addresses and order details in this project are fictional demonstration data.

## License

No license is currently specified. Unless a license is added to the repository, the source code is not granted an explicit open-source reuse license.
