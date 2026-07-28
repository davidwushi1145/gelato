import { spawnSync } from "node:child_process";

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const result = spawnSync(npmCommand, ["test", "-w", "@earendil-works/pi-ai"], {
  stdio: "inherit",
  env: {
    ...process.env,
    PI_NO_LOCAL_LLM: "1",
  },
});

if (result.error) {
  console.error("Process spawn failed:", result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
