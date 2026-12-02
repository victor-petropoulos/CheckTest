import pytest

some_name = 7


@pytest.mark.parametrize("value", [x for x in range(3)])
def test_param_comprehension(value):
    assert value is not None


def test_mixed_literal():
    assert some_name == 7


@pytest.mark.parametrize("value", [1, 2], indirect=True)
def test_param_indirect(value):
    assert value is not None