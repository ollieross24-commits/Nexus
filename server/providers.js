// The two ways of reaching Claude. A provider is { name, complete({ model, system, content, schema, signal }) }
// and resolves to the text, or to the parsed object when a schema is given.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const stop = (message) => new Error(message);
const REASONS = {
  refusal: "Claude declined to work on this one.",
  max_tokens: "The answer was too long and got cut off, so nothing was saved. Split the source into smaller parts.",
  schema_enforcement_failed: "Claude could not produce a tidy answer. Try again.",
};

function onPath(command) {
  const names = process.platform === "win32" ? [`${command}.exe`] : [command]; // .cmd shims need a shell
  return (process.env.PATH ?? "").split(path.delimiter).some((dir) => dir && names.some((n) => fs.existsSync(path.join(dir, n))));
}

export function detectProvider(env = process.env) {
  const forced = env.NEXUS_AI;
  if (forced === "off") return null;
  if (forced === "api" || forced === "claude-cli") return forced;
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return "api";
  const config = path.join(os.homedir(), ".config", "anthropic");
  if (["credentials", "credentials.json"].some((f) => fs.existsSync(path.join(config, f)))) return "api";
  return onPath("claude") ? "claude-cli" : null;
}

export function apiProvider() {
  let client;
  return {
    name: "api",
    async complete({ model, system, content, schema, signal }) {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      client ??= new Anthropic();
      const params = {
        model,
        max_tokens: 64000,
        system,
        messages: [{ role: "user", content }],
        output_config: { effort: "low", ...(schema && { format: { type: "json_schema", schema } }) },
      };
      let message;
      try {
        // Server-side fallback exists for Sonnet only.
        const stream = model.includes("sonnet")
          ? client.beta.messages.stream({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }, { signal })
          : client.messages.stream(params, { signal });
        message = await stream.finalMessage();
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error instanceof Anthropic.AuthenticationError) throw stop("The Anthropic API key was not accepted.");
        if (error instanceof Anthropic.RateLimitError) throw stop("The Anthropic API is rate limiting you. Wait a minute and try again.");
        if (error instanceof Anthropic.APIConnectionError) throw stop("The Anthropic API could not be reached.");
        if (error instanceof Anthropic.APIError) throw stop(`The Anthropic API returned an error: ${error.message}`);
        throw error;
      }
      if (REASONS[message.stop_reason]) throw stop(REASONS[message.stop_reason]);
      const text = message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      return schema ? parseJSON(text) : text;
    },
  };
}

function parseJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw stop(REASONS.schema_enforcement_failed);
  }
}

function run(args, input, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, { cwd: os.tmpdir(), signal, timeout: 15 * 60_000, windowsHide: true });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err = (err + d).slice(-2000)));
    child.stdin.on("error", () => {}); // a child that dies early reports through "close"
    child.on("error", (error) =>
      reject(error.code === "ENOENT" ? stop("The claude command was not found.") : error));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

export function cliProvider() {
  return {
    name: "claude-cli",
    async complete({ model, system, content, schema, signal }) {
      const media = content.some((b) => b.type !== "text");
      const args = ["-p", "--model", model, "--tools", "", "--strict-mcp-config", "--setting-sources", "",
        "--no-session-persistence", "--system-prompt", system,
        ...(media ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"] : ["--output-format", "json"]),
        ...(schema ? ["--json-schema", JSON.stringify(schema)] : [])];
      const input = media
        ? `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`
        : content.map((b) => b.text).join("\n\n");
      const { code, out, err } = await run(args, input, signal);
      let result;
      for (const line of out.trim().split("\n").reverse()) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.type === "result") {
            result = parsed;
            break;
          }
        } catch {}
      }
      if (!result) throw stop(`Claude Code did not answer. ${err.trim().split("\n").pop() || `It exited with code ${code}.`}`);
      if (REASONS[result.stop_reason]) throw stop(REASONS[result.stop_reason]);
      if (result.is_error) throw stop(`Claude Code reported: ${result.result || result.subtype || "an error"}`);
      if (!schema) return result.result ?? "";
      return result.structured_output ?? parseJSON(result.result ?? "");
    },
  };
}
