// @ts-check
// The one package a host app installs. It re-exports @pwngh/economy-lab and adds the presets.

import apiUsage from './presets/api-usage.js';
import game from './presets/game.js';
import marketplace from './presets/marketplace.js';
import tipping from './presets/tipping.js';

export * from '@pwngh/economy-lab';
export * from './helpers.js';

/** The presets `npm start` offers, by name. Dropped ones are listed in doc/gaps.md. */
export const presets = { marketplace, tipping, game, 'api-usage': apiUsage };
