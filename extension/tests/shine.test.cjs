// Shine page agent against fixtures that mirror Shine's real markup. Run: NODE_PATH=$(npm root -g) node tests/shine.test.cjs
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
let pass = 0, fail = 0;
const ok = (c, m, e) => { c ? pass++ : (fail++, console.log("FAIL:", m, e ?? "")); if (c) console.log("ok  :", m); };
const srv = http.createServer((q, r) => {
  const f = q.url.startsWith("/login") ? "page-shine-login.html" : q.url.startsWith("/recruiter/search") ? "page-shine-results.html" : "page-shine-form.html";
  r.writeHead(200, { "content-type": "text/html" }); r.end(fs.readFileSync(path.join(__dirname, f)));
}).listen(4033);
const PLAN = { booleanQuery: '("Snowflake" OR "Python") AND "Spring Boot"', minExp: 3, maxExp: 7, locations: ["Bengaluru"], allKeywords: ["Snowflake"], anyKeywords: ["Python", "Kafka"], excludeKeywords: ["Intern"], designations: ["Data Engineer"], maxSalary: 14, maxNoticeDays: 30, useBoolean: true };
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.addInitScript(() => {
    window.__listeners = []; window.__sent = [];
    window.chrome = { runtime: { lastError: null, sendMessage(m, cb) { window.__sent.push(m); try { const a = JSON.parse(sessionStorage.getItem('sent') || '[]'); a.push(m); sessionStorage.setItem('sent', JSON.stringify(a)); } catch {} setTimeout(() => cb && cb({ ok: true }), 1); }, onMessage: { addListener(fn) { window.__listeners.push(fn); } } }, storage: { local: { get: async (k) => { try { const v = sessionStorage.getItem('st:' + k); return v ? { [k]: JSON.parse(v) } : {}; } catch { return {}; } }, set: async (o) => { for (const k of Object.keys(o)) sessionStorage.setItem('st:' + k, JSON.stringify(o[k])); } }, onChanged: { addListener() {} } } };
  });
  const load = async (p) => { await page.goto("http://localhost:4033" + p); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/shine.js") }); };
  const send = (msg) => page.evaluate((m) => new Promise((res) => { let done = false; window.__listeners.forEach((fn) => { const r = fn(m, {}, (x) => { done = true; res(x); }); }); setTimeout(() => !done && res("no-response"), 8000); }), msg);

  await load("/form");
  ok((await send({ type: "AGENT_SESSION" })).session === "signed_in", "form page = signed in");
  const rep = await send({ type: "FILL_RESDEX_SEARCH", fields: PLAN });
  console.log(rep.fields?.map((f) => `${f.status}:${f.key}`).join(" "));
  const chips = (sel) => page.$$eval(sel + " .cls_tag", (els) => els.map((e) => e.dataset.tagValue));
  const wrapOf = (id) => `#${id} >> xpath=ancestor::div[contains(@class,'cls_tagger_parent')]`;
  const anyVal = await page.$eval("#id_any_keyword ~ input[type=hidden]", (e) => e.value);
  ok(anyVal === "python,kafka", "any-keywords became chips (python, kafka)", anyVal);
  ok((await page.$eval("#id_all_keyword ~ input[type=hidden]", (e) => e.value)) === "snowflake", "all-keywords chip");
  ok((await page.$eval("#id_exclude_keyword ~ input[type=hidden]", (e) => e.value)) === "intern", "exclude box revealed and filled");
  ok((await page.$eval("#id_designation ~ input[type=hidden]", (e) => e.value)) === "data engineer", "designation chip");
  const sel = await page.$eval("#id_Loc_DropDownList", (s) => [...s.selectedOptions].map((o) => o.textContent));
  ok(sel.length === 1 && sel[0] === "Bangalore", "Bengaluru = Bangalore ticked, never Bangalore Rural", JSON.stringify(sel));
  ok((await page.$eval("#id_min_experience", (s) => s.selectedOptions[0].textContent)) === "3 Yrs" && (await page.$eval("#id_max_experience", (s) => s.selectedOptions[0].textContent)) === "7 Yrs", "experience min/max");
  ok((await page.$eval("#id_max_salary", (s) => s.selectedOptions[0].textContent)) === "Rs 15 Lakh / Yr", "max salary rounds UP to the next option (never excludes a fit)");
  ok((await page.$eval("#id_notice_period", (s) => s.selectedOptions[0].textContent)) === "upto 1 Month", "notice period");
  ok(!(await page.$eval("#toggleSearchType", (e) => e.checked)), "Boolean switch left off (any / all / exclude boxes are used)");
  const ver = await send({ type: "AGENT_VERIFY_FILTERS", fill: PLAN, filled: Object.fromEntries(rep.fields.map((f) => [f.key, f.status])) });
  const v = ver.fields;
  console.log(Object.entries(v).map(([k, x]) => `${x.status}:${k}`).join(" "));
  ok(["anyKeywords", "keywords", "excludeKeywords", "designation", "location", "minExp", "maxExp", "maxSalary", "notice", "boolean"].every((k) => v[k]?.status === "applied"), "every filter is read back from Shine's form as applied", JSON.stringify(v));
  // who is returned: relocators and zero-salary people are switched OFF (a location / salary limit must mean something), unless asked for
  ok(!(await page.$eval("#checkbox-id_prefered_location", (e) => e.checked)) && !(await page.$eval("#checkbox-01", (e) => e.checked)), "'prefer to relocate' and 'zero salary' are switched off");
  ok(v.relocate?.status === "applied" && v.noSalary?.status === "applied", "and read back as applied", JSON.stringify([v.relocate, v.noSalary]));
  const sub = await send({ type: "AGENT_SUBMIT_SEARCH" });
  await page.waitForTimeout(300);
  ok(sub.ok && (await page.evaluate(() => window.__clicked)) === 1, "Search Candidates pressed exactly once");

  // an unfilled form: verification must NOT claim anything
  await load("/form");
  const empty = await send({ type: "AGENT_VERIFY_FILTERS", fill: PLAN, filled: {} });
  ok(empty.fields.anyKeywords.status === "failed" && empty.fields.location.status === "failed", "nothing typed = failed, never 'applied'");

  await load("/form");
  await send({ type: "FILL_RESDEX_SEARCH", fields: { ...PLAN, includeRelocating: true, includeNoSalary: true } });
  ok((await page.$eval("#checkbox-id_prefered_location", (e) => e.checked)) && (await page.$eval("#checkbox-01", (e) => e.checked)), "they stay on when the recruiter asked to include them");

  // Shine's tag widget refusing synthetic Enter: the form's own field is set, but it is reported as "attention", never "applied"
  await load("/form?nochip");
  const rep2 = await send({ type: "FILL_RESDEX_SEARCH", fields: { ...PLAN, locations: [], designations: [], excludeKeywords: [] } });
  const hiddenVal = await page.$eval("#id_any_keyword ~ input[type=hidden]", (e) => e.value);
  ok(hiddenVal === "Python,Kafka", "fallback writes the form's own field when no chip appears", hiddenVal);
  const ver2 = await send({ type: "AGENT_VERIFY_FILTERS", fill: { ...PLAN, locations: [], designations: [], excludeKeywords: [] }, filled: Object.fromEntries(rep2.fields.map((f) => [f.key, f.status])) });
  ok(ver2.fields.anyKeywords.status === "attention", "field-only keywords are 'attention', not 'applied'", JSON.stringify(ver2.fields.anyKeywords));

  await load("/recruiter/search/advanced/?suid=abc&page=3");
  const rc = await send({ type: "AGENT_READ_CARDS" });
  ok(rc.cards.length === 2 && rc.page === 3 && rc.hasNext === true, "results: 2 cards read from page data, page 3, has next", JSON.stringify({ n: rc.cards?.length, p: rc.page }));
  ok(rc.cards[0].externalId === "687b90d3418542effba680ed" && /candidate_id=687b90d3418542effba680ed/.test(rc.cards[0].profileUrl), "Shine id + the profile link of this search");
  ok(!/99999|9999900000|SECRET|csrf/i.test(JSON.stringify(rc)), "no phone number or page token ever leaves the page");
  ok(!/hiq=/.test(rc.cards[0].profileUrl) && rc.cards[0].profileUrl.length < 200, "the stored link drops Shine's long highlight list (hiq)");
  ok(JSON.stringify(rc.searchTerms) === JSON.stringify(["snowflake", "python"]), "reports what Shine says the results were searched with");
  ok((await send({ type: "AGENT_SESSION" })).session === "signed_in", "results page = signed in");

  await load("/login");
  ok((await send({ type: "AGENT_SESSION" })).session === "signed_out", "login page = signed out");

  // ---- the sign-in page in the middle of a fast run: the page is loaded again (slower) before the run is paused, and a pause says where it continues
  const RUNKEY = "st:agent.run";
  const setRun = (r) => page.evaluate(([k, v]) => sessionStorage.setItem(k, JSON.stringify(v)), [RUNKEY, r]);
  const getRunNow = async () => JSON.parse((await page.evaluate((k) => sessionStorage.getItem(k), RUNKEY)) ?? "null");
  const NEXT = "http://localhost:4033/recruiter/search/advanced/?suid=abc&page=4";
  const RUN0 = { taskId: "t1", state: "running", site: "shine", limits: { maxPages: 50, maxCandidates: 5000, delaySeconds: 0 }, page: 3, pagesDone: 3, captured: 0, nextUrl: NEXT, retries: 0 };
  await load("/login");
  await setRun(RUN0);
  await page.evaluate(() => sessionStorage.setItem("sent", "[]"));
  await send({ type: "AGENT_RUN" });
  await page.waitForURL(/page=4/, { timeout: 25000 }).catch(() => null);
  const afterRetry = await getRunNow();
  ok(/page=4/.test(page.url()), "the page that was about to be read is loaded again instead of pausing", page.url());
  ok(afterRetry?.retries === 1 && afterRetry?.cooldownMs === 4000 && afterRetry?.state === "running", "one retry used, the run slows down and keeps running", JSON.stringify(afterRetry));
  const sentLog = JSON.parse(await page.evaluate(() => sessionStorage.getItem("sent") || "[]"));
  ok(sentLog.some((m) => m.type === "AGENT_EVENT" && /sign-in page.*try 1 of 2/.test(m.message)), "the activity log says what happened");
  ok(!sentLog.some((m) => m.type === "AGENT_RUN_STATE"), "no pause was sent");
  // still signed out after the retries: only then is the run paused, with the page it continues from
  await load("/login");
  await setRun({ ...RUN0, retries: 2, cooldownMs: 4000 });
  await page.evaluate(() => sessionStorage.setItem("sent", "[]"));
  await send({ type: "AGENT_RUN" });
  await page.waitForFunction(([k]) => JSON.parse(sessionStorage.getItem(k) || "null")?.state === "paused", [RUNKEY], { timeout: 20000 }).catch(() => null);
  const paused = await getRunNow();
  const sent2 = JSON.parse(await page.evaluate(() => sessionStorage.getItem("sent") || "[]"));
  ok(paused?.state === "paused" && paused?.nextUrl === NEXT, "after the retries are used the run pauses and still remembers the next page", JSON.stringify(paused));
  ok(sent2.some((m) => m.type === "AGENT_EVENT" && /Paused: Shine shows "signed out".*continues from page 4/.test(m.message)), "the pause message says where it continues", JSON.stringify(sent2.map((m) => m.message)));

  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
