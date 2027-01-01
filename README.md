This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Staff review

The protected staff view is available at [http://localhost:3000/staff](http://localhost:3000/staff).
Set `STAFF_LOGIN_PASSWORD` (at least 16 characters) and `STAFF_SESSION_SECRET` (at least 32 characters)
in `.env.local` and in the deployment's server-side environment. Generate a signing secret with
`openssl rand -hex 32`. Do not expose either value through a `NEXT_PUBLIC_` variable.

## Pipeline diagnostics

Chat requests emit structured JSON events to the server runtime logs. Each `/api/chat` response
includes an `X-Trace-Id` header; filter logs by that value to follow request, retrieval, tool,
generation and persistence stages. The staff transcript also shows the trace ID for new replies.
Retrieval events separate query embedding, the database search RPC and relevance filtering.

## RAG evaluation

Run `npm run eval:rag` to evaluate retrieval against golden questions for pricing, warranty,
service areas, promotions, booking requirements and an unrelated no-evidence query. The suite
reports expected-section recall@5, expected-fact coverage, supported-query hit@5 and no-evidence
accuracy. It queries the configured database and embedding service, does not call text generation,
and does not modify the knowledge corpus.

Knowledge ingestion runs use their own trace ID, printed by `npm run ingest:docs`, and log manifest,
chunking, embedding, database replacement and verification stages. In development, watch the
server terminal; stage names and tool names are bold and colored in development terminals.
Production logs remain plain JSON. In production, use the deployment platform's
function/runtime logs; configure a log drain separately if longer retention or alerting is needed.
Prompts and user messages are not logged. Development events include the actual retrieved chunks,
verified stored ingestion chunks and generated assistant text in `returnedText`; treat those local
logs as sensitive. Production logs omit `returnedText` and keep the diagnostic metadata.
For local ingestion runs, set `NODE_ENV=development` explicitly to include stored chunk text.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
