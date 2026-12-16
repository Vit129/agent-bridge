import fs from "node:fs";
import path from "node:path";

import { readTasks, updateState, workerState } from "./team-store.mjs";

export const MAIL_MAX_CHARS = 300;
export const MAIL_MAX_PER_TASK = 5;
export const MAX_BLOCKING_WAKES = 2;
export const WAKE_COALESCE_MS = 30_000;

const mailFile = (dir, worker) => path.join(dir, "mail", `${worker}.jsonl`);
const readMail = (dir, worker) => (fs.existsSync(mailFile(dir, worker))
  ? fs.readFileSync(mailFile(dir, worker), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line))
  : []);
const taskOf = (dir, worker) => readTasks(dir).find(t => t.owner === worker && t.status === "claimed")?.id ?? "-";

// Appends one message to the receiver's mailbox. Caps: 300 chars; 5 messages per sender per task.
// Returns { seq, wake }: wake is "start" (run a short answer turn), "coalesced" (one is already due
// within 30 s), "capped" (2 blocking wakes used up: delivered as ordinary mail) or null (not blocking).
export function send(dir, from, to, text, { blocking = false, now = Date.now() } = {}) {
  const body = String(text ?? "").trim();
  if (!body) throw new Error("Message is empty.");
  if (body.length > MAIL_MAX_CHARS) throw new Error(`Message is over ${MAIL_MAX_CHARS} characters; send a file path or #seq instead.`);
  const senderTask = taskOf(dir, from);
  const receiverTask = taskOf(dir, to);
  return updateState(dir, state => {
    const sender = workerState(state, from);
    if ((sender.sent[senderTask] ?? 0) >= MAIL_MAX_PER_TASK) throw new Error(`${from} already sent ${MAIL_MAX_PER_TASK} messages for task ${senderTask}.`);
    sender.sent[senderTask] = (sender.sent[senderTask] ?? 0) + 1;
    let wake = null;
    if (blocking) {
      const receiver = workerState(state, to);
      if ((receiver.wakes[receiverTask] ?? 0) >= MAX_BLOCKING_WAKES) wake = "capped";
      else if (receiver.lastWake && now - receiver.lastWake < WAKE_COALESCE_MS) wake = "coalesced";
      else {
        wake = "start";
        receiver.wakes[receiverTask] = (receiver.wakes[receiverTask] ?? 0) + 1;
        receiver.lastWake = now;
      }
    }
    // The state lock is held, so no other sender can interleave here.
    const seq = readMail(dir, to).length + 1;
    fs.appendFileSync(mailFile(dir, to), `${JSON.stringify({ seq, from, to, text: body, blocking: wake === "start" || wake === "coalesced", ts: now })}\n`, "utf8");
    return { seq, wake };
  });
}

// Delta only: messages after the worker's cursor, then the cursor moves past them.
export function takeMail(dir, worker) {
  return updateState(dir, state => {
    const me = workerState(state, worker);
    const fresh = readMail(dir, worker).filter(m => m.seq > me.mailCursor);
    if (fresh.length) me.mailCursor = fresh.at(-1).seq;
    return fresh;
  });
}

export const renderMail = messages => (messages.length
  ? `New mail:\n${messages.map(m => `- from ${m.from}${m.blocking ? " (answer now, 1-2 lines)" : ""}: ${m.text}`).join("\n")}`
  : "");
