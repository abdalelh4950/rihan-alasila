(function () {
'use strict';

// Validate a player's allocation: array of non-negative integers, one per option.
function sanitizeAlloc(alloc, n) {
  if (!Array.isArray(alloc) || alloc.length !== n) return null;
  const out = [];
  for (const v of alloc) {
    const x = Number(v);
    if (!Number.isSafeInteger(x) || x < 0) return null;
    out.push(x);
  }
  return out;
}

/**
 * Score one bet.
 * - points on correct options are kept
 * - points on wrong options are lost
 * - unallocated points stay in the balance
 * - multi-answer questions: covering ALL correct options earns a bonus
 *   bonusMode: 'min' (smallest stake on a correct option), 'fixed' (bonusValue),
 *              'percent' (bonusValue % of points on correct options)
 */
function scoreBet(balance, alloc, correct, s) {
  const cs = new Set(correct);
  let onCorrect = 0, onWrong = 0;
  const correctStakes = [];
  alloc.forEach((v, i) => {
    if (cs.has(i)) { onCorrect += v; correctStakes.push(v); } else onWrong += v;
  });
  const total = onCorrect + onWrong;
  let bonus = 0;
  const hitAll = correct.length > 1 && correctStakes.length === correct.length && correctStakes.every(v => v > 0);
  if (hitAll && s.bonusEnabled) {
    if (s.bonusMode === 'fixed') bonus = Math.max(0, Math.round(s.bonusValue || 0));
    else if (s.bonusMode === 'percent') bonus = Math.round(onCorrect * Math.max(0, s.bonusValue || 0) / 100);
    else bonus = Math.min(...correctStakes);
  }
  const after = Math.max(0, balance - onWrong + bonus);
  return {
    before: balance,
    total,
    kept: onCorrect,
    lost: onWrong,
    unallocated: balance - total,
    bonus,
    hitAll,
    after,
    // counts as a "correct" answer when most of the stake went on correct options
    correct: onCorrect > 0 && onCorrect >= onWrong,
  };
}

if (typeof module !== 'undefined') module.exports = { sanitizeAlloc, scoreBet };
else window.Scoring = { sanitizeAlloc, scoreBet };

})();
