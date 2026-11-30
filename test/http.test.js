"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { existsSync, mkdtempSync, rmSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { test } = require("node:test");

test("HTTP is ready after fixture initialization, with the full commit and graceful shutdown", { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "t5-final-http-"));
  const version = "52".repeat(20);
  const child = spawn(process.execPath, ["server.js"], {
    cwd: join(__dirname, ".."),
    env: { ...process.env, DATA_DIR: directory, PORT: "0", K12_COMMIT: version },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exit = once(child, "exit");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
  const output = createInterface({ input: child.stdout });
  try {
    const [line] = await Promise.race([
      once(output, "line", { signal: AbortSignal.timeout(5000) }),
      exit.then(([code, signal]) => { throw new Error("Exited before ready: " + (code ?? signal) + "\n" + stderr); }),
    ]);
    const listening = /^Listening on port (\d+)$/.exec(line);
    assert.ok(listening, line);
    const url = "http://127.0.0.1:" + listening[1];
    const get = (path) => fetch(url + path, { signal: AbortSignal.timeout(5000) });
    const health = await get("/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    const revision = await get("/version");
    assert.equal(revision.status, 200);
    assert.deepEqual(await revision.json(), { version });
    assert.equal((await get("/db.sqlite")).status, 404);

    const db = join(directory, "db.sqlite");
    assert.equal(statSync(db).mode & 0o777, 0o640);
    for (const suffix of ["-journal", "-wal", "-shm"]) assert.equal(existsSync(db + suffix), false);
    child.kill("SIGTERM");
    assert.deepEqual(await exit, [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    rmSync(directory, { recursive: true, force: true });
  }
});
