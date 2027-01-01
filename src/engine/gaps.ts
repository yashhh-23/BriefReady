import type { Decision, ReviewProfile } from '../domain/types';

export interface GapContext {
  isSinglePage: boolean;
  isSiteRequest: boolean;
  hasMenu: boolean;
  hasCopy: boolean;
  hasPhotos: boolean;
  hasLogo?: boolean;
  hasFormat?: boolean;
  hasDeliverable: boolean;
  hasFlexibleTiming: boolean;
  hasLowCoverage: boolean;
  /** Pages the client named after a stated count; compared with the count before a page-list gap is raised. */
  pageList?: { stated: number; names: string[] };
}

/**
 * Compare covered topics (both confirmed AND unclear!) against applicable profile fields.
 * A topic that is already mentioned as unclear is NEVER also emitted as missing.
 * Missing fields carry a reason and NO fabricated evidence quotation.
 */
export function detectMissingGaps(
  existingDecisions: Decision[],
  profile: ReviewProfile,
  ctx: GapContext,
  nextId: () => string,
): Decision[] {
  const gaps: Decision[] = [];
  const coveredTopics = new Set<string>();
  const excludedSubjects = new Set<string>();

  for (const d of existingDecisions) {
    const { topic } = d.finding;
    coveredTopics.add(`${topic.field}|${topic.subject}|${topic.phase}`);
    coveredTopics.add(`${topic.field}|${topic.subject}`);
    if (topic.field === 'date') {
      if (topic.subject === 'launch') coveredTopics.add('launch.date');
      if (topic.subject === 'delivery') coveredTopics.add('delivery.date');
      // Asset deadlines (e.g. photos due) do NOT cover project launch/delivery dates.
    }
    if (topic.field === 'timing_flexible' && topic.subject === 'delivery') {
      coveredTopics.add('timing_flexible');
    }
    if (topic.field === 'deliverable') coveredTopics.add('deliverable');
    if (topic.field === 'acceptance') coveredTopics.add('acceptance');
    if (topic.field === 'ownership') {
      coveredTopics.add(`${topic.subject}.provider`);
    }
    if (topic.field === 'page_scope') coveredTopics.add('page.list');
    if (d.finding.kind === 'confirmed' && d.finding.scope === 'excluded') {
      excludedSubjects.add(topic.subject);
    }
  }

  const orderedFields = [...profile.fields].sort((a, b) => a.order - b.order);

  // Determine whether a page list is needed: multi-page range/count without specific named pages
  const hasMultiPageCount = existingDecisions.some(
    (d) =>
      d.finding.topic.field === 'page_count' &&
      !ctx.isSinglePage &&
      !d.finding.topic.phase.includes('phase_two'),
  );
  const hasAnyPageScope = ctx.isSinglePage || existingDecisions.some(
    (d) => d.finding.topic.field === 'page_count' || d.finding.topic.field === 'page_scope',
  );
  const hasAnyFeature = ctx.hasMenu || existingDecisions.some(
    (d) => d.finding.topic.field === 'feature' && d.finding.kind === 'confirmed' && d.finding.scope === 'included',
  );
  const hasContentOwnership = ctx.hasCopy || ctx.hasPhotos || existingDecisions.some(
    (d) =>
      d.finding.topic.field === 'ownership' &&
      ['copy', 'text', 'content', 'photos', 'images'].includes(d.finding.topic.subject),
  );
  // Check whether the request explicitly is a minimal/vague site request ("Build a modern website quickly")
  // rather than a focused sub-request or a request that already specifies pages, features, ownership, budget, or dates.
  const hasSpecificDetail = existingDecisions.some((d) => {
    const { field, subject } = d.finding.topic;
    if (field === 'deliverable' && subject !== 'site') return true;
    if (field === 'feature' || field === 'exclusion' || field === 'ownership' || field === 'budget' || field === 'price') return true;
    if (field === 'date' && d.finding.reasonCode === 'VALID_ABSOLUTE_DATE') return true;
    if (field === 'date' && d.finding.reasonCode === 'COMPETING_VALUES') return true;
    return false;
  });
  const isBareSiteRequest =
    ctx.isSiteRequest &&
    ctx.hasDeliverable &&
    !hasAnyPageScope &&
    !hasAnyFeature &&
    !hasSpecificDetail &&
    existingDecisions.filter((d) => d.finding.topic.field === 'date').length <= 1;

  for (const field of orderedFields) {
    // Check applicability triggers
    if (field.requiredWhen === 'deliverable_known' && !ctx.hasDeliverable) {
      // Sparse/unclear objective ("Need something nice.") or low-coverage mixed language:
      // Still ask delivery.date ONLY if it's mixed language mentioning deadline/kal!
      if (ctx.hasLowCoverage && field.topicKey === 'delivery.date') {
        // Keep delivery date gap visible for mixed language deadline hint
      } else {
        continue;
      }
    }
    if (field.requiredWhen === 'has_menu' && !ctx.hasMenu) continue;
    if (field.requiredWhen === 'has_copy' && !ctx.hasCopy) continue;
    if (field.requiredWhen === 'has_photos' && !ctx.hasPhotos) continue;
    if (field.requiredWhen === 'has_logo' && (!ctx.hasLogo || ctx.hasFormat)) continue;
    if (field.requiredWhen === 'site_needs_scope' && (!isBareSiteRequest || hasAnyPageScope)) continue;
    if (field.requiredWhen === 'site_needs_action' && (!isBareSiteRequest || hasAnyFeature)) continue;
    if (field.requiredWhen === 'site_needs_content' && (!isBareSiteRequest || hasContentOwnership)) continue;
    if (field.requiredWhen === 'site_request') {
      if (!ctx.isSiteRequest) continue;
      if (field.skipIfSinglePage && ctx.isSinglePage) continue;
      // Only prompt for page.list when a multi-page count/range was stated without naming pages
      if (field.topicKey === 'page.list' && !hasMultiPageCount) continue;
      if (field.topicKey === 'page.list' && ctx.pageList && ctx.pageList.names.length >= ctx.pageList.stated) continue;
    }

    // Check skip rules
    if (field.skipIfTopics?.some((t) => coveredTopics.has(t))) continue;
    if (field.skipIfExcluded?.some((s) => excludedSubjects.has(s))) continue;
    if (field.field === 'date' && ctx.hasFlexibleTiming) continue;

    // Never emit missing if already covered (confirmed OR unclear)
    if (
      coveredTopics.has(field.topicKey) ||
      coveredTopics.has(`${field.field}|${field.subject}|${field.phase}`) ||
      coveredTopics.has(`${field.field}|${field.subject}`)
    ) {
      continue;
    }

    const partial = field.topicKey === 'page.list' ? ctx.pageList : undefined;
    const remaining = partial ? partial.stated - partial.names.length : 0;
    const question = partial
      ? `You named ${partial.names.length} of ${partial.stated} pages (${partial.names.join(', ')}). What ${remaining === 1 ? 'is the remaining page' : `are the ${remaining} remaining pages`}?`
      : field.question;

    gaps.push({
      id: nextId(),
      finding: {
        kind: 'missing',
        topic: {
          field: field.field,
          subject: field.subject,
          phase: field.phase,
        },
        reason: partial
          ? `${partial.names.length} of ${partial.stated} stated pages were named (${partial.names.join(', ')}).`
          : field.missingReason,
        reasonCode: 'PROFILE_REQUIRED_GAP',
        questionTemplate: question,
      },
      review: 'pending',
      sourceOrder: 100_000 + field.order,
      category: field.category,
      origin: 'auto',
    });
  }

  return gaps;
}
