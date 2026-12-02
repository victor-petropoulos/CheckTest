import pytest

@pytest.mark.parametrize("x", [1, 2], indirect=True)
def test_indirect(x):
    pass