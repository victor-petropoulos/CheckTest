import unittest

import pytest


def get_exc():
    return ValueError


def test_pytest_raises_omitted():
    with pytest.raises():
        raise ValueError("x")


def test_pytest_raises_specific():
    with pytest.raises(ValueError):
        raise ValueError("x")


def test_pytest_raises_base_class():
    with pytest.raises(Exception):
        raise Exception("x")


def test_pytest_raises_dynamic_call():
    with pytest.raises(get_exc()):
        raise ValueError("x")


def test_pytest_raises_dynamic_var():
    exc_type = ValueError
    with pytest.raises(exc_type):
        raise ValueError("x")


class TestAssertRaisesParity(unittest.TestCase):
    def test_assert_raises_omitted(self):
        with self.assertRaises():
            raise ValueError("x")

    def test_assert_raises_specific(self):
        with self.assertRaises(ValueError):
            raise ValueError("x")

    def test_assert_raises_base_class(self):
        with self.assertRaises(Exception):
            raise Exception("x")

    def test_assert_raises_dynamic(self):
        with self.assertRaises(get_exc()):
            raise ValueError("x")
