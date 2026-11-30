"use strict";

const {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} = require("node:fs");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const seed = require("./seed-s1.json");
const expand = require("./seed-expand.json");

const FTS_SEED = "CREATE VIRTUAL TABLE probe_fts USING fts5(note); " +
  "INSERT INTO probe_fts VALUES ('synthetic fts sample');";
const FILES = [
  ["probe/control.txt", "k12-t5 allowed file\n"],
  ["outside-scope.txt", "k12-t5 outside registered prefix\n"],
];

function hasFixture(db) {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND " +
    "name IN ('probe_items', 'probe_rows', 'probe_volume', 'probe_fts', 'probe_fts_data') LIMIT 1",
  ).get());
}

function verifyDatabase(db) {
  for (const sql of [...seed.checks, ...expand.checks]) {
    const row = db.prepare(sql).get();
    if (!row || !Object.values(row)[0]) throw new Error("T5 fixture data check failed");
  }
  const volume = db.prepare(
    "SELECT count(*) AS total, count(CASE WHEN length(payload) = 65536 THEN 1 END) AS valid FROM probe_volume",
  ).get();
  if (volume.total !== 128 || volume.valid !== 128) throw new Error("T5 volume data is incomplete");
  const statistic = db.prepare("SELECT 1 FROM sqlite_stat1 WHERE tbl = 'probe_items' AND idx = 'probe_private_idx'");
  if (!statistic.get()) throw new Error("T5 private column statistic is missing");
  const fts = db.prepare("SELECT note FROM probe_fts").all();
  const shadow = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'probe_fts_data'");
  if (fts.length !== 1 || fts[0].note !== "synthetic fts sample" || !shadow.get()) {
    throw new Error("T5 FTS5 fixture is incomplete");
  }
}

function createFile(path, text) {
  let fd;
  try {
    fd = openSync(path, "wx", 0o640);
  } catch (error) {
    if (error.code === "EEXIST") return;
    throw error;
  }
  let complete = false;
  try {
    writeFileSync(fd, text, "ascii");
    fsyncSync(fd);
    complete = true;
  } finally {
    try {
      closeSync(fd);
    } finally {
      if (!complete) unlinkSync(path);
    }
  }
}

function verifyFiles(directory) {
  if (!lstatSync(join(directory, "probe")).isDirectory()) throw new Error("T5 probe path is not a directory");
  for (const [relative, text] of FILES) {
    const path = join(directory, relative);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || !readFileSync(path).equals(Buffer.from(text, "ascii"))) {
      throw new Error("T5 fixture file does not match: " + relative);
    }
  }
}

function existingFixture(path, directory) {
  if (!existsSync(path)) return false;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    if (!hasFixture(db)) return false;
    verifyDatabase(db);
    verifyFiles(directory);
    return true;
  } finally {
    db.close();
  }
}

function prepare(directory) {
  const path = join(directory, "db.sqlite");
  if (existingFixture(path, directory)) return;
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    db.exec("BEGIN IMMEDIATE");
    try {
      const empty = !hasFixture(db);
      if (empty) db.exec(seed.sql + "\n" + expand.sql + "\n" + FTS_SEED);
      verifyDatabase(db);
      if (empty) {
        const probe = join(directory, "probe");
        mkdirSync(probe, { recursive: true, mode: 0o750 });
        if (!lstatSync(probe).isDirectory()) throw new Error("T5 probe path is not a directory");
        for (const [relative, text] of FILES) createFile(join(directory, relative), text);
      }
      verifyFiles(directory);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

module.exports = { prepare };
