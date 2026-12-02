import pytest

@pytest.mark.parametrize("x", [unknown_var])
def test_non_literal(x):
    pass