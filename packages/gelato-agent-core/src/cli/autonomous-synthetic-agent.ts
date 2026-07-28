import {
  autonomousSyntheticBatchConfigFromEnvironment,
  parseAutonomousSyntheticArgs,
  runAutonomousSyntheticBatch,
} from "../runtime/autonomous/autonomous-synthetic-batch-runner.js";

try {
  const args = parseAutonomousSyntheticArgs(process.argv.slice(2));
  const result = await runAutonomousSyntheticBatch(autonomousSyntheticBatchConfigFromEnvironment(args));
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
} catch (error) {
  const message = error instanceof Error ? error.message : "autonomous_synthetic_unknown_failure";
  const safeMessage = /^autonomous_synthetic_[a-z0-9_]+(?::[A-Za-z0-9_]+)?$/.test(message)
    ? message
    : "autonomous_synthetic_failed";
  process.stderr.write(`${JSON.stringify({ ok: false, error: safeMessage })}\n`);
  process.exitCode = 1;
}
