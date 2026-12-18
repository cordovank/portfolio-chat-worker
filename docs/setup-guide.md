# portfolio-chat-worker: setup and operations

A Cloudflare Worker that answers questions for the chat widget on
[cordovank.github.io](https://cordovank.github.io). It keeps the model API keys
off the static site, picks the most relevant portfolio facts from Workers KV, and
sends them to the model with the visitor's question.

Live endpoint: `https://portfolio-chat-worker.cordovan-edu.workers.dev`

## How a request works

1. The browser sends `POST /` from `https://cordovank.github.io`. That is the only
   origin CORS allows. `OPTIONS` answers the preflight, and any other method gets 405.
2. The Worker reads two JSON arrays from the `PORTFOLIO_KV` namespace: `identity`
   (always sent) and `chunks` (searched).
3. It sorts the question into an intent (project, skills, experience, education,
   contact or general), scores each chunk against it, and keeps the top
   `RETRIEVAL_TOP_K` (default 4). If nothing matches, it falls back to the
   sections that suit the intent.
4. It builds a system prompt from those chunks, calls the chosen provider, and
   returns the answer with the chunks it used as sources.

### Request

```json
{
  "message": "What is the JobCompare project?",
  "history": [{ "role": "user", "content": "..." }, { "role": "assistant", "content": "..." }],
  "provider": "openai"
}
```

- `message` is required and trimmed to 2,000 characters.
- `history` is optional. Only the last 6 messages are kept.
- `provider` is optional and defaults to `openai`. The other values are
  `anthropic`, `ollamalocal` and `ollamacloud`. `ollamalocal` reaches
  `localhost:11434`, so it works only under `wrangler dev`. `ollamacloud` calls
  `ollama.com` and works wherever `OLLAMA_API_KEY_CLOUD` is set. Both use
  `OLLAMA_MODEL`, and local and cloud model names differ.

### Response

```json
{
  "answer": "...",
  "sources": [{ "id": "...", "label": "...", "section": "projects", "links": {} }]
}
```

Errors return `{ "error": "..." }` with status 400 or 500. When
`DEBUG_PORTFOLIO_CHAT=true` is set (local only), the response also includes a
`debug` object with the intent and the retrieval scores.

## Knowledge in KV

Both keys hold an array of chunks:

```json
{
  "id": "project-jobcompare",
  "label": "JobCompare",
  "section": "projects",
  "priority": "normal",
  "tags": ["python", "rag"],
  "links": { "github": "https://github.com/..." },
  "body": "Plain-text description used in the prompt."
}
```

- `section` is usually one of: `about`, `projects`, `skills`, `experience`,
  `education`, `contact`.
- `priority` is `normal`, `high` or `always_include`. A higher priority adds to
  the chunk's score.

Update a key with Wrangler (the namespace ID is in `wrangler.jsonc`):

```bash
npx wrangler kv key put --binding PORTFOLIO_KV --remote chunks "$(cat chunks.json)"
```

## Configuration

| Name | Kind | Where it is set | Purpose |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | secret | GitHub repo secret, copied to the Worker on each deploy | OpenAI key |
| `ANTHROPIC_API_KEY` | secret | `wrangler secret put` | Needed only for the `anthropic` provider |
| `OLLAMA_API_KEY` | secret | `.dev.vars` (optional) | `ollamalocal`. Local Ollama ignores it |
| `OLLAMA_API_KEY_CLOUD` | secret | `.dev.vars` | `ollamacloud` (an ollama.com API key) |
| `OPENAI_MODEL` | var | GitHub repo variable (required) | OpenAI model name |
| `OPENAI_REASONING_EFFORT` | var | GitHub repo variable (optional) | For example `low` |
| `ANTHROPIC_MODEL`, `OLLAMA_MODEL` | var | GitHub repo variable (optional) | Model names for the other providers |
| `OLLAMA_REASONING_EFFORT` | var | `.dev.vars` (optional) | Defaults to `none`, so thinking models answer within the token limit |
| `*_MAX_TOKENS` | var | `wrangler.jsonc` | Output limit for each provider |
| `RETRIEVAL_TOP_K` | var | optional | Number of chunks retrieved (default 4) |
| `DEBUG_PORTFOLIO_CHAT` | var | `.dev.vars` only | Adds `debug` to responses |

Model names have no defaults in the code, so a retired model can be swapped
without a code change. `keep_vars` in `wrangler.jsonc` stops a manual
`wrangler deploy` from deleting the model variables set by CI.

## Local development

```bash
npm install
```

Create `.dev.vars`. It is gitignored, so never commit it.

```dotenv
OPENAI_API_KEY=...
OPENAI_MODEL=...
DEBUG_PORTFOLIO_CHAT=true
```

```bash
npm run dev     # http://localhost:8787. KV is remote, so this reads live knowledge.
npm test        # request-handling tests that need no network or keys
```

```bash
curl -X POST http://localhost:8787 \
  -H "Content-Type: application/json" \
  -d '{"message": "Which projects are in the portfolio?"}'
```

## Deployment

A push to `main` that changes `src/`, `wrangler.jsonc`, `package*.json` or the
workflow runs [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml). It:

1. copies the `OPENAI_API_KEY` repo secret into the Worker's secret,
2. deploys with the model repo variables passed as `--var`,
3. asks the live Worker one real question and fails if the answer is empty.

The workflow needs the repo secrets `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare
Workers" template), `CLOUDFLARE_ACCOUNT_ID` and `OPENAI_API_KEY`.

To switch models or rotate the key, update the repo variable or secret, then
run **Actions → Deploy → Run workflow**.

[`.github/workflows/model-check.yml`](../.github/workflows/model-check.yml) runs
every Monday. It asks OpenAI for the shutdown date of `OPENAI_MODEL` and opens an
issue if the model is gone or shuts down within 60 days.

## Limits

CORS stops other websites from calling the Worker from a browser. It is not
authentication: scripts can still call the endpoint directly. The Worker has no
rate limiting, so cost exposure is capped only by the per-provider `*_MAX_TOKENS`
limits and the history and message size limits.
