import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizeResume, mergeTailored, factCheck, keywordCoverage, containsTerm, resumePlainText, normalizeOrder, cleanUrl, skillSupported,
} from '../../public/js/resume-model.js';

const master = normalizeResume(JSON.parse(fs.readFileSync(new URL('../../samples/sample-master.json', import.meta.url), 'utf8')));

test('normalizeResume assigns stable unique ids and maps other-section order by title', () => {
  assert.deepEqual(master.experience.map((e) => e.id), ['exp1', 'exp2', 'exp3', 'exp4', 'exp5']);
  assert.equal(master.other[0].id, 'other1');
  assert.deepEqual(master.sectionOrder.slice(-2), ['other:other1', 'other:other2']);
  // Re-normalising keeps ids.
  assert.deepEqual(normalizeResume(master).experience.map((e) => e.id), master.experience.map((e) => e.id));
});

test('normalizeOrder puts a missing summary first and appends other missing sections', () => {
  const order = normalizeOrder(['experience', 'education'], master);
  assert.equal(order[0], 'summary');
  assert.ok(order.includes('skills') && order.includes('other:other2'));
});

test('mergeTailored never lets the model change locked fields', () => {
  const ai = {
    headline: 'Principal Wizard',
    summary: 'Backend engineer focused on streaming systems.',
    skills: [{ category: 'Core', items: ['Go', 'kafka', 'Rust', 'Kubernetes'] }],
    experience: [
      { id: 'exp1', company: 'FAKE CORP', title: 'CTO', start: '2010', include: true, bullets: ['• Scaled ingestion to 220k events/s with Go on Kubernetes.'] },
      { id: 'exp2', include: false, bullets: ['Cut AWS spend by $180K per year.'] },
      { id: 'nope', include: true, bullets: ['Invented thing'] },
    ],
    projects: [{ id: 'proj1', include: true, bullets: ['Feature flag service; 1.1k GitHub stars.'] }],
    certifications: ['cert2'],
    other: [{ id: 'other1', include: true, items: ['Hackathon winner, Seattle Civic Hack, 2017', 'Made-up award'] }],
    targetCompany: 'Lumen', targetTitle: 'Staff Engineer',
  };
  const { resume, warnings } = mergeTailored(master, ai, { keepAllJobs: true, includeSummary: true, aiHeadline: false });
  const e1 = resume.experience[0];
  assert.equal(e1.company, 'Northwind Analytics');
  assert.equal(e1.title, 'Senior Software Engineer');
  assert.equal(e1.start, 'Mar 2021');
  assert.deepEqual(e1.bullets, ['Scaled ingestion to 220k events/s with Go on Kubernetes.']);
  assert.equal(resume.basics.headline, 'Senior Software Engineer', 'headline stays unless opted in');
  assert.deepEqual(resume.basics, master.basics);
  // keepAllJobs overrides include=false
  assert.ok(!resume.experience[1].hidden);
  // model skipped exp3..exp5 → kept with first two original bullets + warning
  assert.deepEqual(resume.experience[2].bullets, master.experience[2].bullets.slice(0, 2));
  assert.ok(warnings.some((w) => w.type === 'missing'));
  assert.ok(warnings.some((w) => w.type === 'unknown'));
  // skills: Rust is not in the master → dropped; casing restored from master
  assert.deepEqual(resume.skills[0].items, ['Go', 'Kafka', 'Kubernetes']);
  assert.ok(warnings.some((w) => w.type === 'skills' && w.message.includes('Rust')));
  // education fully verbatim
  assert.deepEqual(resume.education, master.education);
  // certifications: only cert2 visible
  assert.equal(resume.certifications.find((c) => c.id === 'cert1').hidden, true);
  assert.ok(!resume.certifications.find((c) => c.id === 'cert2').hidden);
  // other: only verbatim items survive
  assert.deepEqual(resume.other[0].items, ['Hackathon winner, Seattle Civic Hack, 2017']);
  assert.deepEqual(resume.target, { company: 'Lumen', title: 'Staff Engineer' });
});

test('mergeTailored honours include=false when keepAllJobs is off, and the headline opt-in', () => {
  const ai = { headline: 'Backend Engineer · Streaming', experience: master.experience.map((e, i) => ({ id: e.id, include: i < 2, bullets: e.bullets.slice(0, 1) })) };
  const { resume } = mergeTailored(master, ai, { keepAllJobs: false, aiHeadline: true });
  assert.equal(resume.experience[4].hidden, true);
  assert.equal(resume.basics.headline, 'Backend Engineer · Streaming');
});

test('factCheck flags numbers that are not in the same role', () => {
  const { resume } = mergeTailored(master, {
    summary: 'Engineer with 15 years of experience.',
    experience: [
      { id: 'exp1', include: true, bullets: ['Raised throughput from 40k to 220k events per second.', 'Reduced pages by 70%.'] },
      { id: 'exp2', include: true, bullets: ['Reduced AWS spend by $180K per year.', 'Grew coverage to 95%.'] },
    ],
  }, {});
  const { issues, count } = factCheck(master, resume);
  assert.ok(issues.summary?.[0].includes('15'));
  assert.equal(issues['exp:exp1:0'], undefined);
  assert.ok(issues['exp:exp1:1'][0].includes('70'));
  assert.equal(issues['exp:exp2:0'], undefined, '$180K matches 180K');
  assert.ok(issues['exp:exp2:1'][0].includes('95'));
  assert.equal(count, 3);
});

test('containsTerm handles punctuation, plurals, hyphens and aliases', () => {
  assert.ok(containsTerm('Built CI/CD pipelines', 'CI/CD'));
  assert.ok(containsTerm('Wrote C++ and C# code', 'C++'));
  assert.ok(containsTerm('Wrote C++ and C# code', 'C#'));
  assert.ok(!containsTerm('Wrote C code', 'C++'));
  assert.ok(containsTerm('Shipped microservices', 'microservice'));
  assert.ok(containsTerm('change-data-capture pipeline', 'change data capture'));
  assert.ok(containsTerm('Ran workloads on k8s', 'Kubernetes'));
  assert.ok(containsTerm('Node.js services', 'Node.js'));
  assert.ok(!containsTerm('Gopher meetups', 'Go'));
  assert.ok(containsTerm('Services in Go, Python', 'Go'));
});

test('containsTerm knows real-world equivalents without false positives', () => {
  const t = 'Integrated Azure ServiceBus, PubSub, and CosmosDB. Developed microservices in Golang. Designed and optimized RESTful APIs with fault tolerance.';
  assert.ok(containsTerm(t, 'Go'), 'Golang supports Go');
  assert.ok(containsTerm(t, 'Azure Service Bus'));
  assert.ok(containsTerm(t, 'Cosmos DB'));
  assert.ok(containsTerm(t, 'Pub/Sub'));
  assert.ok(containsTerm(t, 'REST APIs'));
  assert.ok(containsTerm('Built fault-tolerant Go microservices', 'Fault tolerance'));
  assert.ok(containsTerm('Shipped OpenTelemetry tracing', 'Open Telemetry'));
  assert.ok(containsTerm('Shipped Open Telemetry tracing', 'OpenTelemetry'));
  assert.ok(!containsTerm('Led go-to-market launches', 'Golang'), 'a stray "go" does not support Golang');
  assert.ok(!containsTerm('Based in Springfield', 'Spring'));
  assert.ok(!containsTerm('Worked to prevent streaming outages', 'Event streaming'));
  assert.ok(!containsTerm('Managed a network team', '.NET'));
});

test('skillSupported accepts combined forms only when every part is backed', () => {
  const t = 'Built microservices in Golang with Node / Express and GraphQL on AWS and Azure.';
  assert.ok(skillSupported(t, 'Go (Golang)'));
  assert.ok(skillSupported(t, 'Node.js / Express'));
  assert.ok(skillSupported(t, 'AWS | Azure'));
  assert.ok(!skillSupported(t, 'AWS (Lambda, S3)'), 'Lambda/S3 never appear');
  assert.ok(!skillSupported(t, 'Kafka'));
  assert.ok(!skillSupported(t, 'GraphQL / Apollo'));
});

test('mergeTailored keeps "Go (Golang)" but drops invented parentheticals', () => {
  const m = normalizeResume({ basics: { name: 'A' }, skills: [{ category: '', items: ['Golang', 'AWS'] }], experience: [{ company: 'X', title: 'Dev', bullets: ['Built services in Golang on AWS.'] }] });
  const { resume, warnings } = mergeTailored(m, { skills: [{ category: 'Core', items: ['Go (Golang)', 'AWS (Lambda)', 'AWS'] }], experience: [{ id: 'exp1', include: true, bullets: ['Built Go services on AWS.'] }] }, {});
  assert.deepEqual(resume.skills[0].items, ['Go (Golang)', 'AWS']);
  assert.ok(warnings.some((w) => w.message.includes('AWS (Lambda)')));
});

test('keywordCoverage classifies covered / available / missing / unverified', () => {
  const { resume } = mergeTailored(master, {
    experience: [{ id: 'exp1', include: true, bullets: ['Built Kafka pipelines and Rust services.'] }],
  }, {});
  const cov = keywordCoverage(['Kafka', 'Terraform', 'PCI DSS', 'Rust', 'kafka'], master, resume);
  const by = Object.fromEntries(cov.rows.map((r) => [r.keyword, r.status]));
  assert.equal(by.Kafka, 'covered');
  assert.equal(by.Terraform, 'covered', 'Terraform still appears in the (unchanged) skills section');
  assert.equal(by['PCI DSS'], 'missing');
  assert.equal(by.Rust, 'unverified');
  assert.equal(cov.total, 4, 'duplicates removed');
});

test('cleanUrl tolerates scheme typos and trailing slashes', () => {
  assert.equal(cleanUrl('https:/www.linkedin.com/in/someone/'), 'linkedin.com/in/someone');
  assert.equal(cleanUrl('HTTPS://github.com/x'), 'github.com/x');
  assert.equal(cleanUrl('example.dev'), 'example.dev');
});

test('resumePlainText respects hidden entries when visibleOnly', () => {
  const r = normalizeResume({ ...master, experience: master.experience.map((e, i) => (i === 0 ? { ...e, hidden: true } : e)) });
  assert.ok(!resumePlainText(r, { visibleOnly: true }).includes('Senior Software Engineer — Northwind'));
  assert.ok(resumePlainText(r).includes('Senior Software Engineer — Northwind'));
});
