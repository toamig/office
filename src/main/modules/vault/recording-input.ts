import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { ChatLine } from "../../../shared/models";

export const Cursor = z.object({
  chat: z.number().int().nonnegative().default(0),
  terminal: z.object({ stamp: z.string(), offset: z.number().int().nonnegative() }).optional(),
});
export type Cursor = z.infer<typeof Cursor>;

const LIMIT = 24_000;

/** A brain file the session itself wrote or edited: its path in the brain and the new text, clipped. */
export interface FiledNote {
  path: string;
  text: string;
}

const FILED_CLIP = 1500;
const FILED_FILES = 20;
const WRITE_TOOLS = new Set(["write", "edit", "multiedit"]);

/** The path inside the brain root, with forward slashes, or null when the file is outside it (or is Git's own). */
export function brainRelative(root: string, file: unknown): string | null {
  if (!root || typeof file !== "string" || !file) return null;
  const path = relative(resolve(root), resolve(root, file));
  const inside = path.replaceAll("\\", "/");
  if (!path || inside.startsWith("..") || isAbsolute(path) || inside === ".git" || inside.startsWith(".git/")) return null;
  return inside;
}

/**
 * The brain files a session wrote or edited itself, from the tool calls of its transcript: Write gives the whole
 * new text, Edit and MultiEdit the new pieces. A file touched twice is one entry; each is clipped.
 */
export function filedNotes(events: ReadonlyArray<{ t: string; name?: string; input?: Record<string, unknown> }>, root: string): FiledNote[] {
  const files = new Map<string, string[]>();
  for (const event of events) {
    if (event.t !== "tool-use" || !event.name || !WRITE_TOOLS.has(event.name.toLowerCase()) || !event.input) continue;
    const path = brainRelative(root, event.input["file_path"] ?? event.input["path"]);
    if (!path) continue;
    const pieces: unknown[] = [event.input["content"], event.input["new_string"],
      ...(Array.isArray(event.input["edits"]) ? event.input["edits"].map((edit) => (edit as Record<string, unknown> | null)?.["new_string"]) : [])];
    const text = pieces.filter((piece): piece is string => typeof piece === "string" && piece.trim() !== "");
    if (text.length === 0) continue;
    files.set(path, [...(files.get(path) ?? []), ...text]);
  }
  return [...files].slice(-FILED_FILES).map(([path, texts]) => ({ path, text: texts.join("\n...\n").slice(0, FILED_CLIP) }));
}

function readTail(path: string, previous: Cursor["terminal"]) {
  let handle: number | undefined;
  try {
    handle = openSync(path, "r");
    const stat = fstatSync(handle);
    const stamp = `${stat.birthtimeMs}:${stat.ino}`;
    const offset = stamp === previous?.stamp ? previous.offset : 0;
    const start = Math.max(offset <= stat.size ? offset : 0, stat.size - LIMIT);
    const buffer = Buffer.alloc(stat.size - start);
    const count = readSync(handle, buffer, 0, buffer.length, start);
    return { cursor: { stamp, offset: start + count }, text: buffer.subarray(0, count).toString("utf8") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

export function readRecording(chats: string, terminals: string, id: string, cursor: Cursor, brainRoot = "") {
  if (!/^[A-Za-z0-9-]+$/.test(id)) throw new Error("Invalid session id.");
  const chatPath = join(chats, id, "chat.jsonl");
  const terminalPath = join(terminals, `${id}.log`);
  const chat = readChat(chatPath, cursor.chat, brainRoot);
  const current = readTail(terminalPath, cursor.terminal);
  const old = current && cursor.terminal?.stamp !== current.cursor.stamp
    ? readTail(`${terminalPath}.1`, cursor.terminal)
    : null;
  const terminal = stripVTControlCharacters(`${old?.text ?? ""}\n${current?.text ?? ""}`).trim();
  return {
    cursor: { chat: chat.offset, ...(current ? { terminal: current.cursor } : {}) },
    filed: chat.filed,
    text: [chat.text, terminal ? `Terminal transcript\n${terminal.slice(-LIMIT / 2)}` : ""]
      .filter(Boolean).join("\n\n"),
  };
}

function readChat(path: string, offset: number, brainRoot: string): { offset: number; text: string; filed: FiledNote[] } {
  let handle: number | undefined;
  try {
    handle = openSync(path, "r");
    const size = fstatSync(handle).size;
    const start = Math.max(offset <= size ? offset : 0, size - 6 * LIMIT);
    const buffer = Buffer.alloc(size - start);
    const count = readSync(handle, buffer, 0, buffer.length, start);
    const end = buffer.lastIndexOf(10, count - 1) + 1;
    const lines = buffer.subarray(0, end).toString("utf8").split("\n");
    const messages: string[] = [];
    const tools: Array<{ t: string; name?: string; input?: Record<string, unknown> }> = [];
    for (const line of lines) {
      if (!line) continue;
      try {
        const parsed = ChatLine.safeParse(JSON.parse(line));
        if (parsed.success && parsed.data.event.t === "tool-use") tools.push(parsed.data.event);
        if (parsed.success && (parsed.data.event.t === "user" || parsed.data.event.t === "assistant")) {
          const { event } = parsed.data;
          messages.push(`${event.t === "user" ? "Owner" : "Assistant"}: ${event.text}`);
        }
      } catch {
        // The byte cap can cut the first JSON line.
      }
    }
    return { offset: start + end, text: messages.join("\n\n").slice(-LIMIT / 2), filed: filedNotes(tools, brainRoot) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { offset, text: "", filed: [] };
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}
