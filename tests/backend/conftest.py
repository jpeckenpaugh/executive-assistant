"""Test fixtures. Each test gets an isolated SQLite database via EA_DATABASE_URL."""
import sys
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def backend(tmp_path, monkeypatch):
    db_file = tmp_path / "test.db"
    monkeypatch.setenv("EA_DATABASE_URL", f"sqlite:///{db_file}")
    # Modules read EA_DATABASE_URL at import time, so import a fresh app per test.
    for name in list(sys.modules):
        if name == "backend" or name.startswith("backend."):
            del sys.modules[name]
    import backend.main as main
    import backend.db as db
    import backend.models as models
    import backend.services.recurrence as recurrence
    import backend.services.seed as seed

    assert db.DATABASE_URL == f"sqlite:///{db_file}"
    yield SimpleNamespace(
        main=main,
        db=db,
        models=models,
        recurrence=recurrence,
        seed=seed,
        db_file=db_file,
    )
    main.engine.dispose()


@pytest.fixture
def client(backend):
    with TestClient(backend.main.app) as test_client:
        yield test_client
    backend.main.engine.dispose()
