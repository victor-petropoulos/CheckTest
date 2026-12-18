import pytest

@pytest.mark.parametrize('v', [1,2,3])
def test_v(v):
    assert v > 0
