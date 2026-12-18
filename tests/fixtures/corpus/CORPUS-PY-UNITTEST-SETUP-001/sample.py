import unittest

class T(unittest.TestCase):
    def setUp(self):
        self.x = 1
    def test_x(self):
        self.assertTrue(self.x == 1)
