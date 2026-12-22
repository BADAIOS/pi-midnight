// The pool preloads this module for unit files only. Direct node --import invocations may include both groups.
// A unit test gets test/helpers/pi-runtime.mjs: Pi's modules, and stand-ins for the person's Codex program and
// their cache, state, and Pi agent folders. An installed-program test, under test/integration or test/visual, runs
// script/setup and Pi as a person would, in the environment the run was given, so it gets none of that.
// Restore the original options before a test starts a program from another directory.
if (process.env.MIDNIGHT_TEST_NODE_OPTIONS !== undefined) {
  if (process.env.MIDNIGHT_TEST_NODE_OPTIONS) process.env.NODE_OPTIONS = process.env.MIDNIGHT_TEST_NODE_OPTIONS;
  else delete process.env.NODE_OPTIONS;
  delete process.env.MIDNIGHT_TEST_NODE_OPTIONS;
}
const installed = /[\\/]test[\\/](?:integration|visual)[\\/][^\\/]+$/.test(process.argv[1] ?? "");
if (!installed) await import("./pi-runtime.mjs");
