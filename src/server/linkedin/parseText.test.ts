import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseLinkedInText } from "./parseText";

const URL = "https://www.linkedin.com/in/jane-doe-123";

const PDF = `Contact
www.linkedin.com/in/jane-doe-123 (LinkedIn)
Top Skills
Python
Snowflake
Apache Airflow
Languages
English (Native or Bilingual)
Certifications
SnowPro Core Certification
Jane Doe
Senior Data Engineer at Acme Corp
Pune, Maharashtra, India
Summary
I build data platforms for retail.
Experience
Acme Corp
Senior Data Engineer
January 2021 - Present (5 years 11 months)
Pune, Maharashtra, India
Built Snowflake pipelines in Python orchestrated with Airflow.
Reduced warehouse cost by 30%.
Globex
Data Engineer
June 2018 - December 2020 (2 years 7 months)
Hyderabad, Telangana, India
Python ETL and SQL warehouses.
Education
IIT Bombay
Bachelor of Technology - BTech, Computer Science · (2014 - 2018)
Page 1 of 2`;

const WEB = `Jane Doe
Jane Doe
· 3rd
Senior Data Engineer at Acme Corp | Snowflake | Python
Pune, Maharashtra, India · Contact info
500+ connections
Message
More
About
I build data platforms for retail.
…see more
Experience
Senior Data Engineer
Senior Data Engineer
Acme Corp · Full-time
Acme Corp · Full-time
Jan 2021 - Present · 5 yrs 11 mos
Jan 2021 - Present · 5 yrs 11 mos
Pune, Maharashtra, India · Hybrid
Pune, Maharashtra, India · Hybrid
Built Snowflake pipelines in Python orchestrated with Airflow.
Skills: Python · Snowflake · Airflow
Data Engineer
Globex · Full-time
Jun 2018 - Dec 2020 · 2 yrs 7 mos
Hyderabad, Telangana, India · On-site
Python ETL and SQL warehouses.
Education
IIT Bombay
Bachelor of Technology - BTech, Computer Science
2014 - 2018
Licenses & certifications
SnowPro Core Certification
Snowflake
Issued Mar 2022
Skills
Python
Snowflake
Airflow
12 endorsements
Show all 30 skills`;

describe("LinkedIn text parser", () => {
  it("reads LinkedIn's Save-to-PDF export", () => {
    const p = parseLinkedInText(PDF, URL);
    assert.deepEqual([p.name, p.headline, p.location], ["Jane Doe", "Senior Data Engineer at Acme Corp", "Pune, Maharashtra, India"]);
    assert.match(p.about ?? "", /data platforms/);
    assert.equal(p.experiences.length, 2);
    assert.deepEqual([p.experiences[0]!.company, p.experiences[0]!.title, p.experiences[0]!.fromDate, p.experiences[0]!.toDate, p.experiences[0]!.location], ["Acme Corp", "Senior Data Engineer", "January 2021", "Present", "Pune, Maharashtra, India"]);
    assert.match(p.experiences[0]!.description ?? "", /Snowflake pipelines.*cost by 30%/);
    assert.doesNotMatch(p.experiences[0]!.description ?? "", /Globex/);
    assert.deepEqual([p.experiences[1]!.company, p.experiences[1]!.title, p.experiences[1]!.toDate], ["Globex", "Data Engineer", "December 2020"]);
    assert.deepEqual(p.skills.slice(0, 3), ["Python", "Snowflake", "Apache Airflow"]);
    assert.equal(p.educations[0]!.school, "IIT Bombay");
    assert.match(p.educations[0]!.degree ?? "", /Bachelor of Technology/);
  });
  it("reads a page copied from LinkedIn (doubled lines, company · type, work mode after the place)", () => {
    const p = parseLinkedInText(WEB, URL);
    assert.deepEqual([p.name, p.location], ["Jane Doe", "Pune, Maharashtra, India"]);
    assert.match(p.headline ?? "", /Senior Data Engineer at Acme Corp/);
    assert.equal(p.experiences.length, 2);
    assert.deepEqual([p.experiences[0]!.title, p.experiences[0]!.company, p.experiences[0]!.location, p.experiences[0]!.duration], ["Senior Data Engineer", "Acme Corp", "Pune, Maharashtra, India · Hybrid", "5 yrs 11 mos"]);
    assert.deepEqual([p.experiences[1]!.title, p.experiences[1]!.company, p.experiences[1]!.location], ["Data Engineer", "Globex", "Hyderabad, Telangana, India · On-site"]);
    assert.doesNotMatch(p.experiences[0]!.description ?? "", /Globex|Data Engineer$/);
    assert.ok(p.skills.includes("Airflow") && !p.skills.some((s) => /endorsement|Show all/.test(s)));
    assert.equal(p.certifications[0]!.name, "SnowPro Core Certification");
    assert.equal(p.educations[0]!.toDate, "2018");
  });
  it("text with no work history still gives a name and headline (the analysis will say it is provisional)", () => {
    const p = parseLinkedInText("Jane Doe\nData Engineer at Acme | Python\nPune, India\n", URL);
    assert.equal(p.experiences.length, 0);
    assert.equal(p.name, "Jane Doe");
  });
});
