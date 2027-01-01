#!/usr/bin/env node
// Runs before every `npm pack` and `npm publish` (the "prepack" script).
// .npmignore lets every .ts/.js/.json file in the folder into the package, so this
// stops the release if the package would contain:
//   1. a file git doesn't know about, such as a local scratch file, or
//   2. something that looks like a key or password.
// Findings name the file, line and kind of secret, never the secret itself.
// The extension is .cjs so that .npmignore keeps this file out of the package.
"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const SECRETS = [
  ["API key or token (JWT)", /eyJ[\w-]{8,}\.eyJ[\w-]{10,}\.[\w-]{20,}/],
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["Stripe or Clerk secret key", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/],
  ["webhook secret", /\bwhsec_[A-Za-z0-9+/=]{20,}/],
  ["OpenAI-style key", /\bsk-(?:proj-|ant-|or-|svcacct-)?[A-Za-z0-9_-]{32,}/],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ["npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["Modal token", /\ba[ks]-[A-Za-z0-9]{22}\b/],
  ["private key", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ["database URL with a password", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:/@"'`]*:[^\s@"'`]+@/],
];

/** Secrets in one text, as { line, kind }. */
function findSecrets(text) {
  const found = [];
  text.split("\n").forEach((content, i) => {
    for (const [kind, pattern] of SECRETS) {
      if (pattern.test(content)) found.push({ line: i + 1, kind });
    }
  });
  return found;
}

/** Problems with the package that would be published from `root`. */
function checkPackage(root) {
  const run = (cmd, args) =>
    execFileSync(cmd, args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1 << 28,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const [pack] = JSON.parse(
    run("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"]),
  );
  const files = pack.files.map((f) => f.path);
  if (files.length === 0) throw new Error("npm listed no files");

  // Build output is in .gitignore, so it isn't listed here.
  const unknown = new Set(
    run("git", ["ls-files", "--others", "--exclude-standard", "-z"])
      .split("\0")
      .filter(Boolean),
  );

  const problems = [];
  for (const file of files) {
    if (unknown.has(file)) {
      problems.push(`${file}: not committed to git`);
    }
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const { line, kind } of findSecrets(text)) {
      problems.push(`${file}:${line}: possible ${kind}`);
    }
  }
  return { files, problems };
}

module.exports = { checkPackage, findSecrets };

if (require.main === module) {
  let result;
  try {
    result = checkPackage(path.join(__dirname, ".."));
  } catch (error) {
    console.error(`Package check could not run, so nothing was published: ${error.message}`);
    process.exit(1);
  }
  if (result.problems.length > 0) {
    console.error("Package check failed, so nothing was published:");
    for (const problem of result.problems) console.error(`  - ${problem}`);
    console.error("Delete the file or remove the secret. If a real key was ever published, switch it off too.");
    process.exit(1);
  }
  console.error(`Package check passed (${result.files.length} files).`);
}
