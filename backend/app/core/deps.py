from fastapi import Request

from app.core.database import AsyncSessionLocal
from app.services.urbis_geocoding import UrbisGeocoder


async def get_db():
    async with AsyncSessionLocal() as session:
        yield session


def get_urbis_geocoder(request: Request) -> UrbisGeocoder | None:
    return getattr(request.app.state, 'urbis_geocoder', None)
