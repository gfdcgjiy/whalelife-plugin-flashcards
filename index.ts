/*! 卡盒 flashcards · 入口。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import type { Context } from "whalelife";
import { FlashcardStore, type FlashcardStorage } from "./lib/model.ts";
import { registerTools } from "./lib/tools.ts";
import { registerWeb } from "./lib/web.ts";

export async function apply(ctx: Context): Promise<void> {
  const storage: FlashcardStorage = {
    load: () => ctx.config.read<unknown>("flashcards.json").catch(() => ({})),
    save: (data) => ctx.config.save("flashcards.json", data),
  };
  const store = new FlashcardStore(storage);
  registerTools(ctx, store);
  registerWeb(ctx, store);
  ctx.logger.info("卡盒已启用", { storage: "data/flashcards.json" });
}