// Offline mock "LLM" for local testing (MOCK_LLM=1). Deterministic, never invents facts:
// extraction returns the bundled sample; tailoring picks/truncates bullets by keyword overlap.
import { LENGTHS } from './prompts.js';
import { containsTerm } from '../public/js/resume-model.js';

const KNOWN_TERMS = [
  'Go', 'Python', 'Java', 'TypeScript', 'JavaScript', 'Rust', 'C++', 'SQL', 'PostgreSQL', 'MySQL', 'Redis', 'Kafka', 'gRPC',
  'REST', 'GraphQL', 'Spark', 'Airflow', 'dbt', 'AWS', 'GCP', 'Azure', 'Terraform', 'Docker', 'Kubernetes', 'CI/CD',
  'GitHub Actions', 'Datadog', 'Prometheus', 'Grafana', 'OpenTelemetry', 'React', 'Next.js', 'Node.js', 'microservices',
  'distributed systems', 'event-driven', 'data pipelines', 'change data capture', 'system design', 'mentoring',
  'incident response', 'on-call', 'SLOs', 'observability', 'PCI DSS', 'payments', 'SOC 2', 'HIPAA', 'machine learning',
  'A/B testing', 'Agile', 'code review', 'technical writing',
];

export async function mockGenerate({ mock, progress, signal }) {
  progress?.({ phase: 'thinking' });
  for (let i = 1; i <= 8; i++) {
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 150);
      signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('Aborted')); }, { once: true });
    });
    progress?.({ phase: 'writing', chars: i * 700 });
  }
  if (mock.kind === 'extract') {
    const fs = await import('node:fs/promises');
    return JSON.parse(await fs.readFile(new URL('../samples/sample-master.json', import.meta.url), 'utf8'));
  }
  return tailorHeuristic(mock.master, mock.jd, mock.options);
}

function shorten(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:\s]+$/, '')}.`;
}

function tailorHeuristic(master, jd, options) {
  const L = LENGTHS[options.length] || LENGTHS.standard;
  const keywords = KNOWN_TERMS.filter((k) => containsTerm(jd, k)).slice(0, 22);
  const score = (s) => keywords.reduce((n, k) => n + (containsTerm(s, k) ? 1 : 0), 0);
  const shares = L.pages > 1 ? [7, 5, 4, 2, 1] : options.length === 'tight' ? [4, 2, 2, 1, 0] : [5, 3, 2, 1, 1];
  const experience = master.experience.map((e, i) => {
    const ranked = e.bullets.map((b, idx) => ({ b, s: score(b) * 10 - idx })).sort((x, y) => y.s - x.s);
    const n = Math.min(shares[Math.min(i, shares.length - 1)], ranked.length);
    return { id: e.id, include: true, bullets: ranked.slice(0, n).map((x) => shorten(x.b, L.chars)) };
  });
  const projects = master.projects.map((p) => ({
    id: p.id,
    include: score(`${p.name} ${p.subtitle} ${p.bullets.join(' ')}`) > 0,
    bullets: p.bullets.slice(0, 1).map((b) => shorten(b, L.chars)),
  }));
  const skills = master.skills
    .map((g) => ({ category: g.category, items: [...g.items].sort((a, b) => score(b) - score(a)) }))
    .sort((a, b) => score(b.items.join(' ')) - score(a.items.join(' ')));
  const company = (jd.match(/company\s*:\s*(.+)/i) || [])[1] || '';
  const title = (jd.match(/(?:title|role|position)\s*:\s*(.+)/i) || [])[1] || jd.split('\n').find((l) => l.trim())?.trim().slice(0, 80) || '';
  return {
    targetCompany: company.trim(),
    targetTitle: title.trim(),
    headline: master.basics.headline,
    summary: options.includeSummary ? (master.summary.match(/^.*?[.!?](\s|$)/) || [master.summary])[0].trim() : '',
    skills,
    experience,
    projects,
    certifications: master.certifications.map((c) => c.id),
    other: master.other.map((o) => ({ id: o.id, include: !/interest|hobb/i.test(o.title), items: o.items })),
    jdKeywords: [...keywords, ...(containsTerm(jd, 'Rust') ? [] : ['Rust'])],
    notes: 'Mock run: kept the bullets that mention the most job keywords and trimmed older roles. Connect a real provider for actual rewriting.',
  };
}
