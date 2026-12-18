from unittest.mock import Mock

def test_mock():
    m = Mock()
    m('a')
    m.assert_called_with('a')
