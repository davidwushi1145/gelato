import type { CasePackStore } from "../stores/case-pack-store.ts";
import type { ClinicalEvent, EvidenceExclusionItem, EvidenceItem, PolicyMode, PolicyStatus } from "../types.ts";
import { classifyEventPolicy, eventVisibleInMode } from "../policy/rules.ts";
import { scoreTokenOverlap } from "./tokenize.ts";

function exclusionForEvent(event: ClinicalEvent, policyStatus: PolicyStatus, reason: string): EvidenceExclusionItem {
  return {
    source_type: "case_event",
    case_id: event.case_id,
    event_ref: event.event_ref,
    policy_status: policyStatus,
    citation: `case:${event.case_id}/${event.event_ref}`,
    reason,
  };
}

export interface CaseSearchResult {
  items: EvidenceItem[];
  excluded_items: EvidenceExclusionItem[];
  warnings: string[];
  included_events: ClinicalEvent[];
  excluded_events: ClinicalEvent[];
}

export async function searchCaseEvents(store: CasePackStore, args: { case_id: string; query: string; domains?: string[]; semantic_filters?: string[]; policyMode: PolicyMode; top_k?: number }): Promise<CaseSearchResult> {
  const timeline = await store.getTimeline(args.case_id, { domains: args.domains, policyMode: "debug", maxEvents: 100 });
  const semanticFilters = new Set(args.semantic_filters ?? []);
  const hits = timeline.map((event) => {
    const policy = classifyEventPolicy(event);
    const semanticMatch = semanticFilters.size === 0 || event.model_facing_semantics.some((feature) => semanticFilters.has(feature.vocab_token));
    const score = semanticMatch ? scoreTokenOverlap(args.query, `${event.payload_summary} ${event.model_facing_semantics.map((feature) => feature.vocab_token).join(" ")}`) : 0;
    const item: EvidenceItem = {
      source_type: "case_event",
      case_id: event.case_id,
      event_ref: event.event_ref,
      text: event.payload_summary,
      score,
      policy_status: policy.policy_status,
      citation: `case:${event.case_id}/${event.event_ref}`,
      metadata: {
        relative_time: event.relative_time,
        domain: event.domain,
        domain_decision: event.domain_decision,
        model_facing_semantics: event.model_facing_semantics.map((feature) => feature.vocab_token),
        policy_reason: policy.reason ?? null,
      },
    };
    const visible = semanticMatch && score > 0 && eventVisibleInMode(policy.policy_status, args.policyMode);
    const reason = !eventVisibleInMode(policy.policy_status, args.policyMode)
      ? (policy.reason ?? `${policy.policy_status} evidence excluded from ${args.policyMode}`)
      : "Case evidence did not match query or semantic filters";
    return { event, item, visible, exclusion: exclusionForEvent(event, policy.policy_status, reason) };
  });
  const includedHits = hits.filter((hit) => hit.visible).sort((a, b) => (b.item.score ?? 0) - (a.item.score ?? 0)).slice(0, args.top_k ?? 10);
  const excludedHits = hits.filter((hit) => !hit.visible && hit.item.policy_status !== "blocked");
  const items = includedHits.map((hit) => hit.item);
  const excluded_items = excludedHits.map((hit) => hit.exclusion);
  const warnings = excluded_items.length > 0 ? [`${excluded_items.length} case evidence item(s) excluded by query or policy mode`] : [];
  return { items, excluded_items, warnings, included_events: includedHits.map((hit) => hit.event), excluded_events: excludedHits.map((hit) => hit.event) };
}
