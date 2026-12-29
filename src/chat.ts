// Doors I and II: a streamed, multi-turn chat with local helper commands.
// Every user/assistant turn goes to data/log.jsonl for Door III memory saves.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type OpenAI from "openai";
import { MODEL, createClient, loadConfig, systemMessage } from "./lib/client.js";
import { LOG_PATH, NOTES_PATH, logTurn, readLog } from "./lib/log.js";
import { MIN_SAVE_TOKENS } from "./lib/save-plan.js";
import { countTokens } from "./lib/tokens.js";

const config = loadConfig();
const client = createClient(config);

const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: "system", content: systemMessage(config) }];
let sessionTurns = 0;

function printHelp(): void {
  console.log("Commands:");
  console.log("  /stats         Show session turns, saved log turns, and estimated tokens toward 66,000");
  console.log("  /recent [n]    Show the last n saved turns from data/log.jsonl (default 6)");
  console.log("  /note <text>   Append a timestamped note to data/notes.md (for Door III --with)");
  console.log("  /help          Show this help");
  console.log("  /exit          Quit\n");
}

function printStats(): void {
  const saved = readLog();
  const estTokens = saved.reduce((sum, entry) => sum + countTokens(entry.content) + 4, 0);
  const remaining = Math.max(0, MIN_SAVE_TOKENS - estTokens);
  console.log(
    `[stats] session turns: ${sessionTurns} | log turns: ${saved.length} | est. log tokens: ${estTokens.toLocaleString("en-US")} (need ${remaining.toLocaleString("en-US")} more for ${MIN_SAVE_TOKENS.toLocaleString("en-US")})\n`,
  );
}

function printRecent(arg: string): void {
  const n = Math.min(30, Math.max(1, Number.parseInt(arg, 10) || 6));
  const saved = readLog().slice(-n);
  if (!saved.length) {
    console.log("[recent] No saved turns yet.\n");
    return;
  }
  for (const entry of saved) {
    const snippet = entry.content.replace(/\s+/g, " ").slice(0, 120);
    console.log(`  [${entry.timestamp.slice(0, 19)}] ${entry.role}: ${snippet}${entry.content.length > 120 ? "…" : ""}`);
  }
  console.log("");
}

function appendNote(note: string): void {
  if (!note) {
    console.log("Usage: /note <text>\n");
    return;
  }
  mkdirSync(dirname(NOTES_PATH), { recursive: true });
  appendFileSync(NOTES_PATH, `- [${new Date().toISOString()}] ${note}\n`);
  console.log(`[note] Saved to ${NOTES_PATH}\n`);
}

const existingTurns = readLog().length;
console.log(`You are talking to ${config.name} on ${MODEL} (campaign header: ${config.sourceId}).`);
console.log(`Every turn is appended to ${LOG_PATH} (${existingTurns} turns saved so far). Type /help for commands or /exit to stop.\n`);

const rl = createInterface({ input: stdin, output: stdout });
rl.on("SIGINT", () => {
  rl.close();
  process.exit(0);
});

while (true) {
  let text: string;
  try {
    text = (await rl.question("You: ")).trim();
  } catch {
    break; // input closed
  }
  if (!text) continue;
  if (text === "/exit" || text === "/quit") break;
  if (text === "/help") {
    printHelp();
    continue;
  }
  if (text === "/stats") {
    printStats();
    continue;
  }
  if (text === "/recent" || text.startsWith("/recent ")) {
    printRecent(text.slice("/recent".length).trim());
    continue;
  }
  if (text === "/note" || text.startsWith("/note ")) {
    appendNote(text.slice("/note".length).trim());
    continue;
  }

  messages.push({ role: "user", content: text });
  logTurn("user", text);

  stdout.write(`${config.name}: `);
  let reply = "";
  const t0 = Date.now();
  try {
    const stream = await client.chat.completions.create({ model: MODEL, messages, stream: true });
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content ?? "";
      reply += delta;
      stdout.write(delta);
    }
  } catch (err) {
    console.error(`\n[error] ${(err as Error).message}`);
    messages.pop();
    continue;
  }
  const seconds = ((Date.now() - t0) / 1000).toFixed(1);
  stdout.write(`\n(${seconds}s)\n\n`);

  messages.push({ role: "assistant", content: reply });
  logTurn("assistant", reply);
  sessionTurns++;
}

rl.close();
