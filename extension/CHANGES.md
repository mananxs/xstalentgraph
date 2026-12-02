# XS-Hunt extension 2.6.1

* **Profile, CV and scores are saved separately.** The CV file is downloaded first and stored last; the profile is scored and filed in between. The scoring / filing calls (they run an AI judge) now wait up to 100 s instead of 30 s, which was the cause of "did not answer in 30 s". A failure of one part no longer hides the others: the result says which part is saved.

* **CV behind the "Download Resume" button.** That button makes one Resdex gateway call (GET .../jsprofile/download/resume with AT, resId, uname, searchParamStr, sid; answers application/pdf; no confirm step). XS-Hunt now makes that same call itself, with the candidate ids the profile page used for its own requests (read from the page's own gateway calls), and saves the CV to the candidate the recruiter selected. The button is never clicked. An answer that is not a file is never saved; without the ids the result is `partial` with the reason.

* **CV behind a button.** On Resdex `/v3/preview` the CV is a "Download Resume" / "Attached CV" button, not a link. The result now says so (partial, button named) instead of "no link visible". XS-Hunt still never clicks Naukri buttons.

* **Resdex /v3/preview.** A stored candidate link lands on `/v3/preview`; that path was not treated as a profile page, so the profile was never read (seen in a real failure: 6149 chars of text, 1 card, 1 dialog). It is now.

* **Profile not recognised.** The profile is now looked for for up to ~12 s after the page loads (it was read once after 2.5 s). When it still is not found, the reason says what the page looked like (path, amount of text, cards, dialogs) and why Resdex's own call was not used, so the cause can be read instead of guessed.

* **Get profile & resume** now tries Resdex's own calls first (the tab is not moved), then the page route, like the automatic unlock. The tab is no longer reloaded when it is already on the results page. Reasons are shortened to what the platform accepts, so a long reason can no longer leave a request pending for ever.

* **Expired Naukri links.** A candidate link that lands on `/v3/error?errcode=linkUnavailable` is reported as unavailable (nothing opened, no credit). The stored link is replaced by the fresh link the candidate's card shows on the Resdex page when one is on screen. The tab never returns to an error page.
* **Session detection.** Google's invisible reCAPTCHA badge, hidden containers and the words "captcha" / "your session" in page text no longer turn a working Resdex page into "captcha". A visible challenge or a dialog asking for one still does; it is only detected, never solved. If the remembered Resdex tab is not signed in, another signed-in Resdex tab is used.
* **Honest retrieval results.** Profile opened but scoring/import failed -> `partial` (text kept) or `failed`; CV refused or not downloaded -> `partial`; `done` only when the profile and the CV file are saved. The CV is stored on the candidate the recruiter selected. DOC/RTF CVs are accepted. Error pages returned as HTTP 200 are never stored as a profile.

# XS-Hunt extension 2.6

* **Reliable background work.** Every platform call has a time limit; a stuck tick is released; scoring is drained in its own loop, so a slow AI call never delays the heartbeat.
* **Credit-gated unlock + CV.** Top matches (score above the platform's threshold, once per candidate per job, within the daily cap) get their full profile opened and their CV downloaded and scored. Direct Resdex gateway calls with the page-driven route as fallback; back-off on session problems (30 min) and rate limits (6 h); 4-9 s between candidates. Toggle in the side panel, with today's count.
* **Similar profiles (experimental, off by default).**
* New files: `gateway.js` (executes ONE same-origin gateway request when asked; only `/cloudgateway-resdex/` URLs), `gw-hook.js` (page-world listener that notes Resdex's own request headers; changes nothing).

# XS-Hunt extension 2.5

* Captures go to the server **5 profiles per request** (was 25) with a progress bar in the LinkedIn panel, so every request (save + AI re-score) finishes inside the host's 60 s limit.
* **People also viewed / More profiles for you** on a profile you captured are sent as basic cards (read only, never opened or clicked).
* Sturdier readers: profile name falls back to the page title when the heading is missing; location has extra fallbacks; search-engine pages are read inside their result container and the Google, DuckDuckGo (`uddg`) and Bing (`/ck/a`) redirect links are decoded.
* X-ray searches in the panel use the shared location list (`src/shared/locations.ts`), so any casing or alias of a city resolves the same.

# XS-Hunt extension 2.4

* **Free X-ray capture (new).** LinkedIn mode lists ready-made searches for the job (skill pairs, single skills, title, limited to the job's country and cities). Open one on Google or Bing, press "Send the LinkedIn profiles on this search page", and the profiles on the page become candidate cards. `src/content/serp.js` only reads the page you have open.
* Search pages with more than 25 people are sent in chunks of 25 (up to 200).

# XS-Hunt extension 2.3

* **Choose your site first.** After connecting, the panel asks "Naukri or LinkedIn?" and shows only that site's tools. A "switch" button at the top changes it.
* **LinkedIn mode:** pick the job, open a LinkedIn people search built from its skills and location, send the people on the page to the job, and capture full profiles, all from panel buttons.

# XS-Hunt extension 2.2

* **LinkedIn capture (new).** `src/content/linkedin.ts` (built to `linkedin.js`) reads the LinkedIn page YOU have open and sends it to XS-Hunt
  (`POST /api/extension/linkedin-capture`, same pairing / key as Naukri, for the active job). It never logs in, navigates, clicks or opens a page itself.
  * Profile page (`/in/<slug>`): name, headline, location, about, experiences (title, company, dates, description; grouped roles handled), education,
    skills, certifications. Found by stable anchor ids / heading text and read as plain text lines, never by LinkedIn's obfuscated class names.
  * People search (`/search/results/people/`): the visible result cards, sent only when you press the button (kind `card`).
  * A small status badge (shadow DOM) on the page says what happened and the new score.
* **Top profiles only (safer).** The side panel's *LinkedIn · top profiles* card lists the job's best LinkedIn candidates still waiting for their full
  profile (`GET /api/extension/linkedin-queue`). You press **Open** / **Open next**; once the page has loaded the extension captures it (automatic for a
  top profile, a button for any other). A daily safety limit (25 profiles) applies. Naukri workflows are untouched.
* `manifest.json`: `https://www.linkedin.com/*` in `host_permissions`, plus a `linkedin.js` content script. It matches the whole site (not just `/in/*`
  and `/search/results/people/*`) because LinkedIn is a single-page app: navigating from the feed to a profile does not reload the page, so a script
  limited to those paths would never start. Outside those two routes it does nothing (tested).
* Build: `npm run build` now also builds `linkedin.js`. Test: `node tests/linkedin.test.cjs` (fixtures imitate LinkedIn's structure; they are NOT live LinkedIn,
  so check a real profile after loading the extension and tell us what is missing: layouts change).


* **Fixes "not connected":** the previous zip shipped an old build at its top level (no `alarms` permission, no page agent), so the browser never
  kept a heartbeat. The zip root is now the built extension itself (`manifest.json` 2.1.0 with `alarms`), nothing else.
* **Connect with a code** (Settings > Connect extension in XS-Hunt): no password in the extension, works with Google sign-in.
* **JD hand-off:** the job uploaded / opened in XS-Hunt becomes the extension's active job on the next heartbeat.
* **Auto-send:** candidates you view in Resdex are sent to that job (no AI used), unless you untick it in the panel.
* Heartbeat every 5 s while a Resdex tab is open (30 s otherwise).

# XS-Hunt extension 2.0

Controlled from XS-Hunt: connection + Naukri session detection (heartbeat), filter apply-and-verify, paced pagination capture, independent
pause/stop, credit-gated profile and CV retrieval, persistent queue/outbox, recovery after restarts. Details: ../docs/XS-HUNT.md.

New files: `src/background/agent.ts`, `src/content/agent-content.ts`, `src/content/cards.ts`, `src/sidepanel/components/AgentStatusCard.tsx`.
Load `dist/` in Chrome. Tests: `node tests/agent.test.cjs` (fixtures), `npm run test:worker` (real worker vs a running platform).

Load the extension from `dist/` (chrome://extensions -> Developer mode -> Load unpacked). The same files are also copied to the
project root, so loading the root folder works too. Rebuild with `npm run build`.

## 1. Same name / info on different cards  (fixed)
Cause: the AI scorer sometimes answered several cards of one batch with ONE candidate's name, verdict and skills, and the panel
trusted it. Now every result is checked against the card's own text (name, and company when present). A mismatching result is
never shown, cached or saved; the card is re-scored on its own, and if it still does not match it shows an error instead of
someone else's data. A stale entry left behind when Resdex re-uses a card element for a different person is also dropped.
Save is refused for a mismatching card, so a wrong person can never reach the shortlist or the platform.
Files: `src/shared/util.ts` (`resultMatchesCard`), `src/content/resdex-observer.ts`, `LiveRankingTab.tsx`, `service-worker.ts`.

## 2. Start / Stop scoring (red -> green)  (new)
Big button at the top of the panel. Red = STOPPED: no card is sent to the AI (analyzed ones still show from cache). Green =
SCORING. Pressing Stop mid-run halts at the next batch. It is forced back to red on browser start, update and login/logout.
Files: `ScoringToggle.tsx`, `Settings.scoring`.

## 3. "Customize scoring for this job" removed
Panel block, component and the `SAVE_JOB_EDITS` message are gone; scoring uses the server's standard rubric for everyone.

## 4. XS-Hunt is now the extension's ONLY backend  (new)
The extension no longer needs its old web app. Log in with your XS-Hunt email + password (panel -> Platform URL = your XS-Hunt
site), or paste a key from XS-Hunt Settings. Jobs, rubric, scoring, Analyzed, search sessions, shortlist and CV upload are all served by
XS-Hunt at `/api/extension/*`; everything you save shows up in its Pipeline and Shortlists, and each CV opens inside the platform
(`/candidates/:id`), so nothing links back to a Naukri URL that would 404. Attach CV still runs only when you press it.

## Tests
`npm run test:unit`, and with Playwright (`NODE_PATH=$(npm root -g)`): `node tests/scoring.test.cjs`, `content.test.cjs`, `fill.test.cjs`.
`TG_URL=... TG_EMAIL=... TG_PASSWORD=... npm run test:backend` runs the full contract against a live XS-Hunt.

## Not changed / open
* "Auto fill": the existing fill and auto-sync tests pass and I could not reproduce a fault from the code alone. Tell me what
  you see (what is typed where, and what you expected) and I will fix that exact case.
* A CV download can use your Resdex credit/quota; it only happens on the button press.
