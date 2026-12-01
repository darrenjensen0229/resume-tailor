# Resume Tailor

A private, single-user resume tailoring app: upload your long master resume once, paste a job description, and get a shorter, targeted resume that you can review, re-style and save as a PDF.

- **One client + one small server.** A static HTML/CSS/JS client and a tiny Node.js API (no framework, no database).
- **One password, no accounts.** `APP_PASSWORD` unlocks it; sessions are HttpOnly, signed cookies.
- **Your API keys stay on the server** (OpenAI, xAI Grok, optional Anthropic) and never reach the browser. Or switch one flag to run everything on your **Cursor plan** instead.
- **Facts are locked in code, not just in the prompt.** The AI only returns rewritten bullets, a summary and skill selections, keyed by entry id. Company, title, dates, location, education, certifications and contact details are always copied verbatim from your master resume. Numbers and keywords that aren't in your master resume are flagged in the editor.
- **Change template at the end.** Five ATS-friendly templates (Classic, Modern, Compact, Elegant, Executive) re-render the same JSON instantly, with accent color, text size, spacing, margins, Letter/A4, auto-fit to one page and trim-to-fit.
- **Free to host** on Vercel's Hobby plan, or run it anywhere with `npm start`.

## How it works

```
Browser (public/)                                     Server (server/, Node.js)
────────────────────────────────────────────          ─────────────────────────────────────────
1. Master resume: PDF/DOCX/TXT → text (pdf.js,  ──►   POST /api/extract   text → structured JSON (facts kept exactly)
   mammoth — in the browser) → review → save
2. Job description + options                     ──►   POST /api/tailor    master + JD → AI → merge
                                                                           (locked fields copied from master)
3. Review & edit · keyword match · fact checks
   template gallery · fit to page · Save as PDF
                                                       POST /api/login     password → session cookie
                                                       GET  /api/models    live model list per provider
```

- Long AI calls stream progress (NDJSON) and retry transient errors (429/5xx/overloaded). If a model rejects strict JSON-schema output, the server falls back to JSON mode, then to a plain prompt.
- Your master resume and tailored versions are stored in your browser's localStorage. **Settings → Export backup** moves them to another device. The server stores nothing.
- PDFs come from the browser's own print engine (**Download PDF → Save as PDF**). The file name is pre-filled, the text is real and selectable, the layout matches the preview exactly, and the text order inside the PDF is correct, which is what ATS parsers read.

## Run it locally

Requires Node.js 22.13 or newer.

```powershell
copy .env.example .env
notepad .env
```

Fill in `APP_PASSWORD` (10+ characters; a 4–5 word passphrase is ideal) and your keys (`OPENAI_API_KEY`, `XAI_API_KEY`; `ANTHROPIC_API_KEY` is optional). To use your Cursor plan instead, set `USE_CURSOR_PLAN=on` and `CURSOR_API_KEY`, and run `npm install` once (see [Using your Cursor plan](#using-your-cursor-plan)). Then check that each key, model and request format works. Listing models is free, and the tiny test request costs under a cent; only fictional sample text is sent:

```powershell
npm run check
```

`npm run check -- --full` also tailors the bundled fictional sample resume (a few cents per provider) and prints the result. When the check passes, start the server:

```powershell
npm start
```

Open http://localhost:8787 and sign in with your password.

**Try it without API keys:** `npm run dev:mock` starts an offline mock provider at http://localhost:8788. The mock's password is in `dev/mock.env`. The mock doesn't really rewrite anything; it picks and trims bullets by keyword overlap so you can exercise the whole UI.

`npm test` runs the unit and API tests (locked-field merge, fact checks, keyword matching, auth, streaming). `npm install` installs Cursor's SDK, which only the Cursor plan uses, and the tools that re-copy the vendored libraries and fonts (`npm run vendor`). With your own provider keys, the app runs without it.

## Deploy for free on Vercel

1. Put this folder in a **private** GitHub repository. `.env` is git-ignored, so your keys are not committed.
2. On vercel.com: **Add New → Project → import the repo.** Leave **Framework Preset** on **Other** and the build command empty; `vercel.json` already sets the output directory to `public` and allows API functions to run for up to 300 s.
3. Under **Settings → Environment Variables**, add `APP_PASSWORD`, `OPENAI_API_KEY` and `XAI_API_KEY` (and later `ANTHROPIC_API_KEY`), or `USE_CURSOR_PLAN=on` and `CURSOR_API_KEY` for your Cursor plan. Optional: `OPENAI_MODEL`, `XAI_MODEL`, `ANTHROPIC_MODEL`, `CURSOR_MODEL`. The Cursor plan has not been tested on Vercel yet.
4. **Deploy**, open the `*.vercel.app` URL and sign in. You can add your own domain under **Settings → Domains**.

CLI alternative (no GitHub needed): run `npx vercel`, then `npx vercel env add APP_PASSWORD` (repeat for each key), then `npx vercel --prod`.

**Render:** create one **Web Service** from the repo; it serves both the pages and the API. Build command `npm ci --omit=dev`, start command `npm start`, health check path `/api/session`, and add `NODE_VERSION=24` plus the same environment variables. On Render the server listens on 0.0.0.0 by itself. The free plan sleeps after 15 idle minutes (the next visit takes about a minute), and its 0.1 CPU may be slow for the Cursor plan.

**Other hosts:** anything that runs Node 22.13+ works, for example a VPS or your own PC behind Cloudflare Tunnel. Use `npm start` as the start command, set `HOST=0.0.0.0` and `PORT`, add the same environment variables, and serve it over HTTPS.

> Changing `APP_PASSWORD` (or setting `SESSION_SECRET`) signs out every device. Every wrong password is answered slowly, and 8 failures from one IP lock that IP out for 15 minutes (tracked per server instance).

## Using it

1. **Master resume.** Drop your full PDF or DOCX, or paste the text. Check the extracted text, then click **Structure with AI**. The AI keeps your wording and every fact (names, companies, titles, dates, numbers); it only fixes typos and extraction glitches, may reorder bullets within a role or skills within a group, and never shortens or drops anything. Verify the locked facts (roles, dates, contact details). Use **Edit JSON** to fix anything, and **Download** to keep a copy.
2. **Job description.** Paste the posting and choose the target length (1 page tight / 1 page full / 2 pages), whether to keep every job, whether to write a summary or tailor the headline, plus any extra instructions. Then click **Tailor my resume**.
3. **Review & export.**
   - **Job match** shows which job keywords are covered. Amber chips are skills in your master that got cut: click one to see the original bullets and add them back. Red chips appear in the resume but not in your master: verify them.
   - Bullets with numbers that aren't in the original role are highlighted.
   - Pick a template, adjust the design, use **Auto-fit** or **Trim bullets** to reach one page, then click **Download PDF**.
   - Every version is saved under **History** (the clock icon).

## Models and providers

- The model dropdown lists models live from each provider, so new models show up without code changes. **Reasoning effort** is only sent when you choose a value.
- The default model is the cheapest one that still does this job well, marked **Recommended**: `gpt-6-luna` for OpenAI ($0.10 / $0.50 per 1M input / output tokens, vs $2 / $10 for `gpt-6.2-sol`) and `grok-4.3` for xAI ($1.25 / $2.50, vs $2 / $6 for `grok-4.7`, and about 4× faster). Pick any other model and the app remembers it; pick the recommended one again (or click **Use it**) to go back to the default. `OPENAI_MODEL` / `XAI_MODEL` on the server replace the default, and `RECOMMENDED` in `server/llm.js` changes the recommendation.
- OpenAI uses the Responses API with `store: false`, so OpenAI does not retain the response. xAI uses its OpenAI-compatible Chat Completions API. Anthropic uses the Messages API; on Claude models that support it (Opus 5 and 5.5, Sonnet 5.5, Fable 5.1 and 5.2), requests opt into Anthropic's server-side refusal fallback, so a request declined by a safety classifier is retried on a fallback model.
- Set a monthly spending limit in each provider's dashboard. Each tailoring run is one request.

### Using your Cursor plan

If you already pay for Cursor (now Grok Build), the app can run on that plan instead of separate API keys. `USE_CURSOR_PLAN` is the switch, so you can keep both setups in `.env`:

- `USE_CURSOR_PLAN=on`: every AI call goes through Cursor's official SDK, billed to the plan that owns `CURSOR_API_KEY`. The OpenAI, xAI and Anthropic keys are ignored, so nothing bills them.
- `USE_CURSOR_PLAN=off` (default): the app uses those keys, and `CURSOR_API_KEY` is ignored.

Create the key in your Cursor dashboard under API keys, put it in `CURSOR_API_KEY`, run `npm install` once, then `npm run check` and `npm start`.

- **Models:** only Cursor's own models, Composer and Grok, are offered, listed live from your plan; they use the plan's included usage. The plan's other models (GPT, Claude, Gemini and more) bill a separate allowance that runs out, so the app hides and refuses them, and there's no field for typing another model id (`ALLOWED_MODELS` in `server/cursor.js` changes this). The app runs each model at standard speed: Cursor's "Fast" variants use the allowance 2–6x faster and weren't faster here. The Recommended default is `composer-2.5`; `CURSOR_MODEL` replaces it with another Composer or Grok model.
- **Locked down.** Each request runs a throwaway local SDK agent with no tools, no access to the files on your computer, and no rules or skills from `~/.cursor`. The SDK's working files hold the resume text, so they go to the system temp folder and are deleted when the request ends. Your resume is sent to Cursor, which passes it on to the model's provider.
- **Speed.** A tailoring takes about 35–40 s on Composer 2.5, versus about 10–30 s with your own keys, because each request goes through Cursor's agent runtime. Grok 4.5 took about 2.5x as long.
- **JSON without a schema.** The SDK has no strict JSON-schema output, so the app asks for JSON in the prompt and parses the reply. The app's instructions go at the top of the message, because Cursor turns on custom system prompts only per account, on request.

## Project layout

```
public/            client (served as static files)
  index.html, css/, fonts/, vendor/ (pdf.js, mammoth)
  js/app.js        shell + routing          js/views/*.js   the three steps + dialogs
  js/resume-model.js  merge, fact checks, keyword coverage (shared with the server)
  js/templates.js  resume templates          js/preview.js   measure / fit / trim / print
server/            api.js (routes), auth.js, llm.js (providers), cursor.js (Cursor plan), prompts.js, mock.js
api/*.js           Vercel adapters → server/api.js
server.mjs         local / self-hosted Node server (static + API)
tools/             vendor.mjs, tests/
samples/           fictional resume + JD used by tests and mock mode
```
