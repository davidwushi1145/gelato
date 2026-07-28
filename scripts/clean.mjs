import { rmSync } from "node:fs";

for (const directory of ["dist", "pi-ai/dist", "pi-agent/dist"]) {
  rmSync(directory, { recursive: true, force: true });
}
