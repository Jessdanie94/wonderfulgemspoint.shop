import test from "node:test";
import assert from "node:assert/strict";

import {
  parseCsv,
  parseMoney,
  reconcileCsv,
  SELLVIA_MINIMUM_PAYOUT,
} from "../scripts/reconcile-payouts.js";

const MOCK_CSV = `\uFEFFvendor_or_customer,cra_category,type,gross,order\nSellvia,"Jesse, test",payout,"$60.00","ORD-1"\nSellvia,Customer B,refund,-$10.00,"ORD-2"\nStripe,Customer C,sale,"$40.00","ORD-3"\n\n`;

test("parses quoted fields and ignores empty rows", () => {
  const rows = parseCsv(MOCK_CSV);

  assert.equal(rows.length, 3);
  assert.equal(rows[0].vendor_or_customer, "Sellvia");
  assert.equal(rows[0].order, "ORD-1");
  assert.equal(rows[1].gross, "-$10.00");
});

test("parses dollar signs, commas, zero, and negative amounts", () => {
  assert.equal(parseMoney("$1,646.00"), 1646);
  assert.equal(parseMoney("-$10.00"), -10);
  assert.equal(parseMoney("($10.00)"), -10);
  assert.equal(parseMoney("($1,234.56)"), -1234.56);
  assert.equal(parseMoney("−$10.00"), -10);
  assert.equal(parseMoney("﹣$10.00"), -10);
  assert.equal(parseMoney("－$10.00"), -10);
  assert.equal(parseMoney("$0.00"), 0);
  assert.equal(parseMoney(""), 0);
});

test("rejects invalid monetary values instead of producing NaN", () => {
  assert.throws(() => parseMoney("not-a-number", 7), /Invalid monetary value on CSV row 7/);
});

test("matches flexible source and status/type headers and calculates totals", () => {
  const result = reconcileCsv(MOCK_CSV);

  assert.deepEqual(result.totalsBySource, {
    Sellvia: 50,
    Stripe: 40,
  });
  assert.deepEqual(result.totalsByStatus, {
    payout: 60,
    refund: -10,
    sale: 40,
  });
  assert.equal(result.sellviaTotal, 50);
  assert.equal(result.sellviaPayoutTotal, 60);
  assert.equal(result.sellviaMinimumPayout, SELLVIA_MINIMUM_PAYOUT);
  assert.equal(result.sellviaThresholdMet, false);
});

test("reduces payout totals and threshold calculations for accounting and Unicode-minus values", () => {
  const csv = [
    "source,status,amount",
    "Sellvia,payout,$100.00",
    "Sellvia,refund,($10.00)",
    "Sellvia,adjustment,−$5.00",
  ].join("\n");

  const result = reconcileCsv(csv);
  assert.equal(result.sellviaTotal, 85);
  assert.equal(result.sellviaPayoutTotal, 100);
  assert.equal(result.sellviaThresholdMet, true);
});

test("uses amount before gross, then total and net aliases", () => {
  const csv = [
    "source,status,amount,gross,total,net",
    "Sellvia,paid,$25.00,$99.00,,",
    "Sellvia,paid,,,$15.00,",
    "Sellvia,paid,,,,-$5.00",
  ].join("\n");

  const result = reconcileCsv(csv);
  assert.equal(result.sellviaTotal, 35);
  assert.equal(result.sellviaPayoutTotal, 0);
});

test("marks the Sellvia threshold met at exactly $100", () => {
  const result = reconcileCsv("source,status,amount\nSellvia,payout,$100.00\n");

  assert.equal(result.sellviaPayoutTotal, 100);
  assert.equal(result.sellviaThresholdMet, true);
});

test("supports the repository ledger's Gross_Amount, Net_Amount, and Receipt_or_Proof headers", () => {
  const csv = [
    "Date,Vendor_or_Customer,Description,CRA_Category,CRA_Line,Type,Gross_Amount,Tax_GST_HST,Net_Amount,Currency,Receipt_or_Proof",
    "2026-11-06,Sellvia,Sellvia fulfillment,Cost of Goods Sold / Fulfillment,CRA Line 8320,EXPENSE,30.45,0.00,30.45,CAD,Receipt 1",
  ].join("\n");

  const result = reconcileCsv(csv);
  assert.equal(result.sellviaTotal, 30.45);
  assert.equal(result.rows[0].reference, "Receipt 1");
});

test("rejects duplicate headers after normalization", () => {
  assert.throws(
    () => parseCsv("source,source ,amount\nSellvia,,10\n"),
    /Duplicate CSV headers after normalization/,
  );
});
