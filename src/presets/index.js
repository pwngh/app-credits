// @ts-check
// The presets `npm start` offers, by name. `ai` comes first and is the default.

import ai from './ai.js';
import game from './game.js';
import marketplace from './marketplace.js';
import tipping from './tipping.js';

/** The presets by name. doc/gaps.md lists the dropped ones. */
export const presets = { ai, marketplace, tipping, game };
