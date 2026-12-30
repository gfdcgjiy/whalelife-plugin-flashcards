/*! 卡盒 flashcards · 模型工具注册。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { Context, ToolSession } from "whalelife";
import { FlashcardError, RATING_LABELS, RATINGS, isNewCard, type Card, type FlashcardStore, type Rating } from "./model.ts";

function errorResult(error: unknown) {
  if (error instanceof FlashcardError) return { ok: false, error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
  return { ok: false, error: "internal", message: error instanceof Error ? error.message : String(error) };
}

function cardSummary(card: { id: string; front: string; tags: string[]; deckId: string; dueAt: string; repetitions: number; lapses: number; lastReviewedAt: string | null; suspended: boolean }, deckName?: string) {
  return {
    id: card.id,
    deckId: card.deckId,
    ...(deckName ? { deckName } : {}),
    front: card.front,
    tags: card.tags,
    dueAt: card.dueAt,
    isNew: isNewCard(card),
    suspended: card.suspended,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

async function resolveDeckId(store: FlashcardStore, deckId?: string, deckName?: string): Promise<string | undefined> {
  if (typeof deckId === "string" && deckId.trim()) return deckId.trim();
  if (typeof deckName === "string" && deckName.trim()) {
    const target = deckName.trim().toLowerCase();
    const { decks } = await store.overview();
    const deck = decks.find((entry) => entry.name.toLowerCase() === target);
    if (!deck) throw new FlashcardError("not_found", "没有找到这个牌组。");
    return deck.id;
  }
  return undefined;
}

export function registerTools(ctx: Context, store: FlashcardStore): void {
  ctx.tools.register({
    name: "flashcards_decks",
    description: "查看「卡盒」里有哪些牌组、各自多少张卡片、多少张到期，以及总体复习统计（总卡片、到期、今日已复习、连续复习天数）。想抽查某组或了解进度时先看这里。",
    danger: "safe",
    schema: { type: "object", properties: {}, additionalProperties: false },
    async run(_args: any, _session?: ToolSession) {
      try {
        const { decks, stats } = await store.overview();
        return { ok: true, stats, decks };
      } catch (error) { return errorResult(error); }
    },
  });

  ctx.tools.register({
    name: "flashcards_due",
    description: "按到期顺序取「卡盒」里需要复习的卡片，只返回正面、标签和牌组，不返回答案——适合用来抽问。对方答完或说不会后，必须用 flashcards_show 或 flashcards_search 核对答案，并实际调用 flashcards_grade 记录这次表现；只口头点评不算记录。limit 默认 5。",
    danger: "safe",
    schema: {
      type: "object",
      properties: {
        deckId: { type: "string", description: "可选牌组 id" },
        deckName: { type: "string", description: "可选牌组名称（与 deckId 二选一）" },
        limit: { type: "integer", minimum: 1, maximum: 30, description: "最多取几张，默认 5" },
      },
      additionalProperties: false,
    },
    async run(args: any) {
      try {
        const deckId = await resolveDeckId(store, args?.deckId, args?.deckName);
        const cards = await store.dueCards({ deckId, limit: args?.limit ?? 5 });
        const stats = await store.stats();
        return {
          ok: true,
          dueCount: stats.dueCount,
          count: cards.length,
          cards: cards.map((card) => cardSummary(card, card.deckName)),
        };
      } catch (error) { return errorResult(error); }
    },
  });

  ctx.tools.register({
    name: "flashcards_show",
    description: "查看「卡盒」里一张卡片的完整内容：正面问题、背面答案、备注、标签、牌组和复习进度。用于对方回答后核对答案，或想单独看某张卡。",
    danger: "safe",
    schema: {
      type: "object",
      properties: { id: { type: "string", description: "卡片 id" } },
      required: ["id"],
      additionalProperties: false,
    },
    async run(args: any) {
      try {
        const card = await store.getCard(args?.id);
        const { decks } = await store.overview();
        const deckName = decks.find((deck) => deck.id === card.deckId)?.name;
        return { ok: true, card: { ...card, ...(deckName ? { deckName } : {}) } };
      } catch (error) { return errorResult(error); }
    },
  });

  ctx.tools.register({
    name: "flashcards_add",
    description: "往「卡盒」加一张新卡片。front 是正面问题/提示，back 是背面答案，都要填；可用 deckId 或 deckName 指定牌组（deckName 不存在会自动新建），都不传就放进默认牌组。适合把用户明确说想记住、常错的知识点或错题收起来；不要未经同意把普通聊天每句都做成卡片。",
    danger: "ask",
    schema: {
      type: "object",
      properties: {
        front: { type: "string", maxLength: 1000, description: "正面：问题或提示" },
        back: { type: "string", maxLength: 6000, description: "背面：答案或解释" },
        deckId: { type: "string", description: "可选牌组 id" },
        deckName: { type: "string", maxLength: 40, description: "可选牌组名；不存在会自动新建" },
        tags: { type: "array", items: { type: "string", maxLength: 24 }, maxItems: 10, description: "可选标签" },
        note: { type: "string", maxLength: 2000, description: "可选备注：错因、例题出处、记忆提示等" },
      },
      required: ["front", "back"],
      additionalProperties: false,
    },
    async run(args: any) {
      try {
        const card = await store.addCard({
          front: args?.front,
          back: args?.back,
          deckId: args?.deckId,
          deckName: args?.deckName,
          tags: args?.tags,
          note: args?.note,
        });
        const { decks } = await store.overview();
        const deckName = decks.find((deck) => deck.id === card.deckId)?.name;
        return { ok: true, card: { ...card, ...(deckName ? { deckName } : {}) } };
      } catch (error) { return errorResult(error); }
    },
  });

  ctx.tools.register({
    name: "flashcards_search",
    description: "在「卡盒」里按关键词或牌组查找卡片（匹配正面、背面、标签、备注）。query 为空时按最近更新列出。要读完整答案用 flashcards_show。",
    danger: "safe",
    schema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 120, description: "关键词，可空格分隔多个词" },
        deckId: { type: "string", description: "可选牌组 id" },
        deckName: { type: "string", description: "可选牌组名称（与 deckId 二选一）" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "最多返回数量，默认 20" },
        offset: { type: "integer", minimum: 0, maximum: 100000, description: "分页偏移，默认 0" },
      },
      additionalProperties: false,
    },
    async run(args: any) {
      try {
        const deckId = await resolveDeckId(store, args?.deckId, args?.deckName);
        const result = await store.listCards({ query: args?.query, deckId, limit: args?.limit ?? 20, offset: args?.offset ?? 0 });
        const deckNameMap = new Map(result.decks.map((deck) => [deck.id, deck.name]));
        return {
          ok: true,
          total: result.total,
          count: result.cards.length,
          cards: result.cards.map((card) => ({ ...cardSummary(card, deckNameMap.get(card.deckId)), back: card.back, note: card.note, intervalDays: round2(card.intervalDays), repetitions: card.repetitions, lapses: card.lapses })),
        };
      } catch (error) { return errorResult(error); }
    },
  });

  ctx.tools.register({
    name: "flashcards_grade",
    description: "复习完一张卡片后记录表现并安排下次到期时间，必须是 flashcards_due 或 flashcards_search 里存在的卡片 id。评分只能四选一：again（完全忘了/答错，约 10 分钟后再来）、hard（勉强想起）、good（正常答对）、easy（很熟）。只在对方真的作答或明确表示不会后调用，不要替对方乱打分。对方已经作答时，核对完答案后必须实际调用本工具落盘；没调用前不要口头声称“已记录”或“已评分”，回复里的次数、到期时间和今日统计以本工具返回为准。",
    danger: "ask",
    schema: {
      type: "object",
      properties: {
        id: { type: "string", description: "卡片 id" },
        rating: { type: "string", enum: [...RATINGS], description: "again 重来 / hard 困难 / good 一般 / easy 简单" },
      },
      required: ["id", "rating"],
      additionalProperties: false,
    },
    async run(args: any) {
      try {
        const rating = args?.rating as Rating;
        const result = await store.reviewCard(args?.id, rating);
        return {
          ok: true,
          rating,
          ratingLabel: RATING_LABELS[rating] ?? rating,
          card: {
            id: result.card.id,
            front: result.card.front,
            dueAt: result.card.dueAt,
            intervalDays: round2(result.card.intervalDays),
            repetitions: result.card.repetitions,
            lapses: result.card.lapses,
            ease: round2(result.card.ease),
          },
          reviewedToday: result.reviewedToday,
        };
      } catch (error) { return errorResult(error); }
    },
  });

  ctx.tools.register({
    name: "flashcards_update",
    description: "修改「卡盒」里已有卡片的问题、答案、备注、标签、所属牌组或暂停状态。只传要改的字段；suspend 设为 true 可暂时不再抽到。",
    danger: "ask",
    schema: {
      type: "object",
      properties: {
        id: { type: "string", description: "卡片 id" },
        front: { type: "string", maxLength: 1000, description: "新正面问题" },
        back: { type: "string", maxLength: 6000, description: "新背面答案" },
        deckId: { type: "string", description: "移到哪个牌组 id" },
        tags: { type: "array", items: { type: "string", maxLength: 24 }, maxItems: 10, description: "新的完整标签列表" },
        note: { type: "string", maxLength: 2000, description: "新备注" },
        suspend: { type: "boolean", description: "true 暂停这张卡，false 恢复" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    async run(args: any) {
      try {
        const patch: Record<string, unknown> = {};
        for (const key of ["front", "back", "deckId", "tags", "note"] as const) {
          if (args?.[key] !== undefined) patch[key] = args[key];
        }
        if (args?.suspend !== undefined) patch.suspended = args.suspend;
        const card = await store.updateCard(args?.id, patch);
        return { ok: true, card };
      } catch (error) { return errorResult(error); }
    },
  });

  ctx.tools.register({
    name: "flashcards_delete",
    description: "从「卡盒」永久删除一张卡片。必须明确确认后才能调用，并在 confirm 传 true。",
    danger: "ask",
    schema: {
      type: "object",
      properties: {
        id: { type: "string", description: "要删除的卡片 id" },
        confirm: { type: "boolean", description: "确认删除时传 true" },
      },
      required: ["id", "confirm"],
      additionalProperties: false,
    },
    async run(args: any) {
      try {
        const removed = await store.deleteCard(args?.id, args?.confirm === true);
        return { ok: true, removed: { id: removed.id, front: removed.front } };
      } catch (error) { return errorResult(error); }
    },
  });
}