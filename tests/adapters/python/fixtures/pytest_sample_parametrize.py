import pytest

@pytest.mark.parametrize("x", [1, 2])
def test_p(x):
    assert x > 0