import pytest

some_name = 7


@pytest.mark.parametrize("value", [x for x in range(3)])
def test_comprehension(value):
    assert value is not None


@pytest.mark.parametrize("value", [1, some_name, 3])
def test_mixed(value):
    assert value is not None


@pytest.mark.parametrize("value", [1, 2], indirect=True)
def test_indirect(value):
    assert value is not None
