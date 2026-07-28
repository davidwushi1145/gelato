import { appendFile, cp, mkdtemp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createSyntheticPublicCasePackStore } from "../../src/adapters/synthetic-public-case-pack-store.js";

const publicRoot = resolve(process.cwd(), "examples/synthetic/synthetic_case_pack_v1");

describe("public-only Synthetic JSONL CasePackStore", () => {
  it("loads two fully synthetic timelines with exact aggregate policy counts", async () => {
    const { store, release } = await createSyntheticPublicCasePackStore(publicRoot);
    const summaries = await store.listCases();
    expect(summaries).toHaveLength(2);
    expect(summaries.reduce((sum, entry) => sum + entry.event_count, 0)).toBe(6);
    expect(summaries.reduce((sum, entry) => sum + entry.model_safe_semantic_count, 0)).toBe(2);
    expect(summaries.reduce((sum, entry) => sum + entry.audit_only_count, 0)).toBe(2);
    expect(summaries.reduce((sum, entry) => sum + entry.report_only_count, 0)).toBe(2);
    expect(summaries.every((entry) => entry.split === "synthetic")).toBe(true);
    expect(release.caseReleaseDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(release.sourceFileDigests).toEqual({
      "agent_visible_cases.jsonl": "b0fcb00aea9c0c64a9683d0c08819342b3026d1b9b2416ae640e4182eb694dc0",
      "audits/synthetic_agent_pack_manifest.json": "570a524de5137ecc6a9c5b43cc6fac17a2d99a5b2fc159ebe2ad89d9e141af49",
    });
    const publicRows = (await readFile(join(publicRoot, "agent_visible_cases.jsonl"), "utf8"))
      .trimEnd().split("\n").map((line) => JSON.parse(line) as {
        case_id: string;
        timeline: Array<{ event_ref: string; domain: string; domain_decision: string }>;
      });
    let medication = 0;
    let lab = 0;
    let transfer = 0;
    for (const summary of summaries) {
      const record = await store.loadCase(summary.case_id);
      const source = publicRows.find((entry) => entry.case_id === summary.case_id)!;
      expect(record.timeline).toHaveLength(summary.event_count);
      expect(record.timeline.map(({ event_ref, domain, domain_decision }) => ({ event_ref, domain, domain_decision })))
        .toEqual(source.timeline.map(({ event_ref, domain, domain_decision }) => ({ event_ref, domain, domain_decision })));
      expect(record.semantic_features).toHaveLength(summary.model_safe_semantic_count);
      expect(record.semantic_features.every((entry) => entry.domain === "medication" && entry.concept_system === "ATC")).toBe(true);
      expect(record.timeline.filter((event) => event.report_only).every((event) => event.model_facing_semantics.length === 0)).toBe(true);
      const modelTimeline = await store.getTimeline(summary.case_id, { policyMode: "model_facing" });
      expect(modelTimeline.every((event) => event.domain === "medication" && !event.report_only)).toBe(true);
      expect(await store.getTimeline(summary.case_id, { policyMode: "debug", maxEvents: 100 })).toHaveLength(summary.event_count);
      medication += record.timeline.filter((event) => event.domain === "medication").length;
      lab += record.timeline.filter((event) => event.domain === "lab").length;
      transfer += record.timeline.filter((event) => event.domain === "transfer").length;
    }
    expect({ medication, lab, transfer }).toEqual({ medication: 2, lab: 1, transfer: 1 });
  });

  it("rejects symlinked public inputs and private roots", async () => {
    const root = await mkdtemp(join(tmpdir(), "synthetic-case-store-"));
    await mkdir(join(root, "audits"));
    await writeFile(join(root, "audits", "synthetic_agent_pack_manifest.json"),
      await readFile(join(publicRoot, "audits", "synthetic_agent_pack_manifest.json")));
    await symlink(join(publicRoot, "agent_visible_cases.jsonl"), join(root, "agent_visible_cases.jsonl"));
    await expect(createSyntheticPublicCasePackStore(root)).rejects.toThrowError("synthetic_case_store_symlink_forbidden");
    await expect(createSyntheticPublicCasePackStore(join(publicRoot, "sealed_oracles")))
      .rejects.toThrowError("synthetic_case_store_root_forbidden");
  });

  it("allows unrelated path components that merely contain the private segment text", async () => {
    const root = await mkdtemp(join(tmpdir(), "synthetic-sealed_oracles-backup-"));
    await cp(publicRoot, root, { recursive: true });
    await expect(createSyntheticPublicCasePackStore(root)).resolves.toMatchObject({
      release: { caseReleaseDigest: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });
  });

  it("rejects a symlinked root or any symlinked allowlisted path component", async () => {
    const actualRoot = await mkdtemp(join(tmpdir(), "synthetic-symlink-root-"));
    await cp(publicRoot, actualRoot, { recursive: true });
    const rootLink = `${actualRoot}-link`;
    await symlink(actualRoot, rootLink);
    await expect(createSyntheticPublicCasePackStore(rootLink))
      .rejects.toThrowError("synthetic_case_store_symlink_forbidden");

    const componentRoot = await mkdtemp(join(tmpdir(), "synthetic-symlink-component-"));
    await writeFile(join(componentRoot, "agent_visible_cases.jsonl"), await readFile(join(publicRoot, "agent_visible_cases.jsonl")));
    const actualAudits = await mkdtemp(join(tmpdir(), "synthetic-audits-"));
    await writeFile(join(actualAudits, "synthetic_agent_pack_manifest.json"), await readFile(join(publicRoot, "audits", "synthetic_agent_pack_manifest.json")));
    await symlink(actualAudits, join(componentRoot, "audits"));
    await expect(createSyntheticPublicCasePackStore(componentRoot))
      .rejects.toThrowError("synthetic_case_store_symlink_forbidden");

    const ancestor = await mkdtemp(join(tmpdir(), "synthetic-symlink-ancestor-"));
    const nestedRoot = join(ancestor, "public-pack");
    await cp(publicRoot, nestedRoot, { recursive: true });
    const ancestorLink = `${ancestor}-link`;
    await symlink(ancestor, ancestorLink);
    await expect(createSyntheticPublicCasePackStore(join(ancestorLink, "public-pack")))
      .rejects.toThrowError("synthetic_case_store_symlink_forbidden");
  });

  it("rejects changed public case bytes against the bound manifest fingerprint", async () => {
    const root = await mkdtemp(join(tmpdir(), "synthetic-case-store-tamper-"));
    await cp(publicRoot, root, { recursive: true });
    await appendFile(join(root, "agent_visible_cases.jsonl"), "\n");
    await expect(createSyntheticPublicCasePackStore(root))
      .rejects.toThrowError("synthetic_case_store_source_fingerprint_mismatch");
  });

  it("detects source drift after construction when re-attested immediately before evidence use", async () => {
    const root = await mkdtemp(join(tmpdir(), "synthetic-case-store-drift-"));
    await cp(publicRoot, root, { recursive: true });
    const { store, release } = await createSyntheticPublicCasePackStore(root);
    await expect(store.assertCurrentRelease?.(release)).resolves.toBeUndefined();
    await appendFile(join(root, "agent_visible_cases.jsonl"), "\n");
    await expect(store.assertCurrentRelease?.(release)).rejects.toThrowError("synthetic_case_store_release_drift");
  });
});
