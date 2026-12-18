from unittest import mock


def test_patch():
    with mock.patch('mod.f') as m:
        m()
        assert m.called
