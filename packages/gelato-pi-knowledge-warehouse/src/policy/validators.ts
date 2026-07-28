import { containsDisallowedLiveConfigValue, isLiveConfigKey, isSecretLikeKey } from "./safety-policy.ts";
import { readGelatoEnv } from "../retrieval/env.ts";

export interface ControlledWriteArgs {
  mode?: string;
  backend_profile?: string;
  idempotency_key?: string;
}

export function assertNoLiveConfig(value: unknown): void {
  const stack: Array<{ value: unknown; key?: string }> = [{ value }];
  const visited = new WeakSet<object>();
  while (stack.length) {
    const { value: current, key } = stack.pop()!;
    if (typeof current === "string") {
      if (key && isLiveConfigKey(key) && containsDisallowedLiveConfigValue(current)) {
        throw new Error(`Knowledge warehouse input contains live backend config in field: ${key}`);
      }
      continue;
    }
    if (current && typeof current === "object") {
      if (visited.has(current)) continue;
      visited.add(current);
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        if (isSecretLikeKey(key)) throw new Error(`Knowledge warehouse input contains forbidden secret-like key: ${key}`);
        stack.push({ value: child, key });
      }
    }
  }
}

export function assertApplyAllowed(args: ControlledWriteArgs, env: NodeJS.ProcessEnv = process.env): void {
  if ((args.mode ?? "plan") !== "apply") return;
  if (!args.backend_profile) throw new Error("mode=apply requires backend_profile");
  if (!args.idempotency_key) throw new Error("mode=apply requires idempotency_key");
  if (args.backend_profile === "weknora_controlled") {
    const baseUrl = readGelatoEnv(env, "GELATO_WEKNORA_BASE_URL", "ONCOLOOP_WEKNORA_BASE_URL");
    const apiKey = readGelatoEnv(env, "GELATO_WEKNORA_API_KEY", "ONCOLOOP_WEKNORA_API_KEY");
    if (!baseUrl || !apiKey) {
      throw new Error("weknora_controlled apply requires GELATO_WEKNORA_BASE_URL and GELATO_WEKNORA_API_KEY");
    }
  }
}
