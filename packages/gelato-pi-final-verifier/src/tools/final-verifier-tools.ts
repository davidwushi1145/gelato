import type { AgentTool } from "@earendil-works/pi-agent-core";
import { FINAL_VERIFICATION_CONTRACT_SCHEMA_VERSION_V1, FINAL_VERIFIER_RUNTIME_TOOL_NAMES } from "@gelato/schemas";
import { emitFinalVerifierAuditEventV1, finalVerifierAuditCorrelationId, makeFinalVerifierResult } from "../result.ts";
import { assertClosedArgs, BuildPackageParams, TOOL_PARAM_SCHEMAS, VerifyParams } from "../schemas.ts";
import { isFinalVerifierToolName, type FinalVerifierToolDetails, type FinalVerifierToolName, type FinalVerifierToolResult } from "../types.ts";
import { verifyFinalVerifierCoreV1, type FinalVerifierCoreOptions } from "../core.ts";
import { buildFinalVerifierPackageV1, type FinalVerifierPackageBuilderOptionsV1 } from "../package-builder.ts";

export { isFinalVerifierToolName };

export interface FinalVerifierToolOptions {
  readonly trustedResolvers?: FinalVerifierCoreOptions;
  readonly trustedPackageBuilder?: FinalVerifierPackageBuilderOptionsV1;
}

function tool(
  toolName: FinalVerifierToolName,
  label: string,
  description: string,
  parameters: AgentTool<any, FinalVerifierToolDetails>["parameters"],
  execute: AgentTool<any, FinalVerifierToolDetails>["execute"],
): AgentTool<any, FinalVerifierToolDetails> {
  return { name: toolName, label, description, parameters, executionMode: "sequential", execute };
}

function validationFailure(toolName: FinalVerifierToolName): FinalVerifierToolResult {
  return makeFinalVerifierResult(toolName, "failed", "final verifier arguments invalid", {
    code: "FINAL_VERIFIER_ARGS_INVALID",
    reason_codes: ["final_verifier_arguments_invalid"],
  });
}

export function createFinalVerifierTools(options: FinalVerifierToolOptions = {}): AgentTool<any, FinalVerifierToolDetails>[] {
  const [verifyName, buildPackageName] = FINAL_VERIFIER_RUNTIME_TOOL_NAMES;

  const verify = tool(
    verifyName,
    "Final verifier verify",
    "FV-1 resolver-backed final verification. Accepts refs only and returns model-facing display_allowed/minimal status.",
    VerifyParams,
    async (_id, argsUnknown) => {
      let args;
      try {
        args = assertClosedArgs(argsUnknown, TOOL_PARAM_SCHEMAS[verifyName], verifyName);
      } catch {
        return validationFailure(verifyName);
      }
      if (!options.trustedResolvers) {
        return makeFinalVerifierResult(verifyName, "unavailable", "final verifier verify requires trusted host resolvers", {
          code: "FINAL_VERIFIER_TRUSTED_RESOLVERS_REQUIRED",
          reason_codes: ["trusted_resolvers_required"],
        });
      }
      let artifact;
      try {
        artifact = await verifyFinalVerifierCoreV1({
          schema_version: FINAL_VERIFICATION_CONTRACT_SCHEMA_VERSION_V1,
          binding: args.binding as any,
          candidate_package_ref: args.candidate_package_ref as string,
          candidate_package_digest: args.candidate_package_digest as string,
          locked_snapshot_ref: args.locked_snapshot_ref as string,
          evidence_bundle_ref: args.evidence_bundle_ref as string,
          safety_review_ref: args.safety_review_ref as string,
          safety_feedback_ref: args.safety_feedback_ref as string,
        }, options.trustedResolvers);
      } catch {
        await emitFinalVerifierAuditEventV1({ audit: options.trustedResolvers.audit, tool: verifyName, stage: "final_verification_construction", category: "final_verification_construction_error", cause_class: "construction_failure" });
        return makeFinalVerifierResult(verifyName, "unavailable", "final verifier core is unavailable", {
          code: "FINAL_VERIFIER_CORE_UNAVAILABLE",
          display_allowed: false,
          decision: "block",
          auditId: finalVerifierAuditCorrelationId(options.trustedResolvers.audit, verifyName),
          reason_codes: ["final_verification_construction_error"],
        });
      }
      return makeFinalVerifierResult(
        verifyName,
        artifact.execution_status,
        `[FINAL VERIFICATION] display_allowed=${artifact.display_allowed}`,
        {
          code: "FINAL_VERIFICATION_COMPLETED",
          auditId: finalVerifierAuditCorrelationId(options.trustedResolvers.audit, verifyName),
          final_verification_ref: artifact.execution_status === "passed" ? artifact.final_verification_ref : undefined,
          final_verification_digest: artifact.execution_status === "passed" ? artifact.final_verification_digest : undefined,
          decision: artifact.decision,
          display_allowed: artifact.display_allowed,
          reason_codes: artifact.reason_codes,
        },
      );
    },
  );

  const buildPackage = tool(
    buildPackageName,
    "Final verifier build package",
    "FV-2 trusted package builder. Accepts refs only and returns minimal package_ref/package_kind status.",
    BuildPackageParams,
    async (_id, argsUnknown) => {
      let args;
      try {
        args = assertClosedArgs(argsUnknown, TOOL_PARAM_SCHEMAS[buildPackageName], buildPackageName);
      } catch {
        return validationFailure(buildPackageName);
      }
      if (!options.trustedPackageBuilder) {
        return makeFinalVerifierResult(buildPackageName, "unavailable", "final verifier package builder requires trusted host stores", {
          code: "FINAL_VERIFIER_PACKAGE_BUILDER_UNAVAILABLE",
          reason_codes: ["trusted_package_builder_required"],
        });
      }
      let built;
      try {
        built = await buildFinalVerifierPackageV1({
          binding: args.binding as any,
          final_verification_ref: args.final_verification_ref as string,
        }, options.trustedPackageBuilder);
      } catch {
        await emitFinalVerifierAuditEventV1({ audit: options.trustedPackageBuilder.audit, tool: buildPackageName, stage: "package_construction", category: "final_verifier_package_construction_error", cause_class: "construction_failure" });
        built = {
          execution_status: "failed" as const,
          reason_codes: ["final_verifier_package_construction_error"],
          audit_id: finalVerifierAuditCorrelationId(options.trustedPackageBuilder.audit, buildPackageName),
        };
      }
      const displayAllowed = built.display_allowed === true && built.package_kind === "Recommendation";
      return makeFinalVerifierResult(buildPackageName, built.execution_status, `package_ref:${built.package_ref ?? "none"} package_kind:${built.package_kind ?? "none"} status:${built.execution_status}`, {
        code: built.execution_status === "passed" ? "FINAL_VERIFIER_PACKAGE_BUILT" : "FINAL_VERIFIER_PACKAGE_NOT_BUILT",
        auditId: built.audit_id,
        source_final_verification_ref: built.source_final_verification_ref,
        source_final_verification_digest: built.source_final_verification_digest,
        package_ref: built.package_ref,
        package_kind: built.package_kind,
        package_digest: built.package_digest,
        decision: built.decision ?? "block",
        display_allowed: displayAllowed,
        reason_codes: built.reason_codes,
      });
    },
  );

  return [verify, buildPackage];
}
