def test_local_denylist():
    # local assignment
    assigned = int
    assigned(1)

    # for-loop binding
    for item in [1]:
        item

    # with-as binding
    class CM:
        def __enter__(self):
            return int
        def __exit__(self, *a):
            return False
    with CM() as ctx:
        ctx(1)

    # except-as binding
    try:
        raise ValueError("x")
    except ValueError as err:
        err

    # nested def binding
    def inner():
        return 1
    inner()

    # local import binding
    import math
    math.sqrt(4)

    # walrus binding (if supported by parser)
    data = [1]
    if (picked := data[0]):
        picked

    assert True
