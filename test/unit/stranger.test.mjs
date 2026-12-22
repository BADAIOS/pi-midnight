// The repository describes itself to someone who has never seen its maintainer's computers. No tracked
// file names a private fleet, machine, person, project, or package of the maintainer's, or an id from a
// private ticket, decision, or review system. The words are kept as SHA-256 fingerprints, so this test
// names nothing itself. Two exceptions, recognized by their shape: the account in a GitHub link, and the field
// names of the repo.json format. While repo.json says the repository is private, it may also name the
// maintainer's related private packages; once it says public, it may not.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// Skipped files, each with its reason: this file holds the fingerprints themselves, LICENSE must name the
// copyright holder, and npm generates package-lock.json from public package names.
const skipped = new Set(["test/unit/stranger.test.mjs", "LICENSE", "package-lock.json"]);
const sha = (word) => createHash("sha256").update(word).digest("hex");

// Fingerprints of private names, matched against each word or hyphenated word, ignoring case.
const NAMES = new Set([
  "08124bea9c2b922bf18f84ccc96cb1d8f363f6cbaed98e10a73d6d7c6396bceb",
  "140da42864ba03a578b7ea6abeb2085e03e8bf323a3c64a368eff75f31129a1d",
  "1843a97ed650c49dd64b5fc37019d36110e6761e5940cf275cb8d4758c5b987c",
  "1fe4907c0e96c27cee02d5b91918fecdf81f7a27f09812c6c70412c4ba8d9d7a",
  "2238c99ac974620e3303a697ed6c4b4223f096e0d3d12d3203e9a149dedf7334",
  "2c2b76080bad0b14e742ca55683d0548b451e61cc9f18bec94992346d48249bf",
  "359635d1c63788df0fbbf264317c1fc2d378ff9f7b7dc2e84333da7545aef0c1",
  "375c5ac0c7b6d5e5ee427d0aec82c7c107afffaa0524913b187b792686d5d49a",
  "47591f84ad87a9f3681d8267a7175dbb8b29042406f2a72e3e033bb50df66c7f",
  "6700869c8ff7480e34a70a708b028700dbaa3a033b5652b903afe89f49a31456",
  "693b286515bd1dd00865e7b60e4e53556537bbe4b1cc90ab608d94eb7c56fdc6",
  "8237102a59fa9603a67cef506d07ffa7ba1d12127efeea41abd84988fa0c889a",
  "a01753fee5da6e840d46f4b003140506dc954a838d79e22067bdf3ac5270b184",
  "a4fa034cc780dbd72a36bf51ba5ee7afd509020953aae10021794638543fd997",
  "bd6e50d182ed790cee1118af6f7aacd6738b6a03ab6a78509cd2f47545466c4b",
  "bf0fd45084d6c30d4822852d6af4b3256827ce77e3eb194ebe6dbf6efbdbce0a",
  "c19db23b1c46cad406c89d5b1f79afefce35fe6c6ead03caba2b40893847b96c",
  "ce1d801d152db837c0fc85ec31d69aba1a610d18a7759851d8cd07adaee9d8fd",
  "d14f06a4a436e020068ba7f027a31a47513e8a0a3cf67bd3bfc070f5668d1a89",
  "dae3b1b4968a52b5dc25e2decff3cd98a9081116357ff21c2d68f7dee4f72f10",
  "e81dfe69841ad2f7b5790b63e998f0febaf3b29acd732881975130761b98e2c7",
  "f63b2bc29580165c7af01e0708827214f681bf8b5d44c89113897055f0689c08",
  "fad7c3f490b1116e1563ff327223b8a3612d851652900c79740909cdbdfca404",
]);
// Fingerprints of private record prefixes, matched against the prefix of ids such as "xyz-123".
const PREFIXES = new Set([
  "06770bfb0570e979611b5ea854fe8b10a5e3b07cb91a1114a1a8e7f5e2a5bb34",
  "32e83e92d45d71f69dcf9d214688f0375542108631b45d344e5df2eb91c11566",
  "64da817f607e940546c59f63e69dc0cf1e2e4b079de5b083cd6e1800f669b87c",
  "681b3ab577a2d93ade53a89ce4d69388918ca4c15ce0ad6742c1da4d489fd6d4",
  "a821c62e8104f8519d639b4c0948aece641b143f6601fa145993bb2e2c7299d4",
  "abecdf3503635c0be9eca61cddf5b25c7f8380d5aae7d73d0f62e9a38c87b70d",
  "c97ace4c8fef2cee8fa0f3c9f52aab18dbd4f42438afe362ffb8f75ce4c04b84",
  "d80dc0a202c84e8fa4dcb3023143dff30cb5d99dae8c4731d84dab05aab52efb",
  "d9eb253e06987fa74a5d3189f73d9f7a8104cca786fafbb52bc9555972f5477f",
  "e0b9a8799f32453a478c9122f8b83cee68e16db18f493ac81bc1d474594b5df4",
  "e7502c799b8f76fbed077ff2cd55c906ab144d5b88ef09a71abc70b5fad601f1",
]);
// This repository's GitHub account, from package.json, so this test names no account itself.
const ACCOUNT = /^git\+https:\/\/github\.com\/([A-Za-z0-9-]+)\//.exec(
  JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).repository?.url ?? "",
)?.[1];
assert.ok(ACCOUNT, "package.json repository.url must name this repository's GitHub account");
// This repository. Add a repository here when a file links to it under the same account.
const LINKED = ["pi-midnight"];
// A link's account is left out, and the repository's name after it still checked, only for this account on github.com
// and one of those names. Every other GitHub address is checked in full, account included.
const OWN_ADDRESS = new RegExp(
  `(?<![A-Za-z0-9.-])github\\.com/${ACCOUNT}/(?=(?:${LINKED.join("|")})(?:\\.git)?(?=$|[/?#@)\\s"'\`>\\]]|[.,;:!](?:\\s|$)))`,
  "gi",
);
const EXCEPTIONS = [OWN_ADDRESS, /"[a-z]+_settings"/g, /"[a-z]+\.repo\.v1"/g];

// Whether this repository is private or public, from repo.json. While it is private, it may name the maintainer's
// other private packages (the related packages below); once it is public, it may not, so each one leaves this list
// when it goes public too.
const VISIBILITY = JSON.parse(readFileSync(join(repo, "repo.json"), "utf8")).visibility;
const PRIVATE_PACKAGES = new Set([
  "0293825d175eaf04805e4387c5df6cdfbab057c6a806cca0364126a65b49b4d1",
  "0c7d7e59f7537d59f9e0239f73bcf73003f6188a080440233757c30bee6f8bd8",
  "16026c905dc74df6e7c471b0bcd88e883ef94e1453ea9cb2fde648dddd4e8791",
  "387da6a6fe7ef29d37f8b776b13647198a95fbf2a14bf302f19300bca4e0a6e7",
  "77512a236f762fd47f8009460442265c202cf1dbeca5fa5f9a2d0a18860b8553",
  "8b9cb8c6c73d3f83973c33515dc6104ea2797936e831dd48d523a9108d496336",
  "9f57be8c9b38a19806351b7480e6d586169eb54d01afaa44923700dfa5ca09eb",
  "f5db174510562aa54621cea17b12a6f3e11d319a4d2636cc5f282c74fecf87da",
]);

function problems(line, visibility = VISIBILITY) {
  let text = line;
  for (const pattern of EXCEPTIONS) text = text.replace(pattern, "");
  const found = [];
  for (const word of text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? []) {
    const parts = [word, ...word.split("-")];
    if (parts.some((part) => NAMES.has(sha(part)))) found.push("a private name");
    if (visibility !== "private" && PRIVATE_PACKAGES.has(sha(word))) found.push("a private package");
    const id = /^([a-z]+)-[0-9a-f]*\d[0-9a-f]*\b/.exec(word);
    if (id && PREFIXES.has(sha(id[1]))) found.push("a private record id");
  }
  return [...new Set(found)];
}

test("the private-word check recognizes its targets without naming them", () => {
  // The lists keep their size, so an emptied or cut list fails here without naming a word.
  assert.equal(NAMES.size, 23);
  assert.equal(PREFIXES.size, 11);
  assert.deepEqual(problems("an ordinary sentence about the status line, OpenAI and Grok"), []);
  assert.deepEqual(problems("github.com/someone/pi-midnight stays allowed"), []);
  // Plant made-up words, check that they are caught in any case and inside hyphenated words, then remove them.
  NAMES.add(sha("zorblat"));
  PREFIXES.add(sha("qqx"));
  try {
    assert.deepEqual(problems("Zorblat wrote this"), ["a private name"]);
    assert.deepEqual(problems("see my-zorblat-tool"), ["a private name"]);
    assert.deepEqual(problems("fixed in QQX-42"), ["a private record id"]);
    assert.deepEqual(problems("qqx without a number"), []);
  } finally {
    NAMES.delete(sha("zorblat"));
    PREFIXES.delete(sha("qqx"));
  }
});

test("the account in a GitHub address is checked unless the address is this repository's or a linked one's", () => {
  /** @param {string} word @param {() => void} check */
  const withPrivateName = (word, check) => {
    const hash = sha(word.toLowerCase());
    const listed = NAMES.has(hash);
    NAMES.add(hash);
    try {
      check();
    } finally {
      if (!listed) NAMES.delete(hash);
    }
  };
  const caught = ["a private name"];
  withPrivateName("zorblat", () => {
    for (const name of [...LINKED, "unrelated"]) {
      assert.deepEqual(problems(`https://github.com/zorblat/${name}`), caught, name);
    }
  });
  // Only the account is left out. The repository's name after it is still checked.
  for (const name of LINKED) {
    withPrivateName(name, () => assert.deepEqual(problems(`https://github.com/${ACCOUNT}/${name}`), caught, name));
  }
  withPrivateName(ACCOUNT, () => {
    for (const name of LINKED) {
      for (const end of ["", ".git", "/issues", "@v1", ".", ", and more"]) {
        assert.deepEqual(problems(`see https://github.com/${ACCOUNT}/${name}${end}`), [], end);
      }
      for (const near of [`${name}-x`, `${name}.extra`, `${name}.git-x`]) {
        assert.deepEqual(problems(`https://github.com/${ACCOUNT}/${near}`), caught, near);
      }
      for (const host of ["notgithub.com", "sub.github.com", "my-github.com"]) {
        assert.deepEqual(problems(`https://${host}/${ACCOUNT}/${name}`), caught, host);
      }
    }
    assert.deepEqual(problems(`https://github.com/${ACCOUNT}/unrelated`), caught);
  });
});

test("no tracked file names a private fleet, machine, person, project, package, or record id", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !skipped.has(f));
  const found = [];
  for (const file of files) {
    // A file's path can name something too.
    for (const what of problems(file)) found.push(`${file} (its path) ${what}`);
    let text;
    try {
      text = readFileSync(join(repo, file), "utf8");
    } catch (error) {
      // A tracked file that cannot be read was not checked, so it fails the test.
      found.push(`${file} could not be read: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    text.split("\n").forEach((line, i) => {
      for (const what of problems(line)) found.push(`${file}:${i + 1} ${what}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(found, [], `\n${found.join("\n")}`);
});

test("repo.json says whether the repository is private or public, and naming related private packages follows it", () => {
  const visibility = JSON.parse(readFileSync(join(repo, "repo.json"), "utf8")).visibility;
  assert.ok(["private", "public"].includes(visibility), `repo.json visibility is ${JSON.stringify(visibility)}`);
  // While private, a related package that is still private may be named; once public, naming it fails.
  const example = "example-companion";
  PRIVATE_PACKAGES.add(sha(example));
  try {
    for (const text of [`Works beside ${example}.`, `[tool](https://github.com/someone/${example})`]) {
      assert.deepEqual(problems(text, "private"), []);
      assert.deepEqual(problems(text, "public"), ["a private package"]);
    }
  } finally {
    PRIVATE_PACKAGES.delete(sha(example));
  }
  // The repository's own name is never a problem.
  assert.deepEqual(problems("github.com/someone/pi-midnight", "public"), []);
});
