import { existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./temp-dir.mjs";

export function checkPath() {
  const bin = tempDir("pi-midnight-check-bin-");
  symlinkSync(process.execPath, join(bin, "node"));
  for (const name of ["sh", "dirname", "mktemp", "rm", "cat"]) {
    const source = ["/bin", "/usr/bin"].map((dir) => join(dir, name)).find(existsSync);
    if (!source) throw new Error(`Cannot find ${name}`);
    symlinkSync(source, join(bin, name));
  }
  return bin;
}
