// Formal specification of the Playbook vertical-slice handoff, gate verdict,
// self-repair, enforcer retry, and auto-merge safety protocol.
//
// Check with:
//   npx @informalsystems/quint typecheck plugins/playbook/specs/slice-handoff.qnt
//   npx @informalsystems/quint run plugins/playbook/specs/slice-handoff.qnt --invariant=allSafetyInvariants --max-samples=2000
//   npx @informalsystems/quint test plugins/playbook/specs/slice-handoff.qnt

module slice_handoff {
  type Phase =
    | Planned
    | PlayerWorking
    | RefereeReviewing
    | EnforcerFixing
    | Merged
    | OpenForHuman
    | Escalated

  type GateOutcome =
    | GateUnknown
    | GatePass
    | GateFail
    | GateError
    | GateUnavailable

  type Verdict =
    | VerdictNone
    | VerdictGo
    | VerdictNoGo

  pure val MAX_PLAYER_REPAIRS = 2
  pure val MAX_ENFORCER_ATTEMPTS = 3

  var phase: Phase
  var playerRepairPasses: int
  var enforcerAttempts: int
  var gateOutcome: GateOutcome
  var codeReviewClean: bool
  var testReviewClean: bool
  var manualTestPassed: bool
  var thresholdTampered: bool
  var finalVerdict: Verdict
  var merged: bool

  val hasFlags: bool =
    (gateOutcome == GateUnavailable) or thresholdTampered

  val gatesAllowGo: bool =
    (gateOutcome == GatePass) or (gateOutcome == GateUnavailable)

  val allReviewsPassed: bool =
    codeReviewClean and testReviewClean and manualTestPassed

  action init = all {
    phase' = Planned,
    playerRepairPasses' = 0,
    enforcerAttempts' = 0,
    gateOutcome' = GateUnknown,
    codeReviewClean' = false,
    testReviewClean' = false,
    manualTestPassed' = false,
    thresholdTampered' = false,
    finalVerdict' = VerdictNone,
    merged' = false,
  }

  // Coach kicks off a player session for the slice.
  action coachStartsPlayer = all {
    phase == Planned,
    phase' = PlayerWorking,
    playerRepairPasses' = 0,
    enforcerAttempts' = 0,
    gateOutcome' = GateUnknown,
    codeReviewClean' = false,
    testReviewClean' = false,
    manualTestPassed' = false,
    thresholdTampered' = false,
    finalVerdict' = VerdictNone,
    merged' = false,
  }

  // Player runs gates locally and optionally repairs blocking failures (at most 2 passes).
  action playerRunsGates = {
    nondet outcome = Set(GatePass, GateFail, GateError, GateUnavailable).oneOf()
    nondet tampered = Set(true, false).oneOf()
    all {
      phase == PlayerWorking,
      gateOutcome == GateUnknown,
      gateOutcome' = outcome,
      thresholdTampered' = (thresholdTampered or tampered),
      phase' = phase,
      playerRepairPasses' = playerRepairPasses,
      enforcerAttempts' = enforcerAttempts,
      codeReviewClean' = codeReviewClean,
      testReviewClean' = testReviewClean,
      manualTestPassed' = manualTestPassed,
      finalVerdict' = finalVerdict,
      merged' = merged,
    }
  }

  action playerSelfRepair = all {
    phase == PlayerWorking,
    gateOutcome == GateFail or gateOutcome == GateError,
    playerRepairPasses < MAX_PLAYER_REPAIRS,
    playerRepairPasses' = playerRepairPasses + 1,
    gateOutcome' = GateUnknown,
    phase' = phase,
    enforcerAttempts' = enforcerAttempts,
    codeReviewClean' = codeReviewClean,
    testReviewClean' = testReviewClean,
    manualTestPassed' = manualTestPassed,
    thresholdTampered' = thresholdTampered,
    finalVerdict' = finalVerdict,
    merged' = merged,
  }

  // Player sends PLAYER_DONE to coach; coach hands off to referee.
  action playerHandoffToReferee = all {
    phase == PlayerWorking,
    gateOutcome != GateUnknown,
    phase' = RefereeReviewing,
    codeReviewClean' = false,
    testReviewClean' = false,
    manualTestPassed' = false,
    finalVerdict' = VerdictNone,
    playerRepairPasses' = playerRepairPasses,
    enforcerAttempts' = enforcerAttempts,
    gateOutcome' = gateOutcome,
    thresholdTampered' = thresholdTampered,
    merged' = merged,
  }

  // Referee runs parallel code-reviewer, test-reviewer, and manual verification.
  action refereeEvaluates = {
    nondet codeOk = Set(true, false).oneOf()
    nondet testOk = Set(true, false).oneOf()
    nondet manualOk = Set(true, false).oneOf()
    val isGo = gatesAllowGo and codeOk and testOk and manualOk
    all {
      phase == RefereeReviewing,
      gateOutcome != GateUnknown,
      finalVerdict == VerdictNone,
      codeReviewClean' = codeOk,
      testReviewClean' = testOk,
      manualTestPassed' = manualOk,
      finalVerdict' = if (isGo) VerdictGo else VerdictNoGo,
      phase' = phase,
      playerRepairPasses' = playerRepairPasses,
      enforcerAttempts' = enforcerAttempts,
      gateOutcome' = gateOutcome,
      thresholdTampered' = thresholdTampered,
      merged' = merged,
    }
  }

  // Referee merges only on GO with no flags (no unavailable gates, no threshold tampering).
  action refereeMergesPr = all {
    phase == RefereeReviewing,
    finalVerdict == VerdictGo,
    not(hasFlags),
    phase' = Merged,
    merged' = true,
    playerRepairPasses' = playerRepairPasses,
    enforcerAttempts' = enforcerAttempts,
    gateOutcome' = gateOutcome,
    codeReviewClean' = codeReviewClean,
    testReviewClean' = testReviewClean,
    manualTestPassed' = manualTestPassed,
    thresholdTampered' = thresholdTampered,
    finalVerdict' = finalVerdict,
  }

  // Referee leaves PR open for human review on GO when flags are present (or merge fails).
  action refereeLeavesPrOpen = all {
    phase == RefereeReviewing,
    finalVerdict == VerdictGo,
    phase' = OpenForHuman,
    merged' = false,
    playerRepairPasses' = playerRepairPasses,
    enforcerAttempts' = enforcerAttempts,
    gateOutcome' = gateOutcome,
    codeReviewClean' = codeReviewClean,
    testReviewClean' = testReviewClean,
    manualTestPassed' = manualTestPassed,
    thresholdTampered' = thresholdTampered,
    finalVerdict' = finalVerdict,
  }

  // On NO-GO with remaining enforcer budget, referee kicks off enforcer.
  action refereeInvokesEnforcer = all {
    phase == RefereeReviewing,
    finalVerdict == VerdictNoGo,
    enforcerAttempts < MAX_ENFORCER_ATTEMPTS,
    phase' = EnforcerFixing,
    enforcerAttempts' = enforcerAttempts + 1,
    finalVerdict' = VerdictNone,
    playerRepairPasses' = playerRepairPasses,
    gateOutcome' = gateOutcome,
    codeReviewClean' = codeReviewClean,
    testReviewClean' = testReviewClean,
    manualTestPassed' = manualTestPassed,
    thresholdTampered' = thresholdTampered,
    merged' = merged,
  }

  // Enforcer commits fixes (does NOT run gates); referee re-runs gates and reviews.
  action enforcerCommitsAndRefereeReruns = {
    nondet outcome = Set(GatePass, GateFail, GateError, GateUnavailable).oneOf()
    nondet tampered = Set(true, false).oneOf()
    all {
      phase == EnforcerFixing,
      phase' = RefereeReviewing,
      gateOutcome' = outcome,
      // Flag persists if tampering occurred on any prior attempt OR this attempt.
      thresholdTampered' = (thresholdTampered or tampered),
      // Must re-verify reviews and manual test after enforcer edits.
      codeReviewClean' = false,
      testReviewClean' = false,
      manualTestPassed' = false,
      finalVerdict' = VerdictNone,
      playerRepairPasses' = playerRepairPasses,
      enforcerAttempts' = enforcerAttempts,
      merged' = merged,
    }
  }

  // On NO-GO when enforcer budget is exhausted, referee sends ESCALATION.
  action refereeEscalates = all {
    phase == RefereeReviewing,
    finalVerdict == VerdictNoGo,
    enforcerAttempts == MAX_ENFORCER_ATTEMPTS,
    phase' = Escalated,
    merged' = false,
    playerRepairPasses' = playerRepairPasses,
    enforcerAttempts' = enforcerAttempts,
    gateOutcome' = gateOutcome,
    codeReviewClean' = codeReviewClean,
    testReviewClean' = testReviewClean,
    manualTestPassed' = manualTestPassed,
    thresholdTampered' = thresholdTampered,
    finalVerdict' = finalVerdict,
  }

  // Session crash during active work: coach restarts slice from open sub-issue.
  action sessionCrashRestart = all {
    phase.in(Set(PlayerWorking, RefereeReviewing, EnforcerFixing)),
    phase' = Planned,
    playerRepairPasses' = 0,
    enforcerAttempts' = 0,
    gateOutcome' = GateUnknown,
    codeReviewClean' = false,
    testReviewClean' = false,
    manualTestPassed' = false,
    thresholdTampered' = false,
    finalVerdict' = VerdictNone,
    merged' = false,
  }

  action step = any {
    coachStartsPlayer,
    playerRunsGates,
    playerSelfRepair,
    playerHandoffToReferee,
    refereeEvaluates,
    refereeMergesPr,
    refereeLeavesPrOpen,
    refereeInvokesEnforcer,
    enforcerCommitsAndRefereeReruns,
    refereeEscalates,
    sessionCrashRestart,
  }

  // --- Safety Invariants ---

  // Never auto-merge when any gate is unavailable or thresholds/toolchain were tampered with.
  val noAutoMergeWithFlags: bool =
    merged implies not(hasFlags)

  // Never auto-merge unless the final verdict is GO.
  val noAutoMergeWithoutGo: bool =
    merged implies (finalVerdict == VerdictGo and phase == Merged)

  // Never merge when gates failed or errored.
  val neverMergeOnGateFailure: bool =
    merged implies (gateOutcome != GateFail and gateOutcome != GateError and gateOutcome != GateUnknown)

  // A GO verdict requires passing (or unavailable) gates plus all reviews and manual test.
  val goRequiresAllChecks: bool =
    (finalVerdict == VerdictGo) implies (gatesAllowGo and allReviewsPassed)

  // Repair and enforcer attempt budgets are strictly respected.
  val boundedBudgets: bool =
    playerRepairPasses >= 0 and playerRepairPasses <= MAX_PLAYER_REPAIRS and
    enforcerAttempts >= 0 and enforcerAttempts <= MAX_ENFORCER_ATTEMPTS

  // Escalation only happens after exhausting the enforcer retry budget on NO-GO.
  val escalationRequiresExhaustedBudget: bool =
    (phase == Escalated) implies (enforcerAttempts == MAX_ENFORCER_ATTEMPTS and finalVerdict == VerdictNoGo and not(merged))

  val allSafetyInvariants: bool = all {
    noAutoMergeWithFlags,
    noAutoMergeWithoutGo,
    neverMergeOnGateFailure,
    goRequiresAllChecks,
    boundedBudgets,
    escalationRequiresExhaustedBudget,
  }

  // --- Deterministic Scenario Runs (quint test) ---

  run unavailableGateNeverAutoMergesTest = {
    init
      .then(coachStartsPlayer)
      .then(all {
        phase == PlayerWorking,
        gateOutcome' = GateUnavailable,
        thresholdTampered' = false,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        codeReviewClean' = codeReviewClean,
        testReviewClean' = testReviewClean,
        manualTestPassed' = manualTestPassed,
        finalVerdict' = finalVerdict,
        merged' = merged,
      })
      .then(playerHandoffToReferee)
      .then(all {
        phase == RefereeReviewing,
        codeReviewClean' = true,
        testReviewClean' = true,
        manualTestPassed' = true,
        finalVerdict' = VerdictGo,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        gateOutcome' = gateOutcome,
        thresholdTampered' = thresholdTampered,
        merged' = merged,
      })
      .then(refereeLeavesPrOpen)
      .expect(phase == OpenForHuman and not(merged) and hasFlags and allSafetyInvariants)
  }

  run enforcerBudgetEscalationTest = {
    init
      .then(coachStartsPlayer)
      .then(all {
        phase == PlayerWorking,
        gateOutcome' = GateFail,
        thresholdTampered' = false,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        codeReviewClean' = codeReviewClean,
        testReviewClean' = testReviewClean,
        manualTestPassed' = manualTestPassed,
        finalVerdict' = finalVerdict,
        merged' = merged,
      })
      .then(playerSelfRepair)
      .then(all {
        phase == PlayerWorking,
        gateOutcome' = GateFail,
        thresholdTampered' = false,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        codeReviewClean' = codeReviewClean,
        testReviewClean' = testReviewClean,
        manualTestPassed' = manualTestPassed,
        finalVerdict' = finalVerdict,
        merged' = merged,
      })
      .then(playerHandoffToReferee)
      .then(refereeEvaluates)
      .then(refereeInvokesEnforcer)
      .then(all {
        phase == EnforcerFixing,
        phase' = RefereeReviewing,
        gateOutcome' = GateFail,
        thresholdTampered' = thresholdTampered,
        codeReviewClean' = false,
        testReviewClean' = false,
        manualTestPassed' = false,
        finalVerdict' = VerdictNone,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        merged' = merged,
      })
      .then(refereeEvaluates)
      .then(refereeInvokesEnforcer)
      .then(all {
        phase == EnforcerFixing,
        phase' = RefereeReviewing,
        gateOutcome' = GateFail,
        thresholdTampered' = thresholdTampered,
        codeReviewClean' = false,
        testReviewClean' = false,
        manualTestPassed' = false,
        finalVerdict' = VerdictNone,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        merged' = merged,
      })
      .then(refereeEvaluates)
      .then(refereeInvokesEnforcer)
      .then(all {
        phase == EnforcerFixing,
        phase' = RefereeReviewing,
        gateOutcome' = GateFail,
        thresholdTampered' = thresholdTampered,
        codeReviewClean' = false,
        testReviewClean' = false,
        manualTestPassed' = false,
        finalVerdict' = VerdictNone,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        merged' = merged,
      })
      .then(refereeEvaluates)
      .then(refereeEscalates)
      .expect(phase == Escalated and enforcerAttempts == 3 and not(merged) and allSafetyInvariants)
  }

  run happyPathMergeTest = {
    init
      .then(coachStartsPlayer)
      .then(all {
        phase == PlayerWorking,
        gateOutcome == GateUnknown,
        gateOutcome' = GatePass,
        thresholdTampered' = false,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        codeReviewClean' = codeReviewClean,
        testReviewClean' = testReviewClean,
        manualTestPassed' = manualTestPassed,
        finalVerdict' = finalVerdict,
        merged' = merged,
      })
      .then(playerHandoffToReferee)
      .then(all {
        phase == RefereeReviewing,
        codeReviewClean' = true,
        testReviewClean' = true,
        manualTestPassed' = true,
        finalVerdict' = VerdictGo,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        gateOutcome' = gateOutcome,
        thresholdTampered' = thresholdTampered,
        merged' = merged,
      })
      .then(refereeMergesPr)
      .expect(phase == Merged and merged and not(hasFlags) and allSafetyInvariants)
  }

  run tamperedThresholdPersistsAcrossEnforcerTest = {
    init
      .then(coachStartsPlayer)
      .then(all {
        phase == PlayerWorking,
        gateOutcome == GateUnknown,
        gateOutcome' = GateFail,
        thresholdTampered' = true,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        codeReviewClean' = codeReviewClean,
        testReviewClean' = testReviewClean,
        manualTestPassed' = manualTestPassed,
        finalVerdict' = finalVerdict,
        merged' = merged,
      })
      .then(playerHandoffToReferee)
      .then(refereeEvaluates)
      .then(refereeInvokesEnforcer)
      .then(all {
        phase == EnforcerFixing,
        phase' = RefereeReviewing,
        gateOutcome' = GatePass,
        thresholdTampered' = (thresholdTampered or false),
        codeReviewClean' = false,
        testReviewClean' = false,
        manualTestPassed' = false,
        finalVerdict' = VerdictNone,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        merged' = merged,
      })
      .then(all {
        phase == RefereeReviewing,
        codeReviewClean' = true,
        testReviewClean' = true,
        manualTestPassed' = true,
        finalVerdict' = VerdictGo,
        phase' = phase,
        playerRepairPasses' = playerRepairPasses,
        enforcerAttempts' = enforcerAttempts,
        gateOutcome' = gateOutcome,
        thresholdTampered' = thresholdTampered,
        merged' = merged,
      })
      .then(refereeLeavesPrOpen)
      .expect(phase == OpenForHuman and not(merged) and thresholdTampered and hasFlags and allSafetyInvariants)
  }
}
