// Panel formatting: tokens as Claude Code shows them, money per currency with sub-cent precision.
import test from "node:test";
import assert from "node:assert/strict";
import { formatTokens, formatMoney, costText, formatElapsed, formatPct, currencyCode, NO_PRICE, estimatedShare } from "../../dist/observe/format.js";

test("tokens read like Claude Code: one decimal with k or M", () => {
  const cases = [[0, "0"], [842, "842"], [999, "999"], [1000, "1.0k"], [456_200, "456.2k"], [999_949, "999.9k"], [999_950, "1.0M"], [1_234_567, "1.2M"], [-5, "0"], [NaN, "0"]];
  for (const [n, text] of cases) assert.equal(formatTokens(n), text, String(n));
});

test("money keeps enough decimals for sub-cent prices and never converts", () => {
  assert.equal(formatMoney(1234.567), "$1234.57");
  assert.equal(formatMoney(0.41823), "$0.4182");
  assert.equal(formatMoney(0.0000123), "$0.000012");
  assert.equal(formatMoney(0.00000012), "$0.00000012");
  assert.equal(formatMoney(1e-10), "<$0.00000001");
  assert.equal(formatMoney(0), "$0.00");
  assert.equal(formatMoney(0.045, "EUR"), "€0.045");
  assert.equal(formatMoney(2), "$2.00");
  assert.equal(formatMoney(0.45), "$0.45");
  assert.equal(formatMoney(2.5, "USD", true), "US$2.50");
  assert.match(formatMoney(3, "CNY"), /^CN¥3\.00$/);
  assert.equal(formatMoney(1, "bogus"), "$1.00", "an invalid code falls back to USD");
  assert.equal(currencyCode("eur"), undefined);
  assert.equal(currencyCode("EUR"), "EUR");
});

test("cost text shows one total per currency, unpriced tokens and free models", () => {
  const usd = { amount: 0.4182, prov: { measured: 0.4182 } };
  assert.equal(costText({ byCurrency: { USD: usd }, unpricedTokens: 0 }), "$0.4182");
  assert.equal(costText({ byCurrency: { EUR: { amount: 0.4512, prov: {} }, USD: { amount: 1.23456, prov: {} } }, unpricedTokens: 0 }), "US$1.2346 + €0.4512");
  assert.equal(costText({ byCurrency: { USD: usd }, unpricedTokens: 41_200 }), `$0.4182 + ${NO_PRICE} (41.2k tok)`);
  assert.equal(costText({ byCurrency: {}, unpricedTokens: 900 }), `${NO_PRICE} (900 tok)`);
  assert.equal(costText({ byCurrency: {}, unpricedTokens: 0, free: true }), "free");
  assert.equal(costText({ byCurrency: {}, unpricedTokens: 0 }), NO_PRICE);
  assert.equal(estimatedShare({ amount: 2, prov: { estimated: 0.5, measured: 1.5 } }), 0.25);
});

test("elapsed time and percentages are compact", () => {
  assert.equal(formatElapsed(3_400), "3s");
  assert.equal(formatElapsed(134_000), "2m14s");
  assert.equal(formatElapsed(3_900_000), "1h05m");
  assert.equal(formatElapsed(183_600_000), "2d03h");
  assert.equal(formatPct(34.4), "34%");
  assert.equal(formatPct(7.5), "7.5%");
  assert.equal(formatPct(7), "7%");
});
