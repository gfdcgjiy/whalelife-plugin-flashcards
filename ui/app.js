(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const api = async (path, body) => {
    const response = await fetch("/plugins/flashcards/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok || !data || data.ok === false) {
      throw new Error((data && data.message) || "操作失败，请稍后重试。");
    }
    return data;
  };

  const state = {
    decks: [],
    stats: { totalCards: 0, dueCount: 0, newCards: 0, reviewedToday: 0, streakDays: 0, deckCount: 0 },
    query: "",
    listDeckId: "",
    limit: 30,
    cards: [],
    total: 0,
    editingId: null,
    reviewDeckId: "",
    dueCards: [],
    revealed: false,
    ratingBusy: false,
    deckEditingId: null,
  };

  let noticeTimer = 0;
  let searchTimer = 0;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function showNotice(text) {
    const notice = $("notice");
    const error = $("error");
    error.hidden = true;
    error.textContent = "";
    notice.textContent = text;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 5000);
  }

  function showError(text) {
    const notice = $("notice");
    const error = $("error");
    notice.hidden = true;
    error.textContent = text;
    error.hidden = false;
  }

  function clearMessages() {
    $("notice").hidden = true;
    $("error").hidden = true;
    $("notice").textContent = "";
    $("error").textContent = "";
  }

  function parseTags(value) {
    return String(value || "")
      .split(/[,，]/)
      .map((tag) => tag.trim().replace(/^#+/, "").trim())
      .filter(Boolean);
  }

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleString("zh-CN", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false,
      });
    } catch {
      return date.toLocaleString();
    }
  }

  function formatShort(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function isDue(card) {
    return !card.suspended && new Date(card.dueAt).getTime() <= Date.now();
  }

  function dueText(card) {
    if (card.suspended) return "已暂停";
    if (isDue(card)) return card.repetitions === 0 && card.lapses === 0 && !card.lastReviewedAt ? "新卡待学" : "已到期";
    return `${formatShort(card.dueAt)} 到期`;
  }

  function deckNameById(id) {
    const deck = state.decks.find((entry) => entry.id === id);
    return deck ? deck.name : "默认牌组";
  }

  function applyStats(stats) {
    state.stats = stats;
    $("statTotal").textContent = String(stats.totalCards);
    $("statDue").textContent = String(stats.dueCount);
    $("statReviewed").textContent = String(stats.reviewedToday);
    $("statStreak").textContent = String(stats.streakDays);
    $("countBadge").textContent = `${stats.totalCards} 张`;
  }

  function fillDeckSelect(select, includeAll, selectedValue) {
    const previous = selectedValue !== undefined ? selectedValue : select.value;
    select.replaceChildren();
    if (includeAll) select.add(new Option("全部牌组", ""));
    if (!state.decks.length && !includeAll) {
      select.add(new Option("默认牌组（添加时自动创建）", ""));
    }
    for (const deck of state.decks) {
      const label = includeAll
        ? `${deck.name}（${deck.total} 张，到期 ${deck.due}）`
        : deck.name;
      select.add(new Option(label, deck.id));
    }
    const values = Array.from(select.options).map((option) => option.value);
    if (values.includes(previous)) select.value = previous;
    else if (!includeAll && state.decks.length) select.value = state.decks[0].id;
    else select.value = "";
  }

  function syncDeckSelects() {
    if (state.reviewDeckId && !state.decks.some((deck) => deck.id === state.reviewDeckId)) state.reviewDeckId = "";
    if (state.listDeckId && !state.decks.some((deck) => deck.id === state.listDeckId)) state.listDeckId = "";
    fillDeckSelect($("reviewDeckSelect"), true, state.reviewDeckId);
    fillDeckSelect($("listDeckSelect"), true, state.listDeckId);
    const preferredCardDeck = state.editingId ? $("cardDeckSelect").value : "";
    fillDeckSelect($("cardDeckSelect"), false, preferredCardDeck);
  }

  function renderReview() {
    const list = state.dueCards;
    const card = list[0];
    const progress = $("reviewProgress");
    const empty = $("reviewEmpty");
    const panel = $("reviewCard");
    if (!card) {
      progress.textContent = "现在没有到期的卡片。";
      empty.hidden = false;
      panel.hidden = true;
      return;
    }
    progress.textContent = `还剩 ${list.length} 张到期`;
    empty.hidden = true;
    panel.hidden = false;
    $("reviewDeckName").textContent = card.deckName || deckNameById(card.deckId);
    $("reviewFront").textContent = card.front;
    $("reviewBack").textContent = card.back;
    const note = $("reviewNote");
    if (card.note && card.note.trim()) {
      note.textContent = `备注：${card.note}`;
      note.hidden = false;
    } else {
      note.textContent = "";
      note.hidden = true;
    }
    $("reviewAnswerWrap").hidden = !state.revealed;
    $("ratingRow").hidden = !state.revealed;
    $("revealBtn").hidden = state.revealed;
  }

  async function loadDue() {
    try {
      if (state.reviewDeckId && !state.decks.some((deck) => deck.id === state.reviewDeckId)) state.reviewDeckId = "";
      const data = await api("due", { deckId: state.reviewDeckId || undefined, limit: 50 });
      state.dueCards = data.cards || [];
      state.revealed = false;
      applyStats(data.stats);
      renderReview();
    } catch (error) {
      showError(error.message || "读取复习队列失败。");
    }
  }

  function renderList() {
    const listArea = $("cardList");
    listArea.replaceChildren();
    if (!state.cards.length) {
      const emptyText = state.query || state.listDeckId
        ? "没有匹配的卡片。可以换个关键词或牌组。"
        : "还没有卡片。从右边加第一张，或在聊天里让智能体帮你收进卡盒。";
      listArea.append(el("p", "wl-empty", emptyText));
    }
    for (const card of state.cards) {
      const item = el("button", "flashcards-item");
      item.type = "button";
      if (card.id === state.editingId) item.classList.add("is-active");
      if (card.suspended) item.classList.add("is-suspended");

      const top = el("div", "flashcards-item-footer");
      top.append(el("span", "wl-badge", deckNameById(card.deckId)));
      top.append(el("span", "wl-badge" + (isDue(card) ? " flashcards-badge-due" : ""), dueText(card)));
      if (card.suspended) top.append(el("span", "wl-badge flashcards-badge-suspended", "已暂停"));
      item.append(top);

      item.append(el("div", "flashcards-item-front", card.front));
      item.append(el("p", "flashcards-item-back", card.back));

      const footer = el("div", "flashcards-item-footer");
      footer.append(el("span", "", `连续答对 ${card.repetitions} 次`));
      if (card.tags && card.tags.length) {
        const tags = el("span", "flashcards-tags");
        for (const tag of card.tags) tags.append(el("span", "flashcards-tag", tag));
        footer.append(tags);
      }
      item.append(footer);
      item.addEventListener("click", () => selectCard(card.id));
      listArea.append(item);
    }
    $("moreCardsBtn").hidden = state.cards.length >= state.total;
  }

  async function loadList(append = false) {
    try {
      const offset = append ? state.cards.length : 0;
      const data = await api("list", {
        query: state.query,
        deckId: state.listDeckId || undefined,
        limit: state.limit,
        offset,
      });
      state.cards = append ? state.cards.concat(data.cards || []) : (data.cards || []);
      state.total = data.total || 0;
      state.decks = data.decks || [];
      applyStats(data.stats);
      syncDeckSelects();
      renderList();
      renderDecks();
    } catch (error) {
      if (state.listDeckId && /牌组/.test(error.message || "")) {
        state.listDeckId = "";
        return loadList(false);
      }
      showError(error.message || "读取卡片列表失败。");
    }
  }

  function renderDecks() {
    const area = $("deckList");
    area.replaceChildren();
    if (!state.decks.length) {
      area.append(el("p", "wl-empty", "还没有牌组。新建一个牌组，或直接加卡片时会自动建默认牌组。"));
      return;
    }
    for (const deck of state.decks) {
      const row = el("div", "flashcards-deck-item");
      const info = el("div", "flashcards-deck-info");
      info.append(el("div", "flashcards-deck-name", deck.name));
      if (deck.description) info.append(el("div", "flashcards-deck-desc", deck.description));
      info.append(el("div", "flashcards-deck-meta", `${deck.total} 张卡片 · 到期 ${deck.due} · 新卡 ${deck.newCount}`));
      row.append(info);

      const buttons = el("div", "flashcards-deck-buttons");
      const editBtn = el("button", "wl-btn wl-btn-ghost", "编辑");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => beginDeckEdit(deck));
      const deleteBtn = el("button", "wl-btn wl-btn-danger", "删除");
      deleteBtn.type = "button";
      deleteBtn.disabled = state.decks.length <= 1;
      if (deleteBtn.disabled) deleteBtn.title = "至少保留一个牌组";
      deleteBtn.addEventListener("click", () => deleteDeck(deck));
      buttons.append(editBtn, deleteBtn);
      row.append(buttons);
      area.append(row);
    }
  }

  function selectCard(id) {
    const card = state.cards.find((entry) => entry.id === id);
    if (!card) return;
    state.editingId = card.id;
    $("editorTitle").textContent = "编辑卡片";
    $("saveCardBtn").textContent = "保存修改";
    $("deleteCardBtn").hidden = false;
    $("resetEditorBtn").hidden = false;
    $("suspendRow").hidden = false;
    $("cardDeckSelect").value = card.deckId;
    $("frontInput").value = card.front;
    $("backInput").value = card.back;
    $("tagsInput").value = (card.tags || []).join(", ");
    $("noteInput").value = card.note || "";
    $("suspendInput").checked = Boolean(card.suspended);
    $("cardMeta").textContent = `创建于 ${formatDate(card.createdAt)} · 连续答对 ${card.repetitions} 次 · 忘记 ${card.lapses} 次 · 下次 ${formatDate(card.dueAt)}`;
    renderList();
  }

  function resetEditor() {
    state.editingId = null;
    $("editorTitle").textContent = "新卡片";
    $("saveCardBtn").textContent = "收进卡盒";
    $("deleteCardBtn").hidden = true;
    $("resetEditorBtn").hidden = true;
    $("suspendRow").hidden = true;
    $("suspendInput").checked = false;
    $("frontInput").value = "";
    $("backInput").value = "";
    $("tagsInput").value = "";
    $("noteInput").value = "";
    $("cardMeta").textContent = "";
    $("cardDeckSelect").value = state.decks.length ? state.decks[0].id : "";
    renderList();
  }

  function beginDeckEdit(deck) {
    state.deckEditingId = deck.id;
    $("deckNameInput").value = deck.name;
    $("deckDescInput").value = deck.description || "";
    $("saveDeckBtn").textContent = "保存牌组";
    $("cancelDeckEditBtn").hidden = false;
    $("deckNameInput").focus();
  }

  function resetDeckForm() {
    state.deckEditingId = null;
    $("deckNameInput").value = "";
    $("deckDescInput").value = "";
    $("saveDeckBtn").textContent = "新建牌组";
    $("cancelDeckEditBtn").hidden = true;
  }

  async function saveDeck() {
    const name = $("deckNameInput").value.trim();
    const description = $("deckDescInput").value.trim();
    if (!name) { showError("请填写牌组名称。"); return; }
    try {
      await api("deck/save", { id: state.deckEditingId || undefined, name, description });
      showNotice(state.deckEditingId ? "牌组已更新。" : "牌组已新建。");
      resetDeckForm();
      await loadList(false);
      await loadDue();
    } catch (error) {
      showError(error.message || "保存牌组失败。");
    }
  }

  async function deleteDeck(deck) {
    if (!window.confirm(`删除牌组「${deck.name}」？里面的 ${deck.total} 张卡片也会一起删除。`)) return;
    try {
      const data = await api("deck/delete", { id: deck.id, confirm: true });
      if (state.reviewDeckId === deck.id) state.reviewDeckId = "";
      if (state.listDeckId === deck.id) state.listDeckId = "";
      if (state.deckEditingId === deck.id) resetDeckForm();
      if (state.editingId) resetEditor();
      showNotice(`已删除牌组，移除 ${data.removedCards} 张卡片。`);
      await loadList(false);
      await loadDue();
    } catch (error) {
      showError(error.message || "删除牌组失败。");
    }
  }

  async function saveCard() {
    const front = $("frontInput").value.trim();
    const back = $("backInput").value.trim();
    if (!front) { showError("请填写卡片正面。"); return; }
    if (!back) { showError("请填写卡片背面答案。"); return; }
    const deckId = $("cardDeckSelect").value;
    const payload = {
      front,
      back,
      tags: parseTags($("tagsInput").value),
      note: $("noteInput").value.trim(),
    };
    if (deckId) payload.deckId = deckId;
    if (state.editingId) {
      payload.id = state.editingId;
      payload.suspended = $("suspendInput").checked;
    }
    try {
      await api("card/save", payload);
      showNotice(state.editingId ? "卡片已保存。" : "已收进卡盒。");
      resetEditor();
      await loadList(false);
      await loadDue();
    } catch (error) {
      showError(error.message || "保存卡片失败。");
    }
  }

  async function deleteCard() {
    if (!state.editingId) return;
    if (!window.confirm("确定永久删除这张卡片吗？")) return;
    try {
      await api("card/delete", { id: state.editingId, confirm: true });
      showNotice("卡片已删除。");
      resetEditor();
      await loadList(false);
      await loadDue();
    } catch (error) {
      showError(error.message || "删除卡片失败。");
    }
  }

  async function rate(rating) {
    if (state.ratingBusy) return;
    const card = state.dueCards[0];
    if (!card) return;
    state.ratingBusy = true;
    const buttons = Array.from(document.querySelectorAll("#ratingRow button"));
    for (const button of buttons) button.disabled = true;
    try {
      const data = await api("review", { id: card.id, rating });
      state.dueCards.shift();
      state.revealed = false;
      applyStats(data.stats);
      const labels = { again: "重来", hard: "困难", good: "一般", easy: "简单" };
      showNotice(`记下了：${labels[rating] || rating}。下次复习：${formatDate(data.card.dueAt)}`);
      renderReview();
      await loadList(false);
    } catch (error) {
      showError(error.message || "记录复习失败。");
    } finally {
      state.ratingBusy = false;
      for (const button of buttons) button.disabled = false;
    }
  }

  function bindEvents() {
    $("revealBtn").addEventListener("click", () => { state.revealed = true; renderReview(); });
    $("ratingRow").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-rating]");
      if (button) rate(button.dataset.rating);
    });
    $("reviewDeckSelect").addEventListener("change", () => {
      state.reviewDeckId = $("reviewDeckSelect").value;
      loadDue();
    });
    $("reloadDueBtn").addEventListener("click", () => loadDue());

    $("listDeckSelect").addEventListener("change", () => {
      state.listDeckId = $("listDeckSelect").value;
      loadList(false);
    });
    $("searchInput").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        state.query = $("searchInput").value.trim();
        loadList(false);
      }, 200);
    });
    $("moreCardsBtn").addEventListener("click", () => loadList(true));

    $("newCardBtn").addEventListener("click", () => {
      resetEditor();
      $("frontInput").focus();
    });
    $("resetEditorBtn").addEventListener("click", () => resetEditor());
    $("saveCardBtn").addEventListener("click", () => saveCard());
    $("deleteCardBtn").addEventListener("click", () => deleteCard());

    $("saveDeckBtn").addEventListener("click", () => saveDeck());
    $("cancelDeckEditBtn").addEventListener("click", () => resetDeckForm());

    $("exportBtn").addEventListener("click", async () => {
      try {
        const data = await api("export", {});
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        const pad = (n) => String(n).padStart(2, "0");
        const now = new Date();
        link.href = url;
        link.download = `flashcards-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.json`;
        document.body.append(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        showNotice("已导出 JSON 备份。");
      } catch (error) {
        showError(error.message || "导出失败。");
      }
    });

    $("importFile").addEventListener("change", async () => {
      const file = $("importFile").files && $("importFile").files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const data = await api("import", parsed);
        const result = data.result || {};
        showNotice(`导入完成：新增牌组 ${result.decksAdded || 0} 个，新增卡片 ${result.cardsAdded || 0} 张，跳过 ${result.skipped || 0} 条。`);
        await loadList(false);
        await loadDue();
      } catch (error) {
        showError(error.message || "导入失败，请确认文件是本插件导出的 JSON。");
      } finally {
        $("importFile").value = "";
      }
    });
  }

  async function init() {
    clearMessages();
    bindEvents();
    resetEditor();
    resetDeckForm();
    await loadList(false);
    await loadDue();
  }

  init().catch((error) => showError(error.message || "卡盒页面初始化失败。"));
})();