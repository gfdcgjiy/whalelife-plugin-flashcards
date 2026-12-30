/*! 卡盒 flashcards · 数据模型、间隔调度与持久化。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { randomUUID } from "node:crypto";

export const MAX_DECKS = 50;
export const MAX_CARDS = 5_000;
export const MAX_DECK_NAME = 40;
export const MAX_DECK_DESC = 200;
export const MAX_FRONT = 1_000;
export const MAX_BACK = 6_000;
export const MAX_NOTE = 2_000;
export const MAX_TAGS = 10;
export const MAX_TAG_CHARS = 24;
export const DAY_MS = 86_400_000;
export const RATINGS = ["again", "hard", "good", "easy"] as const;
export type Rating = (typeof RATINGS)[number];
export const RATING_LABELS: Record<Rating, string> = {
  again: "重来",
  hard: "困难",
  good: "一般",
  easy: "简单",
};

export interface Deck {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface Card {
  id: string;
  deckId: string;
  front: string;
  back: string;
  tags: string[];
  note: string;
  createdAt: string;
  updatedAt: string;
  dueAt: string;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  ease: number;
  lastReviewedAt: string | null;
  suspended: boolean;
}

export interface DailyStat {
  date: string;
  reviews: number;
  again: number;
  hard: number;
  good: number;
  easy: number;
}

export interface CardData {
  schemaVersion: 1;
  updatedAt: string | null;
  decks: Deck[];
  cards: Card[];
  daily: Record<string, DailyStat>;
}

export interface DeckView extends Deck {
  total: number;
  due: number;
  newCount: number;
}

export interface StudyStats {
  totalCards: number;
  dueCount: number;
  newCards: number;
  reviewedToday: number;
  streakDays: number;
  deckCount: number;
}

export interface DueCard extends Card {
  deckName: string;
}

export interface FlashcardStorage {
  load(): Promise<unknown>;
  save(data: CardData): Promise<void>;
}

export interface FlashcardOptions {
  now?: () => Date;
  makeId?: () => string;
}

export interface AddCardInput {
  front: string;
  back: string;
  deckId?: string;
  deckName?: string;
  tags?: string[] | string;
  note?: string;
}

export interface UpdateCardPatch {
  front?: string;
  back?: string;
  deckId?: string;
  tags?: string[] | string;
  note?: string;
  suspended?: boolean;
}

export interface SaveDeckInput {
  id?: string;
  name: string;
  description?: string;
}

export interface DueQuery {
  deckId?: string;
  limit?: number;
}

export interface ListCardsQuery {
  query?: string;
  deckId?: string;
  limit?: number;
  offset?: number;
}

export class FlashcardError extends Error {
  code: string;
  details?: unknown;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = "FlashcardError";
    this.code = code;
    this.details = details;
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function localDateKey(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dateFromKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isNaN(date.getTime()) ? null : date;
}

function shiftDateKey(key: string, days: number): string {
  const date = dateFromKey(key);
  if (!date) return key;
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

export function isNewCard(card: Pick<Card, "repetitions" | "lapses" | "lastReviewedAt">): boolean {
  return card.repetitions === 0 && card.lapses === 0 && !card.lastReviewedAt;
}

export function normalizeTags(value: unknown): string[] {
  if (value === undefined || value === null || value === "") return [];
  let rawList: unknown[];
  if (Array.isArray(value)) rawList = value;
  else if (typeof value === "string") rawList = value.split(/[,，]/);
  else throw new FlashcardError("invalid", "tags 必须是字符串数组。");
  const output: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    if (typeof raw !== "string") throw new FlashcardError("invalid", "每个标签都必须是文字。");
    const cleaned = raw.trim().replace(/^#+/, "").trim();
    if (!cleaned) continue;
    if (cleaned.length > MAX_TAG_CHARS) throw new FlashcardError("invalid", `单个标签最多 ${MAX_TAG_CHARS} 字。`);
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(cleaned);
  }
  if (output.length > MAX_TAGS) throw new FlashcardError("invalid", `最多 ${MAX_TAGS} 个标签。`);
  return output;
}

function cleanText(value: unknown, field: string, max: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) throw new FlashcardError("invalid", `${field}不能为空。`);
    return "";
  }
  if (typeof value !== "string") throw new FlashcardError("invalid", `${field}必须是文字。`);
  const text = value.trim();
  if (required && !text) throw new FlashcardError("invalid", `${field}不能为空。`);
  if (text.length > max) throw new FlashcardError("invalid", `${field}最多 ${max} 字。`);
  return text;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function validIso(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return fallback;
}

function normalizeDeck(raw: any, fallbackIso: string): Deck | null {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id.trim()) return null;
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, MAX_DECK_NAME) : "";
  if (!name) return null;
  return {
    id: raw.id.trim(),
    name,
    description: typeof raw.description === "string" ? raw.description.trim().slice(0, MAX_DECK_DESC) : "",
    createdAt: validIso(raw.createdAt, fallbackIso),
    updatedAt: validIso(raw.updatedAt, fallbackIso),
  };
}

function normalizeCard(raw: any, fallbackIso: string): Card | null {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id.trim()) return null;
  if (typeof raw.front !== "string" || !raw.front.trim() || typeof raw.back !== "string" || !raw.back.trim()) return null;
  return {
    id: raw.id.trim(),
    deckId: typeof raw.deckId === "string" && raw.deckId.trim() ? raw.deckId.trim() : "default",
    front: raw.front.trim().slice(0, MAX_FRONT),
    back: raw.back.trim().slice(0, MAX_BACK),
    tags: Array.isArray(raw.tags) ? raw.tags.filter((tag: unknown): tag is string => typeof tag === "string").slice(0, MAX_TAGS) : [],
    note: typeof raw.note === "string" ? raw.note.trim().slice(0, MAX_NOTE) : "",
    createdAt: validIso(raw.createdAt, fallbackIso),
    updatedAt: validIso(raw.updatedAt, fallbackIso),
    dueAt: validIso(raw.dueAt, fallbackIso),
    intervalDays: Number.isFinite(raw.intervalDays) && raw.intervalDays >= 0 ? Math.min(36500, raw.intervalDays) : 0,
    repetitions: Number.isFinite(raw.repetitions) && raw.repetitions >= 0 ? Math.trunc(raw.repetitions) : 0,
    lapses: Number.isFinite(raw.lapses) && raw.lapses >= 0 ? Math.trunc(raw.lapses) : 0,
    ease: Number.isFinite(raw.ease) ? clamp(raw.ease, 1.3, 3.0) : 2.5,
    lastReviewedAt: typeof raw.lastReviewedAt === "string" && !Number.isNaN(new Date(raw.lastReviewedAt).getTime()) ? new Date(raw.lastReviewedAt).toISOString() : null,
    suspended: raw.suspended === true,
  };
}

function normalizeDaily(raw: unknown): Record<string, DailyStat> {
  const output: Record<string, DailyStat> = {};
  if (!raw || typeof raw !== "object") return output;
  for (const [key, value] of Object.entries(raw as Record<string, any>)) {
    if (!dateFromKey(key) || !value || typeof value !== "object") continue;
    const again = Number.isFinite(value.again) ? Math.max(0, Math.trunc(value.again)) : 0;
    const hard = Number.isFinite(value.hard) ? Math.max(0, Math.trunc(value.hard)) : 0;
    const good = Number.isFinite(value.good) ? Math.max(0, Math.trunc(value.good)) : 0;
    const easy = Number.isFinite(value.easy) ? Math.max(0, Math.trunc(value.easy)) : 0;
    const reviews = Number.isFinite(value.reviews) ? Math.max(0, Math.trunc(value.reviews)) : again + hard + good + easy;
    output[key] = { date: key, reviews, again, hard, good, easy };
  }
  return output;
}

export function normalizeCardData(raw: unknown): CardData {
  const input = raw && typeof raw === "object" ? raw as any : {};
  const fallbackIso = new Date().toISOString();
  const decks = Array.isArray(input.decks)
    ? input.decks.map((deck: any) => normalizeDeck(deck, fallbackIso)).filter((deck: Deck | null): deck is Deck => Boolean(deck)).slice(0, MAX_DECKS)
    : [];
  const cards = Array.isArray(input.cards)
    ? input.cards.map((card: any) => normalizeCard(card, fallbackIso)).filter((card: Card | null): card is Card => Boolean(card)).slice(0, MAX_CARDS)
    : [];
  return {
    schemaVersion: 1,
    updatedAt: typeof input.updatedAt === "string" ? input.updatedAt : null,
    decks,
    cards,
    daily: normalizeDaily(input.daily),
  };
}

export interface ScheduleResult {
  ease: number;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  dueAt: string;
}

/** A small SM-2-style scheduler: four grades, ease clamp 1.3–3.0, shortest lapse 10 minutes. */
export function scheduleReview(state: Pick<Card, "ease" | "intervalDays" | "repetitions" | "lapses">, rating: Rating, now: Date): ScheduleResult {
  if (!RATINGS.includes(rating)) throw new FlashcardError("invalid", "复习评分只能是 again / hard / good / easy。");
  let ease = state.ease;
  let intervalDays = state.intervalDays;
  let repetitions = state.repetitions;
  let lapses = state.lapses;
  switch (rating) {
    case "again":
      ease = clamp(ease - 0.2, 1.3, 3.0);
      repetitions = 0;
      intervalDays = 10 / 1440;
      lapses += 1;
      break;
    case "hard":
      ease = clamp(ease - 0.15, 1.3, 3.0);
      intervalDays = repetitions === 0 ? 0.5 : clamp(intervalDays * 1.2, 0.5, 3650);
      repetitions += 1;
      break;
    case "good":
      intervalDays = repetitions === 0 ? 1 : (repetitions === 1 ? 3 : clamp(intervalDays * ease, 1, 3650));
      repetitions += 1;
      break;
    case "easy":
      ease = clamp(ease + 0.15, 1.3, 3.0);
      intervalDays = repetitions === 0 ? 2 : clamp(intervalDays * ease * 1.3, 1, 3650);
      repetitions += 1;
      break;
  }
  return {
    ease,
    intervalDays,
    repetitions,
    lapses,
    dueAt: new Date(now.getTime() + Math.round(intervalDays * DAY_MS)).toISOString(),
  };
}

function pruneDaily(daily: Record<string, DailyStat>, now: Date, keepDays = 730): void {
  const keys = Object.keys(daily).sort();
  if (keys.length <= keepDays) return;
  const cutoffDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  cutoffDate.setDate(cutoffDate.getDate() - keepDays);
  const cutoff = localDateKey(cutoffDate);
  for (const key of keys) if (key < cutoff) delete daily[key];
}

function deckViewsFrom(data: CardData, now: Date): DeckView[] {
  const decks = data.decks;
  const counts = new Map<string, { total: number; due: number; newCount: number }>();
  for (const deck of decks) counts.set(deck.id, { total: 0, due: 0, newCount: 0 });
  for (const card of data.cards) {
    let bucket = counts.get(card.deckId);
    if (!bucket) {
      bucket = { total: 0, due: 0, newCount: 0 };
      counts.set(card.deckId, bucket);
    }
    bucket.total++;
    if (!card.suspended) {
      if (isNewCard(card)) bucket.newCount++;
      if (new Date(card.dueAt).getTime() <= now.getTime()) bucket.due++;
    }
  }
  return decks.map((deck) => ({
    ...clone(deck),
    ...(counts.get(deck.id) ?? { total: 0, due: 0, newCount: 0 }),
  }));
}

function computeStats(data: CardData, now: Date): StudyStats {
  const dueCount = data.cards.filter((card) => !card.suspended && new Date(card.dueAt).getTime() <= now.getTime()).length;
  const newCards = data.cards.filter((card) => !card.suspended && isNewCard(card)).length;
  const today = localDateKey(now);
  const reviewedToday = data.daily[today]?.reviews ?? 0;
  let cursor = today;
  if (!data.daily[cursor]?.reviews) cursor = shiftDateKey(cursor, -1);
  let streakDays = 0;
  while (data.daily[cursor]?.reviews) {
    streakDays++;
    cursor = shiftDateKey(cursor, -1);
  }
  return {
    totalCards: data.cards.length,
    dueCount,
    newCards,
    reviewedToday,
    streakDays,
    deckCount: data.decks.length,
  };
}

export class FlashcardStore {
  private storage: FlashcardStorage;
  private options: Required<Pick<FlashcardOptions, "now" | "makeId">>;
  private cache: CardData | null = null;
  private tail: Promise<void> = Promise.resolve();

  constructor(storage: FlashcardStorage, options: FlashcardOptions = {}) {
    this.storage = storage;
    this.options = {
      now: options.now ?? (() => new Date()),
      makeId: options.makeId ?? (() => randomUUID()),
    };
  }

  private now(): Date {
    return this.options.now();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const turn = new Promise<void>((resolve) => { release = resolve; });
    const previous = this.tail;
    this.tail = previous.then(() => turn);
    await previous;
    try { return await fn(); }
    finally { release(); }
  }

  private async loaded(): Promise<CardData> {
    if (!this.cache) this.cache = normalizeCardData(await this.storage.load());
    return this.cache;
  }

  private async mutate<T>(fn: (draft: CardData, nowDate: Date, nowIso: string) => T | Promise<T>): Promise<T> {
    return this.serial(async () => {
      const current = await this.loaded();
      const draft = clone(current);
      const nowDate = this.now();
      const nowIso = nowDate.toISOString();
      const value = await fn(draft, nowDate, nowIso);
      pruneDaily(draft.daily, nowDate);
      draft.updatedAt = nowIso;
      try {
        await this.storage.save(draft);
      } catch (error) {
        throw new FlashcardError("storage", `保存失败：${error instanceof Error ? error.message : String(error)}`);
      }
      this.cache = draft;
      return value;
    });
  }

  private ensureDefaultDeck(draft: CardData, nowIso: string): Deck {
    if (draft.decks.length) return draft.decks[0];
    const deck: Deck = {
      id: draft.cards.some((card) => card.deckId === "default") ? "default" : this.options.makeId(),
      name: "默认牌组",
      description: "",
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    draft.decks.push(deck);
    for (const card of draft.cards) if (!draft.decks.some((entry) => entry.id === card.deckId)) card.deckId = deck.id;
    return deck;
  }

  private resolveDeckForCard(draft: CardData, input: { deckId?: string; deckName?: string }, nowIso: string): Deck {
    if (input.deckId !== undefined && input.deckId !== null && input.deckId !== "") {
      if (typeof input.deckId !== "string") throw new FlashcardError("invalid", "deckId 必须是文字。");
      const deck = draft.decks.find((entry) => entry.id === input.deckId!.trim());
      if (!deck) throw new FlashcardError("not_found", "没有找到这个牌组。");
      return deck;
    }
    if (input.deckName !== undefined && input.deckName !== null && input.deckName !== "") {
      const name = cleanText(input.deckName, "牌组名称", MAX_DECK_NAME, true);
      const existing = draft.decks.find((deck) => deck.name.toLowerCase() === name.toLowerCase());
      if (existing) return existing;
      if (draft.decks.length >= MAX_DECKS) throw new FlashcardError("limit", `最多 ${MAX_DECKS} 个牌组。`);
      const deck: Deck = { id: this.options.makeId(), name, description: "", createdAt: nowIso, updatedAt: nowIso };
      draft.decks.push(deck);
      return deck;
    }
    const existing = draft.decks.find((deck) => deck.id === "default") || draft.decks[0];
    return existing ?? this.ensureDefaultDeck(draft, nowIso);
  }

  private deckName(data: CardData, deckId: string): string {
    return data.decks.find((deck) => deck.id === deckId)?.name ?? "默认牌组";
  }

  async overview(): Promise<{ decks: DeckView[]; stats: StudyStats }> {
    return this.serial(async () => {
      const data = await this.loaded();
      const now = this.now();
      return { decks: deckViewsFrom(data, now), stats: computeStats(data, now) };
    });
  }

  async listDecks(): Promise<DeckView[]> {
    return (await this.overview()).decks;
  }

  async saveDeck(input: SaveDeckInput): Promise<Deck> {
    if (!input || typeof input !== "object") throw new FlashcardError("invalid", "请提供牌组名称。");
    const name = cleanText(input.name, "牌组名称", MAX_DECK_NAME, true);
    const description = cleanText(input.description, "牌组说明", MAX_DECK_DESC, false);
    const id = input.id === undefined || input.id === null ? "" : cleanText(input.id, "牌组 id", 100, false);
    return this.mutate((draft, _nowDate, nowIso) => {
      const duplicate = draft.decks.find((deck) => deck.name.toLowerCase() === name.toLowerCase() && deck.id !== id);
      if (duplicate) throw new FlashcardError("duplicate", "已经有同名牌组了。");
      if (id) {
        const deck = draft.decks.find((entry) => entry.id === id);
        if (!deck) throw new FlashcardError("not_found", "没有找到这个牌组。");
        deck.name = name;
        deck.description = description;
        deck.updatedAt = nowIso;
        return clone(deck);
      }
      if (draft.decks.length >= MAX_DECKS) throw new FlashcardError("limit", `最多 ${MAX_DECKS} 个牌组。`);
      const deck: Deck = { id: this.options.makeId(), name, description, createdAt: nowIso, updatedAt: nowIso };
      draft.decks.push(deck);
      return clone(deck);
    });
  }

  async deleteDeck(id: string, confirm: boolean): Promise<{ deck: Deck; removedCards: number }> {
    const deckId = cleanText(id, "牌组 id", 100, true);
    if (confirm !== true) throw new FlashcardError("invalid", "删除牌组需要 confirm: true。");
    return this.mutate((draft) => {
      const index = draft.decks.findIndex((deck) => deck.id === deckId);
      if (index < 0) throw new FlashcardError("not_found", "没有找到这个牌组。");
      if (draft.decks.length <= 1) throw new FlashcardError("invalid", "至少保留一个牌组。");
      const [deck] = draft.decks.splice(index, 1);
      const before = draft.cards.length;
      draft.cards = draft.cards.filter((card) => card.deckId !== deckId);
      return { deck: clone(deck), removedCards: before - draft.cards.length };
    });
  }

  async addCard(input: AddCardInput): Promise<Card> {
    if (!input || typeof input !== "object") throw new FlashcardError("invalid", "请提供卡片内容。");
    const front = cleanText(input.front, "正面问题", MAX_FRONT, true);
    const back = cleanText(input.back, "背面答案", MAX_BACK, true);
    const note = cleanText(input.note, "备注", MAX_NOTE, false);
    const tags = normalizeTags(input.tags);
    return this.mutate((draft, _nowDate, nowIso) => {
      if (draft.cards.length >= MAX_CARDS) throw new FlashcardError("limit", `最多保存 ${MAX_CARDS} 张卡片。`);
      const deck = this.resolveDeckForCard(draft, { deckId: input.deckId, deckName: input.deckName }, nowIso);
      const card: Card = {
        id: this.options.makeId(),
        deckId: deck.id,
        front,
        back,
        tags,
        note,
        createdAt: nowIso,
        updatedAt: nowIso,
        dueAt: nowIso,
        intervalDays: 0,
        repetitions: 0,
        lapses: 0,
        ease: 2.5,
        lastReviewedAt: null,
        suspended: false,
      };
      draft.cards.unshift(card);
      return clone(card);
    });
  }

  async getCard(id: string): Promise<Card> {
    const cardId = cleanText(id, "卡片 id", 100, true);
    return this.serial(async () => {
      const data = await this.loaded();
      const card = data.cards.find((entry) => entry.id === cardId);
      if (!card) throw new FlashcardError("not_found", "没有找到这张卡片。");
      return clone(card);
    });
  }

  async updateCard(id: string, patch: UpdateCardPatch): Promise<Card> {
    const cardId = cleanText(id, "卡片 id", 100, true);
    if (!patch || typeof patch !== "object") throw new FlashcardError("invalid", "没有要修改的内容。");
    const changes: Partial<Card> = {};
    if (patch.front !== undefined) changes.front = cleanText(patch.front, "正面问题", MAX_FRONT, true);
    if (patch.back !== undefined) changes.back = cleanText(patch.back, "背面答案", MAX_BACK, true);
    if (patch.note !== undefined) changes.note = cleanText(patch.note, "备注", MAX_NOTE, false);
    if (patch.tags !== undefined) changes.tags = normalizeTags(patch.tags);
    if (patch.suspended !== undefined) {
      if (typeof patch.suspended !== "boolean") throw new FlashcardError("invalid", "suspended 必须是布尔值。");
      changes.suspended = patch.suspended;
    }
    const deckId = patch.deckId === undefined ? undefined : cleanText(patch.deckId, "牌组 id", 100, true);
    if (Object.keys(changes).length === 0 && deckId === undefined) throw new FlashcardError("invalid", "没有可修改的字段。");
    return this.mutate((draft, _nowDate, nowIso) => {
      const card = draft.cards.find((entry) => entry.id === cardId);
      if (!card) throw new FlashcardError("not_found", "没有找到这张卡片。");
      if (deckId !== undefined) {
        if (!draft.decks.some((deck) => deck.id === deckId)) throw new FlashcardError("not_found", "没有找到这个牌组。");
        changes.deckId = deckId;
      }
      Object.assign(card, changes);
      card.updatedAt = nowIso;
      return clone(card);
    });
  }

  async deleteCard(id: string, confirm: boolean): Promise<Card> {
    const cardId = cleanText(id, "卡片 id", 100, true);
    if (confirm !== true) throw new FlashcardError("invalid", "删除卡片需要 confirm: true。");
    return this.mutate((draft) => {
      const index = draft.cards.findIndex((card) => card.id === cardId);
      if (index < 0) throw new FlashcardError("not_found", "没有找到这张卡片。");
      const [removed] = draft.cards.splice(index, 1);
      return clone(removed);
    });
  }

  async listCards(input: ListCardsQuery = {}): Promise<{ total: number; cards: Card[]; decks: DeckView[] }> {
    if (!input || typeof input !== "object") throw new FlashcardError("invalid", "查询参数无效。");
    const query = typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
    const terms = [...new Set(query.split(/\s+/).filter(Boolean))].slice(0, 8);
    const deckFilter = typeof input.deckId === "string" ? input.deckId.trim() : "";
    const limit = Math.max(1, Math.min(100, Number.isFinite(input.limit) ? Math.trunc(input.limit!) : 30));
    const offset = Math.max(0, Math.min(100_000, Number.isFinite(input.offset) ? Math.trunc(input.offset!) : 0));
    return this.serial(async () => {
      const data = await this.loaded();
      const now = this.now();
      if (deckFilter && !data.decks.some((deck) => deck.id === deckFilter)) {
        if (!(data.decks.length === 0 && deckFilter === "default")) throw new FlashcardError("not_found", "没有找到这个牌组。");
      }
      const filtered = data.cards.filter((card) => {
        if (deckFilter && card.deckId !== deckFilter) return false;
        if (!terms.length) return true;
        const hay = [card.front, card.back, card.tags.join(" "), card.note].join("\n").toLowerCase();
        return terms.every((term) => hay.includes(term));
      });
      filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return {
        total: filtered.length,
        cards: filtered.slice(offset, offset + limit).map(clone),
        decks: deckViewsFrom(data, now),
      };
    });
  }

  async dueCards(input: DueQuery = {}): Promise<DueCard[]> {
    if (!input || typeof input !== "object") throw new FlashcardError("invalid", "查询参数无效。");
    const deckFilter = typeof input.deckId === "string" ? input.deckId.trim() : "";
    const limit = Math.max(1, Math.min(100, Number.isFinite(input.limit) ? Math.trunc(input.limit!) : 20));
    return this.serial(async () => {
      const data = await this.loaded();
      const now = this.now().getTime();
      if (deckFilter && !data.decks.some((deck) => deck.id === deckFilter)) {
        if (!(data.decks.length === 0 && deckFilter === "default")) throw new FlashcardError("not_found", "没有找到这个牌组。");
      }
      return data.cards
        .filter((card) => !card.suspended && (!deckFilter || card.deckId === deckFilter) && new Date(card.dueAt).getTime() <= now)
        .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime() || a.createdAt.localeCompare(b.createdAt))
        .slice(0, limit)
        .map((card) => ({ ...clone(card), deckName: this.deckName(data, card.deckId) }));
    });
  }

  async reviewCard(id: string, rating: Rating): Promise<{ card: Card; reviewedToday: number }> {
    const cardId = cleanText(id, "卡片 id", 100, true);
    if (!RATINGS.includes(rating)) throw new FlashcardError("invalid", "复习评分只能是 again / hard / good / easy。");
    return this.mutate((draft, nowDate, nowIso) => {
      const card = draft.cards.find((entry) => entry.id === cardId);
      if (!card) throw new FlashcardError("not_found", "没有找到这张卡片。");
      const scheduled = scheduleReview(card, rating, nowDate);
      card.ease = scheduled.ease;
      card.intervalDays = scheduled.intervalDays;
      card.repetitions = scheduled.repetitions;
      card.lapses = scheduled.lapses;
      card.dueAt = scheduled.dueAt;
      card.lastReviewedAt = nowIso;
      card.updatedAt = nowIso;
      const dateKey = localDateKey(nowDate);
      const entry = draft.daily[dateKey] ?? { date: dateKey, reviews: 0, again: 0, hard: 0, good: 0, easy: 0 };
      entry.reviews++;
      entry[rating]++;
      draft.daily[dateKey] = entry;
      return { card: clone(card), reviewedToday: entry.reviews };
    });
  }

  async stats(): Promise<StudyStats> {
    return (await this.overview()).stats;
  }

  async exportData(): Promise<{ schemaVersion: 1; exportedAt: string; decks: Deck[]; cards: Card[] }> {
    return this.serial(async () => {
      const data = await this.loaded();
      return { schemaVersion: 1, exportedAt: this.nowIso(), decks: clone(data.decks), cards: clone(data.cards) };
    });
  }

  async importData(raw: unknown, mode: "merge" = "merge"): Promise<{ decksAdded: number; cardsAdded: number; skipped: number }> {
    if (mode !== "merge") throw new FlashcardError("invalid", "只支持合并导入。");
    const input = raw && typeof raw === "object" ? raw as any : null;
    if (!input || (!Array.isArray(input.decks) && !Array.isArray(input.cards))) throw new FlashcardError("invalid", "导入文件缺少牌组或卡片列表。");
    if (input.decks !== undefined && !Array.isArray(input.decks)) throw new FlashcardError("invalid", "导入文件里的 decks 必须是列表。");
    if (input.cards !== undefined && !Array.isArray(input.cards)) throw new FlashcardError("invalid", "导入文件里的 cards 必须是列表。");
    const rawDecks = Array.isArray(input.decks) ? input.decks : [];
    const rawCards = Array.isArray(input.cards) ? input.cards : [];
    if (rawDecks.length > MAX_DECKS * 2 || rawCards.length > MAX_CARDS * 2) throw new FlashcardError("invalid", "导入文件条目太多。");
    let decksAdded = 0;
    let cardsAdded = 0;
    let skipped = 0;
    await this.mutate((draft, nowDate, nowIso) => {
      const idMap = new Map<string, string>();
      let fallbackDeck = draft.decks[0] ?? null;
      for (const rawDeck of rawDecks) {
        if (!rawDeck || typeof rawDeck !== "object") throw new FlashcardError("invalid", "导入文件里有无效牌组。");
        const name = cleanText(rawDeck.name, "牌组名称", MAX_DECK_NAME, true);
        const description = cleanText(rawDeck.description, "牌组说明", MAX_DECK_DESC, false);
        const oldId = typeof rawDeck.id === "string" && rawDeck.id.trim() ? rawDeck.id.trim() : "";
        const sameName = draft.decks.find((deck) => deck.name.toLowerCase() === name.toLowerCase());
        const sameId = oldId ? draft.decks.find((deck) => deck.id === oldId) : undefined;
        if (sameName || sameId) {
          const target = sameName || sameId!;
          if (oldId) idMap.set(oldId, target.id);
          fallbackDeck = fallbackDeck ?? target;
          if (!sameId) skipped++;
          continue;
        }
        if (draft.decks.length >= MAX_DECKS) { skipped++; continue; }
        let id = oldId || this.options.makeId();
        if (draft.decks.some((deck) => deck.id === id)) id = this.options.makeId();
        const deck: Deck = {
          id,
          name,
          description,
          createdAt: validIso(rawDeck.createdAt, nowIso),
          updatedAt: validIso(rawDeck.updatedAt, nowIso),
        };
        draft.decks.push(deck);
        if (oldId) idMap.set(oldId, id);
        fallbackDeck = fallbackDeck ?? deck;
        decksAdded++;
      }
      if (!fallbackDeck) fallbackDeck = this.ensureDefaultDeck(draft, nowIso);
      const existingIds = new Set(draft.cards.map((card) => card.id));
      for (const rawCard of rawCards) {
        if (!rawCard || typeof rawCard !== "object") throw new FlashcardError("invalid", "导入文件里有无效卡片。");
        const front = cleanText(rawCard.front, "正面问题", MAX_FRONT, true);
        const back = cleanText(rawCard.back, "背面答案", MAX_BACK, true);
        if (typeof rawCard.id === "string" && existingIds.has(rawCard.id.trim())) { skipped++; continue; }
        if (draft.cards.length >= MAX_CARDS) { skipped++; continue; }
        let deckId = typeof rawCard.deckId === "string" ? (idMap.get(rawCard.deckId.trim()) ?? rawCard.deckId.trim()) : "";
        if (!draft.decks.some((deck) => deck.id === deckId)) deckId = fallbackDeck.id;
        let id = typeof rawCard.id === "string" && rawCard.id.trim() ? rawCard.id.trim() : this.options.makeId();
        if (existingIds.has(id)) id = this.options.makeId();
        existingIds.add(id);
        draft.cards.push({
          id,
          deckId,
          front,
          back,
          tags: normalizeTags(Array.isArray(rawCard.tags) ? rawCard.tags.filter((tag: unknown) => typeof tag === "string").slice(0, MAX_TAGS) : []),
          note: cleanText(rawCard.note, "备注", MAX_NOTE, false),
          createdAt: validIso(rawCard.createdAt, nowIso),
          updatedAt: validIso(rawCard.updatedAt, nowIso),
          dueAt: validIso(rawCard.dueAt, nowIso),
          intervalDays: Number.isFinite(rawCard.intervalDays) && rawCard.intervalDays >= 0 ? Math.min(36500, rawCard.intervalDays) : 0,
          repetitions: Number.isFinite(rawCard.repetitions) && rawCard.repetitions >= 0 ? Math.trunc(rawCard.repetitions) : 0,
          lapses: Number.isFinite(rawCard.lapses) && rawCard.lapses >= 0 ? Math.trunc(rawCard.lapses) : 0,
          ease: Number.isFinite(rawCard.ease) ? clamp(rawCard.ease, 1.3, 3.0) : 2.5,
          lastReviewedAt: typeof rawCard.lastReviewedAt === "string" && !Number.isNaN(new Date(rawCard.lastReviewedAt).getTime()) ? new Date(rawCard.lastReviewedAt).toISOString() : null,
          suspended: rawCard.suspended === true,
        });
        cardsAdded++;
      }
    });
    return { decksAdded, cardsAdded, skipped };
  }
}