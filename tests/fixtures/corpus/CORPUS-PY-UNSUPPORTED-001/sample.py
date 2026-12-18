import pytest
vals=[1,2]
@pytest.mark.parametrize('v', vals)
def test_dyn(v):
    assert v
