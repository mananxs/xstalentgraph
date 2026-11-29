// Search-engine capture (dist/serp.js) on a fixture that imitates Google / Bing result markup. Needs: npm run build, then (NODE_PATH=$(npm root -g)) node tests/serp.test.cjs
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
let pass = 0, fail = 0;
const ok = (c, m, e) => { c ? pass++ : (fail++, console.log("FAIL:", m, e ?? "")); if (c) console.log("ok  :", m); };
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(fs.readFileSync(path.join(__dirname, "page-serp.html"), "utf8"));
  await page.addScriptTag({ content: "window.__XS_SERP_NO_RUN__ = true;" });
  await page.addScriptTag({ path: path.resolve(__dirname, "../dist/serp.js") });
  const cards = await page.evaluate(() => window.__XS_SERP__.extractSerpProfiles(document));
  ok(cards.length === 5, "5 people (jobs / directory pages / duplicates dropped)", JSON.stringify(cards.map((c) => c.linkedinUrl)));
  const by = Object.fromEntries(cards.map((c) => [c.linkedinUrl.split("/in/")[1], c]));
  ok(by["omar-khan-123"]?.name === "Omar Khan" && by["omar-khan-123"].headline === "MDM Lead - Acme", "name + headline from the title", JSON.stringify(by["omar-khan-123"]));
  ok(by["omar-khan-123"]?.linkedinUrl === "https://www.linkedin.com/in/omar-khan-123", "locale subdomain and tracking removed");
  ok(by["omar-khan-123"]?.location === "Riyadh, Saudi Arabia", "location from the snippet", by["omar-khan-123"]?.location);
  ok(/Product 360/.test(by["omar-khan-123"]?.about ?? ""), "snippet kept as evidence");
  ok(by["rana-ali"]?.location === "Jeddah" && by["rana-ali"].name === "Rana Ali", "Google redirect link + 'Location:' label", JSON.stringify(by["rana-ali"]));
  ok(by["sara-n"]?.name === "Sara N" && by["sara-n"].location === "Dammam, Saudi Arabia", "Bing-style result", JSON.stringify(by["sara-n"]));
  ok(by["noor-h-5"]?.name === "Noor H" && by["noor-h-5"].linkedinUrl === "https://www.linkedin.com/in/noor-h-5" && /Dubai/.test(by["noor-h-5"].location ?? ""), "DuckDuckGo uddg redirect decoded", JSON.stringify(by["noor-h-5"]));
  ok(by["tara-p-33"]?.name === "Tara P" && by["tara-p-33"].location === "Doha, Qatar", "Bing /ck/a redirect decoded", JSON.stringify(by["tara-p-33"]));
  // Real pages have ONE engine: results inside the engine's result container are read, ads / sidebars outside it are not.
  const page2 = await browser.newPage();
  await page2.setContent('<div id="tads"><a href="https://www.linkedin.com/in/ad-person"><h3>Ad Person - Sponsored | LinkedIn</h3></a></div><div id="search"><div class="g"><a href="https://www.linkedin.com/in/real-one"><h3>Real One - MDM | LinkedIn</h3></a><div>Riyadh, Saudi Arabia</div></div></div>');
  await page2.addScriptTag({ content: "window.__XS_SERP_NO_RUN__ = true;" });
  await page2.addScriptTag({ path: path.resolve(__dirname, "../dist/serp.js") });
  const scoped = await page2.evaluate(() => window.__XS_SERP__.extractSerpProfiles(document));
  ok(scoped.length === 1 && /real-one/.test(scoped[0].linkedinUrl), "only the organic results container is read (ads outside #search are ignored)", JSON.stringify(scoped));
  await browser.close();
  console.log(`serp: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
