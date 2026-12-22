// Setup tests supply their own font availability instead of querying the Mac's account.
import childProcess from "node:child_process";
import { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

export function coreTextEnv(mode = "files") {
  return {
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${import.meta.url}`].filter(Boolean).join(" "),
    PI_MIDNIGHT_TEST_CORETEXT: mode,
  };
}

const mode = process.env.PI_MIDNIGHT_TEST_CORETEXT;
if (mode) {
  childProcess.execFileSync = new Proxy(childProcess.execFileSync, {
    apply(target, receiver, args) {
      const [file, command, options] = args;
      if (
        file !== "/usr/bin/osascript" ||
        !Array.isArray(command) ||
        !command.some(
          (line) => typeof line === "string" && line.includes("CTFontManagerCopyAvailableFontFamilyNames"),
        ) ||
        options?.encoding !== "utf8"
      )
        return Reflect.apply(target, receiver, args);
      if (mode === "unavailable") throw new Error("CoreText could not be queried");
      const dir = process.env.PI_MIDNIGHT_FONT_DIRS;
      return `${mode === "files" && !!dir && existsSync(join(dir, "JetBrainsMono-Regular.ttf"))}\n`;
    },
  });
  syncBuiltinESMExports();
}
