# XS-Hunt: architecture, protocol and setup

XS-Hunt (formerly TalentGraph) is the recruiter's workspace. The Chrome extension is the browser-side engine that works inside the
recruiter's own signed-in Naukri Resdex session. They talk over HTTPS through the platform, never directly.

## Flow

```
 Recruiter (XS-Hunt web)                Platform (Next.js + Postgres)                 Extension (Chrome, MV3)
 ───────────────────────                ─────────────────────────────                 ───────────────────────
 Find Candidates ─────────────▶ task + filters + rubric version saved
 Check session / Apply filters ▶ command queued (idempotent messageId) ◀── heartbeat every ~15-30 s ─── "I see: signed_in"
                                 command delivered in the heartbeat answer ─────────▶ ack ──▶ execute in the Resdex tab
                                 task shows ONLY what is reported back  ◀──────────── result: per-field applied / failed / ...
 Start sourcing ──────────────▶ desired state saved + command ──────────▶ page agent reads cards, clicks "Next" (paced)
                                 capture (idempotent per task+card)  ◀──────────────── cards of each page (outbox if offline)
 Start AI analysis ───────────▶ AI queue (independent state) ── 7-dimension evaluation ── CandidateEvaluation (+rubric version)
 Select + approve credit warning ▶ retrieval request ─────────────────▶ opens ONE profile at a time, saves profile + CV file
 Review profile / resume in XS-Hunt (stored in the platform, audited)
```

Honest states: "connected" only while the last heartbeat is under 45 s old; the Naukri state is what the extension last SAW (never a
cookie); a filter is "applied" only after the extension read the value back from the Naukri form.

## Persistence and recovery
* Platform: tasks, commands, events, the capture queue and the AI queue are database rows. Commands the extension acknowledged but never
  finished are offered again after 2 minutes (same `messageId`).
* Extension (`chrome.storage.local`): `agent.run` (current run, page, counters), `agent.processed` (finished commands and their results:
  a re-delivered command is answered from memory, never executed twice), `agent.outbox` (pages that could not be delivered),
  `agent.retrieval` (profile retrieval progress). A browser restart, killed service worker or network failure resumes from these.

## Extension API (`/api/extension/*`, `Authorization: Bearer <personal key>`)
| Route | Purpose |
| --- | --- |
| `POST login`, `GET me` | email + password -> personal key (only its SHA-256 is stored) |
| `GET/POST jobs` | jobs with rubric + Resdex search plan; ad-hoc job from a pasted JD |
| `POST score-batch`, `score-profile`, `GET analyzed`, `POST search-session` | manual-mode scoring with the same 7-dimension engine |
| `POST import-candidate`, `POST candidates/:id/resume` | save a card / opened profile; upload a CV file |
| `POST agent/heartbeat` | pulse + Naukri state; returns commands, desired states |
| `POST agent/commands/:id/ack`, `.../result` | acknowledge, then report what really happened |
| `POST agent/events` | progress / warnings / errors / self-pause |
| `POST agent/capture` | cards of one result page (idempotent) |

Commands: `check_session`, `apply_filters`, `start_sourcing`, `pause_sourcing`, `resume_sourcing`, `stop_sourcing`, `retrieve_profiles`.

## Web API (session cookie)
`/api/hunt/connection`, `/api/jobs/:id/hunt/tasks`, `/api/hunt/tasks/:id` (+ `/commands`, `/sourcing`, `/ai`, `/ai/run`),
`/api/hunt/retrievals`, `/api/jobs/:id/candidates`, `/api/jobs/:id/rubric`, `/api/jobs/:id/compare`, `/api/matches/:id` (stage, shortlist,
override, notes, interviews, reminders), `/api/talent-pool`, `/api/dashboard`, `/api/analytics`, `/api/team`, `/api/candidates/:id/resume`.

## Database (migrations `20261128000000_xs_hunt`, `20261201000000_google_ai_keys_pairing`)
New: `candidate_sources`, `candidate_resumes`, `evaluation_rubrics`, `candidate_evaluations`, `pipeline_events`, `candidate_notes`,
`interviews`, `reminders`, `extension_connections`, `sourcing_tasks`, `sourcing_commands`, `task_events`, `captured_candidates`,
`retrieval_requests`. Added columns: `candidates.primarySource/sources/organizationId/fullProfile`, `match_scores.stage/tier/override*/...`,
`recruiters.role`. The migration backfills existing data (sources normalised, organizations, resumes, stages, admins) and keeps the
pgvector indexes.

## Scoring: the AI judges every card, the rubric defines the yardstick
**Every candidate card and profile is scored by the AI** (`src/server/hunt/aiJudge.ts`), one candidate per call, at temperature 0: it reads the JD
and the candidate's text and gives each rubric dimension a 0-100 score with a one-line reason and quoted evidence (quotes not found in the
candidate's text are dropped; an answer about a different name is refused). `null` = no evidence = missing information, not a bad score.
The total is the rubric-weighted mean of those scores over **every scored factor**; a factor with no evidence earns 0, so one strong match
(e.g. only the job title) can never make a candidate look like a perfect fit. The same must-have gate applies. `evidenceCoverage` says how
much of the rubric the profile proves and sets the tier (Provisional / Needs more info). The weights are fixed (see below); only the targets read from the job decide what each factor looks for.

**The standard rubric** (fixed weights, flexible targets): technical skills / core competencies 30, relevant experience & domain expertise 20,
role & responsibility alignment 15, project experience & practical exposure 15, tools, technologies & platforms 10, education & certifications 5,
communication, leadership & soft skills 5 = 100. **Nobody can change the weights, switch a factor off or add a criterion**: they are re-applied
from `src/server/hunt/rubric.ts` whenever a rubric is saved or loaded (the UI shows them read-only and the API ignores any weight sent).
What stays flexible is what each factor *looks for*: skills, years and titles, the role's responsibilities, tools, degrees and certifications,
industries and the soft skills the job names are read from the JD and can be corrected per job. A factor the JD gives nothing to compare
(e.g. no certification asked for) is left out and the others are scaled to fill the score. Soft skills are judged only from behaviour the profile
describes (led a team, presented to clients, cross-functional work); with no sign either way the factor counts as **neutral (half marks)**, not as
zero and not as missing information. Compensation, notice period and location are *flags* (weight 0): shown on every candidate, never scored.
Rubrics saved before this change (other weights, keywords / domain factors, custom criteria) are replaced automatically by the next rubric version
(targets carry over) and their candidates are re-scored by the next sourcing run, or press Re-score. Your own Groq / Gemini key is used first, then the platform's. If no AI is available, or the answer cannot be
trusted, the card is scored by the offline rule engine and **labelled "Quick score (rules)"**, never passed off as AI. A card is judged once per
rubric version (cached); a rule-scored card is retried with the AI after 10 minutes. This costs AI quota for every captured card.
It will be close to what a general chatbot says about the same CV, not identical.

The rule engine (fallback) scores the same factors offline (`src/server/hunt/evaluate.ts`) (there are no custom criteria any more). Each factor is
`confirmed`, `mismatch`, `missing` (earns 0 and is listed under "not shown") or `skipped` (the rubric sets no requirement: left out of the total). Tiers: Strong (75+), Potential (55-74), Weak, Provisional (<70% of the rubric had data), Needs More Info
(<40%). Recruiter overrides keep the AI result and require a reason.

## Search runs: play / pause / stop, and profile links
* **LinkedIn / GitHub / Cutshort runs** have **Pause, Resume and Stop** buttons next to the progress (job page and classic dashboard). Pause holds the
  run before the next paid search page and before the next candidate is scored, and keeps it alive until you resume. Stop ends the search, keeps
  and scores everything already found, and records "Stopped by you" in the run note. (Naukri sourcing has its own Start / Pause / Resume / Stop.)
  Column `ingestion_batches.control` (migration `20261202000000_batch_control`); API `PATCH /api/jobs/:id/batches/:batchId {action}`.
* **Every candidate saved by a run** (LinkedIn, GitHub, Cutshort) is scored the same way as Naukri cards: AI against the JD and the standard
  rubric, labelled rule-based Quick score if no AI is available. The old keyword-only "top N review" step is gone.
* **View Profile** on a candidate card (and in the drawer and talent pool) opens the person's real profile (LinkedIn first, then Naukri / GitHub)
  in a new tab; **Details** opens the full evaluation in XS-Hunt. No link is shown when none was captured.

## LinkedIn: free discovery + extension-powered detail (safer)
**Discovery (backend, free).** `src/server/sourcing/providers/search/freeXraySearch.ts` runs the X-Ray queries (`xrayQueries.ts`, up to
`FREE_XRAY_MAX_QUERIES`=100) against DuckDuckGo's HTML endpoint (`ENABLE_DDG_XRAY`, on by default) and, when `SEARXNG_BASE_URL` is set, a SearXNG
JSON API. Polite by design: sequential requests, a 2.5-6 s random pause, rotating User-Agents, and it gives up quietly on rate limits (a blocked
engine never fails the run). `runBatch.ts` runs it first, then tops up with the unchanged `ApifySerpProvider` (Apify call parameters untouched), and
de-duplicates by `linkedinId` before saving. Everyone is saved with `primarySource` `linkedin` and scored.

**Detail (extension, only for the top profiles).** The Chrome extension reads the LinkedIn page *you* have open (your own session; nothing is
logged in or scraped server-side) and sends it to `POST /api/extension/linkedin-capture`. The side panel lists the job's top LinkedIn candidates
(`GET /api/extension/linkedin-queue`); **Open next** opens one, the extension captures it once the page has loaded, and the candidate is scored
again with the full evidence. Safety: it never navigates by itself, only captures the profile you have open, and stops at a daily cap (25).
Search-result pages can be sent too ("Send visible results"), as thin cards that do not count as enriched. Each capture is kept in
`candidate_enrichments` (raw payload; `kind` = `profile` or `card`); a full capture is fresh for `ENRICHMENT_REFRESH_DAYS` (30).
LinkedIn's terms forbid automated collection; reading pages you open yourself at human pace is the lowest-risk way, not a risk-free one.

**Also fixed:** LinkedIn and Cutshort candidates used to be saved without a primary source, so they were labelled GitHub. New rows are labelled
correctly and migration `20261203000000` repairs old ones. Candidates scored by an old engine are re-judged once with the standard AI scoring when
their owner opens the job (`AUTO_RESCORE_STALE`).

## Sign-in, roles and private data
* **Google sign-in, company accounts only.** Set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (redirect URI `https://YOUR-SITE/api/auth/google/callback`).
  The server checks the e-mail Google returns: verified, and on `ALLOWED_EMAIL_DOMAIN` (default `xsassociates.com`). Anyone else is refused.
  First sign-in creates the HR (the very first person becomes admin; `ADMIN_EMAILS` / `MANAGER_EMAILS` promote listed addresses).
  E-mail + password still works next to Google unless `ALLOW_PASSWORD_LOGIN=false`.
* **Roles:** `admin` (everything + team), `manager` (sees every HR's work), `recruiter` (own work only), `viewer` (read-only, own work only).
  Add a manager in **Team & Permissions > Add a manager** with just their company e-mail; they sign in with Google.
* **Each HR's data is private.** Jobs, candidates, pipeline, shortlists, resumes, talent pool, dashboard and analytics are filtered by the job's
  creator (`src/server/access.ts`). Managers and admins see all of it. A manager can read another HR's work but cannot steer that HR's
  browser (sourcing control, filters) and only an admin or the owner can edit or delete a job.

## AI keys: your own first, the platform's as the fallback
Every HR can add a **Groq** key and a **Gemini** key in Settings (a prompt appears after the first sign-in; "Later" hides it for a day).
Keys are checked with the provider, then stored AES-256-GCM encrypted (`TOKEN_ENCRYPTION_KEY`) and never returned by any API.
For everything an HR runs (candidate scoring, JD reading, resume analysis and masking, CV OCR, GitHub sourcing scoring) the order is:
**their Groq key, their Gemini key, then the platform keys from `.env`** (`LLM_PROVIDER_ORDER` decides Groq-first or Gemini-first).
A key the provider rejects is marked *Rejected* and skipped; one that hits a rate limit or daily quota *rests* (5 min / 1 h) and is retried later;
transient errors leave it alone. Candidate scoring itself is AI-judged (see Scoring), so it uses the HR's quota first.
Code: `src/server/ai/{userKeys,scope,bind}.ts` and `TieredLlm` in `src/server/ai/llm.ts`.

## Connecting the extension (no password in the extension)
1. In XS-Hunt: **Settings > Connect extension > Create connection code** (valid 10 minutes, works once).
2. Extension side panel > **Code** tab > paste it > Connect. The code carries the site address, so that is the only thing to paste.
3. From then on the extension heartbeats (alarm every 30 s, every 5 s while a Resdex tab is open).
4. **A JD uploaded or opened in the web app becomes the extension's active job by itself** (the heartbeat hands it over); **Send to extension**
   on the job page does the same. What the HR views in Resdex is sent to that job automatically (`/api/extension/agent/auto-capture`, no AI
   spent, idempotent) and appears in the job within seconds. Turn this off with the checkbox in the panel. Start / pause / stop sourcing from
   the job page still pages through results for you.
**Load `extension/dist` only.** (An older zip had stray top-level files from a previous build: no alarms permission, so the browser never
kept a heartbeat. They are gone; the zip root is the built extension.)

## Setup
1. `npm install`, set `.env` (see `.env.example`), `npx prisma migrate deploy` (never `migrate dev`/`reset` on a live database).
2. Sign in with Google (configure it above) or create a password user: `npm run user:create -- you@xsassociates.com "Name" "password"`.
3. Extension: `cd extension && npm install && npm run build`, load `extension/dist` in `chrome://extensions` (Developer mode), then connect it (above).
4. In XS-Hunt: upload a JD, sign in to Resdex in the same Chrome, and search. Or use Find Candidates for automatic paging.

## Limits you should know
* Naukri-specific selectors (cards, pager, session, CV link) are structural heuristics tested on fixtures, NOT on live Naukri here.
* Filters the extension cannot type into Resdex (previous designation, preferred location, company, industry, expected CTC, university) are reported `unsupported`.
* Opening a profile or CV can spend Naukri credits: it only happens for candidates you select, after a confirmation.
* Pagination automation reads result pages at a human pace; check that it is acceptable under your Naukri terms before using it at volume.
* AI scoring needs an AI key (the HR's own or the platform's) and spends quota per candidate; without one, cards get the labelled rule-based Quick score. Rescoring after a rubric change re-judges up to 200 candidates per press.

## Free LinkedIn search that works on Vercel

Server-side scraping of Bing / DuckDuckGo is blocked from cloud servers, so `ENABLE_DDG_XRAY` and `ENABLE_BING_XRAY` now default to **false**. The Vercel-safe free route is a JSON search API with a free tier. Set any of these (each is used only if its key is set; queries are shared between them round-robin, and an engine whose key or quota is refused is dropped for the run):

| Variable | Service |
| --- | --- |
| `EXA_API_KEY` | Exa (`POST api.exa.ai/search`, linkedin.com only) |
| `TAVILY_API_KEY` | Tavily (`POST api.tavily.com/search`, linkedin.com only) |
| `FIRECRAWL_API_KEY` | Firecrawl (`POST api.firecrawl.dev/v1/search`) |
| `BRAVE_SEARCH_API_KEY` | Brave (`GET api.search.brave.com/res/v1/web/search`, ~1 request/second on the free plan) |

Requests run 4 at a time with an 8 s timeout, at most `FREE_API_MAX_QUERIES` (default 30) per run, and the whole free search stops after 25 s so the Apify top-up and scoring keep their share of the function's time. The run's notes list queries / profiles / failures per engine.

Locations are normalised by `src/shared/locations.ts` (case-insensitive, aliases such as "bangalore", "nyc", "KSA"). The job form has a type-ahead `LocationAutocomplete`. The X-ray queries and the Apify `countryCode` come from the same normaliser: an Indian job keeps `in`, a Saudi job gets `sa`, Remote or an unknown place sends no country (worldwide). Apify's actor, query count, pages and result limits are unchanged. After editing `src/shared/locations.ts` run `npm run sync:locations` to refresh the extension's copy.


## Semantic evidence scoring (no false zeros)

Skills, tools, target titles and responsibilities are not pass / fail. Each requirement is graded on a 4-level evidence scale: **DIRECT** (explicit,
proven; credit 1.0), **TRANSFERABLE** (no exact keyword but a direct industry equivalent such as Snowflake <-> BigQuery / Redshift, Azure <-> AWS, Lead Data
Engineer <-> Staff Data Architect; 0.75; the equivalent found is shown), **IMPLICIT** (not listed but clearly implied by the projects or outcomes; 0.45)
and **MISSING** (a true gap; 0). The AI judge grades them itself; the offline rule engine uses a curated list of direct equivalents
(`src/server/hunt/equivalents.ts`) and can grade DIRECT / TRANSFERABLE / MISSING (and IMPLICIT for responsibilities). Claims the text cannot back are
downgraded (a DIRECT without the skill or a quote in the text becomes IMPLICIT; a TRANSFERABLE with no explanation becomes IMPLICIT).

* **Core must-haves vs nice-to-have:** the must-haves carry the skills score; nice-to-have skills are a bonus (up to +10) and can never lower it.
* **Not applicable:** a blank requirement in the job (no minimum years, no titles, no certifications, no tools, no responsibilities) makes that factor
  NOT APPLICABLE. It is left out and its weight is shared proportionally by the remaining factors, so the total is always 100 % and a blank field never
  costs a candidate anything. Each factor's `effectiveWeight` shows its real share.
* **Hybrid score:** the AI also gives a `holistic_recruiter_score` (a senior hiring manager's top-down view) and a 2-3 sentence `recruiter_summary`.
  Final score = 75 % rubric score + 25 % holistic score. The must-have gate still caps a candidate who truly lacks half of the core skills. The rule
  engine has no holistic score, so its total is the rubric score alone.
* **Stored data, no migration:** the new fields live in the evaluation's JSON (`dimensions[<factor>].items`, `effectiveWeight`, and under `_meta`:
  `recruiterSummary`, `rubricScore`, `holisticScore`, `blend`). `match_scores.score` and `candidate_evaluations.total` still hold the final score, so
  every existing screen and export keeps working. Older evaluations simply lack the new fields and are shown as before.

## Automatic sourcing, resume detection, dual scores and permanent profile references

**Automatic sourcing** (`Find candidates` panel → "Start automatic sourcing", `POST /api/hunt/tasks/:id/auto`). The Boolean query and the Resdex filters are
generated from the saved JD, sent to the recruiter's extension, which fills the form in the open Resdex tab, reads it back, presses the page's own Search
button once (`AGENT_SUBMIT_SEARCH`) and waits for the cards; the platform then starts sourcing and the AI queue by itself, so cards and live ranking
arrive without any manual Boolean entry or Search click. Nothing is forced past Naukri: a signed-out session, a security check or a missing Search
button pauses it with a message on the job page. If no Resdex tab exists the extension opens one in its own, unfocused window (a hidden background tab is
throttled by Chrome). The cards keep going to the right job: a person is one candidate (name + company + experience) however the search changes.

**Resume detection.** The extension watches downloads for Naukri's file name (`Naukri_DeepakChaturvedi[3y_5m].pdf`, permission `downloads`). It reads the
name and experience, asks the platform (`POST /api/extension/resume-match`) which of your candidates it is, and shows the answer in the side panel: a match is
"high" only when name AND experience agree (within a year). The recruiter confirms the candidate and gives the file (drag it onto the panel or choose it;
the extension cannot read the disk, and "fetch it again from Naukri" is offered with a warning). The resume is stored and scored. The same works in the
web app: drop a PDF/DOCX on a candidate's Resume tab (`POST /api/candidates/:id/resume`).

**Two scores, never combined.** `match_scores.score` is the Profile Match Score (the sourced card / profile); `resumeScore` is the Resume Match Score (the
uploaded resume against the same JD and rubric, evaluation `basis = "resume"`). Each has its own circle on the candidate card; a profile re-score never
touches the resume score and the resume never changes the profile score. Sort by "resume" is available in the candidate list API.

**Permanent profile references.** A Resdex link carries a search session (`sid`, `searchParamStr`, `AT`) and expires (`linkUnavailable`). For every Naukri
candidate `candidate_sources` now keeps `originalUrl` (never overwritten), `refs` (the person's own ids: `resId`, `uname`; never cookies or tokens),
`urlStatus` (ok / expired / unknown), `urlCheckedAt` and `firstJobId`. A person seen again under another search refreshes the current link. "View Profile"
for a Naukri candidate opens the link directly only while it was seen within 2 hours (or has no session parameters); otherwise it opens a recovery dialog:
(1) the extension searches Resdex by name (no view credit) and takes the card only when exactly one card matches name, company, experience and Naukri id;
(2) paste a new link: refused when its id differs from the saved one; (3) search Resdex yourself. Old candidates keep working: their saved links are read for
the ids, and with none saved they get the manual routes. A link is never pointed at a different person, and an expired link is never opened silently.

## Shine Recruiter sourcing (extension 2.8.0)

Shine works like Naukri: **the HR keeps being signed in to Shine Recruiter in the extension's browser**, picks **Shine** next to *Start automatic sourcing* on a job, and the extension does the rest.

1. The platform builds the search from the saved JD and queues `apply_filters` with `source: "shine"` and `submit: true`.
2. The extension takes its Shine tab (it opens one in its own window if none exists) to Shine's fresh *Find Candidates* form (`recruiter.shine.com/advancedsearch/`), fills it, **reads it back** (a filter is "applied" only when Shine's form shows it), and presses *Search Candidates*.
3. Cards are read from the results page's own data (`#srp-context`, 40 per page). Only career facts are used. Shine's page data also contains phone numbers and a CSRF token: they are **dropped in the page script** and never reach the extension's messages or the platform.
4. Paging uses the address Shine's own pager uses (`?suid=…&page=N`). Pause / Resume / Stop, limits (pages, candidates, delay) and de-duplication behave as for Naukri; a person already captured from Naukri, LinkedIn etc. becomes one candidate with two sources.
5. Scoring, ranking, Profile Match and Resume Match are the same engine. Shine's stable candidate id is kept as a permanent reference (`candidate_sources.refs.candidateId`), and the original link is never overwritten.

**Credits.** Searching and reading cards uses *searches* on the plan (Shine's Limits page). Opening a profile uses a *profile view* and downloading a resume uses one too, so automatic sourcing never does either. Resumes are attached by drag-and-drop in XS-Hunt, as for Naukri.

**Profile links.** A Shine profile link carries a search session and goes stale like a Resdex link: it is opened directly only while fresh; otherwise the recovery dialog offers a manual path (paste the candidate's link; it is saved only when the Shine candidate id matches). Automatic re-finding is not available for Shine yet.

**Not mapped yet** (reported as *Unsupported*, never as applied): education / degree, minimum salary, current company, industry. Shine's own Boolean switch is left off; the JD's terms are entered into Shine's *any / all / exclude* keyword boxes, which are what the search really uses.

Database: migration `20261208000000_shine_source` adds `extension_connections.shineState / shineCheckedAt` (idempotent). No other table changed: the Shine source is a value in the existing `source` columns.

## Scoring calibration, duplicates and Shine UI (platform update)

- **Resumes are read in full.** The AI prompt used to carry only the first 6,000 characters of a candidate's text, so a long resume (20 years of experience) lost its later roles and the missing evidence counted against the candidate. It now carries up to 22,000 characters, and the job description up to 8,000.
- **Blend by basis.** A profile card is thin, so the checklist (rubric) leads: 65 % checklist + 35 % the AI's holistic score. A full resume shows the whole person, so it is 50 / 50. The holistic prompt now has fixed calibration bands (90+ exceptional, 80-89 strong, 70-79 good with gaps, 60-69 moderate, 40-59 weak) and says a missing nice-to-have costs a few points, not a band.
- **Re-score resumes** (job page): scores the stored resumes of the job again with the current engine, a few per call. Existing Resume Match scores were produced with the shorter text, so use it once.
- **Duplicates** (job page): finds candidates that look like the same person across Naukri, Shine, LinkedIn and resumes (same e-mail or phone; same name and company; or same name, experience and city) and merges them only when confirmed. Sources, profile links, resumes, evaluations, notes and history move to the kept candidate. *Fix banner names* repairs candidates saved as "AI found" and the like.
- **Names.** Site banners ("AI found", "Strong match", "Recommended" ...) are no longer taken as a candidate's name.
- **One profile button per site** on a card (the freshest link), instead of one per saved sighting.
- **Shine in the UI.** The job page shows one extension strip per selected site; the Find Candidates panel opens on the site chosen; Shine needs extension 2.8.0+ and the platform says so when the connected extension is older.

## Budget and notice from the JD
- The search plan now takes the JD's stated salary budget (a bracket such as "12-15 LPA", or a cap such as "up to 15 LPA") as the search's **Current CTC max**, and the JD's notice limit as the notice filter. Before, both were always left empty.
- The limit is also enforced on the platform when cards arrive: a candidate whose current CTC is stated and is above the maximum (or below a minimum, when one is set) is **not stored** (counted as "outOfBudget"). An unstated CTC is kept. Naukri or Shine ignoring their own filter can therefore no longer bring in people above the budget.
- The minimum is not set from the JD by default (someone on 9 LPA may well take 12-15); set *Current CTC min* in the filters if you want it.

## LinkedIn searches for entry-level jobs
Jobs whose title or seniority says intern / internship / trainee / fresher / graduate / entry-level / apprentice / campus are searched the way such people write their profiles: every X-ray query carries `("Intern" OR "Internship" OR "Trainee" OR "Student" OR "Fresher" OR "Aspiring" OR "Graduate")` and excludes `-senior -lead -manager -director -head -principal -architect`; the role words stay without the level word. The side panel's *Open LinkedIn search* and its X-ray list do the same. Jobs for experienced people are searched exactly as before.

## Notifications, statuses, client details and the internal database

**Notifications (whole platform).** The bell in the sidebar and a pop-up in the corner of every page tell the HR when:
sourcing finishes, pauses or fails (Naukri, Shine, LinkedIn, GitHub, Cutshort), the AI analysis of a run finishes, a candidate is added to the internal database, and when they shortlist someone (a reminder to keep the status up to date). Every open page polls `/api/notifications` (6 s while visible, 15 s in a background tab). When the tab is in the background the HR also gets a **flashing tab title** and, if they allowed it in the bell panel, a **desktop notification**. Notifications are stored per HR (`notifications` table), so nothing is lost if the page was closed; the bell keeps the last 30.

**Shortlist reminder.** Shortlisting a candidate shows "Update status" / "Not now". It is optional: "Update status" opens that candidate's panel on the job page (`/jobs/<id>?candidate=<matchId>`).

**Candidate status list** (dropdown on the card, the panel and the pipeline): Sourced, Shortlisted, Screening round, Profile shared to client, L1, L2, Client round, then Offer, Hired, Rejected. Older statuses (Contacted, Interview Scheduled, Interviewed, Assessment) were moved by the migration to the nearest new one (Contacted -> Screening round; the other three -> L1). Scheduling an interview in the panel moves a candidate to L1.

**Client details.** A job has a *Client name* and a *Domain* (set when the job is created or in Edit JD). Every candidate card, the candidate panel and the pipeline card show **HR (the job's owner), Client and Domain**.

**Internal database.** A candidate who clears L1 (their status moves to L2 or later) is added to the internal database automatically, once (`candidates.internalDbAt`). Talent Pool has an **Internal database** tab for them, and their card carries an "In internal database" badge.

Database: migration `20261211000000_hr_workflow` (idempotent): `job_descriptions.clientName / domain`, `candidates.internalDbAt / internalDbJobId`, the `notifications` table, and the status remap.

## Candidate card overlay, resume section, Kanban, resume from disk
- **Candidate card** opens as a centered overlay (person on the left: scores, status, requirement, links; details on the right: overview, resume, notes, activity). Candidate names in Shortlists, Talent Pool and the Pipeline list open it directly.
- **Resume section** shows the resume's match analysis (score, summary, strengths, concerns, per-criterion scores) and a preview of the stored resume: a PDF inline, a Word file as its text. Nothing is downloaded to look at it; Download is a button. Endpoints: `GET /api/candidates/:id/resume?meta=1` and `?text=1`.
- **Kanban** shows ten columns that fit the window (no sideways scroll), compact cards, a highlighted drop column, and scrolls by itself near the edges while a card is dragged. "New" candidates appear under Sourced.
- **Dialogs** keep the cursor in the field: the shared Modal no longer re-focuses when its parent re-renders.
- **Resume from disk (extension 2.9.0).** With *Allow access to file URLs* on for the extension (one time, chrome://extensions), a downloaded `Naukri_Name[3y_5m].pdf/.docx` is read from the folder Chrome saved it in: a single confident match is attached and scored automatically, otherwise one tap. Without the switch, dragging / choosing the file still works.

## Freshers, relocators and budgets (extension 2.9.1)
- **Freshers.** A job whose title says intern / fresher / trainee / graduate searches **0-1 years** (trainee / graduate 0-2) on Naukri and Shine; before, the experience filter stayed empty and experienced people came.
- **Who is returned.** Both sites tick two boxes by default that defeat a location or a budget: *prefer to relocate to the above locations* and *did not mention their salary / zero salary*. The search now sets them itself (off unless you tick **Include people who prefer to relocate / did not state their salary** in the filters) and reads them back; a wrong state is shown as Failed. With a salary limit and "did not state" off, every person returned has a salary that the limit applies to.
- **Your edits are kept.** Filters you edit by hand (budget, experience ...) are used as they are by *Start automatic sourcing*; before, it rebuilt the filters from the JD and dropped them. **Rebuild from JD** throws the edits away.

## Job budget (platform)
A job has a **Budget minimum / maximum (LPA)**: set in *Edit JD* (and prefilled from the JD when it states one: "12-15 LPA", "up to 15 LPA" ...). The search limits **Current CTC max** to the budget maximum, the platform drops any candidate whose stated current CTC is above it, and the compensation flag of the rubric uses it. When no budget is known the filters panel says so instead of silently searching every salary. Migration `20261214000000_job_budget` (idempotent).

## Location picker (filters)
*Current location* in the filters is laid out like Naukri's: type a place, or **Choose from the list**: region options (Anywhere in India / North / South / East / West, Any International Location), the top metropolitan cities, and "Other locations within N KM" with the places close to a chosen city (*Include all* adds them). Every place becomes a chip; the extension (2.9.2) selects them in Naukri one by one and reads Naukri's chips back, so a place Naukri did not take shows as not applied. The nearby places and distances are an approximate built-in list (`src/shared/nearbyLocations.ts`), not Naukri's own radius data.

## Proof of what Naukri searched (extension 2.9.3)
Naukri's results page prints the criteria it really ran, for example `"Google Cloud Platform" AND Terraform, Noida, <=24 Lacs, 12-16 yrs`. After pressing Search the extension reads that line and compares it with the filters: a salary limit that is missing (or higher than asked) and a missing or wrong place stop the automatic run with the line Naukri printed; smaller differences (a missing minimum, a different experience range, one place of several) are warnings in the activity log. This catches a filter the form accepted but Naukri did not apply.

## Location is the main rule
A candidate is stored only when their current location OR one of their preferred locations is a place the search asked for (`src/server/hunt/locationGuard.ts`, run in `captureCards`). It runs whatever the job site did with its own filter. A card with no location at all is kept (unknown, counted as `unknownLocation`); dropped cards are counted as `outOfLocation`. Searches that ask for a region ("Anywhere in India") are not checked. "Include people who prefer to relocate" is now on by default, so the site returns people living there OR preferring it.

## LinkedIn profile analyzer (full profile, work mode, location)
`src/server/linkedin/analyzer.ts` reads the COMPLETE profile against one job, offline and deterministic (same answer every time, no AI cost): every role with its dates, **location and work mode** (remote / hybrid / on-site, read from the role's place line, title and description), skills graded by where they are proven (used in a role with how long and how recently, only listed, or not shown), the current and past titles and level against the job, the **relevant** years (overlaps counted once), and location / work mode against what the job needs (a remote job ignores place; an on-site or hybrid job checks the current place, past cities and any "open to relocate"). Result: a 0-100 score, five factors with evidence, a role table, skill evidence, strengths and concerns. A profile with no work history is **provisional** (score capped at 60, clearly flagged).
* **Ranking.** For a FULL profile (pasted or captured by the extension) the final score is half the standard evaluation, half this analysis (`src/server/linkedin/blend.ts`); the analysis is stored in the evaluation (`dimensions._meta.linkedin`) and shown in the candidate card under "Why this candidate". Re-scoring keeps the analysis. Snippet-only people keep their provisional standard score.
* **Without the extension.** Job page -> **Analyze LinkedIn profile**: paste the profile address and the page text (Ctrl+A, Ctrl+C on the profile, or the text of LinkedIn's Save-to-PDF file). `src/server/linkedin/parseText.ts` reads both shapes; `POST /api/jobs/:id/linkedin-analyze {url, text, save}`; with save the person is saved to the job and ranked.
* The profile text sent to the AI now keeps each role's place and work arrangement, up to 15 roles, 700 characters per role and the whole About.

## No pause between pages, and zero-result relaxation
* Automatic sourcing reads **every page**, one right after the other (limits 500 pages / 5000 candidates / 0 s pause; the optional pause still works).
* **Zero-result relaxation** (`src/server/hunt/relax.ts`, run by the extension): ONLY when a Naukri or Shine search returns nobody, the search is retried on a fresh form with simpler versions, in order: generic words ("communication", "teamwork") dropped, the soft filters (designation, education, notice period, exclude words) dropped, the weakest keywords trimmed (the job's strongest kept; 3, then 2, then 1 required keyword), and finally the job title alone. Location, experience, budget and the relocation tick are NEVER relaxed. The activity log names the step that found candidates. A search that returns people is never touched.

## Scoring fixes: bogus equivalents, pillars named in the job title, generic factors
Reported case: a candidate with 9 years of Informatica / Teradata and no sign of Snowflake Cortex scored 75 "Strong Match" for "Senior Data Engineer - Snowflake, dbt & Snowflake Cortex" (other evaluators: ~55). Causes and fixes (`src/server/hunt/equivalents.ts`, `features.ts`, `evaluate.ts`, `aiJudge.ts`):
* **Equivalents are exact, never by substring.** "Snowflake Cortex" used to inherit Snowflake's competitors (Teradata) and "Azure" inherited Snowflake through "Azure Synapse". Now a term only has the equivalents of a group it IS a member of.
* **A named feature of a product is met only by the feature** (`features.ts`): Snowflake Cortex, Document AI, Snowflake Tasks, AWS Lambda, React Native. Missing = no credit; the platform plus the feature's words = partial credit. Products listed in their own right (Azure Synapse, AWS Glue, Azure DevOps) are exempt.
* **Another cloud is comparable, not the same:** GCP for AWS is partial (IMPLICIT) credit, never a "direct equivalent".
* **Pillar gate:** a must-have skill that appears in the JOB TITLE with no sign at all in the profile caps the total at 58 (one pillar, "Potential" at best) or 48 (two or more, "Weak"), and the first concern says which. A candidate who shows the pillars is not penalised.
* **Responsibilities:** a duty that names technologies is reflected only when those technologies are shown (the platform's own name does not count as evidence of the feature a duty is about; ELT = ETL). Thresholds raised (0.65 direct, 0.4 partial).
* **Years of experience** are discounted by how much of the must-have skills is shown (x0.55 to x1.0); **soft skills** reach at most 90 (one sign = 50, three = 80).
* **The AI judge is held to the same rules:** its grades are checked after the fact (feature terms, cloud swaps, unlisted "equivalents", duties that name technologies), its prompt now says a named feature is never met by a competing product, and the pillar gate is applied to its result too.
* Existing candidates keep their old scores until re-evaluated (Rubric tab -> re-evaluate all candidates).

## Run counters, the site's own totals, and Shine session trouble
* **Counters belong to a run.** One sourcing task can hold several runs (and both Naukri and Shine). Starting a run records the task's counters (`limits.runBase`) and resets the page count; the panel shows **this run** (read / already known / new) plus a muted all-runs total, and the candidate limit is checked against this run only (before, earlier runs counted against it). The extension's own run state (pages, candidates, last-page marker) is also reset on `start_sourcing` and kept on `resume_sourcing`.
* **The site's totals.** Every page delivery carries what the site says about the whole search (`totalPages`, `totalProfiles`: Naukri "Page 1 of 18" / "AI found 687 profiles", Shine's page data), stored in `limits.siteTotals` and shown as "Page 9 of 16 - 603 candidates on Shine".
* **Shine "signed out" in the middle of a run.** Reading pages back to back can make Shine show its sign-in page for a moment. The run now looks again, then reloads the same page up to twice (slowing to at least 4 s between pages from then on), and only then pauses. The next page's address is kept (`run.nextUrl`), so a pause says where it continues and **Resume** after signing in again navigates the tab back to it.

## Ranking and Compare use the resume score
Candidates are ranked by `rankScore`: a recruiter's override if set, else the **resume match** when a resume was scored, else the **profile match** (so a candidate without a resume is still ranked and compared on the profile). The tier beside the ranking follows the same rule (`rankTier`; the tier filter too). Each card says "Ranked on resume / profile" and still shows both rings. `GET /api/jobs/:id/candidates` ranks this way by default (`sort=score`); `sort=profile` gives the old profile-only order and `sort=resume` resume first. **Compare** (`/api/jobs/:id/compare`) takes each candidate's criteria from the resume evaluation when a resume was scored, else from the profile evaluation (`basis` says which), shows the ranked score with its basis and both scores, and a "Scored on" row.
