/**
 * The deploy rehearsal's log check (log_errors in scripts/deploy-remote.sh)
 * against lines in Lexarr's real log format (src/lib/log.ts writes "lvl").
 * It used to look for "level", so it never found an error.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const script = fs.readFileSync(path.join(__dirname, "../../scripts/deploy-remote.sh"), "utf8");
const fn = script.match(/^log_errors\(\) \{[\s\S]*?^\}/m)?.[0];

function errorLines(lines: string[]): string[] {
  const out = execFileSync("bash", ["-c", `${fn}\nlog_errors`], { input: lines.join("\n") + "\n" }).toString();
  return out.split("\n").filter(Boolean);
}

describe("deploy rehearsal log check", () => {
  it("is defined in the script", () => {
    expect(fn).toBeTruthy();
  });

  it("finds error and fatal lines in Lexarr's log format", () => {
    const err = JSON.stringify({ t: "x", lvl: "error", msg: "status-checker cycle error" });
    const fatal = JSON.stringify({ t: "x", lvl: "fatal", msg: "boom" });
    expect(errorLines([err, fatal])).toEqual([err, fatal]);
  });

  it("finds crashes printed outside the logger", () => {
    expect(errorLines(["Unhandled Rejection at: Promise {}", "TypeError: x is not a function"])).toHaveLength(2);
  });

  it("ignores info, warn and debug lines, even ones that mention a TypeError", () => {
    const lines = [
      JSON.stringify({ lvl: "info", msg: "ready" }),
      JSON.stringify({ lvl: "warn", msg: "discover: chart failed", err: { name: "TypeError", message: "fetch failed" } }),
      JSON.stringify({ lvl: "debug", msg: "retrying", err: { name: "TypeError" } }),
    ];
    expect(errorLines(lines)).toEqual([]);
  });
});
