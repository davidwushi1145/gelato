import type { EvidenceBundleLike, InterventionContextBuildResult, InterventionObjective, LockedSnapshotLike } from "../types.ts";
import { assertEvidenceBundleLike, assertInterventionContextBuildResult, assertInterventionObjective, canonicalizeObjectiveForContext, objectivesEquivalent, requireLockedSnapshot } from "../policy/validators.ts";
import { defaultFixtureKnowledgeContextStore, type FixtureContextMode, type KnowledgeContextStore } from "../stores/fixture-knowledge-context-store.ts";

export interface BuildInterventionContextInput {
  snapshot: unknown;
  evidence_bundle?: EvidenceBundleLike;
  objective: InterventionObjective;
  context_mode?: FixtureContextMode;
  region?: string;
}

function assertPatientConsistency(snapshot: LockedSnapshotLike, evidenceBundle?: EvidenceBundleLike): void {
  if (evidenceBundle?.patient_id && evidenceBundle.patient_id !== snapshot.patient_id) {
    throw new Error("patient_id_mismatch");
  }
}

function assertContextMatchesRequest(context: InterventionContextBuildResult, snapshot: LockedSnapshotLike, objective: InterventionObjective, region?: string): void {
  if (context.patient_id !== snapshot.patient_id) throw new Error("context_adapter_patient_id_mismatch");
  if (context.snapshot_id !== snapshot.snapshot_id) throw new Error("context_adapter_snapshot_id_mismatch");
  if (context.state_version !== snapshot.state_version) throw new Error("context_adapter_state_version_mismatch");
  if (!objectivesEquivalent(context.query, canonicalizeObjectiveForContext(objective, region))) throw new Error("context_adapter_objective_mismatch");
}

export async function buildInterventionContext(input: BuildInterventionContextInput, store: KnowledgeContextStore = defaultFixtureKnowledgeContextStore): Promise<InterventionContextBuildResult> {
  const snapshot = requireLockedSnapshot(input.snapshot);
  const evidenceBundle = assertEvidenceBundleLike(input.evidence_bundle);
  const objective = assertInterventionObjective(input.objective);
  const canonicalObjective = canonicalizeObjectiveForContext(objective, input.region);
  assertPatientConsistency(snapshot, evidenceBundle);
  const context = await store.buildContext({
    snapshot,
    evidence_bundle: evidenceBundle,
    objective: canonicalObjective,
    context_mode: input.context_mode,
    region: canonicalObjective.region,
  });
  const validated = assertInterventionContextBuildResult(context);
  assertContextMatchesRequest(validated, snapshot, objective, input.region);
  return validated;
}
