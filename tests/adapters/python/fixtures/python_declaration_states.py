import unittest

import pytest


@pytest.mark.skip(reason="not ready")
def test_pytest_skip():
    assert 1 == 1


@pytest.mark.skip
def test_pytest_skip_bare():
    assert 1 == 1


@pytest.mark.skipif(1 == 2, reason="condition")
def test_pytest_skipif():
    assert 1 == 1


@pytest.mark.skipif((1 == 2), reason="parenthesized condition")
def test_pytest_skipif_parens():
    assert 1 == 1


@pytest.mark.xfail(reason="known bug")
def test_pytest_xfail():
    assert 1 == 1


@pytest.mark.slow
def test_unrecognized_marker():
    assert 1 == 1


def test_ordinary():
    assert 1 == 1


class TestUnitStates(unittest.TestCase):
    @unittest.skip("legacy")
    def test_unit_skip(self):
        self.assertEqual(1, 1)

    @unittest.skipIf(1 == 2, "condition")
    def test_unit_skipif(self):
        self.assertEqual(1, 1)

    @unittest.expectedFailure
    def test_unit_expected_failure(self):
        self.assertEqual(1, 1)
