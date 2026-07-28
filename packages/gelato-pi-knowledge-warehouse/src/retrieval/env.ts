export function readGelatoEnv(
  env: NodeJS.ProcessEnv,
  currentName: string,
  legacyName: string,
): string | undefined {
  const current = env[currentName];
  if (current !== undefined && current !== "") return current;
  const legacy = env[legacyName];
  if (legacy !== undefined && legacy !== "") {
    process.emitWarning(`${legacyName} is deprecated; use ${currentName}.`, {
      code: "GELATO_LEGACY_ENV",
    });
    return legacy;
  }
  return undefined;
}
