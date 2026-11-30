"use strict";

const { createServer } = require("node:http");
const { prepare } = require("./fixture");

process.umask(0o027);
prepare(process.env.DATA_DIR ?? "/data");

const health = JSON.stringify({ ok: true });
const version = JSON.stringify({ version: process.env.K12_COMMIT ?? "local" });
const server = createServer((request, response) => {
  const path = request.url;
  const body = request.method === "GET" && (path === "/healthz" ? health : path === "/version" ? version : null);
  response.writeHead(body ? 200 : 404, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(body || '{"error":"not found"}');
});

process.once("SIGTERM", () => server.close());
process.once("SIGINT", () => server.close());
server.listen(Number(process.env.PORT ?? 8080), "0.0.0.0", () => {
  console.log("Listening on port " + server.address().port);
});
