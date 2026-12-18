def _make():
    def t():
        assert True
    return t

test_gen = _make()
