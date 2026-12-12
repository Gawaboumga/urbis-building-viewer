import os


class Settings:
    DATABASE_URL = os.environ['DATABASE_URL']
    DNS_NAME = os.environ['DNS_NAME']
    FORBIDDEN_AREAS_FOLDER = os.environ['FORBIDDEN_AREAS_FOLDER']
    URBIS_PARCEL_BUILDING_GEO_PACKAGE_PATH = os.environ['URBIS_PARCEL_BUILDING_GEO_PACKAGE_PATH']
    URBIS_3D_CONSTRUCTION_GEO_PACKAGE_PATH = os.environ['URBIS_3D_CONSTRUCTION_GEO_PACKAGE_PATH']

    # UrbIS geocoding API (optional). When unset, only the local search is used.
    URBIS_API_BASE_URL: str | None = os.environ.get('URBIS_API_BASE_URL') or None
    URBIS_API_MODEL = os.environ.get('URBIS_API_MODEL', 'BeStPlus')
    URBIS_API_TIMEOUT = float(os.environ.get('URBIS_API_TIMEOUT', '4'))
