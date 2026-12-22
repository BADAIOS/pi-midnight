// Part 5 of the real-terminal checks: the scenarios test/visual/parts.mjs gives it. Needs pi, python3, and git on PATH.
import { test } from "node:test";
import { partTitle, realTerminalPart } from "./parts.mjs";

test(partTitle(5), (t) => realTerminalPart(t, 5));
