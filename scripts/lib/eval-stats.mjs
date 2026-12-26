const round = (n) => Math.round(n * 1000) / 1000;

export function wilsonInterval(passed, total, z = 1.96) {
  if (total <= 0) return { lower: 0, upper: 0 };
  const p = passed / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    lower: round(Math.max(0, center - margin)),
    upper: round(Math.min(1, center + margin)),
  };
}

function logFactorial(n) {
  let sum = 0;
  for (let i = 2; i <= n; i += 1) sum += Math.log(i);
  return sum;
}

function binomialPmf(k, n, p = 0.5) {
  const logProb =
    logFactorial(n) - logFactorial(k) - logFactorial(n - k) + k * Math.log(p) + (n - k) * Math.log(1 - p);
  return Math.exp(logProb);
}

export function pairedExactMcNemar(pairs) {
  let discordantWithOnly = 0;
  let discordantWithoutOnly = 0;
  for (const pair of pairs) {
    if (pair.withPassed && !pair.withoutPassed) discordantWithOnly += 1;
    else if (!pair.withPassed && pair.withoutPassed) discordantWithoutOnly += 1;
  }
  const n = discordantWithOnly + discordantWithoutOnly;
  if (n === 0) {
    return { discordantWithOnly: 0, discordantWithoutOnly: 0, pValue: 1, significant: false };
  }
  const k = Math.min(discordantWithOnly, discordantWithoutOnly);
  let tail = 0;
  for (let i = 0; i <= k; i += 1) tail += binomialPmf(i, n, 0.5);
  const pValue = Math.min(1, 2 * tail);
  return {
    discordantWithOnly,
    discordantWithoutOnly,
    pValue: round(pValue),
    significant: pValue < 0.05,
  };
}

export function powerCheck(n, minRecommended = 30) {
  if (n <= 0) return { n: 0, underpowered: true, mdeApprox: 1 };
  // Approximate 80%-power two-proportion MDE at alpha=0.05, p=0.5: 2.8 * sqrt(0.5 / n)
  const mdeApprox = Math.min(1, 2.8 * Math.sqrt(0.5 / n));
  return {
    n,
    underpowered: n < minRecommended,
    mdeApprox: round(mdeApprox),
  };
}

export function auditEvalSuite(suite) {
  const errors = [];
  const warnings = [];
  const cases = Array.isArray(suite?.cases) ? suite.cases : [];
  if (cases.length === 0) errors.push("suite must define at least one case");

  const triggers = cases.filter((c) => c.kind === "trigger");
  const posTriggers = triggers.filter((c) => c.expect?.shouldEmit === true).length;
  const negTriggers = triggers.filter((c) => c.expect?.shouldEmit === false).length;
  if (triggers.length > 0 && (posTriggers === 0 || negTriggers === 0)) {
    errors.push("trigger suites must include both positive (shouldEmit:true) and negative (shouldEmit:false) cases");
  }

  let invarianceCount = 0;
  let directionalCount = 0;

  for (const c of cases) {
    const hasVariants = Array.isArray(c.variants) && c.variants.length > 0;
    if (c.category === "inv" || hasVariants) invarianceCount += 1;
    if (c.category === "inv" && !hasVariants) {
      errors.push(`case '${c.id}' has category='inv' but defines no perturbation variants`);
    }
    if (c.category === "dir" || c.adversarial === true) directionalCount += 1;

    if (c.judge) {
      if (!c.judge.rubric || typeof c.judge.rubric !== "string") {
        errors.push(`case '${c.id}' judge missing explicit rubric`);
      }
      if (c.judge.swapOrder !== true) {
        errors.push(`case '${c.id}' judge must set swapOrder:true (position-bias mitigation)`);
      }
      if (c.judge.crossFamily !== true) {
        errors.push(`case '${c.id}' judge must set crossFamily:true (self-enhancement mitigation)`);
      }
      if (!c.judge.calibrationSet) {
        errors.push(`case '${c.id}' judge must reference a human calibrationSet (PPI calibration)`);
      }
    }
  }

  if (invarianceCount === 0) {
    warnings.push("no invariance (category='inv' or variants) cases found; prompt/format sensitivity untested");
  }
  if (directionalCount === 0) {
    warnings.push("no directional/adversarial (category='dir' or adversarial:true) cases found");
  }

  const power = powerCheck(cases.length);
  if (power.underpowered) {
    warnings.push(`suite has ${cases.length} cases (<30); approx 80%-power MDE is ${Math.round(power.mdeApprox * 100)}pp`);
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings,
    counts: {
      total: cases.length,
      triggers: triggers.length,
      positiveTriggers: posTriggers,
      negativeTriggers: negTriggers,
      invarianceCases: invarianceCount,
      directionalCases: directionalCount,
    },
    power,
  };
}
