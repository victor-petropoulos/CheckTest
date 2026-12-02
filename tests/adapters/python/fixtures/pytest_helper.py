def assert_valid(value):
    """Custom assertion helper — validates that value is True."""
    assert value is True


def test_helper_call():
    assert_valid(True)
