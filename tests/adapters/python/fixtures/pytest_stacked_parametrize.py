import pytest

@pytest.mark.parametrize("y", [3])
@pytest.mark.parametrize("z", [4])
def test_multi(y, z):
    assert y + z > 0