// Door VI: function calling tools (gift list + personal memo store) and the loop that runs them.
// Usage: npm run tool   (or npm run tool -- "Save a memo tagged advent about finishing Door VI")
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type OpenAI from "openai";
import { MODEL, createClient, loadConfig, systemMessage } from "./lib/client.js";
import { GIFTS_PATH, MEMOS_PATH, logTurn } from "./lib/log.js";

type Gift = { person: string; gift: string; added: string };
type Memo = { id: number; title: string; content: string; tag: string; createdAt: string };

const tools: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "add_to_gift_list",
      description: "Add a gift idea for a person to the user's gift list.",
      parameters: {
        type: "object",
        properties: {
          person: { type: "string", description: "Who the gift is for" },
          gift: { type: "string", description: "The gift idea" },
        },
        required: ["person", "gift"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_gift_list",
      description: "List all gift ideas currently saved in the user's gift list.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "save_memo",
      description: "Save a short memo, idea, or project decision to the user's local memo store.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short title for the memo" },
          content: { type: "string", description: "Body of the memo or decision" },
          tag: { type: "string", description: "Optional category tag such as advent, work, or personal" },
        },
        required: ["title", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_memos",
      description: "Search saved memos by keyword or tag, or list all memos if no filter is given.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Optional keyword to match in title or content" },
          tag: { type: "string", description: "Optional exact tag filter" },
        },
      },
    },
  },
];

function readJsonArray<T>(path: string): T[] {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T[]) : [];
}

function writeJsonArray<T>(path: string, items: T[]): void {
  mkdirSync("data", { recursive: true });
  writeFileSync(path, JSON.stringify(items, null, 2));
}

function runTool(name: string, rawArgs: string): string {
  const args = JSON.parse(rawArgs || "{}") as Record<string, unknown>;

  if (name === "add_to_gift_list") {
    const person = typeof args.person === "string" ? args.person.trim() : "";
    const gift = typeof args.gift === "string" ? args.gift.trim() : "";
    if (!person || !gift) return JSON.stringify({ ok: false, error: "person and gift are required" });
    const gifts = readJsonArray<Gift>(GIFTS_PATH);
    gifts.push({ person, gift, added: new Date().toISOString() });
    writeJsonArray(GIFTS_PATH, gifts);
    return JSON.stringify({ ok: true, count: gifts.length, list: gifts.map((g) => `${g.person}: ${g.gift}`) });
  }

  if (name === "list_gift_list") {
    const gifts = readJsonArray<Gift>(GIFTS_PATH);
    return JSON.stringify({ ok: true, count: gifts.length, gifts });
  }

  if (name === "save_memo") {
    const title = typeof args.title === "string" ? args.title.trim() : "";
    const content = typeof args.content === "string" ? args.content.trim() : "";
    const tag = typeof args.tag === "string" && args.tag.trim() ? args.tag.trim().toLowerCase() : "general";
    if (!title || !content) return JSON.stringify({ ok: false, error: "title and content are required" });
    const memos = readJsonArray<Memo>(MEMOS_PATH);
    const memo: Memo = { id: memos.length + 1, title, content, tag, createdAt: new Date().toISOString() };
    memos.push(memo);
    writeJsonArray(MEMOS_PATH, memos);
    return JSON.stringify({ ok: true, memo, total: memos.length });
  }

  if (name === "search_memos") {
    const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
    const tag = typeof args.tag === "string" ? args.tag.trim().toLowerCase() : "";
    const memos = readJsonArray<Memo>(MEMOS_PATH).filter((m) => {
      if (tag && m.tag !== tag) return false;
      if (query && !m.title.toLowerCase().includes(query) && !m.content.toLowerCase().includes(query)) return false;
      return true;
    });
    return JSON.stringify({ ok: true, count: memos.length, memos });
  }

  return JSON.stringify({ ok: false, error: `unknown tool ${name}` });
}

const config = loadConfig();
const client = createClient(config);
const messages: OpenAI.ChatCompletionMessageParam[] = [
  {
    role: "system",
    content: `${systemMessage(config)} You can manage a gift list (add_to_gift_list, list_gift_list) and a local memo store (save_memo, search_memos).`,
  },
];

async function turn(text: string): Promise<void> {
  messages.push({ role: "user", content: text });
  logTurn("user", text);
  // The model may call tools a few times before it answers in words.
  for (let step = 0; step < 5; step++) {
    const res = await client.chat.completions.create({ model: MODEL, messages, tools });
    const msg = res.choices[0]?.message;
    if (!msg) return;
    messages.push(msg);
    const calls = msg.tool_calls ?? [];
    if (!calls.length) {
      const reply = msg.content ?? "";
      console.log(`${config.name}: ${reply}\n`);
      logTurn("assistant", reply);
      return;
    }
    for (const call of calls) {
      if (call.type !== "function") continue;
      const result = runTool(call.function.name, call.function.arguments);
      console.log(`  [tool] ${call.function.name}(${call.function.arguments}) -> ${result}`);
      messages.push({ role: "tool", tool_call_id: call.id, content: result });
    }
  }
}

const once = process.argv.slice(2).join(" ").trim();
if (once) {
  await turn(once);
} else {
  console.log(`Tools ready on ${config.name}: add_to_gift_list, list_gift_list, save_memo, search_memos. Type /exit to stop.`);
  console.log(`Try: "Save a memo tagged advent: completed Door VI custom memo tool" or "Add a scarf for my sister to the gift list."\n`);
  const rl = createInterface({ input: stdin, output: stdout });
  while (true) {
    let text: string;
    try {
      text = (await rl.question("You: ")).trim();
    } catch {
      break;
    }
    if (!text) continue;
    if (text === "/exit" || text === "/quit") break;
    try {
      await turn(text);
    } catch (err) {
      console.error(`[error] ${(err as Error).message}`);
    }
  }
  rl.close();
}
