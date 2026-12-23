import pytest


def test_captures_any_exception():
    with pytest.raises(Exception):
        raise ValueError('boom')
