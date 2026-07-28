import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

describe("isolated cold replay process", () => {
  it("reconstructs the complete semantic checkpoint snapshot identically in two fresh Node processes", async () => {
    const moduleUrl = pathToFileURL(resolve(process.cwd(), "packages/gelato-agent-core/dist/src/index.js")).href;
    const script = `
      import { createSemanticReplaySnapshot, digestCanonical, SNAPSHOT_STAGES } from ${JSON.stringify(moduleUrl)};
      const checkpoint = (stage) => ({
        identities: {},
        refs: { checkpoint_ref: 'checkpoint/' + stage },
        digests: { checkpoint_digest: digestCanonical({ stage }) },
        versions: { schema: 'v1' },
        decisions: {},
      });
      const snapshot = createSemanticReplaySnapshot({
        inputFingerprint: digestCanonical('isolated-cold-replay'),
        checkpoints: SNAPSHOT_STAGES.map((stage) => ({ stage, checkpoint: checkpoint(stage) })),
        terminal: {
          artifactRef: 'terminal/ref',
          artifactDigest: digestCanonical({ package_kind: 'Recommendation' }),
          artifactKind: 'terminal_package',
          canonicalText: '{"package_kind":"Recommendation"}',
        },
      });
      process.stdout.write(JSON.stringify({ pid: process.pid, digest: snapshot.semanticDigest, canonicalText: snapshot.canonicalText }));
    `;
    const [first, second] = await Promise.all([
      execFileAsync(process.execPath, ["--input-type=module", "--eval", script], { env: { PATH: process.env.PATH ?? "" } }),
      execFileAsync(process.execPath, ["--input-type=module", "--eval", script], { env: { PATH: process.env.PATH ?? "" } }),
    ]);
    const clean = JSON.parse(first.stdout) as { pid: number; digest: string; canonicalText: string };
    const replay = JSON.parse(second.stdout) as { pid: number; digest: string; canonicalText: string };
    expect(replay.pid).not.toBe(clean.pid);
    expect(replay.digest).toBe(clean.digest);
    expect(replay.canonicalText).toBe(clean.canonicalText);
  });
});
