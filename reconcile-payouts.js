/**
 * reconcile-payouts.js
 * READ-ONLY payout reconciliation script for Wonderful Gems Point & Lovely Party.
 * - Reads 2026_cra_ledger.csv
 * - Calculates totals by source/status
 * - Checks progress against the $100.00 Sellvia payout threshold
 * - Performs NO API calls, NO card charges, NO payout requests, and NO file writes.
 */

const fs = require('fs');
const path = require('path');

const LEDGER_PATH = process.env.LEDGER_PATH || path.join(__dirname, '2026_cra_ledger.csv');
const PAYOUT_THRESHOLD = 100.00;

function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function toNumber(val) {
  if (!val) return 0;
  const cleaned = String(val).replace(/[^0-9.-]/g, '');
  const num = parseFloat(cleaned);
  return Number.isNaN(num) ? 0 : num;
}

function reconcile() {
  if (!fs.existsSync(LEDGER_PATH)) {
    console.error(`Ledger file not found: ${LEDGER_PATH}`);
    console.error('Set LEDGER_PATH=/path/to/2026_cra_ledger.csv and re-run.');
    process.exit(1);
  }

  const raw = fs.readFileSync(LEDGER_PATH, 'utf8').trim();
  const lines = raw.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) {
    console.log('Ledger is empty or header-only.');
    return;
  }

  const headers = parseCSVLine(lines[0]).map((h) => h.toLowerCase());
  const idx = {
    date: headers.indexOf('date'),
    source: headers.indexOf('source'),
    category: headers.indexOf('category'),
    amount: headers.findIndex((h) => h.includes('amount') || h.includes('gross') || h.includes('total') || h.includes('net')),
    status: headers.indexOf('status'),
    reference: headers.findIndex((h) => h.includes('reference') || h.includes('order')),
  };

  let grossTotal = 0;
  let feeTotal = 0;
  const bySource = {};

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVLine(lines[i]);
    const source = idx.source >= 0 ? (cols[idx.source] || 'Unknown') : 'Unknown';
    const category = idx.category >= 0 ? (cols[idx.category] || 'Uncategorized') : 'Uncategorized';
    const amount = idx.amount >= 0 ? toNumber(cols[idx.amount]) : 0;

    if (!bySource[source]) {
      bySource[source] = { count: 0, net: 0 };
    }
    bySource[source].count += 1;
    bySource[source].net += amount;

    if (amount >= 0) {
      grossTotal += amount;
    } else {
      feeTotal += amount;
    }
  }

  const netTotal = grossTotal + feeTotal;
  const shortfall = Math.max(0, PAYOUT_THRESHOLD - netTotal);

  console.log('=== READ-ONLY PAYOUT RECONCILIATION ===');
  console.log(`File: ${LEDGER_PATH}`);
  console.log(`Rows processed: ${lines.length - 1}`);
  console.log(`Gross inflows: $${grossTotal.toFixed(2)}`);
  console.log(`Outflows / fees: $${feeTotal.toFixed(2)}`);
  console.log(`Net ledger total: $${netTotal.toFixed(2)}`);
  console.log('');
  console.log('--- Breakdown by Source ---');
  for (const [source, data] of Object.entries(bySource)) {
    console.log(`- ${source}: ${data.count} rows | Net: $${data.net.toFixed(2)}`);
  }
  console.log('');
  console.log('--- Sellvia $100.00 Threshold Check (Ledger Estimate) ---');
  if (shortfall === 0) {
    console.log('Status: At or above $100.00 minimum (verify live Available balance in Sellvia before requesting payout).');
  } else {
    console.log(`Status: $${shortfall.toFixed(2)} short of $100.00 minimum (verify live Available vs. Incoming in Sellvia).`);
  }
}

reconcile();

