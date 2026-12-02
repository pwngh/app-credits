// @ts-check
// The one package a host app installs: appCredits() and its verbs. economy-lab is reached
// through `credits.engine`.

export { AppCreditsError, appCredits } from './credits.js';
export * from './helpers.js';
export { presets } from './presets/index.js';
export { PriceError, priceTable, rateTable } from './prices.js';

/** @typedef {import('./credits.js').AppCredits} AppCredits */
/** @typedef {import('./credits.js').AppCreditsOptions} AppCreditsOptions */
/** @typedef {import('./credits.js').Balance} Balance */
/** @typedef {import('./credits.js').ErrorCode} ErrorCode */
/** @typedef {import('./credits.js').PriceEvent} PriceEvent */
/** @typedef {import('./credits.js').PricesOptions} PricesOptions */
/** @typedef {import('./live/index.js').LiveSettings} LiveSettings */
/** @typedef {import('./live/index.js').PriceStatus} PriceStatus */
/** @typedef {import('./credits.js').Receipt} Receipt */
/** @typedef {import('./prices.js').PriceTable} PriceTable */
/** @typedef {import('./prices.js').Pricing} Pricing */
/** @typedef {import('./prices.js').Quote} Quote */
/** @typedef {import('./prices.js').Rates} Rates */
/** @typedef {import('./prices.js').Usage} Usage */
