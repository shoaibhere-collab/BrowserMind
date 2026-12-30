# BrowserMind Deployment

This guide targets a zero-budget portfolio demo using Vercel for the frontend and Railway for the backend.

## Vercel (frontend only)

1. Import the repository in Vercel.
2. Build command: `npm run build:client`.
3. Output directory: `dist/client`.
4. Do not set `VITE_AUTH_TOKEN`; browser bundles cannot keep secrets.
5. Optional: set `VITE_API_BASE_URL` to the backend URL instead of relying on rewrites.
6. Update `vercel.json` and replace `your-railway-backend.up.railway.app` with the Railway backend URL.
7. Deploy.

Vercel serves the Vite build and rewrites `/api/*` requests to Railway.

## Railway

1. Create a Railway project from the repository.
2. Use the included `nixpacks.toml` and `railway.json`.
3. Add a volume and set `STORAGE_LOCAL_DIR` to the mounted path.
4. Set the required environment variables.
5. Deploy and check `/api/health`.

## Required Environment Variables

Backend:

- `PORT`: Railway provides this automatically.
- `NODE_ENV=production`
- `GEMINI_API_KEY`: Gemini API key.
- `GEMINI_MODEL`: optional. Default `gemini-3.5-flash-lite`.
- `GEMINI_TIMEOUT_MS`: optional. Default `60000`.
- `ALLOWED_HOSTS`: Railway public host.
- `PUBLIC_HOST`: Railway public host.
- `ALLOWED_ORIGINS`: Vercel frontend URL.
- `FRONTEND_URL`: Vercel frontend URL.
- `STORAGE_LOCAL_DIR`: mounted Railway volume path.
- `AUTH_TOKEN`: leave unset for frontend-only Vercel deployments; browser code cannot send a private token.
- `DATA_DIR` or `BROWSER_DATA_DIR`: optional data directory.

Frontend:

- `VITE_API_BASE_URL`: optional backend URL. No authentication token is exposed to the browser.

## Memory and Free-Tier Limits

Playwright Chromium is memory-heavy. A free Railway instance may fail under concurrent use. Use one browser task at a time for a portfolio demo. Local JSON storage is simple but not multi-instance safe. PostgreSQL and S3 are not configured in this deployment guide.

## Security Notes

- Do not commit `.env`.
- Do not put API keys in `vercel.json` or `railway.json`.
- Keep `BROWSERMIND_TEST_MODE` unset in production.
- Keep `BROWSERMIND_ALLOW_LOCALHOST` unset in production.

## Google Cloud Run

Use the included Dockerfile. Configure Cloud Run with:

- Minimum 1 GiB memory.
- Concurrency set to 1.
- One instance for the browser singleton.
- Request timeout long enough for browser tasks.
- `HOST=0.0.0.0` and Cloud Run's `PORT`.
- `GEMINI_API_KEY`, `ALLOWED_HOSTS`, `PUBLIC_HOST`, `ALLOWED_ORIGINS`, and `FRONTEND_URL`.
- `STORAGE_LOCAL_DIR` only if a mounted volume is used.

JSON storage and screenshots are ephemeral on Cloud Run unless persistent storage is mounted.