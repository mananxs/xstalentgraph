import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { prisma } from "@/server/db";
import { upsertLinkedInCandidates, upsertSerpCandidates } from "./candidateRepository";
import { mapEnrichedProfile } from "@/server/linkedin/profileMapper";

// Needs a database, so it is OPT-IN and only ever runs against a LOCAL one (it writes and deletes a test row):
//   RUN_DB_TESTS=1 DATABASE_URL=postgresql://postgres@localhost:5544/tg npx tsx --test src/server/repositories/candidateRepository.test.ts
// Importing the app's db module may load .env, so the check below is on the final value: never a remote / production database.
const local = /@(localhost|127\.0\.0\.1)(:|\/)/.test(process.env.DATABASE_URL ?? "");
const skip = process.env.RUN_DB_TESTS !== "1" || !local;
const id = `repo-test-${Date.now()}`;

describe("candidate upserts (database)", { skip }, () => {
  after(async () => {
    await prisma.candidate.deleteMany({ where: { linkedinId: id } });
    await prisma.$disconnect();
  });

  it("labels X-ray candidates as LinkedIn (they used to default to GitHub)", async () => {
    const [row] = await upsertSerpCandidates([{ linkedinId: id, linkedinUrl: `https://www.linkedin.com/in/${id}`, name: "Repo Test", headline: "SRE", location: "Pune", profileText: "Headline: SRE", phone: "+919876543210", bio: "SRE" }]);
    const c = await prisma.candidate.findUniqueOrThrow({ where: { id: row!.id }, select: { source: true, primarySource: true, sources: true, phone: true } });
    assert.equal(c.primarySource, "linkedin");
    assert.deepEqual(c.sources, ["linkedin"]);
    assert.equal(c.phone, "+919876543210");
  });

  it("enrichment adds evidence but never erases the stored phone / e-mail / data", async () => {
    await prisma.candidate.update({ where: { linkedinId: id }, data: { emails: ["keep@example.com"], skills: ["Go"], experienceYears: 5 } });
    const thin = mapEnrichedProfile({ linkedinUrl: `https://www.linkedin.com/in/${id}`, name: null, headline: null, experiences: [], skills: [] })!;
    await upsertLinkedInCandidates([{ profile: thin, profileText: "No public profile information available." }]);
    let c = await prisma.candidate.findUniqueOrThrow({ where: { linkedinId: id }, select: { name: true, headline: true, phone: true, phoneNumbers: true, emails: true, skills: true, experienceYears: true, profileText: true, primarySource: true } });
    assert.equal(c.name, "Repo Test", "a null name keeps the old one");
    assert.equal(c.headline, "SRE");
    assert.equal(c.phone, "+919876543210");
    assert.deepEqual(c.phoneNumbers, ["+919876543210"]);
    assert.deepEqual(c.emails, ["keep@example.com"]);
    assert.deepEqual(c.skills, ["Go"], "empty skills keep the stored ones");
    assert.equal(c.experienceYears, 5);
    assert.equal(c.profileText, "Headline: SRE", "a thinner text never replaces a richer one");

    const full = mapEnrichedProfile({ linkedinUrl: `https://www.linkedin.com/in/${id}`, name: "Repo Test", experiences: [{ title: "Staff SRE", company: "Acme", fromDate: "2018", toDate: "Present" }], skills: ["Kubernetes"], emails: ["new@example.com"] })!;
    await upsertLinkedInCandidates([{ profile: full, profileText: "Bio: Staff SRE at Acme. A much longer and richer profile text than before." }]);
    c = await prisma.candidate.findUniqueOrThrow({ where: { linkedinId: id }, select: { name: true, headline: true, phone: true, phoneNumbers: true, emails: true, skills: true, experienceYears: true, profileText: true, primarySource: true } });
    assert.equal(c.headline, "Staff SRE at Acme");
    assert.deepEqual(c.skills, ["Kubernetes"]);
    assert.deepEqual([...c.emails].sort(), ["keep@example.com", "new@example.com"], "e-mails are added to, not replaced");
    assert.equal(c.phone, "+919876543210");
    assert.match(c.profileText ?? "", /much longer/);
    assert.ok((c.experienceYears ?? 0) > 5);
    assert.equal(c.primarySource, "linkedin");
  });
});
