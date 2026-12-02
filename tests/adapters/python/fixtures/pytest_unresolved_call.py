def test_unresolved_helper():
    # check_result is never defined in this file (no conftest resolution).
    # GAP-PY-5 / C2-map U14: unresolved call -> unestablished_assertion or
    # unclassified_constructs signal with reason; never fabricated assertion.
    check_result(1)
