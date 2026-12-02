def assert_valid(value):
    """Custom assertion helper — validates that value is True."""
    assert value is True


def test_no_false_positive():
    """False-positive guard: helper name 'assert_valid' appears only inside
    a string literal and docstring — NOT a call. This test must stay count 0
    / no helper reason."""
    helper_name_in_doc = """assert_valid"""
    helper_name_in_string = "assert_valid"
    # No actual call — just name mentions; collector must NOT classify this
    x = 1
    assert x == 1
