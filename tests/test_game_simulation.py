from game.constants import AI, PLAYER
from game.simulate import run_simulation, synthetic_context


def test_the_simulation_is_deterministic_for_a_seed():
    first = run_simulation(matches=4, seed=5, characters=8).summary()
    second = run_simulation(matches=4, seed=5, characters=8).summary()
    assert first == second


def test_the_report_answers_the_design_success_questions():
    report = run_simulation(matches=6, seed=1, characters=8)
    data = report.summary()

    assert data["matches"] == 6
    assert data["seeds"] == (1, 6)
    for key in ("first_side_wins", "second_side_wins", "draws", "sudden_death",
                "unresolved", "avg_player_turns", "avg_ai_turns",
                "avg_damage_per_turn", "cost5_share", "cost6_share",
                "plays_by_cost", "lane_winners", "profiles_used"):
        assert key in data
    assert abs(data["first_side_wins"] + data["second_side_wins"]
               + data["draws"] - 1.0) < 1e-9
    assert set(data["lane_winners"]) <= {PLAYER, AI, "draw", "open"}
    assert "Cost 6" in report.format()


def test_every_simulated_match_reaches_a_recorded_result():
    for record in run_simulation(matches=6, seed=30, characters=8).matches:
        assert record.reason in {"opening", "sudden_death", "unresolved"}
        assert record.turns > 0
        assert record.player_turns > 0


def test_the_simulation_never_reads_or_writes_player_progress():
    ctx = synthetic_context(6)
    assert not hasattr(ctx.state, "save")
    assert ctx.state.total_owned("SIM_001") == 0
    run_simulation(matches=2, seed=3, ctx=ctx)
