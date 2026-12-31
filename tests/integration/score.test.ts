import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import { analyzeRequest } from '../../src/engine/analyze';
import { loadProfile } from '../../src/profiles/schema';
import fixtures from '../fixtures/requests.json';

const seg = createIntlSegmenter();
const web = loadProfile('website');
const gen = loadProfile('general');
if (!web.ok || !gen.ok) throw new Error('profiles failed');

const generalCases = new Set(['BR-03', 'BR-14', 'BR-15', 'BR-20', 'BR-21', 'BR-28', 'BR-29', 'BR-30']);

describe('Round 2 fixture benchmark (anchors + gap recall)', () => {
  it('scores anchor match rate and essential open topic recall >= 90%', () => {
    let totalTopics = 0;
    let hitTopics = 0;
    let totalAnchors = 0;
    let hitAnchors = 0;

    for (const c of fixtures.cases) {
      const profile = generalCases.has(c.id) ? gen.profile : web.profile;
      const res = analyzeRequest({ source: c.input, revision: 1, profile, segmenter: seg });

      const missingAnchors: string[] = [];
      for (const a of c.anchors) {
        totalAnchors++;
        const matched = res.decisions.some((d) => {
          if (d.finding.kind === 'missing') return false;
          const stateMatch =
            a.state === 'included'
              ? d.finding.kind === 'confirmed' && d.finding.scope === 'included'
              : a.state === 'excluded'
                ? d.finding.kind === 'confirmed' && d.finding.scope === 'excluded'
                : d.finding.kind === 'unclear';
          if (!stateMatch) return false;
          return d.finding.refs.some((r) => {
            const slice = c.input.slice(r.start, r.end).toLowerCase();
            const aq = a.quote.toLowerCase();
            return slice.includes(aq) || aq.includes(slice);
          });
        });
        if (matched) hitAnchors++;
        else missingAnchors.push(`${a.state}:"${a.quote}"`);
      }

      const openDecisions = res.decisions.filter((d) => d.finding.kind === 'missing' || d.finding.kind === 'unclear');
      const missedTopics: string[] = [];
      for (const t of c.essentialOpenTopics) {
        totalTopics++;
        const tLow = t.toLowerCase();
        const ok = openDecisions.some((d) => {
          const { field, subject, phase } = d.finding.topic;
          const combo = `${field}.${subject}.${phase}`.toLowerCase();
          if (tLow === 'menu.provider') return field === 'ownership' && subject === 'menu';
          if (tLow === 'images.provider') return field === 'ownership' && subject === 'images';
          if (tLow === 'launch.date') return field === 'date' && (subject === 'launch' || subject === 'delivery');
          if (tLow === 'delivery.date') return field === 'date';
          if (tLow === 'design.reference') return field === 'design_direction';
          if (tLow === 'acceptance') return field === 'acceptance';
          if (tLow === 'deliverable') return field === 'deliverable';
          if (tLow === 'page.list') return field === 'page_scope';
          if (tLow === 'budget.currency') return field === 'budget' && subject === 'currency';
          if (tLow === 'chat.scope') return combo.includes('chat');
          if (tLow === 'ordering.later') return combo.includes('later') || combo.includes('ordering');
          if (tLow === 'launch.pagecount') return field === 'page_count';
          return combo.includes(tLow);
        });
        if (ok) hitTopics++;
        else missedTopics.push(t);
      }

      if (missingAnchors.length > 0 || missedTopics.length > 0) {
        console.log(`[${c.id}] ${c.name}`);
        if (missingAnchors.length) console.log(`  missed anchors: ${missingAnchors.join(' | ')}`);
        if (missedTopics.length) console.log(`  missed open topics: ${missedTopics.join(', ')}`);
      }
    }

    const anchorPct = (hitAnchors / totalAnchors) * 100;
    const topicPct = (hitTopics / totalTopics) * 100;
    console.log(`Anchors matched: ${hitAnchors}/${totalAnchors} (${anchorPct.toFixed(1)}%)`);
    console.log(`Essential open topics recalled: ${hitTopics}/${totalTopics} (${topicPct.toFixed(1)}%)`);

    expect(topicPct).toBeGreaterThanOrEqual(90);
    expect(anchorPct).toBeGreaterThanOrEqual(90);
  });
});
