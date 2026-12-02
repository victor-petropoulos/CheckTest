import pytest

@pytest.mark.parametrize("x", [1, unknown_var, 3])
def test_mixed(x):
    pass