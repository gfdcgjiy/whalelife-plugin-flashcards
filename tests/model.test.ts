/*! 卡盒 flashcards · 单元测试。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FlashcardStore,
  FlashcardError,
  MAX_DECKS,
  MAX_CARDS,
  DAY_MS,
  normalizeTags,
  scheduleReview,
  type CardData,
  type FlashcardStorage,
  type Rating,
} from "../lib/model.ts";
import { registerTools } from "../lib/tools.ts";

function fixture(initial?: unknown, options: { failSaves?: number } = {}) {
  let raw: unknown = initial ?? {};
  let failSaves = options.failSaves ?? 0;
  const storage: FlashcardStorage = {
    async load() { return structuredClone(raw); },
    async save(data: CardData) {
      if (failSaves > 0) { failSaves--; throw new Error("磁盘写入失败"); }
      raw = structuredClone(data);
    },
  };
  let tick = 0;
  let current = new Date("2026-12-30T04:00:00.000Z");
  let id = 0;
  const store = new FlashcardStore(storage, {
    now: () => new Date(current.getTime() + tick++ * 1000),
    makeId: () => `id-${++id}`,
  });
  return {
    store,
    storage,
    get raw() { return raw; },
    setNow(iso: string) { current = new Date(iso); tick = 0; },
    failNextSave(n = 1) { failSaves = n; },
  };
}

test("牌组与卡片：增改查、搜索筛选、删除确认与牌组级联", async () => {
  const f = fixture();
  assert.deepEqual(await f.store.listDecks(), []);
  const english = await f.store.saveDeck({ name: "英语单词", description: "四级词汇" });
  assert.equal(english.name, "英语单词");
  await assert.rejects(() => f.store.saveDeck({ name: " 英语单词 " }), (e: unknown) => e instanceof FlashcardError && e.code === "duplicate");

  const card1 = await f.store.addCard({ front: "abandon 是什么意思？", back: "放弃，抛弃", deckId: english.id, tags: ["四级", "#动词"], note: "常考" });
  assert.equal(card1.deckId, english.id);
  assert.deepEqual(card1.tags, ["四级", "动词"]);
  assert.equal(card1.repetitions, 0);
  assert.equal(card1.dueAt, card1.createdAt);

  const card2 = await f.store.addCard({ front: "photosynthesis", back: "光合作用", deckName: "生物", tags: ["生物"] });
  const decks = await f.store.listDecks();
  assert.equal(decks.length, 2);
  const biology = decks.find((deck) => deck.name === "生物")!;
  assert.equal(card2.deckId, biology.id);
  assert.equal(biology.total, 1);
  assert.equal(biology.due, 1);

  let page = await f.store.listCards({ query: "放弃 动词" });
  assert.equal(page.total, 1);
  assert.equal(page.cards[0].id, card1.id);
  page = await f.store.listCards({ query: "光合作用", deckId: biology.id });
  assert.equal(page.total, 1);
  page = await f.store.listCards({ deckId: english.id });
  assert.equal(page.total, 1);

  const updated = await f.store.updateCard(card1.id, { front: "abandon（动词）", tags: "四级, 重点", suspended: true, deckId: biology.id });
  assert.equal(updated.front, "abandon（动词）");
  assert.deepEqual(updated.tags, ["四级", "重点"]);
  assert.equal(updated.suspended, true);
  assert.equal(updated.deckId, biology.id);
  assert.equal((await f.store.dueCards({})).length, 1); // 只剩未暂停的 card2

  await assert.rejects(() => f.store.deleteCard(card1.id, false), /confirm: true/);
  await f.store.deleteCard(card1.id, true);
  await assert.rejects(() => f.store.getCard(card1.id), (e: unknown) => e instanceof FlashcardError && e.code === "not_found");

  const removed = await f.store.deleteDeck(biology.id, true);
  assert.equal(removed.removedCards, 1);
  await assert.rejects(() => f.store.deleteDeck(english.id, true), /至少保留一个牌组/);
  assert.equal((await f.store.listCards({})).total, 0);
});

test("间隔调度：四档评分、到期时间与熟练度边界", () => {
  const base = new Date("2026-12-30T04:00:00.000Z");
  let s = scheduleReview({ ease: 2.5, intervalDays: 0, repetitions: 0, lapses: 0 }, "good", base);
  assert.equal(s.repetitions, 1);
  assert.equal(s.intervalDays, 1);
  assert.equal(new Date(s.dueAt).getTime() - base.getTime(), DAY_MS);

  s = scheduleReview(s, "good", base);
  assert.equal(s.repetitions, 2);
  assert.equal(s.intervalDays, 3);
  s = scheduleReview(s, "good", base);
  assert.equal(s.repetitions, 3);
  assert.equal(s.intervalDays, 7.5);
  assert.equal(s.ease, 2.5);

  const again = scheduleReview({ ease: 2.5, intervalDays: 10, repetitions: 5, lapses: 0 }, "again", base);
  assert.equal(again.repetitions, 0);
  assert.equal(again.lapses, 1);
  assert.equal(again.ease, 2.3);
  assert.equal(again.intervalDays, 10 / 1440);
  assert.equal(new Date(again.dueAt).getTime() - base.getTime(), 10 * 60 * 1000);

  const hard = scheduleReview({ ease: 2.5, intervalDays: 0, repetitions: 0, lapses: 0 }, "hard", base);
  assert.equal(hard.intervalDays, 0.5);
  assert.equal(hard.ease, 2.35);

  const easy = scheduleReview({ ease: 2.5, intervalDays: 0, repetitions: 0, lapses: 0 }, "easy", base);
  assert.equal(easy.intervalDays, 2);
  assert.equal(easy.ease, 2.65);

  assert.equal(scheduleReview({ ease: 1.3, intervalDays: 2, repetitions: 2, lapses: 0 }, "again", base).ease, 1.3);
  assert.equal(scheduleReview({ ease: 3.0, intervalDays: 2, repetitions: 2, lapses: 0 }, "easy", base).ease, 3.0);
  assert.throws(() => scheduleReview({ ease: 2.5, intervalDays: 0, repetitions: 0, lapses: 0 }, "bad" as Rating, base), /四选一|again/);
});

test("到期队列、复习评分与统计（今日已复习、连续天数）", async () => {
  const f = fixture();
  const deck = await f.store.saveDeck({ name: "测试牌组" });
  const a = await f.store.addCard({ front: "A", back: "a", deckId: deck.id });
  const b = await f.store.addCard({ front: "B", back: "b", deckId: deck.id });
  let due = await f.store.dueCards({ limit: 10 });
  assert.deepEqual(due.map((card) => card.id), [a.id, b.id]);
  assert.equal(due[0].deckName, "测试牌组");

  f.setNow("2026-12-30T05:00:00.000Z");
  const reviewed = await f.store.reviewCard(a.id, "good");
  assert.equal(reviewed.reviewedToday, 1);
  assert.equal(reviewed.card.repetitions, 1);
  assert.equal(reviewed.card.intervalDays, 1);
  assert.equal(reviewed.card.lastReviewedAt, "2026-12-30T05:00:00.000Z");
  due = await f.store.dueCards({});
  assert.deepEqual(due.map((card) => card.id), [b.id]);
  let stats = await f.store.stats();
  assert.equal(stats.totalCards, 2);
  assert.equal(stats.dueCount, 1);
  assert.equal(stats.reviewedToday, 1);
  assert.equal(stats.streakDays, 1);

  f.setNow("2026-12-31T05:00:00.000Z");
  await f.store.reviewCard(b.id, "again");
  f.setNow("2027-01-01T05:00:00.000Z");
  await f.store.reviewCard(a.id, "easy");
  stats = await f.store.stats();
  assert.equal(stats.streakDays, 3);
  assert.equal(stats.reviewedToday, 1);

  f.setNow("2027-01-03T05:00:00.000Z");
  stats = await f.store.stats();
  assert.equal(stats.reviewedToday, 0);
  assert.equal(stats.streakDays, 0);
  await assert.rejects(() => f.store.reviewCard(a.id, "perfect" as Rating), /again/);
});

test("遗忘后的旧卡不再被当作新卡统计和标注", async () => {
  const f = fixture();
  const deck = await f.store.saveDeck({ name: "遗忘测试" });
  const card = await f.store.addCard({ front: "忘记过的问题", back: "答案", deckId: deck.id });
  let stats = await f.store.stats();
  assert.equal(stats.newCards, 1);
  assert.equal((await f.store.listDecks())[0].newCount, 1);

  const tools = new Map<string, any>();
  registerTools({ tools: { register(definition: any) { tools.set(definition.name, definition); } } } as any, f.store);
  let due = await tools.get("flashcards_due").run({ deckName: "遗忘测试" });
  assert.equal(due.cards[0].isNew, true);

  f.setNow("2026-12-30T04:10:00.000Z");
  const reviewed = await f.store.reviewCard(card.id, "again");
  assert.equal(reviewed.card.repetitions, 0);
  assert.equal(reviewed.card.lapses, 1);
  assert.equal(reviewed.card.lastReviewedAt, "2026-12-30T04:10:00.000Z");
  stats = await f.store.stats();
  assert.equal(stats.newCards, 0);
  assert.equal((await f.store.listDecks())[0].newCount, 0);

  f.setNow("2026-12-30T04:21:00.000Z");
  due = await tools.get("flashcards_due").run({ deckName: "遗忘测试" });
  assert.equal(due.count, 1);
  assert.equal(due.cards[0].isNew, false);
  const shown = await tools.get("flashcards_show").run({ id: card.id });
  assert.equal(shown.ok, true);
  const listed = await tools.get("flashcards_search").run({ query: "忘记过" });
  assert.equal(listed.cards[0].isNew, false);
});

test("输入校验、容量上限与存储失败回滚", async () => {
  const f = fixture();
  await assert.rejects(() => f.store.addCard({ front: "", back: "x" }), /正面问题不能为空/);
  await assert.rejects(() => f.store.addCard({ front: "x", back: "   " }), /背面答案不能为空/);
  await assert.rejects(() => f.store.addCard({ front: "x".repeat(1001), back: "y" }), /最多 1000 字/);
  await assert.rejects(() => f.store.addCard({ front: "x", back: "y".repeat(6001) }), /最多 6000 字/);
  await assert.rejects(() => f.store.addCard({ front: "x", back: "y", note: "z".repeat(2001) }), /最多 2000 字/);
  await assert.rejects(() => f.store.addCard({ front: "x", back: "y", deckId: "missing" }), (e: unknown) => e instanceof FlashcardError && e.code === "not_found");
  assert.throws(() => normalizeTags(Array.from({ length: 11 }, (_, i) => `t${i}`)), /最多 10 个标签/);
  assert.deepEqual(normalizeTags("a, #b，a"), ["a", "b"]);
  await assert.rejects(() => f.store.saveDeck({ name: "x".repeat(41) }), /最多 40 字/);

  const first = await f.store.addCard({ front: "不会丢", back: "答案" });
  f.failNextSave();
  await assert.rejects(() => f.store.addCard({ front: "这次不落盘", back: "x" }), (e: unknown) => e instanceof FlashcardError && e.code === "storage");
  assert.equal((await f.store.listCards({})).total, 1);
  assert.equal((await f.store.getCard(first.id)).front, "不会丢");

  const deckFull = fixture({
    schemaVersion: 1, updatedAt: null, cards: [], daily: {},
    decks: Array.from({ length: MAX_DECKS }, (_, i) => ({ id: `d-${i}`, name: `牌组 ${i}`, description: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" })),
  });
  await assert.rejects(() => deckFull.store.saveDeck({ name: "多出来的" }), (e: unknown) => e instanceof FlashcardError && e.code === "limit");

  const cardFull = fixture({
    schemaVersion: 1, updatedAt: null, decks: [{ id: "d-0", name: "牌组 0", description: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }], daily: {},
    cards: Array.from({ length: MAX_CARDS }, (_, i) => ({ id: `old-${i}`, deckId: "d-0", front: `问 ${i}`, back: "答" })),
  });
  await assert.rejects(() => cardFull.store.addCard({ front: "满了", back: "x" }), (e: unknown) => e instanceof FlashcardError && e.code === "limit");
});

test("分页、导入导出与重复跳过", async () => {
  const f = fixture();
  const deck = await f.store.saveDeck({ name: "导入牌组", description: "备份测试" });
  const cards = [];
  for (let i = 1; i <= 5; i++) cards.push(await f.store.addCard({ front: `卡片 ${i}`, back: `答案 ${i}`, deckId: deck.id, tags: i % 2 ? ["奇数"] : [] }));
  await f.store.reviewCard(cards[0].id, "good");

  const page1 = await f.store.listCards({ limit: 2, offset: 0 });
  const page2 = await f.store.listCards({ limit: 2, offset: 2 });
  assert.equal(page1.total, 5);
  assert.equal(page1.cards.length, 2);
  assert.equal(page2.cards.length, 2);
  assert.equal(new Set([...page1.cards, ...page2.cards].map((card) => card.id)).size, 4);

  const exported = await f.store.exportData();
  assert.equal(exported.decks.length, 1);
  assert.equal(exported.cards.length, 5);
  assert.equal(exported.cards.find((card) => card.id === cards[0].id)!.repetitions, 1);

  const g = fixture();
  const imported = await g.store.importData(exported);
  assert.deepEqual(imported, { decksAdded: 1, cardsAdded: 5, skipped: 0 });
  const again = await g.store.importData(exported);
  assert.equal(again.decksAdded, 0);
  assert.equal(again.cardsAdded, 0);
  assert.ok(again.skipped >= 5);
  const gDecks = await g.store.listDecks();
  assert.equal(gDecks[0].name, "导入牌组");
  assert.equal((await g.store.listCards({})).total, 5);
  await assert.rejects(() => g.store.importData({ decks: "bad", cards: [] }), /列表/);
  await assert.rejects(() => g.store.importData({ cards: [{ front: "", back: "x" }] }), /正面问题不能为空/);
});

test("模型工具注册：抽问不剧透答案、评分与基本流程", async () => {
  const f = fixture();
  const tools = new Map<string, any>();
  const ctx: any = { tools: { register(definition: any) { tools.set(definition.name, definition); } } };
  registerTools(ctx, f.store);
  assert.deepEqual([...tools.keys()].sort(), [
    "flashcards_add", "flashcards_decks", "flashcards_delete", "flashcards_due",
    "flashcards_grade", "flashcards_search", "flashcards_show", "flashcards_update",
  ]);
  assert.equal(tools.get("flashcards_due").danger, "safe");
  assert.equal(tools.get("flashcards_add").danger, "ask");

  const add = await tools.get("flashcards_add").run({ front: "工具加入的问题", back: "工具答案", deckName: "问答", tags: ["工具"] });
  assert.equal(add.ok, true);
  assert.equal(add.card.deckName, "问答");

  const decks = await tools.get("flashcards_decks").run({});
  assert.equal(decks.ok, true);
  assert.equal(decks.decks.length, 1);
  assert.equal(decks.stats.totalCards, 1);

  const due = await tools.get("flashcards_due").run({ deckName: "问答", limit: 5 });
  assert.equal(due.ok, true);
  assert.equal(due.count, 1);
  assert.equal(due.cards[0].front, "工具加入的问题");
  assert.equal("back" in due.cards[0], false);

  const shown = await tools.get("flashcards_show").run({ id: add.card.id });
  assert.equal(shown.ok, true);
  assert.equal(shown.card.back, "工具答案");
  assert.equal(shown.card.deckName, "问答");

  const graded = await tools.get("flashcards_grade").run({ id: add.card.id, rating: "good" });
  assert.equal(graded.ok, true);
  assert.equal(graded.ratingLabel, "一般");
  assert.equal(graded.card.repetitions, 1);
  assert.equal(graded.reviewedToday, 1);
  const dueAfter = await tools.get("flashcards_due").run({});
  assert.equal(dueAfter.count, 0);

  const search = await tools.get("flashcards_search").run({ query: "工具" });
  assert.equal(search.ok, true);
  assert.equal(search.count, 1);
  assert.equal(search.cards[0].back, "工具答案");

  const updated = await tools.get("flashcards_update").run({ id: add.card.id, suspend: true, note: "暂停一下" });
  assert.equal(updated.ok, true);
  assert.equal(updated.card.suspended, true);
  assert.equal(updated.card.note, "暂停一下");

  const unconfirmed = await tools.get("flashcards_delete").run({ id: add.card.id });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.error, "invalid");
  assert.match(unconfirmed.message, /confirm/);
  const removed = await tools.get("flashcards_delete").run({ id: add.card.id, confirm: true });
  assert.equal(removed.ok, true);
  const gone = await tools.get("flashcards_show").run({ id: add.card.id });
  assert.equal(gone.ok, false);
  assert.equal(gone.error, "not_found");
});

test("控制台页面包含响应式基础、隐藏规则与独立资源路径", () => {
  const html = readFileSync(new URL("../ui/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../ui/app.css", import.meta.url), "utf8");
  assert.match(html, /name="viewport"/);
  assert.match(html, /\/ui\/plugin-base\.css/);
  assert.match(html, /\/plugins\/flashcards\/app\.js/);
  assert.match(html, /\/plugins\/flashcards\/app\.css/);
  assert.match(css, /\.flashcards-app \[hidden\][\s\S]*display:\s*none !important/);
  assert.doesNotMatch(js, /innerHTML/);
  assert.doesNotMatch(js, /window\.parent/);
});