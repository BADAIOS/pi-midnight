// Part 3 of the setup tests in test/integration/setup-tests.mjs. Needs pi on PATH.
import { runPart } from "../helpers/test-parts.mjs";

runPart(3);
await import("./setup-tests.mjs");
