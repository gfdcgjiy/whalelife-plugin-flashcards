/*! 卡盒 flashcards · 控制台页面与本地 API。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { readFileSync } from "node:fs";
import type { Context } from "whalelife";
import { FlashcardError, type FlashcardStore, type Rating } from "./model.ts";

const BASE = "/plugins/flashcards/";
const MAX_BODY = 128 * 1024;
const MAX_IMPORT_BODY = 192 * 1024 * 1024 + 64 * 1024;

const assets = new Map<string, string>();
function asset(name: string): string {
  let content = assets.get(name);
  if (content === undefined) {
    content = readFileSync(new URL(`../ui/${name}`, import.meta.url), "utf8");
    assets.set(name, content);
  }
  return content;
}

function sendJson(res: any, status: number, body: unknown): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function sendText(res: any, status: number, type: string, body: string): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(req: any, limit: number): Promise<Buffer> {
  const declared = Number(req.headers?.["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, "请求内容过大。");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new HttpError(413, "请求内容过大。");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: any, limit = MAX_BODY): Promise<any> {
  const raw = await readBody(req, limit);
  const text = raw.toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "请求不是有效的 JSON。");
  }
}

function fail(res: any, error: unknown): void {
  if (res.writableEnded) return;
  if (error instanceof HttpError) {
    sendJson(res, error.status, { ok: false, error: "invalid", message: error.message });
    return;
  }
  if (error instanceof FlashcardError) {
    const status = error.code === "not_found" ? 404 : error.code === "limit" ? 413 : 400;
    sendJson(res, status, { ok: false, error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) });
    return;
  }
  if ((error as any)?.name === "AbortError" || (error as any)?.name === "WebClientDisconnectedError") return;
  sendJson(res, 500, { ok: false, error: "internal", message: "操作失败，请稍后重试。" });
}

export function registerWeb(ctx: Context, store: FlashcardStore): void {
  ctx.web.page(BASE, async (_req, res) => {
    try {
      sendText(res, 200, "text/html; charset=utf-8", asset("index.html"));
    } catch (error) {
      ctx.logger.warn("卡盒页面加载失败", { error: error instanceof Error ? error.message : String(error) });
      sendText(res, 500, "text/plain; charset=utf-8", "卡盒页面加载失败，请稍后重试。");
    }
  }, { title: "卡盒", navigation: true });

  ctx.web.page(BASE + "app.js", async (_req, res) => {
    try { sendText(res, 200, "text/javascript; charset=utf-8", asset("app.js")); }
    catch { sendText(res, 500, "text/plain; charset=utf-8", "脚本加载失败。"); }
  });

  ctx.web.page(BASE + "app.css", async (_req, res) => {
    try { sendText(res, 200, "text/css; charset=utf-8", asset("app.css")); }
    catch { sendText(res, 500, "text/plain; charset=utf-8", "样式加载失败。"); }
  });

  ctx.web.api(BASE + "api/list", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req);
      const result = await store.listCards({
        query: body?.query,
        deckId: body?.deckId,
        limit: body?.limit,
        offset: body?.offset,
      });
      const stats = await store.stats();
      sendJson(res, 200, { ok: true, ...result, stats });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/due", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req);
      const cards = await store.dueCards({ deckId: body?.deckId, limit: body?.limit });
      const stats = await store.stats();
      sendJson(res, 200, { ok: true, cards, stats });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/card/save", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req, 64 * 1024);
      let card;
      if (typeof body?.id === "string" && body.id.trim()) {
        const patch: Record<string, unknown> = {};
        for (const key of ["front", "back", "deckId", "tags", "note"] as const) {
          if (body[key] !== undefined) patch[key] = body[key];
        }
        if (body.suspended !== undefined) patch.suspended = body.suspended;
        card = await store.updateCard(body.id, patch);
      } else {
        card = await store.addCard({
          front: body?.front,
          back: body?.back,
          deckId: body?.deckId,
          deckName: body?.deckName,
          tags: body?.tags,
          note: body?.note,
        });
      }
      sendJson(res, 200, { ok: true, card });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/card/delete", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req, 8 * 1024);
      if (typeof body?.id !== "string" || !body.id.trim()) throw new HttpError(400, "缺少要删除的卡片 id。");
      const removed = await store.deleteCard(body.id, body.confirm === true);
      sendJson(res, 200, { ok: true, removed: { id: removed.id, front: removed.front } });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/deck/save", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req, 16 * 1024);
      const deck = await store.saveDeck({ id: body?.id, name: body?.name, description: body?.description });
      sendJson(res, 200, { ok: true, deck });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/deck/delete", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req, 8 * 1024);
      if (typeof body?.id !== "string" || !body.id.trim()) throw new HttpError(400, "缺少要删除的牌组 id。");
      const result = await store.deleteDeck(body.id, body.confirm === true);
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/review", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req, 8 * 1024);
      if (typeof body?.id !== "string" || !body.id.trim()) throw new HttpError(400, "缺少卡片 id。");
      const result = await store.reviewCard(body.id, body.rating as Rating);
      const stats = await store.stats();
      sendJson(res, 200, { ok: true, ...result, stats });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/export", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const data = await store.exportData();
      sendJson(res, 200, { ok: true, ...data });
    } catch (error) { fail(res, error); }
  });

  ctx.web.api(BASE + "api/import", async (req, res) => {
    try {
      if (req.method !== "POST") throw new HttpError(405, "请求方法不支持。");
      const body = await readJson(req, MAX_IMPORT_BODY);
      const data = body?.data && typeof body.data === "object" ? body.data : body;
      const result = await store.importData(data, "merge");
      sendJson(res, 200, { ok: true, result });
    } catch (error) { fail(res, error); }
  });
}