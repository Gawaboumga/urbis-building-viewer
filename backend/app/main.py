import logging
from contextlib import asynccontextmanager

import httpx2
from fastapi import FastAPI, Depends, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.core.constants import SCHEMA_URBIS_PARCEL_AND_BUILDING, SCHEMA_URBIS_3D_CONSTRUCTION
from app.core.database import async_engine
from app.core.models import Base
from app.core.settings import Settings
from app.routers import (
    address as address_router,
    building as building_router,
    urbis_3d as urbis_3d_router,
    download as download_router,
    maintenance as maintenance_router,
)
from app.services.urbis_geocoding import UrbisGeocoder

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s')
log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with async_engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS {SCHEMA_URBIS_PARCEL_AND_BUILDING}'))
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS {SCHEMA_URBIS_3D_CONSTRUCTION}'))
        await conn.run_sync(Base.metadata.create_all)

    # One pooled HTTP client for the whole app lifetime.
    async with httpx2.AsyncClient(
        base_url=Settings.URBIS_API_BASE_URL or '',
        timeout=httpx2.Timeout(Settings.URBIS_API_TIMEOUT),
        headers={'Accept': 'application/json'},
        follow_redirects=True,
    ) as client:
        app.state.urbis_geocoder = UrbisGeocoder(client, Settings.URBIS_API_MODEL) if Settings.URBIS_API_BASE_URL else None
        log.info('UrbIS geocoding %s', 'enabled' if app.state.urbis_geocoder else 'disabled (URBIS_API_BASE_URL not set)')
        yield

    await async_engine.dispose()


app = FastAPI(lifespan=lifespan)

origins = [
    "http://localhost:5173",
    "https://localhost:5173",
    "http://localhost:3000",
    "https://localhost:3000",
    "http://localhost:8000",
    "https://localhost:8000",
    "http://localhost:63500",
    "https://localhost:63500",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(address_router.api_router, prefix='/addresses', tags=['address'])
app.include_router(building_router.api_router, prefix='/buildings', tags=['building'])
app.include_router(urbis_3d_router.api_router, prefix='/urbis_3d', tags=['urbis_3d'])
app.include_router(download_router.api_router, prefix='/download', tags=['download'])


def internal_only(request: Request):
    client_ip = request.client.host if request.client else ''
    if client_ip.startswith("172.") or client_ip in ("127.0.0.1", "localhost"):
        return
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")


app.include_router(maintenance_router.api_router, prefix='/maintenance', tags=['maintenance'], dependencies=[Depends(internal_only)])
