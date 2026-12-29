## 2.10.2
- **Shine, "signed out" in the middle of a run.** When Shine shows its sign-in page between two pages (it can, when pages are requested back to back), the run no longer pauses at once: it looks again, then loads the same page again up to twice, slowing down each time, and only then pauses. The pause message says which page it continues from, and **Resume after signing in again goes back to that page** (before, the tab was left on the dashboard and nothing happened).
- **A new run starts from zero.** Starting sourcing again on the same task no longer inherits the pages, candidates and "last page" marker of an earlier run (resuming still keeps them).
- Each page delivery now tells the platform what the site says about the whole search (Naukri: "Page 1 of 18" and "AI found 687 profiles"; Shine: its page and candidate totals), so the panel can show real totals.

## 2.10.1
- **Naukri location, fix for "no location was applied".** The suggestion row is now pressed where the page's handler can be: the row, the element inside it that shows the name, then its parent. A place only counts as chosen when the page really took it (the typed text went away or the list closed), so a click that did nothing can no longer be reported as "filled". If pressing fails, the keyboard is tried, and last of all Naukri's checkbox list. A miss no longer abandons the remaining cities. Focus events are sent before typing (a window that is not in front sends none), and the controlled tab is made active in its window first.
- When a place cannot be chosen, the activity log now says what the list looked like (for example `rows seen: li[role=option] > div "Jaipur, Rajasthan"`), so it can be fixed without DevTools.

## 2.10.0
- **No pause between pages.** Automatic sourcing reads every result page one right after the other until the site's last page (the platform sends limits of 500 pages / 5000 candidates and a 0 s delay). The optional pause still works when a number is set.
- **Zero-result search relaxation (Naukri and Shine).** ONLY when a search returns no candidates (the results page says so, or no cards appear), the search is retried on a fresh form with simpler versions the platform worked out: generic words ("communication") dropped first, then the soft filters (designation, education, notice period, exclude words), then the weakest keywords (the job's strongest are kept), and finally the job title alone. Location, experience, budget and the relocation tick are never relaxed. The activity log says which step found candidates. A search that returns people is never touched.
- Results pages now tell the agent when they are empty (`empty` in the card read), so a zero-result search is noticed in seconds.

## 2.9.5
- Naukri location: a suggestion is now taken with the full pointer sequence, and when nothing could be clicked the first suggestion is taken with the keyboard (counted only if the box emptied itself).

## 2.9.3
- Naukri: after pressing Search, the extension reads the criteria line Naukri prints above the results (keywords, places, salary, experience) and compares it with the filters. A salary limit that is missing or higher than asked, or no / the wrong place, stops the run with the line Naukri printed, instead of sourcing people who were never filtered. Smaller differences are reported as warnings.

## 2.9.2
- Locations: every place of the filters is added to Naukri one after the other (a chip each), including nearby suburbs and region options such as "Anywhere in India"; the option that IS the typed word wins ("Noida" before "Greater Noida"). The read-back now checks every requested place, and lists the ones Naukri did not take. Shine takes up to 12 places.

## 2.9.1
- Naukri and Shine: the search now sets the two "who is returned" checkboxes itself and reads them back: "include candidates who prefer to relocate" (off by default: only people living in the chosen city) and "include candidates who did not mention their salary / zero salary" (off whenever a salary limit is set, so a budget really limits everyone returned).
- Fresher / intern jobs search 0-1 years (trainee / graduate 0-2).

## 2.9.0
- Resumes: when you allow the extension to read local files (chrome://extensions -> XS-Hunt -> "Allow access to file URLs", one time), the downloaded Naukri resume is read from disk by itself. A single confident match (name and experience) is attached and scored at once; otherwise one tap, no dragging. Without that switch nothing changes (drag, choose, or fetch again), and the panel shows how to turn it on.

## 2.8.3
- LinkedIn: searches for intern / trainee / fresher / graduate jobs now look for how such people describe themselves ("Intern", "Student", "Fresher", "Aspiring" ...) and rule out senior titles. Before, the word "intern" was dropped from the job title, so the search found experienced people.

## 2.8.2
- Shine: keywords now go in through several routes (Enter, the suggestion list, a comma, and as a last resort the form's own field), and a keyword that is not shown as a chip is reported as "attention", never "applied".
- Shine: after Search the extension compares what Shine says it searched with against your keywords; if none match it stops with a clear message instead of sourcing an unrelated list.
- Shine: the stored profile link drops Shine's long highlight list (it could make the link too long to save and reject a whole page of candidates).

## 2.8.1
- Side panel: Shine Recruiter card on the first screen and its own Shine view (Shine session state, job, live Shine run, Open Shine, Check session). Naukri and Shine statuses are now separate; the Resdex-only options show only in Naukri mode.

## 2.8.0
- **Shine Recruiter** as a second sourcing site, the same way as Naukri: pick Shine in XS-Hunt, press Start automatic sourcing, and the extension fills Shine's Find Candidates form from the JD, reads it back, presses Search Candidates, reads the result cards (from the page data, 40 per page) and moves through the pages by itself. Opens Shine in its own window when no Shine tab is open.
- Reads career facts only. Phone numbers, tokens and cookies are never read, stored or sent; profiles are not opened and resumes are not downloaded (this costs "searches", not profile views).
- Heartbeat now reports a Shine session state next to the Naukri one.

## 2.7.4
- Fills the real Resdex form: turns on the **Keywords** Boolean switch (not the Designation one), types into `boolKeywords`, presses `#adv-search-btn`.

# XS-Hunt extension 2.7.3

* **Keywords box and Boolean switch found on the current Resdex form.** The box says "Enter keywords like skills, designation and company" (its own wording names other fields, so it was rejected), and the switch is plain text "Boolean off".
* **No switching tabs.** Automatic sourcing takes the controlled Resdex tab to a fresh search form itself, waits for it, fills it, reads it back and searches. If no Resdex tab exists, one is opened in its own window.

# XS-Hunt extension 2.7.2

* **Location is now actually chosen.** Resdex's location box is a typeahead: typed text is only a query until a suggestion is clicked. The extension now clicks the suggestion that is the same place (Bangalore = Bengaluru), never "Bangalore Rural" for "Bangalore".

# XS-Hunt extension 2.7.1

* **Fixed a false "security check".** A normal Resdex page has an invisible reCAPTCHA badge and a "protected by reCAPTCHA" line; both were mistaken for a captcha, which blocked automatic sourcing. Now only a challenge frame you can SEE, or challenge wording on a page without the search form and cards, counts.

# XS-Hunt extension 2.7

* **Automatic sourcing.** `apply_filters` can now submit: after the form is filled AND read back, the extension presses the Resdex Search button once, waits for the cards, and refuses to go on into a login page or a security check. Resdex is opened in its own unfocused window when no tab exists.
* **Resume download detection.** New `downloads` permission. Files named `Naukri_Name[3y_5m].pdf` are identified against your candidates (name + experience), shown in the side panel, and attached and scored after one confirmation.
* **Profile recovery.** `resolve_profile` command: finds an expired candidate again by name search and returns the fresh link only when exactly one card matches name, company, experience and Naukri id.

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
