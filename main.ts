// Sharpest Sprint — entrypoint. The harness speaks first (hello), then sends one
// batch of chain events per slot; each batch gets exactly one reply of orders.
// All decisions live in strategy.ts; vendor/makefun-bot.ts owns the wire.

import { runBot } from './vendor/makefun-bot.ts';
import { SprintStrategy } from './strategy.ts';

const strategy = new SprintStrategy();

await runBot({
  onBatch(state, batch) {
    return strategy.onBatch(state, batch);
  },
});
