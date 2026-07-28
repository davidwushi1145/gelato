import { describe, expect, it } from "vitest";
import {
  autonomousPackageProgressivePrompt,
  isAutonomousSmokeKnowledgeRetrievalOperation,
  isAutonomousSmokeSuccessfulKnowledgeRetrieval,
} from "../../src/cli/autonomous-package-progressive.js";
import { AUTONOMOUS_TOOL_REGISTRY, classifyAutonomousPackageTool } from "../../src/index.js";

describe("autonomous package-progressive smoke requirements", () => {
  it("counts only the allowlisted read-only Knowledge retrieval operations", () => {
    for (const runtimeName of [
      "pi_knowledge_warehouse.search_document_rag",
      "pi_knowledge_warehouse.web_context_search",
      "pi_knowledge_warehouse.literature_search",
      "pi_knowledge_warehouse.query_structured_rule",
      "pi_knowledge_warehouse.get_guideline_claims",
      "pi_knowledge_warehouse.get_drug_label",
      "pi_knowledge_warehouse.get_regulatory_gate",
      "pi_knowledge_warehouse.retraction_check",
    ]) {
      expect(isAutonomousSmokeKnowledgeRetrievalOperation(runtimeName), runtimeName).toBe(true);
      expect(classifyAutonomousPackageTool(runtimeName), runtimeName).toMatchObject({
        kind: "read_only_retrieval",
        retrievalCredit: true,
      });
    }

    for (const runtimeName of [
      "pi_knowledge_warehouse.register_source",
      "pi_knowledge_warehouse.ingest_document",
      "pi_knowledge_warehouse.build_context",
      "pi_knowledge_warehouse.validate_entry",
      "pi_knowledge_warehouse.audit_freshness",
    ]) {
      expect(isAutonomousSmokeKnowledgeRetrievalOperation(runtimeName), runtimeName).toBe(false);
      expect(classifyAutonomousPackageTool(runtimeName).retrievalCredit, runtimeName).toBe(false);
    }
  });

  it("requires an allowlisted retrieval to finish with native passed status", () => {
    const retrieval = "pi_knowledge_warehouse.search_document_rag";
    expect(isAutonomousSmokeSuccessfulKnowledgeRetrieval(retrieval, "passed")).toBe(true);
    for (const status of ["blocked", "unavailable", "failed", undefined]) {
      expect(isAutonomousSmokeSuccessfulKnowledgeRetrieval(retrieval, status), String(status)).toBe(false);
    }
    expect(isAutonomousSmokeSuccessfulKnowledgeRetrieval(
      "pi_knowledge_warehouse.register_source",
      "passed",
    )).toBe(false);
  });

  it("prompts for classified retrieval before locally staged build_context without disclosing the full sequence", () => {
    const prompt = autonomousPackageProgressivePrompt("case-1");
    const buildContext = classifyAutonomousPackageTool("pi_knowledge_warehouse.build_context");
    expect(buildContext.kind).toBe("required_stage");
    if (buildContext.kind !== "required_stage") throw new Error("test_build_context_classification_invalid");
    expect(buildContext.definition).toBe(AUTONOMOUS_TOOL_REGISTRY.find(
      (definition) => definition.operation === "pi_knowledge_warehouse.build_context",
    ));
    expect(prompt).toContain("kind=read_only_retrieval");
    expect(prompt).toContain("pi_knowledge_warehouse.build_context");
    expect(prompt).toContain(`prerequisite_stage=${buildContext.prerequisiteStage}`);
    for (const definition of AUTONOMOUS_TOOL_REGISTRY) {
      if (definition.operation === "pi_knowledge_warehouse.build_context") continue;
      expect(prompt, definition.operation).not.toContain(definition.operation);
      expect(prompt, definition.logicalName).not.toContain(definition.logicalName);
    }
  });
});
