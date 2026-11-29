// LinkedIn capture content script (dist/linkedin.js) on fixture pages. Needs: npm run build, then (NODE_PATH=$(npm root -g)) node tests/linkedin.test.cjs
// The fixtures imitate LinkedIn's structure (anchor ids, headings, duplicated screen-reader text, obfuscated classes). They are NOT live LinkedIn.
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const DIR = __dirname;
let pass = 0, fail = 0;
const ok = (c, m, e) => { c ? pass++ : (fail++, console.log("FAIL:", m, e ?? "")); if (c) console.log("ok  :", m); };
const srv = http.createServer((q, r) => {
  r.writeHead(200, { "content-type": "text/html" });
  r.end(fs.readFileSync(path.join(DIR, q.url.startsWith("/search") ? "page-linkedin-search.html" : "page-linkedin-profile.html")));
}).listen(4031);

const stub = (cfg) => `
  window.__msgs = []; window.__cfg = ${JSON.stringify(cfg)};
  window.chrome = { runtime: { lastError: null, sendMessage(msg, cb) {
    window.__msgs.push(msg);
    let r = { ok: true, data: null };
    if (msg.type === "LINKEDIN_STATUS") r = window.__cfg.statusError ? { ok: false, error: window.__cfg.statusError } : { ok: true, data: { job: window.__cfg.job, inQueue: window.__cfg.inQueue, capturedToday: window.__cfg.today, cap: 25, auto: window.__cfg.auto, alreadyCaptured: !!window.__cfg.already } };
    if (msg.type === "LINKEDIN_CAPTURE") r = { ok: true, data: { results: msg.profiles.map((p) => ({ linkedinUrl: p.linkedinUrl, status: "success", scores: [{ score: 81, tier: "strong" }] })), capturedToday: window.__cfg.today + 1, cap: 25 } };
    setTimeout(() => cb && cb(r), 5);
  } } };`;

(async () => {
  const browser = await chromium.launch();
  const js = path.resolve(DIR, "../dist/linkedin.js");

  // ---------- 1. pure extraction (watcher off)
  let page = await browser.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.addInitScript("window.__XS_LI_NO_RUN__ = true;" + stub({}));
  await page.goto("http://localhost:4031/in/asha-rao-12/");
  await page.addScriptTag({ path: js });
  const prof = await page.evaluate(() => window.__XS_LINKEDIN__.extractProfile(document, "asha-rao-12"));
  console.log(JSON.stringify(prof, null, 1).slice(0, 1800));
  ok(prof.linkedinUrl === "https://www.linkedin.com/in/asha-rao-12", "url normalised");
  ok(prof.name === "Asha Rao", "name without pronouns / twin text", prof.name);
  ok(/Senior SRE at Acme/.test(prof.headline ?? ""), "headline", prof.headline);
  ok(prof.location === "Pune, Maharashtra, India", "location", prof.location);
  ok(/Platform engineer focused on reliability\. I build Kubernetes platforms on AWS\.$/.test(prof.about ?? "") && !/Top skills/.test(prof.about) && !/^About/.test(prof.about), "about (no heading, no doubled text)", prof.about);
  ok(prof.experiences.length === 3, "three roles (one plain + two grouped under Zoho)", prof.experiences.length);
  const e0 = prof.experiences[0];
  ok(e0.title === "Senior SRE" && e0.company === "Acme" && e0.fromDate === "Jan 2019" && e0.toDate === "Present", "plain role: title / company / dates", JSON.stringify(e0));
  ok(/7 yrs/.test(e0.duration ?? "") && /Pune/.test(e0.location ?? "") && /Kubernetes platform on AWS/.test(e0.description ?? ""), "plain role: duration, location, description", JSON.stringify(e0));
  const e1 = prof.experiences[1], e2 = prof.experiences[2];
  ok(e1.title === "Site Reliability Engineer" && e1.company === "Zoho" && e1.fromDate === "Jan 2017" && e1.toDate === "Dec 2018", "grouped role 1 gets the company", JSON.stringify(e1));
  ok(e2.title === "Support Engineer" && e2.company === "Zoho" && e2.fromDate === "Nov 2015", "grouped role 2", JSON.stringify(e2));
  ok(prof.educations.length === 1 && prof.educations[0].school === "College of Engineering Pune" && /BTech/.test(prof.educations[0].degree) && prof.educations[0].fromDate === "2011" && prof.educations[0].toDate === "2015", "education", JSON.stringify(prof.educations));
  ok(JSON.stringify(prof.skills) === JSON.stringify(["Kubernetes", "Go"]), "skills de-duplicated, first line only", JSON.stringify(prof.skills));
  ok(prof.certifications.length === 1 && /CKA/.test(prof.certifications[0].name) && prof.certifications[0].issuer === "CNCF" && prof.certifications[0].issuedDate === "Mar 2022", "certification", JSON.stringify(prof.certifications));
  const rel = await page.evaluate(() => window.__XS_LINKEDIN__.extractRelatedProfiles(document, "asha-rao-12"));
  ok(rel.length === 2 && rel[0].linkedinUrl === "https://www.linkedin.com/in/ravi-k-77" && rel[0].name === "Ravi Kumar" && rel[0].headline === "Staff SRE at Zoho", "People also viewed: name + headline, tracking removed", JSON.stringify(rel));
  ok(rel[1].linkedinUrl === "https://www.linkedin.com/in/meera-s-9" && !rel.some((r) => /asha-rao/.test(r.linkedinUrl)), "relative links read, the page's own person left out", JSON.stringify(rel));
  const noH1 = await page.evaluate(() => {
    document.querySelectorAll("h1").forEach((h) => h.remove());
    document.title = "(7) Asha Rao - Senior SRE at Acme | LinkedIn";
    return window.__XS_LINKEDIN__.extractProfile(document, "asha-rao-12");
  });
  ok(noH1 && noH1.name === "Asha Rao" && /Senior SRE at Acme/.test(noH1.headline ?? ""), "no heading on the page: name + headline from the page title", JSON.stringify(noH1 && [noH1.name, noH1.headline]));
  const route = await page.evaluate(() => [window.__XS_LINKEDIN__.classify("/in/Foo-Bar/"), window.__XS_LINKEDIN__.classify("/in/x/details/experience/"), window.__XS_LINKEDIN__.classify("/search/results/people/?keywords=sre"), window.__XS_LINKEDIN__.classify("/feed/")]);
  ok(route[0]?.kind === "profile" && route[0].slug === "foo-bar" && route[1] === null && route[2]?.kind === "search" && route[3] === null, "route detection", JSON.stringify(route));
  await page.close();

  // ---------- 2. search cards
  page = await browser.newPage();
  await page.addInitScript("window.__XS_LI_NO_RUN__ = true;" + stub({}));
  await page.goto("http://localhost:4031/search/results/people/?keywords=sre");
  await page.addScriptTag({ path: js });
  const cards = await page.evaluate(() => window.__XS_LINKEDIN__.extractSearchCards(document));
  console.log(JSON.stringify(cards));
  ok(cards.length === 2, "two people (member without link and duplicate skipped)", cards.length);
  ok(cards[0].linkedinUrl === "https://www.linkedin.com/in/asha-rao-12" && cards[0].name === "Asha Rao" && /Senior SRE at Acme/.test(cards[0].headline) && /Pune/.test(cards[0].location) && /Current: Senior SRE at Acme/.test(cards[0].about ?? ""), "card 1", JSON.stringify(cards[0]));
  ok(cards[1].linkedinUrl === "https://www.linkedin.com/in/ravi-k" && cards[1].name === "Ravi K" && cards[1].headline === "Platform Engineer at Zoho" && /Chennai/.test(cards[1].location), "card 2 (relative link, degree and mutual-connections noise removed)", JSON.stringify(cards[1]));
  await page.close();

  // ---------- 3. runtime flow on a profile page
  const run = async (cfg, url = "http://localhost:4031/in/asha-rao-12/") => {
    const p = await browser.newPage();
    p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    await p.addInitScript(stub(cfg));
    await p.goto(url);
    await p.addScriptTag({ path: js });
    await p.waitForTimeout(7000);
    const text = await p.evaluate(() => document.getElementById("xs-hunt-li-overlay")?.shadowRoot?.textContent?.replace(/\s+/g, " ").trim() ?? "");
    const msgs = await p.evaluate(() => window.__msgs);
    return { p, text, msgs };
  };
  const JOB = { id: "j1", title: "Senior SRE" };
  let r = await run({ job: JOB, inQueue: true, auto: true, today: 3 });
  ok(r.msgs.some((m) => m.type === "LINKEDIN_STATUS" && m.slug === "asha-rao-12"), "asks the background for status");
  const cap = r.msgs.find((m) => m.type === "LINKEDIN_CAPTURE");
  ok(cap && cap.kind === "profile" && cap.profiles.length === 1 && cap.profiles[0].experiences.length === 3, "top profile + auto on: captured by itself with the full profile", JSON.stringify(cap)?.slice(0, 120));
  ok(/Captured for Senior SRE.*81.*strong/.test(r.text), "badge shows the new score", r.text);
  await r.p.close();

  r = await run({ job: JOB, inQueue: false, auto: true, today: 3 });
  ok(!r.msgs.some((m) => m.type === "LINKEDIN_CAPTURE"), "not a top profile: nothing is sent by itself");
  ok(/Not in your top list/.test(r.text) && /Capture this profile/.test(r.text), "offers a manual button", r.text);
  await r.p.evaluate(() => document.getElementById("xs-hunt-li-overlay").shadowRoot.querySelector("button").click());
  await r.p.waitForTimeout(400);
  ok((await r.p.evaluate(() => window.__msgs)).some((m) => m.type === "LINKEDIN_CAPTURE"), "manual click captures");
  await r.p.close();

  r = await run({ job: JOB, inQueue: true, auto: false, today: 0 });
  ok(!r.msgs.some((m) => m.type === "LINKEDIN_CAPTURE") && /Capture this profile/.test(r.text), "auto off: top profile waits for the button", r.text);
  await r.p.close();

  r = await run({ job: JOB, inQueue: true, auto: true, today: 25 });
  ok(!r.msgs.some((m) => m.type === "LINKEDIN_CAPTURE") && /Daily safety limit/.test(r.text), "daily limit reached: nothing captured", r.text);
  await r.p.close();

  r = await run({ job: null, inQueue: false, auto: true, today: 0 });
  ok(/No active job/.test(r.text) && !r.msgs.some((m) => m.type === "LINKEDIN_CAPTURE"), "no active job: tells you how to fix it", r.text);
  await r.p.close();

  r = await run({ job: JOB, inQueue: true, auto: true, today: 0, already: true });
  ok(/Already captured/.test(r.text) && !r.msgs.some((m) => m.type === "LINKEDIN_CAPTURE"), "already captured: not repeated", r.text);
  await r.p.close();

  r = await run({ statusError: "Not connected" });
  ok(/Not connected/.test(r.text), "not connected: shown", r.text);
  await r.p.close();

  // search page: nothing is sent until the button is pressed
  r = await run({ job: JOB }, "http://localhost:4031/search/results/people/?keywords=sre");
  ok(/2 people visible/.test(r.text) && !r.msgs.some((m) => m.type === "LINKEDIN_CAPTURE"), "search page: offers to send, sends nothing by itself", r.text);
  await r.p.evaluate(() => document.getElementById("xs-hunt-li-overlay").shadowRoot.querySelector("button").click());
  await r.p.waitForTimeout(400);
  const sent = (await r.p.evaluate(() => window.__msgs)).find((m) => m.type === "LINKEDIN_CAPTURE");
  ok(sent && sent.kind === "card" && sent.profiles.length === 2, "button sends the visible cards as kind=card", JSON.stringify(sent)?.slice(0, 100));
  await r.p.close();

  // other LinkedIn pages: completely inert
  r = await run({ job: JOB }, "http://localhost:4031/feed/");
  ok(r.msgs.length === 0 && r.text === "", "other pages: no messages, no overlay", r.text);
  await r.p.close();

  await browser.close();
  srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
