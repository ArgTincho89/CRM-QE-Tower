import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

test('Fly app config points qe-oc at the synced Amsterdam data volume', () => {
  const amsterdam = read('../fly.toml');

  assert.match(amsterdam, /^app = 'qe-oc'$/m);
  assert.match(amsterdam, /^primary_region = 'ams'$/m);
  assert.match(amsterdam, /^  source = 'crm_data_final'$/m);
});

test('push deployment targets only qe-oc', () => {
  const workflow = read('../.github/workflows/fly-deploy.yml');

  assert.match(workflow, /deploy-qe-oc:[\s\S]*?concurrency: deploy-qe-oc[\s\S]*?--config fly\.toml[\s\S]*?secrets\.FLY_QE_OC_TOKEN/);
  assert.doesNotMatch(workflow, /deploy-crm-qe-tower|secrets\.FLY_API_TOKEN|fly\.crm-qe-tower\.toml/);
  assert.match(workflow, /branches:\s*\n\s+- main/);
});
