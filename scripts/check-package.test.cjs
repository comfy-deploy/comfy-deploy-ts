// Run with: node --test scripts/check-package.test.cjs
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { findSecrets } = require("./check-package.cjs");

const repo = path.join(__dirname, "..");
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const a = (n) => "a1B2".repeat(20).slice(0, n);
// Made up here, so that no key-like text is written in this file.
const fakeKey = [b64({ alg: "HS256", typ: "JWT" }), b64({ user_id: "user_fake", iat: 1 }), a(43)].join(".");

/** A small copy of this package, in its own git repo. */
function makePackage(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-package-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  write("package.json", JSON.stringify({ name: "x", version: "1.0.0", scripts: { prepack: pkg.scripts.prepack } }));
  for (const name of [".npmignore", ".gitignore", "scripts/check-package.cjs"]) {
    write(name, fs.readFileSync(path.join(repo, name), "utf8"));
  }
  write("src/index.ts", "export const ok = 1;\n");
  for (const [name, text] of Object.entries(extra)) write(name, text);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return { dir, write };
}

const pack = (dir) => spawnSync("npm", ["pack"], { cwd: dir, encoding: "utf8", shell: process.platform === "win32" });
const packed = (dir) => fs.readdirSync(dir).some((name) => name.endsWith(".tgz"));

test("a clean package, with build output, is packed", (t) => {
  const { dir, write } = makePackage(t);
  write("index.js", "exports.ok = 1;\n"); // ignored by git, like real build output
  const result = pack(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(packed(dir));
});

test("a local file that isn't in git stops the release", (t) => {
  const { dir, write } = makePackage(t);
  write("test.ts", "console.log(1);\n");
  const result = pack(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /test\.ts: not committed to git/);
  assert.ok(!packed(dir));
});

test("a key stops the release, even in a committed file, and isn't printed", (t) => {
  const { dir } = makePackage(t, { "src/a.ts": `\nconst key = "${fakeKey}";\n` });
  const result = pack(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /src\/a\.ts:2: possible API key or token/);
  assert.ok(!(result.stdout + result.stderr).includes(fakeKey));
  assert.ok(!packed(dir));
});

test("a key in build output stops the release", (t) => {
  const { dir, write } = makePackage(t);
  write("index.js", `exports.key = "${fakeKey}";\n`);
  assert.notEqual(pack(dir).status, 0);
  assert.ok(!packed(dir));
});

test("without git the release stops instead of skipping the check", (t) => {
  const { dir } = makePackage(t);
  fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
  const result = pack(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not run/);
});

test("every kind of secret is found", () => {
  const samples = [
    fakeKey,
    "AKIA" + "ABCD1234".repeat(2),
    "sk_live_" + a(24),
    "rk_live_" + a(24),
    "whsec_" + a(32),
    "sk-proj-" + a(48),
    "ghp_" + a(36),
    "npm_" + a(36),
    "ak-" + a(22),
    "-----BEGIN RSA " + "PRIVATE KEY-----",
    "postgresql://me:" + "pass@db.example.com/x",
    "redis://:" + "pass@cache.example.com",
  ];
  for (const sample of samples) {
    assert.equal(findSecrets(`x = "${sample}"`).length, 1, sample.slice(0, 8));
  }
});

test("ordinary SDK text is not taken for a secret", () => {
  const text = [
    'bearer: process.env["COMFYDEPLOY_BEARER"] ?? ""',
    "bearer: '<YOUR_BEARER_TOKEN_HERE>'",
    "pk_live_" + a(24),
    "https://api.comfydeploy.com/api/run/123e4567-e89b-12d3-a456-426614174000",
    "integrity sha512-" + a(60),
    "task-management-and-other-long-words-with-dashes-inside",
  ].join("\n");
  assert.deepEqual(findSecrets(text), []);
});
