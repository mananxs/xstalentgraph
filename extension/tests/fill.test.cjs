const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
let pass = 0, fail = 0;
const ok = (c, m, e) => { c ? pass++ : (fail++, console.log("FAIL:", m, e ?? "")); if (c) console.log("ok  :", m); };
const srv = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end(fs.readFileSync(path.join(__dirname, q.url.startsWith("/typechild") ? "page-typeahead-child.html" : q.url.startsWith("/typedead") ? "page-typeahead-dead.html" : q.url.startsWith("/typekey") ? "page-typeahead-key.html" : q.url.startsWith("/typeahead") ? "page-typeahead.html" : q.url.startsWith("/resdex3") ? "page-resdex3.html" : q.url.startsWith("/resdex4") ? "page-resdex4.html" : "page-adv.html"))); }).listen(4021);
const PLAN = { booleanQuery: '(Java OR "Spring Boot") AND (Kubernetes OR K8s) NOT (Intern)', minExp: 5, maxExp: 9, locations: ["Bengaluru", "Pune"], allKeywords: ["Java", "Kubernetes"], anyKeywords: ["Kafka", "Spring Boot"], excludeKeywords: ["Intern"], designations: ["Senior Java Developer", "Backend Engineer"], minSalary: null, maxSalary: 40, maxNoticeDays: 30, education: "B.Tech", useBoolean: true };
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.addInitScript(() => {
    window.__listeners = [];
    window.chrome = { runtime: { lastError: null, sendMessage(m, cb) { setTimeout(() => cb && cb({ ok: false, code: "NOT_CONFIGURED" }), 1); }, onMessage: { addListener(fn) { window.__listeners.push(fn); } } }, storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } } };
  });
  await page.goto("http://localhost:4021/");
  await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const send = (msg) => page.evaluate((m) => new Promise((res) => { let done = false; window.__listeners.forEach((fn) => { const r = fn(m, {}, (x) => { done = true; res(x); }); }); setTimeout(() => !done && res("no-response"), 15000); }), msg);

  // ---- Boolean mode ON: one Boolean box, query typed, everything else too
  const rep = await send({ type: "FILL_RESDEX_SEARCH", fields: PLAN });
  console.log(rep.fields.map((f) => `${f.status}:${f.key}`).join(" "));
  const v = (id) => page.$eval("#" + id, (e) => e.value);
  ok(await page.$eval("#bool", (e) => e.checked), "Boolean switch turned ON");
  ok((await v("boolq")) === PLAN.booleanQuery, "full Boolean query typed into the Boolean box");
  ok((await v("emin")) === "5" && (await v("emax")) === "9", "experience min/max");
  ok((await v("smax")) === "40" && (await v("smin")) === "", "max salary (LPA) only");
  ok((await v("loc")) === "Bengaluru" && (await v("ploc")) === "", "CURRENT location typed (not preferred); second city reported as manual");
  ok((await v("desig")) === "Senior Java Developer", "designation typed");
  ok((await v("edu")) === "B.Tech", "education typed");
  const notices = await page.$$eval("#n0,#n15,#n30,#n60,#n90", (els) => els.map((e) => e.checked));
  ok(JSON.stringify(notices) === JSON.stringify([true, true, true, false, false]), `notice ≤ 30 days → Immediate, 15 days, 1 month ticked: ${notices}`);
  ok(rep.filled.boolean && rep.filled.keywords && rep.filled.minExp && rep.filled.maxExp && rep.filled.maxSalary && rep.filled.notice && rep.filled.designation, "report marks the fields as filled");
  ok(rep.fields.find((f) => f.key === "location").status === "manual" && rep.notes.some((n) => /Pune/.test(n)), "multi-city location reported as manual with a note");
  ok((await page.evaluate(() => window.__searched)) === 0, "never pressed Search");

  // ---- Boolean mode OFF (toggle absent / user opted out): separate boxes
  await page.reload(); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const rep2 = await send({ type: "FILL_RESDEX_SEARCH", fields: { ...PLAN, useBoolean: false } });
  ok(!(await page.$eval("#bool", (e) => e.checked)), "useBoolean=false leaves the switch alone");
  ok((await v("kwall")) === "Java, Kubernetes" && (await v("kwany")) === "Kafka, Spring Boot" && (await v("kwex")) === "Intern", "all / any / exclude boxes filled separately");
  ok(rep2.fields.some((f) => f.key === "anyKeywords" && f.status === "filled"), "report lists any/exclude boxes");

  // ---- page with NO Boolean toggle and ONE keyword box → query goes in that box, missing toggle is reported not fatal
  await page.evaluate(() => { document.getElementById("bool").closest(".mode").remove(); document.getElementById("kwany").closest("label").remove(); document.getElementById("kwex").closest("label").remove(); const k = document.getElementById("kwall"); k.id = "kwmain"; k.placeholder = "Enter keywords or boolean"; k.closest("label").firstChild.textContent = "Keywords "; });
  const rep3 = await send({ type: "FILL_RESDEX_SEARCH", fields: PLAN });
  ok((await v("kwmain")) === PLAN.booleanQuery, "no toggle + single box → Boolean query typed into the keyword box");
  ok(rep3.fields.find((f) => f.key === "boolean")?.status === "missing", "missing Boolean switch is reported");

  // ---- form map diagnostic carries labels but never typed values
  const map = await send({ type: "MAP_FORM" });
  ok(map.controls.length > 8 && !JSON.stringify(map).includes("Senior Java Developer"), "form map lists controls without typed values");
  // ---- the location box is a typeahead: the right suggestion is CLICKED ("Bangalore" -> "Bengaluru, Karnataka", never "Bangalore Rural")
  await page.goto("http://localhost:4021/typeahead"); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const repTA = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "", minExp: null, maxExp: null, locations: ["Bangalore"] } });
  const chips = await page.$eval("#chips", (e) => e.textContent);
  ok(chips === "[Bengaluru, Karnataka]", `typeahead: Bangalore commits "Bengaluru, Karnataka" (${chips})`);
  const lf = repTA.fields.find((f) => f.key === "location");
  ok(lf?.status === "filled" && /Bengaluru/.test(lf.detail ?? ""), "location reported as filled with the chosen suggestion", JSON.stringify(lf));

  // ---- the click handler sits on an element INSIDE the row, and the list only opens on a focus event: three cities all become chips
  await page.goto("http://localhost:4021/typechild"); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const repChild = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "", minExp: null, maxExp: null, locations: ["Bengaluru", "Hyderabad", "Pune"] } });
  const chipsChild = await page.$eval("#chips", (e) => e.textContent);
  ok(chipsChild === "[Bengaluru, Karnataka][Hyderabad, Telangana][Pune, Maharashtra]", `inner-element handler: three cities chosen (${chipsChild})`, JSON.stringify(repChild.fields.find((f) => f.key === "location")));
  ok(repChild.fields.find((f) => f.key === "location")?.status === "filled", "reported as filled only because the chips really appeared");

  // ---- a list that shows rows but never takes a click: NEVER reported as filled, and the report says what the page showed
  await page.goto("http://localhost:4021/typedead"); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const repDead = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "", minExp: null, maxExp: null, locations: ["Jaipur"] } });
  const locDead = repDead.fields.find((f) => f.key === "location");
  ok(locDead?.status === "manual", "a place the page did not take is not reported as filled", JSON.stringify(locDead));
  ok(/rows seen: li\[role=option\]/.test(locDead?.detail ?? ""), "the report names what the list looked like", locDead?.detail);

  // ---- suggestions that cannot be clicked by the usual selectors: the first one is taken with the keyboard, and only counted when the box emptied itself
  await page.goto("http://localhost:4021/typekey"); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const repKey = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "", minExp: null, maxExp: null, locations: ["Jaipur"] } });
  ok((await page.$eval("#chips", (e) => e.textContent)) === "[Jaipur, Rajasthan]", "keyboard fallback took the first suggestion", JSON.stringify(repKey.fields.find((f) => f.key === "location")));
  ok(repKey.fields.find((f) => f.key === "location")?.status === "filled", "reported as filled only because the chip really appeared");

  // ---- several places, nearby suburbs and a region option: each becomes its own chip, the exact option wins ("Noida" not "Greater Noida")
  await page.goto("http://localhost:4021/typeahead"); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const repML = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "", minExp: null, maxExp: null, locations: ["New Delhi", "Noida", "Ghaziabad", "Loni", "Anywhere in India"] } });
  const chipsML = await page.$eval("#chips", (e) => e.textContent);
  ok(chipsML === "[New Delhi][Noida][Ghaziabad][Loni][Anywhere in India]", `five places became five chips (${chipsML})`);
  ok(repML.fields.find((f) => f.key === "location")?.status === "filled", "reported as filled", JSON.stringify(repML.fields.find((f) => f.key === "location")));
  const repMiss = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "", minExp: null, maxExp: null, locations: ["Atlantis"] } });
  ok(repMiss.fields.find((f) => f.key === "location")?.status === "manual", "a place Naukri does not list is reported for a manual pick, never as filled");

  // ---- the current Resdex form: a single "Enter keywords like skills, designation and company" box and a text switch "Boolean off"
  await page.goto("http://localhost:4021/resdex3"); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const repR3 = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: '"Core Java" AND "Spring Boot"', minExp: 2, maxExp: 6, locations: [] } });
  ok((await page.evaluate(() => window.__on)) === true, "text switch 'Boolean off' turned on");
  ok((await page.$eval("#kw", (e) => e.value)) === '"Core Java" AND "Spring Boot"', "the Boolean query goes into the keyword box whose placeholder also mentions designation and company", JSON.stringify(repR3.fields));
  ok((await page.$eval("#emin", (e) => e.value)) === "2" && (await page.$eval("#emax", (e) => e.value)) === "6", "experience still filled");
  const st = await send({ type: "READ_SEARCH" });
  const live = await page.evaluate(() => { const l = window.__xsLast; return l ?? null; });
  void st; void live;

  // ---- the REAL Resdex markup (two Boolean switches; keywords box is input[name=boolKeywords]; Search is #adv-search-btn)
  await page.goto("http://localhost:4021/resdex4"); await page.addScriptTag({ path: path.resolve(__dirname, "../dist/content.js") });
  const repR4 = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: '"Core Java" AND "Spring Boot"', locations: [], useBoolean: true } });
  ok(await page.$eval("#booleanKeywordsSearch", (e) => e.checked), "the KEYWORD Boolean switch is turned on", JSON.stringify(repR4.fields));
  ok(!(await page.$eval("#booleanDesignationsSearch", (e) => e.checked)), "the Designation Boolean switch is left alone");
  ok((await page.$eval('[name="boolKeywords"]', (e) => e.value)) === '"Core Java" AND "Spring Boot"', "query typed into input[name=boolKeywords]");
  const repR5 = await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "Java", locations: ["Jaipur"], maxSalary: 15, useBoolean: true } });
  ok((await page.$eval('[name="maxCtc"]', (e) => e.value)) === "15" && (await page.$eval('[name="minCtc"]', (e) => e.value)) === "", "Resdex: the budget goes into Max salary only");
  ok(!(await page.$eval("#prefLocCheckbox", (e) => e.checked)), "Resdex: 'prefer to relocate' switched off, only people currently in the city", JSON.stringify(repR5.fields));
  ok(!(await page.$eval("#include-candidate-ctc", (e) => e.checked)), "Resdex: 'did not mention their current salary' stays off when a salary limit is set");
  await send({ type: "FILL_RESDEX_SEARCH", fields: { booleanQuery: "Java", locations: ["Jaipur"], maxSalary: 15, includeRelocating: true, includeNoSalary: true, useBoolean: true } });
  ok((await page.$eval("#prefLocCheckbox", (e) => e.checked)) && (await page.$eval("#include-candidate-ctc", (e) => e.checked)), "Resdex: both are switched on when the recruiter asked for them");

  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
