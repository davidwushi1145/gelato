const Closed = { additionalProperties: false } as const;
const Identifier = { type: "string", minLength: 1, maxLength: 240, pattern: "^[A-Za-z0-9_.:/-]+$" } as const;
const OpaqueRef = { type: "string", minLength: 1, maxLength: 240, pattern: "^(?!.*\\.\\.)[A-Za-z0-9_.:/-]+$" } as const;
const Digest = { type: "string", minLength: 71, maxLength: 71, pattern: "^sha256:[0-9a-f]{64}$" } as const;
const StringArray = { type: "array", items: { type: "string", minLength: 1, maxLength: 1000 }, maxItems: 500 } as const;
const UnknownObject = { type: "object", additionalProperties: true } as const;

const PlannerRunBindingObject = {
  type: "object",
  properties: {
    run_id: Identifier,
    case_id: Identifier,
    patient_id: Identifier,
    snapshot_id: Identifier,
    snapshot_digest: Digest,
    evidence_bundle_id: Identifier,
    evidence_bundle_digest: Digest,
    objective_id: Identifier,
    objective_type: Identifier,
    objective_digest: Digest,
    treatment_region: Identifier,
    practice_region: Identifier,
    patient_state_schema_version: Identifier,
    evidence_policy_version: Identifier,
  },
  required: [
    "run_id",
    "case_id",
    "patient_id",
    "snapshot_id",
    "snapshot_digest",
    "evidence_bundle_id",
    "evidence_bundle_digest",
    "objective_id",
    "objective_type",
    "objective_digest",
    "treatment_region",
    "practice_region",
    "patient_state_schema_version",
    "evidence_policy_version",
  ],
  ...Closed,
} as const;

const CandidateReadinessBucketsObject = {
  type: "object",
  properties: {
    ready_for_safety_review: StringArray,
    blocked_by_missing_information: StringArray,
    reference_only: StringArray,
    abstain: StringArray,
  },
  required: ["ready_for_safety_review", "blocked_by_missing_information", "reference_only", "abstain"],
  ...Closed,
} as const;


const StructuredIndicationObject = {
  type: "object",
  properties: {
    display: { type: "string", minLength: 1, maxLength: 1000 },
    code: Identifier,
    clinical_context: { type: "string", minLength: 1, maxLength: 1000 },
    source_evidence_refs: StringArray,
  },
  required: ["display", "source_evidence_refs"],
  ...Closed,
} as const;

const InterventionActionObject = {
  type: "object",
  properties: {
    kind: Identifier,
    medication_code: Identifier,
    medication_name: { type: "string", minLength: 1, maxLength: 500 },
    intent: { type: "string", minLength: 1, maxLength: 500 },
    test_code: Identifier,
    test_name: { type: "string", minLength: 1, maxLength: 500 },
    specimen: { type: "string", minLength: 1, maxLength: 500 },
    procedure_code: Identifier,
    procedure_name: { type: "string", minLength: 1, maxLength: 500 },
    indication: StructuredIndicationObject,
  },
  required: ["kind"],
  ...Closed,
} as const;

const KnowledgeSupportObject = {
  type: "object",
  properties: {
    evidence_ref: { type: "string", minLength: 1, maxLength: 1000 },
    source_type: Identifier,
    trust_tier: Identifier,
    upstream_evidence_role: Identifier,
    planner_claim_role: Identifier,
    region: Identifier,
    canonical_citation: { type: "string", minLength: 1, maxLength: 2000 },
  },
  required: ["evidence_ref", "source_type", "trust_tier", "upstream_evidence_role", "planner_claim_role", "region", "canonical_citation"],
  ...Closed,
} as const;

const PlannerCandidateObject = {
  type: "object",
  properties: {
    candidate_id: Identifier,
    action: InterventionActionObject,
    candidate_category: Identifier,
    rationale: { type: "string", minLength: 1, maxLength: 4000 },
    planner_confidence: { type: "number", minimum: 0, maximum: 1 },
    patient_evidence_refs: StringArray,
    knowledge_supports: { type: "array", items: KnowledgeSupportObject, maxItems: 100 },
    missing_information: StringArray,
    safety_questions: StringArray,
    requires_safety_review: { type: "boolean" },
  },
  required: ["candidate_id", "candidate_category", "rationale", "planner_confidence", "patient_evidence_refs", "knowledge_supports", "missing_information", "safety_questions", "requires_safety_review"],
  ...Closed,
} as const;

const RevisionMetadataObject = {
  type: "object",
  properties: {
    source_safety_review_id: Identifier,
    source_candidate_package_id: Identifier,
    source_candidate_package_digest: Digest,
    removed_candidate_ids: StringArray,
    block_reason_codes: StringArray,
    downgraded_candidate_ids: StringArray,
  },
  required: ["source_safety_review_id", "source_candidate_package_id", "source_candidate_package_digest", "removed_candidate_ids", "block_reason_codes", "downgraded_candidate_ids"],
  ...Closed,
} as const;

const PlannerContextObject = {
  type: "object",
  properties: {
    schema_version: { const: "planner_context.v1" },
    binding: PlannerRunBindingObject,
    planner_context_id: Identifier,
    planner_context_digest: Digest,
    governed_claims: { type: "array", items: UnknownObject, maxItems: 500 },
    patient_evidence_refs: StringArray,
    source_partitions: { type: "array", items: UnknownObject, maxItems: 1000 },
    patient_predicates: { type: "array", items: UnknownObject, maxItems: 1000 },
    missing_prerequisites: StringArray,
    warnings: StringArray,
    policy_summary: UnknownObject,
  },
  required: ["schema_version", "binding", "planner_context_id", "planner_context_digest", "governed_claims", "patient_evidence_refs", "source_partitions", "patient_predicates", "missing_prerequisites", "warnings", "policy_summary"],
  ...Closed,
} as const;

const CandidatePackageObject = {
  type: "object",
  properties: {
    schema_version: { const: "planner_candidate_package.v1" },
    candidate_package_id: Identifier,
    package_digest: Digest,
    planner_context_id: Identifier,
    planner_context_digest: Digest,
    binding: PlannerRunBindingObject,
    snapshot_digest: Digest,
    evidence_bundle_digest: Digest,
    objective_id: Identifier,
    objective_digest: Digest,
    treatment_region: Identifier,
    practice_region: Identifier,
    generated_at: { type: "string", minLength: 1, maxLength: 120 },
    revision_number: { type: "integer", minimum: 0 },
    supersedes_package_id: Identifier,
    candidates: { type: "array", items: PlannerCandidateObject, maxItems: 100 },
    readiness_buckets: CandidateReadinessBucketsObject,
    policy_summary: UnknownObject,
    revision_metadata: RevisionMetadataObject,
  },
  required: [
    "schema_version",
    "candidate_package_id",
    "package_digest",
    "planner_context_id",
    "planner_context_digest",
    "binding",
    "snapshot_digest",
    "evidence_bundle_digest",
    "objective_id",
    "objective_digest",
    "treatment_region",
    "practice_region",
    "generated_at",
    "revision_number",
    "candidates",
    "readiness_buckets",
    "policy_summary",
  ],
  ...Closed,
} as const;

const SafetyFeedbackObject = {
  type: "object",
  properties: {
    schema_version: { const: "safety_feedback.v1" },
    safety_review_id: Identifier,
    source_candidate_package_id: Identifier,
    source_candidate_package_digest: Digest,
    snapshot_digest: Digest,
    planner_context_digest: Digest,
    safety_policy_version: Identifier,
    decisions: { type: "array", items: UnknownObject, minItems: 1, maxItems: 100 },
  },
  required: ["schema_version", "safety_review_id", "source_candidate_package_id", "source_candidate_package_digest", "snapshot_digest", "planner_context_digest", "safety_policy_version", "decisions"],
  ...Closed,
} as const;

export const BuildContextParams = {
  type: "object",
  properties: {
    locked_snapshot_ref: OpaqueRef,
    evidence_bundle_ref: OpaqueRef,
    binding: PlannerRunBindingObject,
  },
  required: ["locked_snapshot_ref", "evidence_bundle_ref", "binding"],
  ...Closed,
} as const;

export const MatchGovernedClaimsParams = {
  type: "object",
  properties: {
    planner_context_ref: OpaqueRef,
    planner_context: PlannerContextObject,
    binding: PlannerRunBindingObject,
  },
  required: ["binding"],
  ...Closed,
} as const;

export const GenerateCandidatesParams = {
  type: "object",
  properties: {
    planner_context_ref: OpaqueRef,
    planner_context: PlannerContextObject,
    binding: PlannerRunBindingObject,
    max_candidates: { type: "integer", minimum: 1, maximum: 20 },
  },
  required: ["binding"],
  ...Closed,
} as const;

export const RankCandidatesParams = {
  type: "object",
  properties: {
    binding: PlannerRunBindingObject,
    candidate_package_ref: OpaqueRef,
    candidate_package: CandidatePackageObject,
  },
  required: ["binding"],
  ...Closed,
} as const;

export const ReviseFromSafetyParams = {
  type: "object",
  properties: {
    binding: PlannerRunBindingObject,
    candidate_package_ref: OpaqueRef,
    safety_feedback_ref: OpaqueRef,
  },
  required: ["binding", "candidate_package_ref", "safety_feedback_ref"],
  ...Closed,
} as const;

export const ReviseFromSafetyCompatParams = {
  type: "object",
  properties: {
    binding: PlannerRunBindingObject,
    candidate_package_ref: OpaqueRef,
    safety_feedback_ref: OpaqueRef,
    candidate_package: CandidatePackageObject,
    safety_feedback: SafetyFeedbackObject,
  },
  required: ["binding"],
  ...Closed,
} as const;

export const TOOL_PARAM_SCHEMAS = {
  "pi_intervention_planner.build_context": BuildContextParams,
  "pi_intervention_planner.match_governed_claims": MatchGovernedClaimsParams,
  "pi_intervention_planner.generate_candidates": GenerateCandidatesParams,
  "pi_intervention_planner.rank_candidates": RankCandidatesParams,
  "pi_intervention_planner.revise_from_safety": ReviseFromSafetyParams,
} as const;
