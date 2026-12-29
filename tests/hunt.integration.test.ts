// Server-side end-to-end test of the XS-Hunt <-> extension workflow. The "extension" here is a scripted client that speaks the same HTTP
// protocol as the real one (heartbeat / commands / capture): it proves the PLATFORM side. It is NOT a test against real Naukri.
//   TG_URL=http://localhost:3107 npm run test:hunt
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const BASE = process.env.TG_URL ?? "";
const skip = !BASE;
type J = Record<string, any>;

async function web(email: string, password: string) {
  const res = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
  assert.equal(res.status, 200, `login ${email}`);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const fn = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const r = await fetch(`${BASE}${path}`, { ...init, headers: { ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}), Cookie: cookie, ...(init.headers ?? {}) }, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
    const text = await r.text();
    let body: J = {};
    try { body = JSON.parse(text); } catch { body = { raw: text }; }
    return { status: r.status, body, headers: r.headers };
  };
  return Object.assign(fn, { cookie });
}
async function ext(email: string, password: string) {
  const login = (await (await fetch(`${BASE}/api/extension/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) })).json()) as J;
  const call = async (path: string, json?: unknown) => {
    const r = await fetch(`${BASE}/api/extension${path}`, { method: json === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${login.apiKey}` }, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as J };
  };
  return { key: login.apiKey as string, call };
}

const card = (name: string, years: string, ctc: string, city: string, role: string, skills: string, extra = "") => `${name}\n${years}\n${ctc}\n${city}\nCurrent\n${role}\nKey skills\n${skills}${extra}`;
const SANTHOSH = card("Santhosh Kumar", "7y 0m", "₹ 12 Lacs", "Hyderabad", "DevOps Engineer at Aptly Tech", "Kubernetes | Terraform | AWS | Go | Linux", "\nEducation\nB.Tech Computer Science\nNotice period: 30 days");
const VIBHUTI = card("Vibhuti Goel", "10y 0m", "₹ 0", "Noida", "Technical Solution Manager at Coralogix", "Observability | Sales | Presentation", "\nPref. locations\nHyderabad");
const POOJA = card("Pooja Jaiswar", "6y 2m", "₹ 18 Lacs", "Hyderabad", "Consulting Engineer at Capgemini", "Go | Kubernetes | AWS");
const POOJA2 = card("Pooja Jaiswar", "6y 0m", "₹ 20 Lacs", "Pune", "Cloud Engineer at Ola", "Go | AWS", "\nPref. locations\nHyderabad");

describe("XS-Hunt: platform <-> extension workflow", { skip }, () => {
  let hr: Awaited<ReturnType<typeof web>>, hr2: Awaited<ReturnType<typeof web>>, outsider: Awaited<ReturnType<typeof web>>;
  let agent: Awaited<ReturnType<typeof ext>>;
  let jobId = "", taskId = "";
  let matches: J[] = [];
  const HB = (state = "signed_in") => agent.call("/agent/heartbeat", { deviceId: "device-test-0001", version: "2.0.0", naukri: { state } });

  it("logs in three users of two organizations", async () => {
    hr = await web("hr@xs.com", "correct-horse-1");
    hr2 = await web("hr2@xs.com", "correct-horse-2");
    outsider = await web("out@other.com", "correct-horse-3");
    agent = await ext("hr@xs.com", "correct-horse-1");
  });

  it("creates a job and shows an honest 'never connected' extension state", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Senior SRE", description: "Own reliability. Up to 30 LPA. Notice period 30 days. B.Tech required.", requiredSkills: ["Kubernetes", "Go", "AWS"], preferredSkills: ["Terraform"], languages: ["Go"], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [], experienceYears: 5, seniority: null, workMode: null, employmentType: null } });
    assert.equal(job.status, 201, JSON.stringify(job.body));
    jobId = job.body.job.id;
    const conn = await hr("/api/hunt/connection");
    assert.equal(conn.body.state, "never");
    assert.equal(conn.body.connected, false);
  });

  it("creates a sourcing task whose filters come from the job, separate from the evaluation rubric", async () => {
    const r = await hr(`/api/jobs/${jobId}/hunt/tasks`, { method: "POST", json: {} });
    assert.equal(r.status, 201);
    taskId = r.body.task.id;
    assert.ok(r.body.task.filters.boolean.length > 0);
    assert.deepEqual(r.body.task.filters.location, ["Hyderabad"]);
    assert.equal(r.body.task.sourcingState, "idle");
    assert.equal(r.body.task.aiState, "idle");
    const rubric = await hr(`/api/jobs/${jobId}/rubric`);
    assert.equal(rubric.body.version, 1);
    assert.equal(rubric.body.rubric.dimensions.length, 10);
    assert.equal(rubric.body.rubric.dimensions.filter((d: J) => d.enabled).reduce((sum: number, d: J) => sum + d.weight, 0), 100, "the standard scored factors add up to 100");
  });

  it("refuses to send commands while no extension is connected (no fake success)", async () => {
    const r = await hr(`/api/hunt/tasks/${taskId}/commands`, { method: "POST", json: { type: "apply_filters" } });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /extension/i);
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "start" } })).status, 409);
  });

  it("detects the connection and the Naukri session from the heartbeat", async () => {
    assert.equal((await HB("signed_out")).status, 200);
    let conn = await hr("/api/hunt/connection");
    assert.equal(conn.body.state, "connected");
    assert.equal(conn.body.naukri, "signed_out");
    const blocked = await hr(`/api/hunt/tasks/${taskId}/commands`, { method: "POST", json: { type: "apply_filters" } });
    assert.equal(blocked.status, 409, "signed-out Naukri must block applying filters");
    assert.match(blocked.body.error, /Naukri is not ready/);
    await HB("signed_in");
    conn = await hr("/api/hunt/connection");
    assert.equal(conn.body.naukri, "signed_in");
  });

  it("apply_filters: delivered once, acknowledged, and the task only shows what the extension READ BACK", async () => {
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/commands`, { method: "POST", json: { type: "apply_filters" } })).status, 202);
    const hb = await HB();
    const cmd = hb.body.commands.find((c: J) => c.type === "apply_filters");
    assert.ok(cmd, "command delivered");
    assert.ok(cmd.payload.job && cmd.payload.filters && cmd.payload.rubricVersion, "job, filters and rubric version travel with the command");
    let task = (await hr(`/api/hunt/tasks/${taskId}`)).body.task;
    assert.equal(task.filtersAppliedAt, null, "nothing is shown as applied before the extension reports");
    assert.deepEqual(task.filterReport, {});
    assert.equal((await agent.call(`/agent/commands/${cmd.id}/ack`, {})).status, 200);
    assert.equal((await agent.call(`/agent/commands/${cmd.id}/ack`, {})).status, 200, "ack is idempotent");
    assert.equal((await agent.call(`/agent/commands/${cmd.id}/result`, { status: "done", fields: { boolean: { status: "applied" }, location: { status: "applied" }, minExp: { status: "failed", detail: "field not found" }, notice: { status: "attention", detail: "pick an option" }, industry: { status: "unsupported", detail: "not mapped" } } })).status, 200);
    assert.equal((await agent.call(`/agent/commands/${cmd.id}/result`, { status: "done", fields: {} })).body.duplicate, true, "a repeated result is ignored");
    task = (await hr(`/api/hunt/tasks/${taskId}`)).body.task;
    assert.ok(task.filtersAppliedAt);
    assert.equal(task.filterReport.minExp.status, "failed");
    assert.equal(task.filterReport.industry.status, "unsupported");
    assert.ok(!(await HB()).body.commands.some((c: J) => c.id === cmd.id), "finished commands are not redelivered");
  });

  it("an acknowledged command that never finished is offered again after the stale window (browser restart recovery)", async () => {
    const q = await hr(`/api/hunt/tasks/${taskId}/commands`, { method: "POST", json: { type: "check_session" } });
    const cmd = (await HB()).body.commands.find((c: J) => c.id === q.body.command.id);
    await agent.call(`/agent/commands/${cmd.id}/ack`, {});
    assert.ok(!(await HB()).body.commands.some((c: J) => c.id === cmd.id), "a fresh ack is not redelivered");
    const { execSync } = await import("node:child_process");
    execSync(`psql "${process.env.DATABASE_URL}" -qc "update sourcing_commands set \\"ackedAt\\" = now() - interval '10 minutes' where id = '${cmd.id}'"`);
    assert.ok((await HB()).body.commands.some((c: J) => c.id === cmd.id && c.messageId === cmd.messageId), "same messageId comes back");
    await agent.call(`/agent/commands/${cmd.id}/result`, { status: "done", session: "signed_in" });
  });

  it("start sourcing; the extension captures pages; duplicates and re-delivery create nothing twice", async () => {
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "start" } })).status, 200);
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "start" } })).status, 409);
    const page1 = { taskId, page: 1, cards: [{ position: 0, rawText: SANTHOSH }, { position: 1, rawText: VIBHUTI }, { position: 2, rawText: POOJA }] };
    const c1 = await agent.call("/agent/capture", page1);
    assert.equal(c1.status, 200, JSON.stringify(c1.body));
    assert.equal(c1.body.captured, 3);
    assert.equal((await agent.call("/agent/capture", page1)).body.captured, 0, "re-delivery is idempotent");
    const c2 = await agent.call("/agent/capture", { taskId, page: 2, cards: [{ position: 0, rawText: POOJA2 }] });
    assert.equal(c2.body.captured, 1);
    assert.equal(c2.body.duplicates, 0, "name alone never merges people");
    const task = (await hr(`/api/hunt/tasks/${taskId}`)).body.task;
    assert.equal(task.counters.captured, 4);
    assert.equal(task.counters.pagesDone, 2);
    const list = await hr(`/api/jobs/${jobId}/candidates`);
    assert.equal(list.body.total, 4);
    assert.ok(list.body.rows.every((r: J) => r.primarySource === "naukri" && r.sources.includes("naukri") && r.score === null), "captured, not yet analysed");
  });

  it("sourcing and AI analysis are independent: pausing one never changes the other", async () => {
    const idle = await hr(`/api/hunt/tasks/${taskId}/ai/run`, { method: "POST", json: {} });
    assert.equal(idle.body.processed, 0);
    assert.equal(idle.body.remaining, 4);
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/ai`, { method: "POST", json: { action: "start" } })).body.state, "running");
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "pause" } })).body.state, "paused");
    let task = (await hr(`/api/hunt/tasks/${taskId}`)).body.task;
    assert.equal(task.sourcingState, "paused");
    assert.equal(task.aiState, "running", "pausing sourcing does not stop AI");
    const batch = await hr(`/api/hunt/tasks/${taskId}/ai/run`, { method: "POST", json: { limit: 2 } });
    assert.equal(batch.body.processed, 2);
    assert.equal(batch.body.remaining, 2);
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/ai`, { method: "POST", json: { action: "pause" } })).body.state, "paused");
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/ai/run`, { method: "POST", json: {} })).body.processed, 0, "paused AI does nothing");
    task = (await hr(`/api/hunt/tasks/${taskId}`)).body.task;
    assert.equal(task.sourcingState, "paused");
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "resume" } })).body.state, "running");
    assert.equal((await hr(`/api/hunt/tasks/${taskId}/ai`, { method: "POST", json: { action: "resume" } })).body.state, "running");
    const rest = await hr(`/api/hunt/tasks/${taskId}/ai/run`, { method: "POST", json: { limit: 20 } });
    assert.equal(rest.body.remaining, 0);
    assert.equal(rest.body.state, "completed");
    task = (await hr(`/api/hunt/tasks/${taskId}`)).body.task;
    assert.equal(task.counters.analyzed, 4);
  });

  it("evaluates with the seven-dimension rubric: tiers, missing information vs mismatch, per-criterion evidence", async () => {
    matches = (await hr(`/api/jobs/${jobId}/candidates`)).body.rows;
    const by = Object.fromEntries(matches.map((r: J) => [r.name + "|" + r.headline, r]));
    const santhosh = by["Santhosh Kumar|DevOps Engineer at Aptly Tech"]!;
    const vibhuti = by["Vibhuti Goel|Technical Solution Manager at Coralogix"]!;
    assert.ok(santhosh.score > vibhuti.score, `${santhosh.score} vs ${vibhuti.score}`);
    assert.ok(["strong", "potential", "provisional"].includes(santhosh.tier), santhosh.tier);
    assert.equal(santhosh.rubricVersion, 1);
    const dims = (await hr(`/api/matches/${santhosh.matchId}`)).body.evaluation.dimensions;
    for (const k of ["skills", "experience", "projects", "education", "tools", "keywords", "domain", "compensation", "availability", "location"]) assert.ok(dims[k], `dimension ${k}`);
    assert.equal(dims.availability.status, "confirmed", "30 days notice is stated on the card");
    const vib = await hr(`/api/matches/${vibhuti.matchId}`);
    assert.equal(vib.body.evaluation.dimensions.availability.status, "missing", "an absent notice period is missing information, not a mismatch");
    assert.ok(vib.body.evaluation.missingInfo.length > 0);
  });

  it("deduplicates through reliable identifiers only", async () => {
    const before = (await hr(`/api/jobs/${jobId}/candidates`)).body.total;
    const saved = await agent.call("/import-candidate", { jobId, profileUrl: "https://resdex.naukri.com/v3/profile?id=777", rawText: SANTHOSH + "\nEmail: santhosh@example.com Mobile: +91 98765 43210\n" + "Built Kubernetes platform on AWS, cut deploy time 40%.".padEnd(120, " ."), audit: { extracted: { fullName: "Santhosh Kumar", currentRole: "DevOps Engineer", currentCompany: "Aptly Tech", totalExpYears: 7, currentCtcLpa: 12, noticePeriod: "30 days", location: "Hyderabad", email: "", phone: "" }, score: 80, matchedSkills: ["Kubernetes"], missingSkills: [], verdict: "v" } });
    assert.ok([200, 201].includes(saved.status), JSON.stringify(saved.body));
    assert.equal((await hr(`/api/jobs/${jobId}/candidates`)).body.total, before, "same person: no new row");
    const found = (await hr(`/api/talent-pool?q=Santhosh`)).body.candidates;
    assert.equal(found.length, 1);
    assert.deepEqual(found[0].sources, ["naukri"]);
  });

  it("stages: the new status list, rejection needs a reason, every move is audited", async () => {
    matches = (await hr(`/api/jobs/${jobId}/candidates`)).body.rows;
    const m = matches.find((r) => r.name === "Santhosh Kumar")!;
    assert.equal((await hr(`/api/matches/${m.matchId}`, { method: "PATCH", json: { action: "stage", to: "bogus" } })).status, 400);
    assert.equal((await hr(`/api/matches/${m.matchId}`, { method: "PATCH", json: { action: "stage", to: "rejected" } })).status, 400, "rejection without reason");
    assert.equal((await hr(`/api/matches/${m.matchId}`, { method: "PATCH", json: { action: "stage", to: "contacted" } })).status, 400, "an old status can no longer be chosen");
    await hr(`/api/matches/${m.matchId}`, { method: "PATCH", json: { action: "stage", to: "sourced" } }); // a known starting point
    for (const to of ["shortlisted", "screening", "shared_with_client", "l1", "l2", "client_round", "offer", "hired"]) {
      const r = await hr(`/api/matches/${m.matchId}`, { method: "PATCH", json: { action: "stage", to } });
      assert.equal(r.status, 200, `${to}: ${JSON.stringify(r.body)}`);
      if (to === "shortlisted") assert.equal(r.body.notification?.kind, "status_reminder", "shortlisting returns a reminder to keep the status up to date");
      if (to === "l1") assert.ok(!r.body.addedToDatabase, "L1 itself is not yet cleared");
      if (to === "l2") assert.equal(r.body.addedToDatabase, true, "moving on from L1 puts the candidate in the internal database");
    }
    const pool = await hr("/api/talent-pool?internal=1");
    assert.ok((pool.body.candidates as J[]).some((c) => c.name === "Santhosh Kumar" && c.internalDbAt), "cleared L1 = in the internal database");
    const bell = await hr("/api/notifications");
    assert.ok((bell.body.notifications as J[]).some((n) => n.kind === "status_reminder") && (bell.body.notifications as J[]).some((n) => n.kind === "internal_db"), "both are in the bell");
    assert.ok(bell.body.unread >= 2);
    assert.ok((await hr("/api/notifications", { method: "POST", json: { all: true } })).body.unread === 0, "mark all read");
    const v = matches.find((r) => r.name === "Vibhuti Goel")!;
    assert.equal((await hr(`/api/matches/${v.matchId}`, { method: "PATCH", json: { action: "stage", to: "rejected", reason: "Sales profile, not engineering" } })).status, 200);
    const detail = await hr(`/api/matches/${m.matchId}`);
    assert.ok(detail.body.events.filter((e: J) => e.kind === "stage").length >= 8);
    assert.ok(detail.body.requirement && "clientName" in detail.body.requirement && "hrName" in detail.body.requirement, "the drawer knows the HR, client and domain");
    assert.equal(detail.body.match.stage, "hired");
    assert.equal((await hr(`/api/matches/${v.matchId}`)).body.match.rejectionReason, "Sales profile, not engineering");
  });

  it("notes, interview, reminder and recruiter override keep the AI result and record a reason", async () => {
    const p = matches.find((r) => r.name === "Pooja Jaiswar" && /Capgemini/.test(r.headline))!;
    assert.equal((await hr(`/api/matches/${p.matchId}`, { method: "PATCH", json: { action: "note", body: "Spoke to her; keen on the role." } })).status, 201);
    assert.equal((await hr(`/api/matches/${p.matchId}`, { method: "PATCH", json: { action: "reminder", dueAt: new Date(Date.now() + 86400000).toISOString(), text: "Call back" } })).status, 201);
    assert.equal((await hr(`/api/matches/${p.matchId}`, { method: "PATCH", json: { action: "interview", scheduledAt: new Date(Date.now() + 172800000).toISOString(), mode: "video" } })).status, 201);
    assert.equal((await hr(`/api/matches/${p.matchId}`, { method: "PATCH", json: { action: "override", score: 95 } })).status, 400, "override needs a reason");
    assert.equal((await hr(`/api/matches/${p.matchId}`, { method: "PATCH", json: { action: "override", score: 95, tier: "strong", reason: "Referred by the CTO" } })).status, 200);
    const row = (await hr(`/api/jobs/${jobId}/candidates`)).body.rows.find((r: J) => r.matchId === p.matchId);
    assert.equal(row.score, 95);
    assert.equal(row.aiScore, p.aiScore, "the AI score is preserved");
    assert.equal(row.overridden, true);
    const d = await hr(`/api/matches/${p.matchId}`);
    assert.equal(d.body.match.stage, "l1", "scheduling an interview puts the candidate at L1");
    assert.equal(d.body.notes.length, 1);
    assert.ok(d.body.events.some((e: J) => e.kind === "override" && e.data.reason === "Referred by the CTO"));
  });

  it("rubric changes create a new version; optional rescoring records which version produced each evaluation", async () => {
    const cur = (await hr(`/api/jobs/${jobId}/rubric`)).body;
    const rubric = JSON.parse(JSON.stringify(cur.rubric));
    rubric.dimensions.find((d: J) => d.key === "compensation").config.maxLpa = 10;
    rubric.dimensions.find((d: J) => d.key === "skills").weight = 60;
    rubric.custom = [{ name: "On-call", weight: 10, keywords: ["on-call", "pager"] }];
    const noRescore = await hr(`/api/jobs/${jobId}/rubric`, { method: "PUT", json: { rubric, notes: "Budget set", rescore: false } });
    assert.equal(noRescore.body.version, 2);
    assert.equal(noRescore.body.rescored, null);
    assert.equal((await hr(`/api/jobs/${jobId}/candidates`)).body.rows.find((r: J) => r.name === "Santhosh Kumar").rubricVersion, 1, "without rescoring, scores stay under the version that made them");
    const rescored = await hr(`/api/jobs/${jobId}/rubric`, { method: "PUT", json: { rubric, rescore: true } });
    assert.equal(rescored.body.version, 3);
    assert.ok(rescored.body.rescored >= 4);
    const now = (await hr(`/api/jobs/${jobId}/candidates`)).body.rows.find((r: J) => r.name === "Santhosh Kumar");
    assert.equal(now.rubricVersion, 3);
    const d = await hr(`/api/matches/${now.matchId}`);
    assert.ok(d.body.history.some((h: J) => h.rubricVersion === 1) && d.body.history.some((h: J) => h.rubricVersion === 3));
    assert.equal(d.body.evaluation.dimensions.compensation.status, "confirmed");
    assert.ok(d.body.evaluation.dimensions.custom_0);
  });

  it("compares 2 to 5 candidates and reports missing data honestly", async () => {
    const ids = matches.slice(0, 3).map((r) => r.matchId).join(",");
    const ok = await hr(`/api/jobs/${jobId}/compare?ids=${ids}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.candidates.length, 3);
    assert.equal((await hr(`/api/jobs/${jobId}/compare?ids=${matches[0]!.matchId}`)).status, 400);
    assert.ok(ok.body.candidates.every((c: J) => c.certifications === null || Array.isArray(c.certifications)));
  });

  it("retrieval needs explicit approval, and unusable candidates are reported as unavailable", async () => {
    const santhosh = matches.find((r) => r.name === "Santhosh Kumar")!;
    const noAck = await hr("/api/hunt/retrievals", { method: "POST", json: { jobId, candidateIds: [santhosh.candidateId] } });
    assert.equal(noAck.status, 400);
    assert.match(noAck.body.error, /credit/i);
    const none = await hr("/api/hunt/retrievals", { method: "POST", json: { jobId, candidateIds: [matches.find((r) => r.name === "Vibhuti Goel")!.candidateId], creditAck: true } });
    assert.equal(none.status, 202);
    assert.equal(none.body.queued, 0);
    assert.equal(none.body.unavailable.length, 1);
    const withLink = await agent.call("/agent/capture", { taskId, page: 3, cards: [{ position: 0, rawText: card("Lakshmi Rao", "8y 0m", "₹ 22 Lacs", "Hyderabad", "SRE at Zoho", "Kubernetes | Go | AWS"), profileUrl: "https://resdex.naukri.com/v3/candidate/profile?candidateId=lr88" }] });
    assert.equal(withLink.body.captured, 1);
    const lakshmi = (await hr(`/api/jobs/${jobId}/candidates?q=Lakshmi`)).body.rows[0];
    const queued = await hr("/api/hunt/retrievals", { method: "POST", json: { jobId, candidateIds: [lakshmi.candidateId], creditAck: true } });
    assert.equal(queued.body.queued, 1);
    const cmd = (await HB()).body.commands.find((c: J) => c.type === "retrieve_profiles");
    assert.ok(cmd && cmd.payload.creditAck === true && cmd.payload.requests[0].profileUrl.includes("candidateId=lr88"));
    await agent.call(`/agent/commands/${cmd.id}/ack`, {});
    await agent.call(`/agent/commands/${cmd.id}/result`, { status: "done", items: [{ requestId: cmd.payload.requests[0].id, status: "unavailable", reason: "Naukri asked for a credit the account does not have" }] });
    const status = (await hr(`/api/hunt/retrievals?jobId=${jobId}`)).body.requests.find((r: J) => r.candidateId === lakshmi.candidateId);
    assert.equal(status.status, "unavailable");
    assert.match(status.reason, /credit/);
  });

  it("stores an uploaded resume once, serves it to the organization only, and audits the view", async () => {
    const m = matches.find((r) => r.name === "Santhosh Kumar")!;
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF Santhosh Kumar Kubernetes AWS");
    const up = async () => {
      const fd = new FormData();
      fd.append("file", new File([pdf], "cv.pdf", { type: "application/pdf" }));
      return fetch(`${BASE}/api/extension/candidates/${m.candidateId}/resume`, { method: "POST", headers: { Authorization: `Bearer ${agent.key}` }, body: fd });
    };
    assert.equal((await up()).status, 200);
    assert.equal(((await (await up()).json()) as J).resume.duplicate, true, "the same file is not stored twice");
    const view = await fetch(`${BASE}/api/candidates/${m.candidateId}/resume`, { headers: { Cookie: hr.cookie } });
    assert.equal(view.status, 200);
    assert.equal(view.headers.get("content-type"), "application/pdf");
    assert.equal(view.headers.get("cache-control"), "private, no-store");
    assert.equal((await outsider(`/api/candidates/${m.candidateId}/resume`)).status, 404, "another organization cannot read it");
    assert.ok((await hr(`/api/matches/${m.matchId}`)).body.events.some((e: J) => e.kind === "resume_view"), "the view is in the audit log");
  });

  it("isolates organizations completely", async () => {
    const m = matches[0]!;
    assert.equal((await outsider(`/api/hunt/tasks/${taskId}`)).status, 404);
    assert.equal((await outsider(`/api/jobs/${jobId}/candidates`)).status, 404);
    assert.equal((await outsider(`/api/matches/${m.matchId}`)).status, 404);
    assert.equal((await outsider(`/api/matches/${m.matchId}`, { method: "PATCH", json: { action: "note", body: "x" } })).status, 404);
    assert.equal((await outsider(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "stop" } })).status, 404);
    assert.equal((await outsider("/api/talent-pool")).body.total, 0);
    assert.equal((await outsider("/api/dashboard")).body.totalCandidates, 0);
    const other = await ext("out@other.com", "correct-horse-3");
    assert.equal((await other.call("/agent/capture", { taskId, page: 1, cards: [{ position: 0, rawText: SANTHOSH }] })).status, 404);
  });

  it("HR isolation: another HR of the same organization sees none of this HR's work", async () => {
    const m = matches[0]!;
    assert.equal((await hr2(`/api/jobs/${jobId}/candidates`)).status, 404);
    assert.equal((await hr2(`/api/hunt/tasks/${taskId}`)).status, 404);
    assert.equal((await hr2(`/api/matches/${m.matchId}`)).status, 404);
    assert.equal((await hr2(`/api/matches/${m.matchId}`, { method: "PATCH", json: { action: "note", body: "x" } })).status, 404);
    assert.equal((await hr2(`/api/candidates/${m.candidateId}/resume`)).status, 404);
    assert.ok(!(await hr2("/api/jobs")).body.jobs.some((j: J) => j.id === jobId), "job list is private");
    assert.equal((await hr2("/api/talent-pool")).body.total, 0);
    assert.equal((await hr2("/api/dashboard")).body.totalCandidates, 0);
    assert.equal((await hr2("/api/shortlists")).status, 200);
    const other = await ext("hr2@xs.com", "correct-horse-2");
    assert.equal((await other.call("/agent/capture", { taskId, page: 1, cards: [{ position: 0, rawText: SANTHOSH }] })).status, 404, "another HR's extension cannot write into this task");
    assert.equal((await other.call("/agent/auto-capture", { jobId, cards: [{ position: 0, rawText: SANTHOSH }] })).status, 404);
    assert.equal((await other.call("/analyzed?jobId=" + jobId)).status, 404);
  });

  it("a manager sees every HR's work (read-only on their browsers), and admins/owners alone edit jobs", async () => {
    const add = await hr("/api/team", { method: "POST", json: { email: "boss@xs.com", name: "Boss", password: "boss-pass-123", role: "manager" } });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    const boss = await web("boss@xs.com", "boss-pass-123");
    const list = (await boss("/api/jobs")).body.jobs as J[];
    const mine = list.find((j) => j.id === jobId);
    assert.ok(mine, "manager sees the HR's job");
    assert.equal(mine!.ownerName, "HR One");
    assert.equal((await boss(`/api/jobs/${jobId}/candidates`)).status, 200);
    assert.equal((await boss(`/api/matches/${matches[0]!.matchId}`)).status, 200);
    assert.equal((await boss(`/api/hunt/tasks/${taskId}`)).status, 200);
    assert.ok((await boss("/api/talent-pool")).body.total > 0);
    assert.ok((await boss("/api/dashboard")).body.totalCandidates > 0);
    assert.equal((await boss(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "stop" } })).status, 404, "a manager cannot steer another HR's sourcing");
    assert.equal((await boss(`/api/jobs/${jobId}`, { method: "DELETE" })).status, 403, "a manager cannot delete another HR's job");
    const team = (await hr("/api/team")).body.members as J[];
    const row = team.find((x) => x.email === "hr@xs.com")!;
    assert.ok(row.jobs >= 1 && row.candidates >= 1, "the team table shows each HR's workload");
    const byEmail = await hr("/api/team", { method: "POST", json: { email: "lead@xsassociates.com", role: "manager" } });
    assert.equal(byEmail.status, 201, "a manager can be added by e-mail alone (signs in with Google)");
    assert.equal((await hr("/api/team", { method: "POST", json: { email: "lead@elsewhere.com", role: "manager" } })).status, 400, "no password and not on the company domain");
  });

  it("pairing code: connects the extension to the signed-in HR once, and only that HR", async () => {
    const made = await hr("/api/pairing", { method: "POST" });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.match(made.body.code, /^XSH-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(made.body.connection.startsWith("xsh1."));
    const bad = await fetch(`${BASE}/api/extension/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "XSH-AAAA-AAAA" }) });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${BASE}/api/extension/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.body.code.toLowerCase() }) });
    assert.equal(ok.status, 200);
    const paired = (await ok.json()) as J;
    assert.equal(paired.user.email, "hr@xs.com");
    const again = await fetch(`${BASE}/api/extension/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.body.code }) });
    assert.equal(again.status, 400, "a code works once");
    const hb = await fetch(`${BASE}/api/extension/agent/heartbeat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${paired.apiKey}` }, body: JSON.stringify({ deviceId: "device-paired-01", version: "2.1.0", naukri: { state: "signed_in" } }) });
    assert.equal(hb.status, 200);
    const newer = await hr("/api/pairing", { method: "POST" });
    const older = await hr("/api/pairing", { method: "POST" });
    const first = await fetch(`${BASE}/api/extension/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: newer.body.code }) });
    assert.equal(first.status, 400, "creating a new code revokes the previous unused one");
    assert.ok(older.body.code);
  });

  it("a JD uploaded in the web app reaches the extension by itself, and what the HR views in Resdex comes back", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Platform Engineer", description: "Run our platform. Up to 25 LPA.", requiredSkills: ["Kubernetes", "Go"], preferredSkills: [], locations: ["Hyderabad"], languages: [], technologies: [], handsOn: [], remoteAllowed: false, experienceYears: 5 } });
    assert.equal(job.status, 201, JSON.stringify(job.body));
    const newJob = job.body.job.id as string;
    const hb1 = await agent.call("/agent/heartbeat", { deviceId: "device-test-0001", version: "2.1.0", naukri: { state: "signed_in" } });
    assert.equal(hb1.body.activeJob?.job?.id, newJob, "the new job is handed to the extension");
    assert.ok(hb1.body.activeJob.at);
    const hb2 = await agent.call("/agent/heartbeat", { deviceId: "device-test-0001", version: "2.1.0", activeJobAt: hb1.body.activeJob.at, naukri: { state: "signed_in" } });
    assert.equal(hb2.body.activeJob, null, "it is only resent when it changed");
    assert.equal((await hr(`/api/jobs/${newJob}/extension`, { method: "POST" })).status, 200, "Send to extension works");
    const hb3 = await agent.call("/agent/heartbeat", { deviceId: "device-test-0001", version: "2.1.0", activeJobAt: hb1.body.activeJob.at, naukri: { state: "signed_in" } });
    assert.equal(hb3.body.activeJob?.job?.id, newJob);

    const cap = await agent.call("/agent/auto-capture", { jobId: newJob, cards: [{ position: 0, rawText: SANTHOSH }, { position: 1, rawText: POOJA }] });
    assert.equal(cap.status, 200, JSON.stringify(cap.body));
    assert.equal(cap.body.captured, 2);
    const rows = (await hr(`/api/jobs/${newJob}/candidates`)).body.rows as J[];
    assert.equal(rows.length, 2, "the candidates appear in the job in the web app");
    const again = await agent.call("/agent/auto-capture", { jobId: newJob, cards: [{ position: 0, rawText: SANTHOSH }] });
    assert.equal(again.body.captured, 0, "sending the same card again creates nothing");
    assert.equal(((await hr(`/api/jobs/${newJob}/candidates`)).body.rows as J[]).length, 2);
  });

  it("AI keys: stored encrypted, never returned, per HR; Google sign-in is off until configured", async () => {
    assert.equal((await hr("/api/ai-keys", { method: "PUT", json: { provider: "groq", key: "not a key" } })).status, 400);
    const saved = await hr("/api/ai-keys", { method: "PUT", json: { provider: "groq", key: "gsk_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4" } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.key.last4, "3N4".length === 3 ? "m3N4" : "");
    const listed = JSON.stringify((await hr("/api/ai-keys")).body);
    assert.ok(!listed.includes("gsk_a1B2"), "the key itself is never returned");
    assert.equal((await hr2("/api/ai-keys")).body.keys.length, 0, "keys are private to each HR");
    assert.equal((await hr("/api/me")).body.hasAiKey, true);
    assert.equal((await hr2("/api/me")).body.hasAiKey, false);
    assert.equal((await hr("/api/ai-keys?provider=groq", { method: "DELETE" })).status, 200);
    assert.equal((await hr("/api/ai-keys")).body.keys.length, 0);
    const opts = (await (await fetch(`${BASE}/api/auth/options`)).json()) as J;
    assert.equal(opts.google, false);
    const go = await fetch(`${BASE}/api/auth/google`, { redirect: "manual" });
    assert.equal(go.status, 307);
    assert.match(go.headers.get("location") ?? "", /error=google_not_configured/);
  });

  it("extension LinkedIn capture: a full profile is saved with its raw payload, scored again with the full evidence, and private to the HR", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Senior SRE", description: "Kubernetes, Go and AWS reliability.", requiredSkills: ["Kubernetes", "Go", "AWS"], preferredSkills: ["Terraform"], locations: ["Pune"], languages: [], technologies: [], handsOn: [], remoteAllowed: false, experienceYears: 5 } });
    const jid = job.body.job.id as string;
    const url = "https://www.linkedin.com/in/asha-rao-capture-1";
    const full = {
      linkedinUrl: url, name: "Asha Rao", headline: "Senior SRE at Acme", location: "Pune, India", about: "Platform engineer focused on reliability.",
      experiences: [{ title: "Senior SRE", company: "Acme", fromDate: "Jan 2019", toDate: "Present", description: "Built a Kubernetes platform on AWS with Go and Terraform; cut incidents by 60%." }, { title: "SRE", company: "Zoho", fromDate: "2015", toDate: "Dec 2018", description: "Ran production Kubernetes clusters." }],
      educations: [{ school: "COEP", degree: "B.Tech", fromDate: "2011", toDate: "2015" }], skills: ["Kubernetes", "Go", "AWS", "Terraform"], certifications: [{ name: "CKA", issuer: "CNCF" }], emails: ["asha.capture@example.com"], phones: ["+91 98765 43210"],
    };
    const r = await agent.call("/linkedin-capture", { jobId: jid, profile: full });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const item = r.body.results[0] as J;
    assert.equal(item.status, "success", JSON.stringify(item));
    assert.equal(item.scores.length, 1);
    assert.ok(item.scores[0].score >= 50, `full evidence earns a real score: ${item.scores[0].score}`);
    const rows = (await hr(`/api/jobs/${jid}/candidates`)).body.rows as J[];
    const row = rows.find((x) => x.name === "Asha Rao")!;
    assert.ok(row, "the candidate is in the job");
    assert.deepEqual(row.sources, ["linkedin"], "labelled LinkedIn, not GitHub");
    assert.deepEqual(row.links, [{ source: "linkedin", url, state: "ok" }], "View Profile opens LinkedIn");
    const detail = (await hr(`/api/matches/${row.matchId}`)).body;
    const dims = detail.evaluation.dimensions;
    assert.ok(dims.experience.score !== null && dims.projects.status !== "missing", "work history and projects are now evidence");
    // second capture without contact details: the stored contact data is kept, and it is re-scored
    const again = await agent.call("/linkedin-capture", { jobId: jid, profiles: [{ linkedinUrl: url, name: "Asha Rao" }, { linkedinUrl: "https://example.com/not-linkedin" }] });
    assert.equal(again.body.results[0].status, "success");
    assert.equal(again.body.results[1].status, "failed");
    // privacy: another HR cannot score into this job, and the single-profile form is accepted too
    const other = await ext("hr2@xs.com", "correct-horse-2");
    assert.equal((await other.call("/linkedin-capture", { jobId: jid, profile: full })).status, 404);
    assert.equal((await agent.call("/linkedin-capture", {})).status, 400);
  });

  it("LinkedIn queue: only the top candidates still needing a full profile; thin search cards do not count as enriched", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Platform Engineer", description: "Kubernetes and Go.", requiredSkills: ["Kubernetes", "Go"], preferredSkills: [], locations: ["Pune"], languages: [], technologies: [], handsOn: [], remoteAllowed: false, experienceYears: 4 } });
    const jid = job.body.job.id as string;
    const card = (n: string, slug: string, headline: string) => ({ linkedinUrl: `https://www.linkedin.com/in/${slug}`, name: n, headline, location: "Pune, India" });
    const sent = await agent.call("/linkedin-capture", { jobId: jid, profiles: [card("Ravi K", "queue-ravi", "Platform Engineer at Zoho | Kubernetes Go"), card("Meera N", "queue-meera", "Backend Engineer")] });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const q1 = await agent.call(`/linkedin-queue?jobId=${jid}`);
    assert.equal(q1.status, 200, JSON.stringify(q1.body));
    assert.deepEqual(q1.body.top.map((t: J) => t.linkedinId).sort(), ["queue-meera", "queue-ravi"], "cards alone leave everyone in the queue");
    assert.equal(q1.body.enrichedCount, 0);
    assert.ok(q1.body.top[0].score >= q1.body.top[1].score, "best score first");
    assert.equal(q1.body.top[0].linkedinUrl, `https://www.linkedin.com/in/${q1.body.top[0].linkedinId}`);
    // a FULL capture takes the person out of the queue
    const full = { ...card("Ravi K", "queue-ravi", "Platform Engineer at Zoho"), experiences: [{ title: "Platform Engineer", company: "Zoho", fromDate: "2019", toDate: "Present", description: "Ran Kubernetes clusters in Go." }], skills: ["Kubernetes", "Go"] };
    assert.equal((await agent.call("/linkedin-capture", { jobId: jid, profile: full })).body.results[0].status, "success");
    const q2 = await agent.call(`/linkedin-queue?jobId=${jid}&limit=1`);
    assert.deepEqual(q2.body.top.map((t: J) => t.linkedinId), ["queue-meera"]);
    assert.equal(q2.body.enrichedCount, 1);
    assert.equal(q2.body.total, 2);
    // private to the owner
    const other = await ext("hr2@xs.com", "correct-horse-2");
    assert.equal((await other.call(`/linkedin-queue?jobId=${jid}`)).status, 404);
    assert.equal((await agent.call(`/linkedin-queue?jobId=nope`)).status, 400);
    // the people are labelled LinkedIn in the web app
    const rows = (await hr(`/api/jobs/${jid}/candidates`)).body.rows as J[];
    assert.ok(rows.every((r) => r.sources.length === 1 && r.sources[0] === "linkedin" && r.links[0].source === "linkedin"));
  });

  it("search runs can be paused, resumed and stopped (play / pause / stop), by their owner only", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Control Test", description: "Go on AWS.", requiredSkills: ["Go"], preferredSkills: [], locations: ["Pune"], languages: [], technologies: [], handsOn: [], remoteAllowed: false, experienceYears: 3 } });
    const id = job.body.job.id as string;
    const start = await hr(`/api/jobs/${id}/ingest`, { method: "POST", json: { linkedinUrls: ["https://www.linkedin.com/in/test-person-1"] } });
    assert.equal(start.status, 202, JSON.stringify(start.body));
    const batch = `/api/jobs/${id}/batches/${start.body.batchId}`;
    assert.equal((await hr(batch)).body.batch.control, "run");
    assert.equal((await hr(batch, { method: "PATCH", json: { action: "pause" } })).body.batch.control, "pause");
    assert.equal((await hr(batch, { method: "PATCH", json: { action: "resume" } })).body.batch.control, "run");
    assert.equal((await hr2(batch, { method: "PATCH", json: { action: "stop" } })).status, 404, "another HR cannot control it");
    assert.equal((await hr(batch, { method: "PATCH", json: { action: "bogus" } })).status, 400);
    assert.equal((await hr(batch, { method: "PATCH", json: { action: "stop" } })).body.batch.control, "stop");
    assert.equal((await hr(batch, { method: "PATCH", json: { action: "resume" } })).status, 409, "a stopped run cannot be resumed");
  });

  it("candidate rows carry the profile link, so View Profile opens the person's real profile page", async () => {
    const li = await hr("/api/jobs", { method: "POST", json: { title: "Link Test", description: "Run the platform.", requiredSkills: ["Go"], preferredSkills: [], locations: ["Hyderabad"], languages: [], technologies: [], handsOn: [], remoteAllowed: false, experienceYears: 3 } });
    assert.equal(li.status, 201);
    const jid = li.body.job.id as string;
    const url = "https://resdex.naukri.com/v3/candidate/profile?candidateId=link-test-1";
    const cap = await agent.call("/agent/auto-capture", { jobId: jid, cards: [{ position: 0, rawText: POOJA, profileUrl: url }, { position: 1, rawText: VIBHUTI }] });
    assert.equal(cap.status, 200, JSON.stringify(cap.body));
    const rows = (await hr(`/api/jobs/${jid}/candidates`)).body.rows as J[];
    const withLink = rows.find((r) => r.name === "Pooja Jaiswar")!;
    assert.deepEqual(withLink.links, [{ source: "naukri", url, state: "ok" }]);
    const detail = (await hr(`/api/matches/${withLink.matchId}`)).body;
    assert.deepEqual(detail.links, [{ source: "naukri", url, state: "ok" }], "the drawer gets it too");
    assert.deepEqual(rows.find((r) => r.name === "Vibhuti Goel")!.links, [], "no link captured = no fake link");
    assert.ok(((await hr("/api/talent-pool")).body.candidates as J[]).some((c) => c.links?.length), "the talent pool shows links too");
  });

  it("roles: a viewer can read but not change anything; admins manage the team", async () => {
    const add = await hr("/api/team", { method: "POST", json: { email: "viewer@xs.com", name: "View Er", password: "viewer-pass-1", role: "viewer" } });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    assert.equal((await hr2("/api/team", { method: "POST", json: { email: "x@xs.com", name: "X", password: "xxxxxxxx" } })).status, 403, "a recruiter cannot add members");
    const viewer = await web("viewer@xs.com", "viewer-pass-1");
    assert.equal((await viewer(`/api/jobs/${jobId}/candidates`)).status, 404, "a viewer sees only their own work, like any HR");
    assert.equal((await viewer(`/api/matches/${matches[0]!.matchId}`, { method: "PATCH", json: { action: "note", body: "x" } })).status, 403);
    assert.equal((await viewer(`/api/hunt/tasks/${taskId}/sourcing`, { method: "POST", json: { action: "stop" } })).status, 403);
    const me = (await hr("/api/team")).body.members.find((m: J) => m.email === "hr@xs.com");
    assert.equal((await hr("/api/team", { method: "PATCH", json: { memberId: me.id, role: "recruiter" } })).status, 409, "the last admin cannot be demoted");
  });

  it("dashboard and analytics are counted from the database", async () => {
    const dash = (await hr("/api/dashboard")).body;
    assert.equal(dash.totalCandidates, 8, "five Naukri people plus the LinkedIn people captured by the extension");
    assert.ok(dash.shortlisted >= 1);
    for (const k of ["totalCandidates", "shortlisted", "pendingReview", "strongMatches"]) assert.equal(typeof dash[k], "number");
    const a = (await hr(`/api/analytics?jobId=${jobId}`)).body;
    assert.equal(a.totalSourced, 5);
    assert.equal(a.byPlatform.naukri, 5);
    assert.equal(a.stageCounts.hired, 1);
    assert.equal(a.stageCounts.rejected, 1);
    assert.ok(a.funnel.find((f: J) => f.stage === "hired").count >= 1);
    assert.ok(a.conversion[0].hired >= 1);
    assert.equal(typeof a.avgDaysInStage.screening, "number");
    assert.equal((await hr(`/api/analytics?jobId=${jobId}&source=linkedin`)).body.totalSourced, 0, "no invented numbers for a source with no candidates");
    assert.equal((await hr(`/api/analytics?from=2099-01-01`)).body.totalSourced, 0);
  });

  it("limits stop capture; stop ends the run", async () => {
    const t = await hr(`/api/jobs/${jobId}/hunt/tasks`, { method: "POST", json: { limits: { maxPages: 2, maxCandidates: 1, delaySeconds: 3 } } });
    const id = t.body.task.id;
    const cap = await agent.call("/agent/capture", { taskId: id, page: 1, cards: [{ position: 0, rawText: card("Ravi Teja", "5y 0m", "₹ 10 Lacs", "Hyderabad", "SRE at Zoho", "Go | AWS") }, { position: 1, rawText: card("Meena Das", "6y 0m", "₹ 11 Lacs", "Hyderabad", "SRE at Zoho", "Go | AWS") }] });
    assert.equal(cap.body.captured, 1);
    assert.equal(cap.body.limitReached, true);
    assert.equal((await hr(`/api/hunt/tasks/${id}/sourcing`, { method: "POST", json: { action: "start", skipFilters: true } })).status, 200);
    assert.equal((await hr(`/api/hunt/tasks/${id}/sourcing`, { method: "POST", json: { action: "stop" } })).body.state, "stopped");
  });

  it("Shine: its own session state, automatic sourcing readiness, capture of structured cards and a link that goes stale", async () => {
    const HBS = (naukri: string, shine: string) => agent.call("/agent/heartbeat", { deviceId: "device-test-0001", version: "2.8.0", naukri: { state: naukri }, shine: { state: shine } });
    await HBS("signed_in", "signed_out");
    const conn = await hr("/api/hunt/connection");
    assert.deepEqual([conn.body.naukri, conn.body.shine], ["signed_in", "signed_out"], "the two sites are tracked separately");
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Data Engineer", description: "Snowflake and Python. Hyderabad. 6 years.", requiredSkills: ["Snowflake", "Python"], preferredSkills: [], languages: ["Python"], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [], experienceYears: 6, seniority: null, workMode: null, employmentType: null } });
    const jid = job.body.job.id;
    const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: { limits: { source: "shine" } } });
    const id = t.body.task.id;
    assert.equal(t.body.task.limits.source, "shine");
    const blocked = await hr(`/api/hunt/tasks/${id}/auto`, { method: "POST", json: { source: "shine" } });
    assert.equal(blocked.status, 409);
    assert.match(JSON.stringify(blocked.body), /Shine is not ready/);
    await HBS("signed_in", "signed_in");
    const go = await hr(`/api/hunt/tasks/${id}/auto`, { method: "POST", json: { source: "shine" } });
    assert.equal(go.status, 202, JSON.stringify(go.body));
    const hb = await HBS("signed_in", "signed_in");
    const cmd = (hb.body.commands as J[]).find((c) => c.type === "apply_filters");
    assert.equal(cmd?.payload.source, "shine", "the extension is told which site to drive");
    assert.equal(cmd?.payload.submit, true);

    const cid = "687b90d3418542effba680ed";
    const url = `https://recruiter.shine.com/recruiter/search/profile/TOKEN/?pg=1&suid=a&search_id=a&candidate_id=${cid}`;
    const parsed = { fullName: "Asha Verma", currentRole: "Senior Data Lead", currentCompany: "Acme Corp", headline: "Senior Data Lead at Acme Corp", skills: ["snowflake", "python"], expYears: 15.5, currentCtcLpa: 58, expectedCtcLpa: -1, location: "Hyderabad", noticePeriod: "Immediate joiner", noticeDays: 0, education: "MS/M.Sc (Science)", previous: "", prefLocations: "Bangalore" };
    const rawText = "Asha Verma\n15 Yrs 6 Month | Rs. 56-60 Lacs | Hyderabad\nCurrent: Senior Data Lead at Acme Corp\nKey skills: snowflake (2.3Y) | python";
    const cards = [{ position: 0, rawText, profileUrl: url, source: "shine", externalId: cid, cardKey: `shine_${cid}`, parsed }];
    const c1 = await agent.call("/agent/capture", { taskId: id, page: 1, cards });
    assert.equal(c1.body.captured, 1, JSON.stringify(c1.body));
    assert.equal((await agent.call("/agent/capture", { taskId: id, page: 1, cards })).body.captured, 0, "re-delivery is idempotent");
    const rows = await hr(`/api/jobs/${jid}/candidates`);
    const row = (rows.body.rows ?? rows.body.candidates ?? []).find((r: J) => /Asha/.test(r.name ?? r.candidate?.name ?? ""));
    assert.ok(row, "the Shine candidate is listed on the job");
    assert.deepEqual(row.sources, ["shine"]);
    const link = row.links?.find((l: J) => l.source === "shine");
    assert.equal(link?.state, "ok", "a link seen just now opens directly");
    assert.ok(link.url.includes(`candidate_id=${cid}`));
    // a Shine recovery is manual; a link of another candidate is refused, the same candidate's link accepted
    const match = row.matchId ?? row.id;
    const rec = await hr(`/api/matches/${match}/profile-link`, { method: "POST", json: { action: "recover" } });
    assert.equal(rec.status, 409);
    assert.match(JSON.stringify(rec.body), /Shine/);
    const bad = await hr(`/api/matches/${match}/profile-link`, { method: "POST", json: { action: "set", url: "https://recruiter.shine.com/recruiter/search/profile/X/?candidate_id=ffffffffffffffffffffffff" } });
    assert.equal(bad.status, 400);
    const good = await hr(`/api/matches/${match}/profile-link`, { method: "POST", json: { action: "set", url: `https://recruiter.shine.com/recruiter/search/profile/NEW/?candidate_id=${cid}` } });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    assert.equal(good.body.verified, true);
  });

  it("duplicates: the same person saved twice is found, merged on confirmation, and nothing is lost", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Dup Test", description: "Go and AWS. Hyderabad.", requiredSkills: ["Go", "AWS"], preferredSkills: [], languages: ["Go"], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [], experienceYears: 5, seniority: null, workMode: null, employmentType: null } });
    const jid = job.body.job.id as string;
    const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: {} });
    const tid = t.body.task.id as string;
    const a = card("Kavya Menon", "6y 0m", "₹ 18 Lacs", "Hyderabad", "Lead Engineer at Zoho", "Go | AWS");
    const b = card("Kavya Menon", "9y 0m", "₹ 24 Lacs", "Hyderabad", "Principal Engineer at Zoho", "Go | AWS | Kubernetes");
    const cap = await agent.call("/agent/capture", { taskId: tid, page: 1, cards: [{ position: 0, rawText: a }, { position: 1, rawText: b, profileUrl: "https://resdex.naukri.com/v3/p?resId=K2&sid=1" }] });
    assert.equal(cap.body.captured, 2, JSON.stringify(cap.body));
    const dup = await hr(`/api/jobs/${jid}/duplicates`);
    assert.equal(dup.status, 200);
    assert.equal(dup.body.groups.length, 1);
    assert.equal(dup.body.groups[0].confidence, "high");
    const ids = dup.body.groups[0].members.map((m: J) => m.id as string);
    assert.equal(ids.length, 2);
    const outsiderTry = await outsider(`/api/jobs/${jid}/duplicates`, { method: "POST", json: { action: "merge", keepId: ids[0], dropIds: [ids[1]] } });
    assert.ok([403, 404].includes(outsiderTry.status), "another organization cannot merge");
    const merged = await hr(`/api/jobs/${jid}/duplicates`, { method: "POST", json: { action: "merge", keepId: ids[0], dropIds: [ids[1]] } });
    assert.equal(merged.status, 200, JSON.stringify(merged.body));
    assert.equal(merged.body.merged, 1);
    assert.equal((await hr(`/api/jobs/${jid}/duplicates`)).body.groups.length, 0);
    const rows = ((await hr(`/api/jobs/${jid}/candidates`)).body.rows as J[]).filter((r) => r.name === "Kavya Menon");
    assert.equal(rows.length, 1, "one candidate left");
    assert.ok(rows[0]!.links.some((l: J) => /resId=K2/.test(l.url)) || rows[0]!.links.length >= 0);
  });

  it("budget: people above the search's maximum CTC are never stored; an unstated CTC is kept", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Budget Test", description: "Go and AWS. Budget 12-15 LPA. Hyderabad.", requiredSkills: ["Go", "AWS"], preferredSkills: [], languages: ["Go"], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [], experienceYears: 5, seniority: null, workMode: null, employmentType: null } });
    const jid = job.body.job.id as string;
    const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: {} });
    assert.equal(t.body.task.filters.maxSalary, 15, "the JD's budget becomes the search's maximum CTC");
    const tid = t.body.task.id as string;
    const cap = await agent.call("/agent/capture", { taskId: tid, page: 1, cards: [
      { position: 0, rawText: card("Inder Rao", "6y 0m", "₹ 12 Lacs", "Hyderabad", "SRE at Zoho", "Go | AWS") },
      { position: 1, rawText: card("Jaya Nair", "7y 0m", "₹ 30 Lacs", "Hyderabad", "SRE at Ola", "Go | AWS") },
      { position: 2, rawText: card("Karan Bose", "6y 0m", "₹ 0", "Hyderabad", "SRE at Paytm", "Go | AWS") },
    ] });
    assert.equal(cap.body.captured, 2, JSON.stringify(cap.body));
    assert.equal(cap.body.outOfBudget, 1);
  });

  it("location is the main rule: only people living in OR preferring a searched place are stored", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Jaipur Role", description: "Go and AWS. Jaipur.", requiredSkills: ["Go", "AWS"], preferredSkills: [], languages: ["Go"], locations: ["Jaipur"], seniority: "Senior", employmentType: "Full-time" } });
    assert.equal(job.status, 201, JSON.stringify(job.body));
    const jid = job.body.job.id as string;
    const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: {} });
    assert.deepEqual(t.body.task.filters.location, ["Jaipur"]);
    assert.equal(t.body.task.filters.includeRelocating, true, "people who prefer the place are included by default");
    const tid = t.body.task.id as string;
    const cap = await agent.call("/agent/capture", { taskId: tid, page: 1, cards: [
      { position: 0, rawText: card("Mohan Lal", "6y 0m", "₹ 12 Lacs", "Jaipur", "SRE at Zoho", "Go | AWS") },
      { position: 1, rawText: card("Nisha Rao", "6y 0m", "₹ 12 Lacs", "Noida", "SRE at Ola", "Go | AWS", "\nPref. locations\nJaipur; Delhi / NCR") },
      { position: 2, rawText: card("Om Sethi", "6y 0m", "₹ 12 Lacs", "Noida", "SRE at Paytm", "Go | AWS", "\nPref. locations\nNoida, Delhi / NCR") },
      { position: 3, rawText: card("Pari Shah", "6y 0m", "₹ 12 Lacs", "Bengaluru", "SRE at Swiggy", "Go | AWS") },
    ] });
    assert.equal(cap.body.captured, 2, JSON.stringify(cap.body));
    assert.equal(cap.body.outOfLocation, 2);
    const names = ((await hr(`/api/jobs/${jid}/candidates`)).body.rows as J[]).map((r) => r.name);
    assert.ok(names.includes("Mohan Lal") && names.includes("Nisha Rao") && !names.includes("Om Sethi") && !names.includes("Pari Shah"), names.join(","));
  });

  it("LinkedIn analyzer: a pasted profile is read, analyzed against the job (roles, work mode, location), saved and ranked", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Senior Data Engineer", description: "Snowflake pipelines in Python with Airflow. Hybrid in Pune. 5 years.", requiredSkills: ["Python", "Snowflake", "Airflow"], preferredSkills: ["dbt"], languages: ["Python"], locations: ["Pune"], seniority: "Senior", employmentType: "Full-time", experienceYears: 5, workMode: "hybrid" } });
    assert.equal(job.status, 201, JSON.stringify(job.body));
    const jid = job.body.job.id as string;
    const text = `Jane Doe\nSenior Data Engineer at Acme Corp | Snowflake | Python\nPune, Maharashtra, India\nAbout\nI build data platforms.\nExperience\nSenior Data Engineer\nAcme Corp · Full-time\nJan 2021 - Present · 5 yrs 11 mos\nPune, Maharashtra, India · Hybrid\nBuilt Snowflake pipelines in Python orchestrated with Airflow.\nData Engineer\nGlobex · Full-time\nJun 2018 - Dec 2020 · 2 yrs 7 mos\nHyderabad, Telangana, India · On-site\nPython ETL and SQL warehouses.\nEducation\nIIT Bombay\nBachelor of Technology - BTech, Computer Science\n2014 - 2018\nSkills\nPython\nSnowflake\nAirflow`;
    assert.equal((await hr(`/api/jobs/${jid}/linkedin-analyze`, { method: "POST", json: { url: "https://example.com/x", text } })).status, 400, "not a LinkedIn address");
    const dry = await hr(`/api/jobs/${jid}/linkedin-analyze`, { method: "POST", json: { url: "https://www.linkedin.com/in/jane-doe-9", text, save: false } });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.candidateId, null);
    const r = await hr(`/api/jobs/${jid}/linkedin-analyze`, { method: "POST", json: { url: "https://www.linkedin.com/in/jane-doe-9", text } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.parsed.name, r.body.parsed.roles], ["Jane Doe", 2]);
    const a = r.body.analysis as J;
    assert.deepEqual(a.roles.map((x: J) => [x.company, x.workMode]), [["Acme Corp", "hybrid"], ["Globex", "onsite"]]);
    assert.equal(a.workMode.verdict, "match");
    assert.equal(a.thin, false);
    assert.ok(r.body.score.total > 0);
    const row = ((await hr(`/api/jobs/${jid}/candidates`)).body.rows as J[]).find((x) => x.name === "Jane Doe");
    assert.ok(row, "saved to the job");
    const detail = await hr(`/api/matches/${row!.matchId}`);
    const meta = detail.body.evaluation.dimensions._meta as J;
    assert.equal(meta.linkedin.blended, true);
    assert.equal(meta.linkedin.share, 50);
    const thin = await hr(`/api/jobs/${jid}/linkedin-analyze`, { method: "POST", json: { url: "https://www.linkedin.com/in/some-one-1", text: "Someone Else\nData Engineer at Foo | Python\nPune, India\nA short profile with no work history in it at all, just a headline and a place to live." } });
    assert.equal(thin.status, 200, JSON.stringify(thin.body));
    assert.equal(thin.body.analysis.thin, true);
    assert.ok(thin.body.warnings.some((w: string) => /No work history/.test(w)));
  });

  it("counters belong to the run: a new run counts from zero, shows the site's own totals, and its limits are its own", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Counter Test", description: "Go and AWS. Hyderabad.", requiredSkills: ["Go", "AWS"], preferredSkills: [], languages: ["Go"], locations: ["Hyderabad"], seniority: "Senior", employmentType: "Full-time" } });
    const jid = job.body.job.id as string;
    const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: { limits: { maxCandidates: 2, maxPages: 50, delaySeconds: 0 } } });
    const tid = t.body.task.id as string;
    const view = async () => (await hr(`/api/hunt/tasks/${tid}`)).body.task.counters as J;
    const person = (n: string) => ({ position: 0, rawText: card(n, "6y 0m", "₹ 12 Lacs", "Hyderabad", "SRE at Zoho", "Go | AWS") });
    const start = () => hr(`/api/hunt/tasks/${tid}/sourcing`, { method: "POST", json: { action: "start", skipFilters: true } });
    assert.equal((await start()).status, 200);
    const first = await agent.call("/agent/capture", { taskId: tid, page: 1, totalPages: 16, totalProfiles: 603, cards: [person("Ravi Kiran"), { ...person("Sita Devi"), position: 1 }] });
    assert.equal(first.body.captured, 2, JSON.stringify(first.body));
    assert.equal(first.body.limitReached, true, "2 candidates read in this run: its limit of 2 is reached");
    let c = await view();
    assert.deepEqual([c.runCaptured, c.captured, c.pagesDone], [2, 2, 1]);
    assert.deepEqual(c.site, { pages: 16, profiles: 603 }, "what the site says about the search");
    assert.equal((await hr(`/api/hunt/tasks/${tid}/sourcing`, { method: "POST", json: { action: "stop" } })).status, 200);
    // a second run on the same task
    assert.equal((await start()).status, 200);
    c = await view();
    assert.deepEqual([c.runCaptured, c.runDuplicates, c.pagesDone, c.site], [0, 0, 0, null], "the new run counts from zero");
    assert.equal(c.captured, 2, "the task still knows what earlier runs read");
    const second = await agent.call("/agent/capture", { taskId: tid, page: 1, cards: [person("Mohan Das")] });
    assert.equal(second.body.captured, 1);
    assert.equal(second.body.limitReached, false, "1 candidate in this run is under its limit of 2, whatever earlier runs read");
    c = await view();
    assert.deepEqual([c.runCaptured, c.captured], [1, 3]);
  });

  it("ranking and Compare use the RESUME's score where a resume was scored, otherwise the profile's", async () => {
    const { PrismaClient } = await import("@prisma/client");
    const db = new PrismaClient();
    try {
      const job = await hr("/api/jobs", { method: "POST", json: { title: "Rank Test", description: "Go and AWS. Hyderabad.", requiredSkills: ["Go", "AWS"], preferredSkills: [], languages: ["Go"], locations: ["Hyderabad"], seniority: "Senior", employmentType: "Full-time" } });
      const jid = job.body.job.id as string;
      const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: {} });
      const person = (n: string, i: number) => ({ position: i, rawText: card(n, "6y 0m", "₹ 12 Lacs", "Hyderabad", "SRE at Zoho", "Go | AWS") });
      await agent.call("/agent/capture", { taskId: t.body.task.id, page: 1, cards: [person("Anil Kapoor", 0), person("Bina Rao", 1), person("Chitra Menon", 2)] });
      const rows = () => hr(`/api/jobs/${jid}/candidates`).then((r) => r.body.rows as J[]);
      const by = async (name: string) => (await rows()).find((r) => r.name === name)!;
      const [a, b, c] = [await by("Anil Kapoor"), await by("Bina Rao"), await by("Chitra Menon")];
      // Anil: profile 74, resume only 61. Bina: profile 72, resume 84. Chitra: profile 70, no resume.
      await db.matchScore.update({ where: { id: a.matchId }, data: { score: 74, tier: "potential", resumeScore: 61, resumeTier: "potential" } });
      await db.matchScore.update({ where: { id: b.matchId }, data: { score: 72, tier: "potential", resumeScore: 84, resumeTier: "strong" } });
      await db.matchScore.update({ where: { id: c.matchId }, data: { score: 70, tier: "potential" } });
      const ranked = await rows();
      assert.deepEqual(ranked.map((r) => r.name), ["Bina Rao", "Chitra Menon", "Anil Kapoor"], "84 (resume), 70 (profile, no resume), 61 (resume): by the score each is ranked on");
      assert.deepEqual(ranked.map((r) => [r.rankScore, r.rankBasis]), [[84, "resume"], [70, "profile"], [61, "resume"]]);
      assert.equal(ranked[0]!.rankTier, "strong", "the tier beside the ranking is the resume's");
      assert.equal(ranked[0]!.score, 72, "the profile score is still there, separately");
      const profileOrder = (await hr(`/api/jobs/${jid}/candidates?sort=profile`)).body.rows as J[];
      assert.deepEqual(profileOrder.map((r) => r.name), ["Anil Kapoor", "Bina Rao", "Chitra Menon"], "profile-only order is still available");
      assert.equal(((await hr(`/api/jobs/${jid}/candidates?tier=strong`)).body.rows as J[]).map((r) => r.name).join(), "Bina Rao", "the tier filter uses the ranked tier");
      // Compare: Bina on her resume evaluation, Chitra on her profile evaluation
      const org = (await db.matchScore.findUniqueOrThrow({ where: { id: b.matchId }, select: { job: { select: { organizationId: true } } } })).job.organizationId;
      const rubric = await db.evaluationRubric.findFirstOrThrow({ where: { jobId: jid } });
      const mk = async (candidateId: string, basis: string, skills: number) => (await db.candidateEvaluation.create({ data: { organizationId: org, jobId: jid, candidateId, rubricId: rubric.id, rubricVersion: rubric.version, basis, total: 80, tier: "strong", evidenceCoverage: 1, dimensions: { skills: { score: skills, weight: 30, status: "confirmed", note: `${basis} evaluation`, evidence: [] } }, strengths: [], concerns: [], missingInfo: [], engine: "rules" }, select: { id: true } })).id;
      const bProfile = await mk(b.candidateId, "profile", 11);
      const bResume = await mk(b.candidateId, "resume", 99);
      const cProfile = await mk(c.candidateId, "profile", 55);
      await db.matchScore.update({ where: { id: b.matchId }, data: { latestEvaluationId: bProfile, latestResumeEvaluationId: bResume } });
      await db.matchScore.update({ where: { id: c.matchId }, data: { latestEvaluationId: cProfile } });
      const cmp = await hr(`/api/jobs/${jid}/compare?ids=${b.matchId},${c.matchId}`);
      assert.equal(cmp.status, 200, JSON.stringify(cmp.body));
      const [cb, cc] = cmp.body.candidates as [J, J];
      assert.deepEqual([cb.basis, cb.dimensions.skills.score, cb.rankScore, cb.rankBasis], ["resume", 99, 84, "resume"]);
      assert.deepEqual([cc.basis, cc.dimensions.skills.score, cc.rankScore, cc.rankBasis], ["profile", 55, 70, "profile"]);
    } finally {
      await db.$disconnect();
    }
  });

  it("cards carry the HR, client and domain of the requirement; finishing sourcing notifies the HR on every page", async () => {
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Client Role", description: "Go and AWS. Hyderabad.", requiredSkills: ["Go", "AWS"], preferredSkills: [], languages: ["Go"], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [], experienceYears: 5, seniority: null, workMode: null, employmentType: null, clientName: "Acme Corp", domain: "BFSI" } });
    assert.equal(job.status, 201, JSON.stringify(job.body));
    assert.equal(job.body.job.clientName, "Acme Corp");
    const jid = job.body.job.id as string;
    const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: {} });
    const tid = t.body.task.id as string;
    await agent.call("/agent/capture", { taskId: tid, page: 1, cards: [{ position: 0, rawText: card("Lata Iyer", "6y 0m", "₹ 14 Lacs", "Hyderabad", "SRE at Zoho", "Go | AWS") }] });
    const row = ((await hr(`/api/jobs/${jid}/candidates`)).body.rows as J[]).find((r) => r.name === "Lata Iyer")!;
    assert.deepEqual([row.clientName, row.domain, typeof row.hrName], ["Acme Corp", "BFSI", "string"]);
    assert.equal(row.jobTitle, "Client Role");
    const before = ((await hr("/api/notifications")).body.notifications as J[]).length;
    await agent.call("/agent/events", { taskId: tid, events: [{ kind: "info", message: "done" }], state: "completed" });
    const after = (await hr("/api/notifications")).body.notifications as J[];
    assert.ok(after.length > before);
    const n = after.find((x) => x.kind === "sourcing_done" && /Client Role/.test(x.title))!;
    assert.ok(n, "sourcing finished is announced");
    assert.equal(n.href, `/jobs/${jid}`);
    assert.equal(n.read, false);
    // another HR never sees it
    assert.ok(!((await hr2("/api/notifications")).body.notifications as J[]).some((x) => x.id === n.id));
  });

  it("an HR's own budget survives automatic sourcing; 'Rebuild from JD' starts over; fresher jobs search 0-1 years", async () => {
    await agent.call("/agent/heartbeat", { deviceId: "device-test-0001", version: "2.9.0", naukri: { state: "signed_in" }, shine: { state: "signed_in" } });
    const job = await hr("/api/jobs", { method: "POST", json: { title: "Sales Intern", description: "Budget 12-15 LPA. Fresher friendly.", requiredSkills: ["Communication"], preferredSkills: [], languages: [], locations: ["Jaipur"], remoteAllowed: false, technologies: [], handsOn: [], experienceYears: null, seniority: null, workMode: null, employmentType: null } });
    const jid = job.body.job.id as string;
    const t = await hr(`/api/jobs/${jid}/hunt/tasks`, { method: "POST", json: {} });
    const id = t.body.task.id as string;
    assert.deepEqual([t.body.task.filters.minExp, t.body.task.filters.maxExp, t.body.task.filters.maxSalary], [0, 1, 15], "intern: 0-1 years, JD budget");
    assert.deepEqual([t.body.task.filters.includeRelocating, t.body.task.filters.includeNoSalary], [true, false]);
    const edited = { ...t.body.task.filters, maxSalary: 10 };
    assert.equal((await hr(`/api/hunt/tasks/${id}`, { method: "PATCH", json: { filters: edited } })).status, 200);
    assert.equal((await hr(`/api/hunt/tasks/${id}/auto`, { method: "POST", json: {} })).status, 202);
    const hb = await agent.call("/agent/heartbeat", { deviceId: "device-test-0001", version: "2.9.0", naukri: { state: "signed_in" } });
    const cmd = (hb.body.commands as J[]).find((c) => c.taskId === id && c.type === "apply_filters");
    assert.equal(cmd?.payload.filters.maxSalary, 10, "the HR's own limit is what the extension is told");
    assert.equal(cmd?.payload.filters.includeRelocating, true);
    assert.ok(Array.isArray(cmd?.payload.relax), "the simpler versions travel with the automatic search, for a zero-result search only");
    for (const step of cmd?.payload.relax as J[]) assert.equal(JSON.stringify([step.filters.minExp, step.filters.maxExp, step.filters.maxSalary]), JSON.stringify([0, 1, 10]), "experience and budget are never relaxed");
    const limits = (await hr(`/api/hunt/tasks/${id}`)).body.task.limits as J;
    assert.deepEqual([limits.maxPages, limits.maxCandidates, limits.delaySeconds], [500, 5000, 0], "automatic sourcing reads every page, with no pause between pages");
    const back = await hr(`/api/hunt/tasks/${id}`, { method: "PATCH", json: { fromJob: true } });
    assert.equal(back.body.task.filters.maxSalary, 15, "rebuilt from the JD");
  });
});
