"""Exercise the Node observer and Python scorer together on synthetic cells."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import paired
from test_paired import fake_rows, Lookup


class RunnerReceiptTests(unittest.TestCase):
    def test_actual_observer_shape_distinguishes_missing_wrong_and_unopened_methods(self):
        plan = paired.prepare(fake_rows(), Lookup())
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "plan"
            paired.write_plan(plan, path)
            # The double changes key order like a store round trip. The integration
            # run separately checks the actual PostgreSQL ordering.
            code = """
import { assignment, receipt } from './receipt.mjs';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const opts = { arm:'B', automated:true, cleaned:true, protectedRead:true, seamOk:true };
const db = {async query(sql, values) {
  assert.equal(sql, 'SELECT $1::jsonb AS payload');
  const payload = JSON.parse(values[0]);
  payload.frontmatter = Object.fromEntries(Object.entries(payload.frontmatter).reverse());
  return {rows:[{payload}]};
}};
const rows = [], manifests = {};
for (const arm of ['B','D']) {
  const spec = JSON.parse(await readFile(process.argv[1]+'/'+arm+'/cases.json','utf8')).cases[0];
  const intended = await assignment(spec, db);
  manifests[arm] = intended.assignedDigests;
  const loaded = Object.entries(intended.assignedDigests).map(([name,digest])=>({name,digest}));
  const turn = {text:spec.turns[0].text, run:{status:'succeeded', model:'synthetic'}, reply:'{}'};
  const record = {cell:spec.id, turns:[turn], seededMethods:loaded, username:'excluded'};
  const take = () => rows.push(receipt(intended, record, opts));
  take();
  turn.methodObservation = {methodsLoaded:loaded, methodsInvoked:[]};
  take();
  if (arm === 'D') {
    turn.methodObservation.methodsInvoked = [loaded[0]];
    take();
    const [first,second] = loaded;
    turn.methodObservation.methodsLoaded = [second,first,first];
    take();
    turn.methodObservation.methodsLoaded = [second,{...first,digest:second.digest}];
    take();
    turn.methodObservation.methodsLoaded = loaded;
    turn.text += '!';
    take();
    const file = JSON.parse(await readFile(spec.seed_methods,'utf8'));
    file.methods[1] = file.methods[0];
    await (await import('node:fs/promises')).writeFile(spec.seed_methods,JSON.stringify(file));
    await assert.rejects(assignment(spec,db), /duplicate/);
  }
}
console.log(JSON.stringify({rows, manifests}));
"""
            out = subprocess.run(["node", "--input-type=module", "-e", code, str(path)], check=True,
                                 cwd=Path(__file__).parent, timeout=15, capture_output=True)
        self.assertNotIn(b"excluded", out.stdout)
        data = json.loads(out.stdout)
        results = []
        for i, r in enumerate(data["rows"]):
            arm = "B" if i < 2 else "D"
            results.append(paired.delivery(plan["arms"][arm][0], r, "B", expected_mounts=data["manifests"][arm]))
        self.assertEqual([r["status"] for r in results], [
            "delivery-unknown", "delivered", "delivery-unknown", "delivered", "delivered",
            "delivery-failure", "delivery-failure", "changed-input"])
        self.assertEqual([r["opened"] for r in results if r["delivered"]], [0, 0, 1])
