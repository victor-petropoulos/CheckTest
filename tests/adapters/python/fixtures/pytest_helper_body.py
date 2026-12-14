def assert_pair(value):
    assert value is True
    assert value is not None


def test_helper_only():
    assert_pair(True)


def test_helper_with_own_assert():
    assert True
    assert_pair(True)
