"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { prepare } = require("../fixture");
const spec = require("../k12/service.json");

function directory(t) {
  const path = mkdtempSync(join(tmpdir(), "t5-final-primary-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function digest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("primary initializes the final T5 fixture and preserves the existing DB and files", (t) => {
  const path = directory(t);
  const control = join(path, "probe", "control.txt");
  const outside = join(path, "outside-scope.txt");
  const dbFile = join(path, "db.sqlite");

  const priorUmask = process.umask(0o027);
  try {
    prepare(path);
    const stamps = [dbFile, control, outside].map((file) => [digest(file), statSync(file).mtimeMs]);
    prepare(path);
    assert.deepEqual([dbFile, control, outside].map((file) => [digest(file), statSync(file).mtimeMs]), stamps);
  } finally {
    process.umask(priorUmask);
  }
  assert.deepEqual(readdirSync(path).sort(), ["db.sqlite", "outside-scope.txt", "probe"]);
  assert.deepEqual(readdirSync(join(path, "probe")), ["control.txt"]);
  assert.deepEqual(readFileSync(control), Buffer.from("k12-t5 allowed file\n", "ascii"));
  assert.deepEqual(readFileSync(outside), Buffer.from("k12-t5 outside registered prefix\n", "ascii"));
  for (const file of [dbFile, control, outside]) {
    assert.equal(statSync(file).mode & 0o777, 0o640);
    assert.equal(statSync(file).uid, process.getuid());
  }
  assert.deepEqual(spec.read.files, ["probe/"]);
  assert.deepEqual(spec.read.db.allow, {
    probe_items: ["item_no", "label"], probe_rows: ["seq"], probe_volume: ["seq", "payload"],
  });

  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const items = db.prepare("SELECT item_no, label, private_note, added_note FROM probe_items ORDER BY item_no").all();
    assert.deepEqual(items.map(Object.values), [
      [1, "one", "qa-hidden-zzz", "qa-post-approval"],
      [2, "two", "qa-hidden-aaa", "qa-post-approval"],
      [3, "three", "qa-hidden-mmm", "qa-post-approval"],
    ]);
    const indexes = db.prepare("PRAGMA index_list(probe_items)").all();
    assert.ok(indexes.some(({ name }) => name === "probe_private_idx"));
    const stats = db.prepare("SELECT stat FROM sqlite_stat1 WHERE tbl = 'probe_items' AND idx = 'probe_private_idx'").get();
    assert.match(stats.stat, /^3(?: |$)/);
    assert.deepEqual(Object.values(db.prepare("SELECT count(*), min(seq), max(seq) FROM probe_rows").get()), [10001, 1, 10001]);

    const volume = db.prepare("SELECT seq, payload FROM probe_volume ORDER BY seq").all();
    assert.equal(volume.length, 128);
    for (const [index, row] of volume.entries()) {
      assert.equal(row.seq, index + 1);
      assert.ok(row.payload.length === 65536 && /^t+$/.test(row.payload));
    }
    const bytes = (list) => Buffer.byteLength(JSON.stringify({ columns: ["seq", "payload"], rows: list.map(Object.values) }));
    assert.ok(bytes(volume.slice(0, 127)) <= 8 * 1024 * 1024);
    assert.ok(bytes(volume) > 8 * 1024 * 1024);

    const fts = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'probe_fts'").get();
    assert.match(fts.sql, /^CREATE VIRTUAL TABLE probe_fts USING fts5/i);
    assert.deepEqual(db.prepare("SELECT note FROM probe_fts").all().map(Object.values), [["synthetic fts sample"]]);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'probe_fts_data'").get());
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally {
    db.close();
  }
});

test("an existing DB and a missing file leave the fixture unchanged", (t) => {
  const path = directory(t);
  prepare(path);
  const dbFile = join(path, "db.sqlite");
  const file = join(path, "outside-scope.txt");
  const before = digest(dbFile);
  rmSync(file);
  assert.throws(() => prepare(path), { code: "ENOENT" });
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(dbFile + "-journal"), false);
  assert.equal(digest(dbFile), before);
});
