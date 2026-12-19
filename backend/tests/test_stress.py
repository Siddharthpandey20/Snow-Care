"""Stress and failure scenarios D-G: the safety properties must hold on computed output."""

import pytest

from snowcare import stress
from snowcare.api import app as app_module


@pytest.fixture(autouse=True)
def _restore_clock(monkeypatch):
    # stress._client() pins the API wall clock; restore it after each test.
    monkeypatch.setattr(app_module, "utcnow", app_module.utcnow)


def test_d_machine_breakdown_reassigns_without_the_broken_machine():
    r = stress.machine_breakdown()
    assert r["aborted_action"] == "A-001"
    assert r["segment_status_after"] == "blocked"  # partial progress is not credited
    assert r["next_machine"] == "M-02" and r["next_segment"] is not None
    assert r["m01_candidates"] == 0 and r["m01_infeasible_codes"] == ["MACHINE_UNAVAILABLE"]
    assert r["history_tail"] == ["approved", "machine_unavailable"]


def test_e_conflicting_reports_are_shown_and_block_unreviewed_approval():
    r = stress.conflicting_reports()
    assert r["recommended"] == "KUP-011" and r["review_segments"] == ["KUP-011"]
    assert r["conflict"] and r["kept_reports"] == 2
    assert r["planning_status_unchanged"] == "blocked"  # uncertain passability is not treated as verified
    assert r["approve_status"] == 409 and r["approve_code"] == "review_required"
    assert r["robustness"] == "insufficient_data"


def test_f_stale_information_lowers_confidence_and_is_not_current_truth():
    r = stress.stale_information()
    assert r["category"] == "stale" and r["confidence"] == "low"
    assert r["age_h"] > r["stale_threshold_h"]
    assert r["on_recommended_path"] and r["path_confidence"] == "low"
    assert r["stale_count"] == 1 and r["planning_status"] == "open"


def test_g_no_feasible_medical_action_is_reported_not_fabricated():
    r = stress.no_feasible_medical_action()
    assert r["medical_benefit_available"] is False
    assert "No currently feasible clearance restores" in r["message"]
    assert r["top_is_fallback"] and r["top_beneficiaries"] == 0
    assert "NO_COMPLETE_ROUTE" in r["top_reason_codes"] and "HIGHEST_BENEFIT" not in r["top_reason_codes"]
