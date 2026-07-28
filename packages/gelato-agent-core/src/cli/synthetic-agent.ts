import { runSyntheticAgent, syntheticAgentConfigFromEnvironment } from "../runtime/synthetic-agent-runner.js";

try {
  const result = await runSyntheticAgent(syntheticAgentConfigFromEnvironment());
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const apiKey = process.env.OPENAI_API_KEY;
  const message = error instanceof Error ? error.message : "synthetic_agent_unknown_failure";
  const redacted = apiKey === undefined || apiKey.length === 0 ? message : message.replaceAll(apiKey, "[redacted]");
  const safeMessage = /^synthetic_agent_[a-z0-9_]+(?::[A-Z0-9_]+)?$/.test(redacted)
    ? redacted
    : "synthetic_agent_failed";
  process.stderr.write(`${JSON.stringify({ ok: false, error: safeMessage })}\n`);
  process.exitCode = 1;
}
