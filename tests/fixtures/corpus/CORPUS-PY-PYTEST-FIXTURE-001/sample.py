import pytest

@pytest.fixture
def val():
    return 1

def test_uses_fixture(val):
    assert val == 1
