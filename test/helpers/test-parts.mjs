// Lets one module of tests run as several test files, so its parts run at the same time. The module marks where
// each part begins with part(n) and registers its tests with the `test` exported here. A test file runs one part:
// it calls runPart(n), then imports the module. A test is registered only in the file that runs its part, so
// every test still runs exactly once.
import { test as register } from "node:test";

let wanted = 0;

/** Chooses the part this test file runs. Call it before importing the module that holds the tests. */
export function runPart(number) {
  wanted = number;
}

/**
 * node:test's own `test` inside the part this test file runs, so a failure names the test's own line, and a
 * function that registers nothing everywhere else. An importing module sees the value change at each part(n).
 * @type {typeof register}
 */
export let test = /** @type {any} */ (() => {});

/** Marks where a part begins: the tests registered from here on belong to it. */
export function part(number) {
  test = number === wanted ? register : /** @type {any} */ (() => {});
}
