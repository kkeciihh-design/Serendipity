import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";
import "./golden-filesystem-guard.mjs";

function assertLocal(host) {
  const value = String(host ?? "localhost").replace(/^\[|\]$/g, "").toLowerCase();
  if (!["localhost", "127.0.0.1", "::1"].includes(value)) {
    throw new Error(`Golden tests block external network access (${value}). Use an explicit synthetic response.`);
  }
}
const originalFetch = globalThis.fetch;
globalThis.fetch = function (input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  assertLocal(url.hostname);
  return originalFetch(input, init);
};
for (const module of [http, https]) {
  for (const method of ["request", "get"]) {
    const original = module[method];
    module[method] = function (input, ...rest) {
      const options = typeof input === "string" || input instanceof URL ? new URL(input) : input;
      assertLocal(options?.hostname ?? options?.host);
      return original.call(this, input, ...rest);
    };
  }
}
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "object" && first?.path) return originalConnect.apply(this, args);
  assertLocal(typeof first === "object" ? first?.host : typeof args[1] === "string" ? args[1] : undefined);
  return originalConnect.apply(this, args);
};
const originalTlsConnect = tls.connect;
tls.connect = function (...args) {
  assertLocal(typeof args[0] === "object" ? args[0]?.host : typeof args[1] === "string" ? args[1] : undefined);
  return originalTlsConnect.apply(this, args);
};
syncBuiltinESMExports();
