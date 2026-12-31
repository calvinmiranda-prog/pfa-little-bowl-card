import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const runbook = readFileSync('../database/PFA_STAGING_INSTALLATION_ORDER.md', 'utf8');
const workflow = readFileSync('../.github/workflows/pfa-payment-backend-ci.yml', 'utf8');

const section = runbook.split('## Ordered SQL files')[1]?.split(/^## /m)[0];
assert.ok(section, 'Runbook ordered SQL section is missing');

const documented = [...section.matchAll(/^\s*\d+\. `(database\/[^\x60]+\.sql)`\s*$/gm)]
  .map((match) => match[1]);
const executed = [...workflow.matchAll(/\bpsql\s+\\"\$TEST_DATABASE_URL\\"[^\n]*?\s-f\s+\.\.\/(database\/(?!ci\/)[^\s]+\.sql)/g)]
  .map((match) => match[1]);

assert.ok(documented.length > 0, 'Runbook contains no numbered migration files');
assert.equal(new Set(documented).size, documented.length, 'Runbook contains duplicate migration entries');
assert.equal(new Set(executed).size, executed.length, 'CI applies a staging migration more than once');
assert.deepEqual(
  executed,
  documented,
  'Runbook migration order differs from the SQL files applied by PostgreSQL CI',
);

console.log(`Verified ${documented.length} staging migration files match CI in exact order.`);
