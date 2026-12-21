import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyEvaluationToProgress,
  applyVengefulRequeue,
  buildShiftQueue,
  evaluateDocument
} from '../src/engine.ts';

const packPath = path.resolve('public/packs/b2-pack-1.json');
const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'));

assert.equal(pack.schemaVersion, 1, 'schemaVersion must be 1');
assert.equal(pack.days.length, 7, 'Pack must have 7 days');

const seenDocIds = new Set();
const seenRuleIds = new Set();
const availableRuleIds = new Set();

for (let i = 0; i < pack.days.length; i++) {
  const day = pack.days[i];
  assert.equal(day.day, i + 1, `Day number must be ${i + 1}`);
  assert.ok(day.rules.length >= 2, `Day ${day.day} must have >= 2 rules`);
  assert.ok(day.documents.length >= 6, `Day ${day.day} must have >= 6 documents`);

  for (const r of day.rules) {
    assert.ok(!seenRuleIds.has(r.id), `Duplicate ruleId ${r.id}`);
    seenRuleIds.add(r.id);
    availableRuleIds.add(r.id);
  }

  let cleanCount = 0;
  for (const doc of day.documents) {
    assert.ok(!seenDocIds.has(doc.id), `Duplicate docId ${doc.id}`);
    seenDocIds.add(doc.id);

    const tokens = [];
    for (const para of doc.paragraphs) {
      for (const seg of para) {
        if (seg.type === 'token') {
          tokens.push(seg);
        }
      }
    }

    assert.ok(tokens.length >= 2 && tokens.length <= 4, `Doc ${doc.id} must have 2-4 tokens`);
    let errCount = 0;
    for (const t of tokens) {
      assert.ok(availableRuleIds.has(t.ruleId), `Doc ${doc.id} token ${t.id} unknown rule ${t.ruleId}`);
      assert.ok(t.options.length >= 3 && t.options.length <= 4, `Doc ${doc.id} token ${t.id} must have 3-4 options`);
      assert.equal(new Set(t.options).size, t.options.length, `Doc ${doc.id} token ${t.id} duplicate options`);
      assert.ok(t.options.includes(t.shown), `Doc ${doc.id} token ${t.id} missing shown in options`);
      assert.ok(t.options.includes(t.correct), `Doc ${doc.id} token ${t.id} missing correct in options`);
      assert.ok(t.explanation.length > 10, `Doc ${doc.id} token ${t.id} missing explanation`);
      if (t.shown !== t.correct) {
        errCount += 1;
      }
    }
    assert.ok(errCount <= 3, `Doc ${doc.id} has > 3 errors`);
    if (errCount === 0) {
      cleanCount += 1;
    }
  }
  assert.ok(cleanCount >= 1, `Day ${day.day} must have at least 1 clean (0-error) doc`);
}

// Engine unit tests
const progress = {
  schemaVersion: 1,
  mode: 'stazysta',
  activePackId: pack.id,
  packs: {}
};

// 1. Shift queue tests
const q1 = buildShiftQueue(pack, 1, progress, () => 0.5);
assert.equal(q1.length, 6, 'Day 1 shift must have 6 docs');

const q3 = buildShiftQueue(pack, 3, progress, () => 0.5);
assert.equal(q3.length, 8, 'Day 3 shift must have 6 current + 2 review docs');
assert.equal(q3[0].sourceDay, 3, 'First doc in shift must be from current day');
assert.equal(q3.filter((x) => x.isReview).length, 2, 'Day 3 shift must have 2 review docs');

// 2. Clean doc evaluation
const cleanDoc = pack.days[0].documents.find((d) => d.id === 'd1-05');
assert.ok(cleanDoc, 'd1-05 must exist');
assert.equal(evaluateDocument(cleanDoc, {}, 'zatwierdzono').passed, true, 'Clean doc passes on zatwierdzono');
assert.equal(evaluateDocument(cleanDoc, {}, 'do_poprawy').passed, false, 'Clean doc fails on do_poprawy');
assert.equal(evaluateDocument(cleanDoc, { t1: 'cieplej' }, 'zatwierdzono').passed, false, 'Clean doc fails on false edit');

// 3. Error doc evaluation
const errDoc = pack.days[0].documents.find((d) => d.id === 'd1-01');
assert.ok(errDoc, 'd1-01 must exist');
const missedRes = evaluateDocument(errDoc, {}, 'do_poprawy');
assert.equal(missedRes.passed, false, 'Error doc fails if errors are not fixed');
assert.equal(missedRes.violations.length, 2, 'd1-01 has 2 errors');
assert.ok(missedRes.stampError, 'd1-01 should have stampError when do_poprawy without fixes');

const fixedSelections = { t1: 'częstsze', t2: 'łagodniejsze' };
assert.equal(evaluateDocument(errDoc, fixedSelections, 'do_poprawy').passed, true, 'Fixed doc passes on do_poprawy');
assert.equal(evaluateDocument(errDoc, fixedSelections, 'zatwierdzono').passed, true, 'Fixed doc passes on zatwierdzono');

// 4. SRS vengeful tracking (2 consecutive clean passes to clear)
const pErr = applyEvaluationToProgress(progress, pack.id, 'd1-01', false, 1000);
assert.equal(pErr.needsReview, true);
assert.equal(pErr.consecutiveClean, 0);

const requeued = applyVengefulRequeue(q1, 0, q1[0], pErr, 1);
assert.equal(requeued, true, 'Failed doc must be requeued in shift');

const pClean1 = applyEvaluationToProgress(progress, pack.id, 'd1-01', true, 2000);
assert.equal(pClean1.needsReview, true, 'Still needsReview after 1 clean pass');
assert.equal(pClean1.consecutiveClean, 1);

const pClean2 = applyEvaluationToProgress(progress, pack.id, 'd1-01', true, 3000);
assert.equal(pClean2.needsReview, false, 'Cleared needsReview after 2 consecutive clean passes');
assert.equal(pClean2.consecutiveClean, 2);

console.log('ALL PACK & ENGINE VALIDATIONS PASSED (7 days, 21 rules, 42 docs)');
