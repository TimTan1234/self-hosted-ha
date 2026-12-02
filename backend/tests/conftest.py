"""Shared pytest fixtures for backend tests.

Tests run against the fake Home Assistant in ``fake_ha.py`` (started fresh per test).
"""

from __future__ import annotations

import pytest
import pytest_asyncio

from fake_ha import INVALID_TOKEN, VALID_TOKEN, FakeHA
from support import write_config


@pytest.fixture
def config_dir(tmp_path):
    """A config folder with the test devices.yaml / scenes.yaml."""
    return write_config(tmp_path)


@pytest.fixture
def valid_token() -> str:
    return VALID_TOKEN


@pytest.fixture
def invalid_token() -> str:
    return INVALID_TOKEN


@pytest_asyncio.fixture(loop_scope="function")
async def fake_ha():
    """A running FakeHA on an ephemeral port; stopped after the test.

    Teardown fails the test if the fake itself hit an unexpected exception, so
    protocol bugs in the fake do not hide behind a passing test.
    """
    fake = FakeHA()
    await fake.start()
    yield fake
    await fake.stop()
    assert not fake.errors, f"fake_ha raised internally: {fake.errors!r}"
